import {validateSourceUrl} from './model';
import {parseDriveShare,type DriveShare} from '../uploads/cloud-drive-link';
import {shiftNoteProseCitations,validateNoteCitations} from './note-content';
export type TimedSegment={startMs:number;endMs:number;text:string};
export type LinkEpisode={cid:string;page:number;title:string;duration:number;url:string;state?:string};
export type LinkDirectory={platform:'bilibili'|'youtube';bvid:string;title:string;author:string;selectedId:string;episodes:LinkEpisode[]};
export type LinkPreview=LinkDirectory&{snapshotId:string};
export type ImportLinkPreview=(LinkDirectory&{snapshotId?:string})|{platform:'web';url:string;title?:string}|DriveShare;
export type ImportedEpisode=LinkEpisode&{id:string;bvid:string;stage:string;error:string|null;documentVersionId:string|null;noteId:string|null;batchId:string;sessionId?:string;readySections?:number;preparedThroughMs?:number;transcribedThroughMs?:number;canRetry?:boolean};
export type LinkImportList={episodes:ImportedEpisode[];waitingReason?:string;waitingReasonCode?:'daily_limit';nextCursor?:number};
export const TIMED_TRANSCRIPT_HEADER='SUSHUA_TIMED_TRANSCRIPT_V1\n';
export function isBilibiliUrl(value:string){return /(^|\.)(bilibili\.com|b23\.tv)$/.test(new URL(value).hostname);}
export function isYouTubeUrl(value:string){return /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(value).hostname.replace(/\.$/,''));}
export function extractLearningUrl(value:unknown):string{
 if(typeof value!=='string'||value.length>8000)throw Error('invalid_source_url');
 if(parseDriveShare(value))throw Error('drive_import_unavailable');
 const found=value.match(/https?:\/\/[^\s<>"，。；！）】]+/g);if(found?.length!==1)throw Error('invalid_source_url');
 const url=validateSourceUrl(found[0],2048,true);
 if(isYouTubeUrl(url.href)){
  if(!['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtu.be','www.youtu.be'].includes(url.hostname))throw Error('invalid_source_url');
  const short=url.hostname.endsWith('youtu.be');let id:string|undefined;
  if(short)id=url.pathname.match(/^\/([\w-]{11})\/?$/)?.[1];
  else if(url.pathname==='/watch'){const ids=url.searchParams.getAll('v');if(ids.length===1)id=ids[0];}
  else id=url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/)?.[1];
  if(!id||!/^[\w-]{11}$/.test(id))throw Error(url.pathname==='/playlist'?'youtube_collection_unsupported':'invalid_source_url');
  return `https://www.youtube.com/watch?v=${id}`;
 }
 if(isBilibiliUrl(url.href)){
  if(url.hostname==='b23.tv')return url.href;
  if(!/^\/video\/(?:BV[\da-zA-Z]{10}|av\d+)\/?$/.test(url.pathname))throw Error('bilibili_collection_unsupported');
  const page=url.searchParams.get('p')??'1';if(!/^\d+$/.test(page)||Number(page)<1||Number(page)>1000)throw Error('invalid_source_url');
  url.hostname='www.bilibili.com';url.protocol='https:';url.search='';url.hash='';if(Number(page)>1)url.searchParams.set('p',String(Number(page)));
 }
 return url.href;
}
export function youtubeDirectory(url:string,metadata:Record<string,unknown>):LinkDirectory{
 const canonical=extractLearningUrl(url);if(!isYouTubeUrl(canonical))throw Error('invalid_source_url');
 const id=new URL(canonical).searchParams.get('v')!,duration=Number(metadata.duration);
 const subtitle=metadata.subtitle as {url?:unknown}|undefined,audio=metadata.audio as {url?:unknown}|undefined;
 if(typeof metadata.title!=='string'||!metadata.title.trim()||!Number.isFinite(duration)||duration<=0||duration>86400||typeof subtitle?.url!=='string'&&typeof audio?.url!=='string')throw Error('source_unavailable');
 const title=metadata.title.trim().slice(0,200),context=metadata.context as {author?:unknown}|undefined;
 return {platform:'youtube',bvid:`youtube:${id}`,title,author:typeof context?.author==='string'?context.author.slice(0,100):'',selectedId:id,episodes:[{cid:id,page:1,title,duration,url:canonical}]};
}
export function bilibiliDirectory(value:unknown,page=1):LinkDirectory{
 const v=value as {code:number;data?:{bvid:string;title:string;owner?:{name:string};pages?:Array<{cid:number;page:number;part:string;duration:number}>}};
 if(v?.code!==0||!v.data?.pages?.length)throw Error('source_unavailable');const d=v.data;
 if(!/^BV[\da-zA-Z]{10}$/.test(d.bvid)||d.pages!.length>1000)throw Error('source_size_exceeded');
 const episodes=d.pages!.map(p=>{if(!Number.isSafeInteger(p.cid)||p.cid<1||!Number.isSafeInteger(p.page)||p.page<1||!Number.isFinite(p.duration)||p.duration<=0||typeof p.part!=='string')throw Error('source_unavailable');return {cid:String(p.cid),page:p.page,title:p.part.slice(0,200),duration:p.duration,url:`https://www.bilibili.com/video/${d.bvid}/?p=${p.page}`};});
 const selected=episodes.find(e=>e.page===page);if(!selected)throw Error('invalid_source_url');
 return {platform:'bilibili',bvid:d.bvid,title:String(d.title).slice(0,200),author:String(d.owner?.name??''),selectedId:selected.cid,episodes};
}
export function selectEpisodes(directory:LinkDirectory,ids:unknown){
 if(!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(id=>typeof id!=='string'))throw Error('invalid_request');
 const selected=new Set(ids);if([...selected].some(id=>!directory.episodes.some(e=>e.cid===id)))throw Error('invalid_request');return directory.episodes.filter(e=>selected.has(e.cid));
}
export function validateSegments(segments:TimedSegment[]){
 if(!Array.isArray(segments)||!segments.length||segments.length>30000)throw Error('source_empty');let previous=0;
 for(const s of segments){if(!Number.isSafeInteger(s.startMs)||!Number.isSafeInteger(s.endMs)||s.startMs<previous||s.endMs<=s.startMs||s.endMs>86400000||typeof s.text!=='string'||!s.text.trim()||s.text.length>12000)throw Error('invalid_transcript');previous=s.startMs;}
 return segments;
}
export function parseVideoSubtitles(text:string,ext:string):TimedSegment[]{
 let segments:TimedSegment[]=[];
 if(ext==='json')segments=(JSON.parse(text).body??[]).map((s:{from:number;to:number;content:string})=>({startMs:Math.round(s.from*1000),endMs:Math.round(s.to*1000),text:s.content}));
 else if(ext==='json3')segments=(JSON.parse(text).events??[]).filter((s:{segs?:unknown})=>s.segs).map((s:{tStartMs:number;dDurationMs:number;segs:{utf8:string}[]})=>({startMs:Math.round(s.tStartMs),endMs:Math.round(s.tStartMs+s.dDurationMs),text:s.segs.map(x=>x.utf8).join('')}));
 else {const millis=(v:string)=>v.replace(',','.').split(':').reduce((n,x)=>n*60+Number(x),0)*1000;for(const block of text.replace(/\r/g,'').split(/\n\n+/)){const match=block.match(/((?:\d+:)?\d{2}:\d{2}[.,]\d{3}) --> ((?:\d+:)?\d{2}:\d{2}[.,]\d{3})[^\n]*\n([\s\S]+)/);if(match)segments.push({startMs:Math.round(millis(match[1])),endMs:Math.round(millis(match[2])),text:match[3].replace(/<[^>]*>/g,'').trim()});}}
 return validateSegments(segments.filter(s=>s.text?.trim()));
}
export function offsetSegments(segments:TimedSegment[],offset:number){return validateSegments(segments.map(s=>({...s,startMs:s.startMs+offset,endMs:s.endMs+offset})));}
export function transcriptGroups(segments:TimedSegment[]){
 validateSegments(segments);const groups:TimedSegment[][]=[];let group:TimedSegment[]=[],size=0;
 for(const s of segments){if(group.length&&(size+s.text.length>12000||s.startMs-group[0].startMs>=600000)){groups.push(group);group=[];size=0;}group.push(s);size+=s.text.length;}if(group.length)groups.push(group);return groups;
}
export function sourceTimeUrl(url:string,startMs:number){const u=new URL(url);u.searchParams.set('t',String(Math.floor(startMs/1000)));return u.href;}
export function transcriptText(segments:TimedSegment[]){return TIMED_TRANSCRIPT_HEADER+JSON.stringify(validateSegments(segments));}
export function bindSectionCitations(markdown:string,offset:number,count:number){
 validateNoteCitations(markdown,count);return shiftNoteProseCitations(markdown,offset);
}
