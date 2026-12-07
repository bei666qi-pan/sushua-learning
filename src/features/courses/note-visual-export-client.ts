'use client';
import {courseRequest} from './client';
import {interactiveVisualIds,type NoteVisualExportAssets} from './note-visual-export';
import type {NoteVisualRecord} from './note-visual-contract';
import type {NoteNode} from './model';

export async function noteVisualExportAssets(workspaceId:string,content:NoteNode):Promise<NoteVisualExportAssets>{
 const result:NoteVisualExportAssets={images:{},definitions:{},missing:[]};
 for(const id of interactiveVisualIds(content)){
  let url:string|undefined;
  try{
  const visual=await courseRequest<NoteVisualRecord>(workspaceId,'note-visuals/'+id);
  if(!visual.staticSvg||!visual.definition){result.missing.push(id);continue;}
  url=URL.createObjectURL(new Blob([visual.staticSvg],{type:'image/svg+xml'}));
   const image=new Image();image.src=url;await image.decode();
   const scale=Math.min(1800/image.naturalWidth,8192/image.naturalHeight);
   const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
   const context=canvas.getContext('2d');if(!context)throw Error('图解未能生成，请重试导出。');
   context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
   result.images[id]=canvas.toDataURL('image/png');result.definitions[id]=visual.definition;
  }catch{result.missing.push(id);}finally{if(url)URL.revokeObjectURL(url);}
 }
 return result;
}
