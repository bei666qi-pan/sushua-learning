import {dataExportCopy} from './export-copy';
import {interactiveVisualIds,noteVisualExportFallback} from '@/features/courses/note-visual-export';
import type {NoteVisualDefinition} from '@/features/courses/note-visual-contract';
import type {NoteExportSources} from '../courses/note-export-sources';
import {inkSvg} from '../courses/notebook-ink-model';
import {visualIds} from '@/features/visuals/model';
import {validNotebookCards} from '../courses/notebook-model';
import {visibleStrokes,type AnnotationDocument} from '../annotations/model';
import {strToU8,zip} from 'fflate';
import type {NoteNode,CourseSource} from '@/features/courses/model';
export type DataKind='notes'|'records'|'delete';
export type DataInput={kind:DataKind;scope:'all'|'selected';courseIds:string[];confirmation:string;includeSources?:boolean};
export type DataOperation={id:string;kind:DataKind;state:'queued'|'running'|'complete'|'failed'|'expired';courseIds:string[];createdAt:string;expiresAt:string|null;error:string|null;scope:'all'|'selected'};
export const validId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export function parseDataOperation(value:unknown):DataInput{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_request');
 const b=value as Record<string,unknown>;
 if(!['notes','records','delete'].includes(String(b.kind))||!['all','selected'].includes(String(b.scope)))throw Error('invalid_request');
 if(b.includeSources!==undefined&&typeof b.includeSources!=='boolean')throw Error('invalid_request');
 const ids=b.courseIds??[];
 if(!Array.isArray(ids)||ids.length>1000||!ids.every(validId)||b.scope==='selected'&&!ids.length||b.scope==='all'&&ids.length)throw Error('invalid_request');
 if(b.confirmation!==undefined&&(typeof b.confirmation!=='string'||b.confirmation.length>200))throw Error('invalid_request');
 if(b.kind==='delete'&&(b.scope==='all'?b.confirmation!=='清空学习数据':ids.length!==1||!b.confirmation))throw Error('confirmation_required');
 return {kind:b.kind as DataKind,scope:b.scope as DataInput['scope'],courseIds:[...new Set(ids)].sort(),confirmation:String(b.confirmation??''),...(b.kind!=='delete'&&b.includeSources===true?{includeSources:true}:{})};
}
type Note={id:string;title:string;body:Record<string,unknown>};
export type DataSnapshot={courses:Array<{id:string;title:string;notes:Note[];records:Record<string,unknown>}>;personal:Record<string,unknown>;visualImages?:Record<string,string>;visualDefinitions?:Record<string,NoteVisualDefinition>};
const privateKeys=new Set(['image_key','checkpoint','imageData','generationUsage','usage','invocations','budget','provider','model','request_hash','context_hash','client_key','idempotency_key','owner_key_hash','source_object_key','object_key','audioKey','parse_config','trace_id','lease_token','token','password','secret']);
export function cleanExport(value:unknown):unknown{
 if(Array.isArray(value))return value.map(cleanExport);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!privateKeys.has(k)).map(([k,v])=>[k,cleanExport(v)]));
 return value;
}
function filename(value:string){return value.replace(/[\x00-\x1f<>:"/\\|?*]/g,'_').replace(/^\.+/,'').slice(0,70).trim()||'未命名';}
export async function buildDataArchive(kind:Exclude<DataKind,'delete'>,snapshot:DataSnapshot,generatedAt:string,options:NoteExportSources={}):Promise<Uint8Array>{
 const {noteEditorContent}=await import('@/features/courses/note-content');
 const {notebookMarkdown}=await import('../courses/notebook-export');
 const {buildNotebookWord}=await import('../courses/notebook-word');
 const files:Record<string,Uint8Array>={},copy=dataExportCopy(options.locale);
 const manifest={formatVersion:1,generatedAt,kind,includeSources:options.includeSources===true,courses:snapshot.courses.map(c=>({id:c.id,title:c.title,noteCount:c.notes.length})),excluded:copy.excluded,missing:[] as string[],files:[] as string[]};
 for(const course of snapshot.courses){const folder=`${filename(course.title)}-${course.id}`;
  for(const note of course.notes){const raw=note.body.content as NoteNode|undefined;const node=raw&&typeof raw==='object'&&typeof raw.type==='string'?noteEditorContent(note.body):undefined;let body='';const images:Record<string,string>={};
   if(!node) manifest.missing.push(`${course.id}/${note.id}: ${copy.noteMissing}`);
   if(node)for(const id of [...visualIds(node),...interactiveVisualIds(node)]){
    const data=snapshot.visualImages?.[id];if(!data){manifest.missing.push(`${note.id}/${id}: ${copy.visualMissing}`);continue;}
    images[id]=data;files[`${folder}/图解/${id}.png`]=Uint8Array.from(Buffer.from(data.split(',')[1],'base64'));
    const definition=snapshot.visualDefinitions?.[id];if(definition){const {sourceIds,...rest}=definition;files[`${folder}/图解/${id}.json`]=strToU8(JSON.stringify(options.includeSources?definition:rest,null,2));void sourceIds;}
   }
   const notebooks=(course.records.course_notebooks??[]) as Array<{id:string;cards:unknown}>;
   const notebook=notebooks.find(n=>n.id===note.body.notebookId);
   if(notebook&&validNotebookCards(notebook.cards)){
    files[`${folder}/课堂批注-${notebook.id}.json`]=strToU8(JSON.stringify(cleanExport(notebook),null,2));
    const documents=(course.records.annotation_documents??[]) as Array<{scope:{kind:string;notebookId?:string;cardId?:string};document:AnnotationDocument}>;
    for(const card of notebook.cards.filter(c=>c.kind==='ink')){const document=documents.find(d=>d.scope.kind==='notebook'&&d.scope.notebookId===notebook.id&&d.scope.cardId===card.id)?.document;if(document){
     const svg=inkSvg(visibleStrokes(document));files[`${folder}/手写/${card.id}.svg`]=strToU8(svg);
     try{const {default:sharp}=await import('sharp');images[card.id]='data:image/png;base64,'+(await sharp(Buffer.from(svg)).resize(1280,800).png().toBuffer()).toString('base64');}
     catch{manifest.missing.push(`${note.id}/${card.id}: ${copy.wordMissing}`);}
    }else manifest.missing.push(`${note.id}/${card.id}: ${copy.inkMissing}`);}
   }
   if(node)body=notebookMarkdown(note.title,noteVisualExportFallback(node,images),{...options,sources:note.body.sources as CourseSource[]|undefined},notebook&&validNotebookCards(notebook.cards)?notebook.cards:[],true);
   files[`${folder}/${filename(note.title)}-${note.id}.md`]=strToU8(`${body}\n`);
   if(node)try{
    files[`${folder}/${filename(note.title)}-${note.id}.docx`]=await buildNotebookWord({locale:options.locale,title:note.title,content:node,includeSources:options.includeSources,presentation:note.body.presentation,sources:note.body.sources as CourseSource[]|undefined,cards:notebook&&validNotebookCards(notebook.cards)?notebook.cards:[],images});
   }catch{manifest.missing.push(`${course.id}/${note.id}: ${copy.wordMissing}`);}
  }
  if(kind==='records')files[`${folder}/${copy.records}.json`]=strToU8(JSON.stringify(cleanExport(course),null,2));
 }
 const personalVisuals=(snapshot.personal.learning_visuals??[]) as Array<{id:string}>;
 for(const visual of personalVisuals){const data=snapshot.visualImages?.[visual.id];if(data)files[`图解/${visual.id}.png`]=Uint8Array.from(Buffer.from(data.split(',')[1],'base64'));else manifest.missing.push(`${visual.id}: ${copy.visualMissing}`);}
 if(kind==='records')files[`${copy.personal}.json`]=strToU8(JSON.stringify(cleanExport(snapshot.personal),null,2));
 manifest.files=Object.keys(files);files['manifest.json']=strToU8(JSON.stringify(manifest,null,2));
 files[copy.readmeFile]=strToU8(copy.readme);
 return new Promise((resolve,reject)=>zip(files,{level:6},(error,result)=>error?reject(error):resolve(result)));
}
