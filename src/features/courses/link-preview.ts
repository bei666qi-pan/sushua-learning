import {extract,fetchPublicSource} from './link-source';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {acquireMediaPermit} from '@/features/capacity/provider-lease';
import {parseDriveShare} from '../uploads/cloud-drive-link';
import {bilibiliDirectory,extractLearningUrl,isBilibiliUrl,isYouTubeUrl,youtubeDirectory} from './link-contract';
const previewVideo:typeof extract=async(mode,input,signal)=>{
 const permit=await acquireMediaPermit(signal,120000);
 try{return await extract(mode,input,permit.signal);}finally{await permit.release();}
};
export async function previewLearningLink(value:unknown,signal?:AbortSignal,fetcher:typeof fetchPublicSource=fetchPublicSource,extractor:typeof extract=previewVideo){
 const share=parseDriveShare(value);if(share)return share;
 let url=extractLearningUrl(value);
 if(isYouTubeUrl(url)){if(!isFeatureEnabled('youtube_import'))throw Error('source_type_unsupported');return youtubeDirectory(url,await extractor('video',url,signal));}
 if(!isBilibiliUrl(url))return {platform:'web' as const,url};
 if(new URL(url).hostname==='b23.tv'){const redirect=await fetcher(url,5000000,signal);url=extractLearningUrl(redirect.url);if(!isBilibiliUrl(url)||new URL(url).hostname==='b23.tv')throw Error('invalid_source_url');}
 const parsed=new URL(url),id=parsed.pathname.split('/')[2];const query=id.startsWith('BV')?`bvid=${id}`:`aid=${id.slice(2)}`;
 const result=await fetcher('https://api.bilibili.com/x/web-interface/view?'+query,2000000,signal);
 return bilibiliDirectory(JSON.parse(result.bytes.toString('utf8')),Number(parsed.searchParams.get('p')??1));
}

export async function previewImportLearningLink(value:unknown,signal?:AbortSignal,fetcher:typeof fetchPublicSource=fetchPublicSource){
 const preview=await previewLearningLink(value,signal,fetcher);
 if(preview.platform!=='web')return preview;
 return {...preview,title:new URL(preview.url).hostname.replace(/^www\./,'')};
}
