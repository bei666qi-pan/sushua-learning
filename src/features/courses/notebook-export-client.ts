import {annotationPersistence} from '../annotations/persistence';
import {applyOperation,scopeKey,type AnnotationDocument} from '../annotations/model';
import type {Notebook} from './notebook-model';
import {inkSvg} from './notebook-ink-model';
import {visibleStrokes} from '../annotations/model';
export async function readNotebookInk(workspaceId:string,learnerId:string,notebook:Notebook) {
 const result:Record<string,AnnotationDocument>={};
 for(const card of notebook.cards.filter(c=>c.kind==='ink')){
  const scope={kind:'notebook' as const,workspaceId,notebookId:notebook.id,cardId:card.id};
  const cached=await annotationPersistence.load(`${learnerId}:${scopeKey(scope)}`);
  let document=cached.document;
  try{
   const response=await fetch('/api/v1/annotations?scope='+encodeURIComponent(JSON.stringify(scope)),{headers:{'x-expected-learner-id':learnerId},credentials:'same-origin',signal:AbortSignal.timeout(10000)});
   const data=await response.json();
   if(response.status===409||data.meta?.learnerId&&data.meta.learnerId!==learnerId)throw Error('learner_changed');
   if(response.ok&&data.data?.document)document=data.data.document;
   else if(!document.initialized)throw Error('ink_unavailable');
  }catch(cause){if((cause as Error).message==='learner_changed'||!document.initialized&&!cached.pending.length)throw Error('手写原稿未能读取，请稍后重试。');}
  result[card.id]=cached.pending.reduce(applyOperation,document);
 }
 return result;
}

/** PNG works in Word, WPS and browser printing, including viewers without SVG support. */
export async function notebookInkImages(ink:Record<string,AnnotationDocument>){
 const images:Record<string,string>={};
 for(const [id,document] of Object.entries(ink)){
  const url=URL.createObjectURL(new Blob([inkSvg(visibleStrokes(document))],{type:'image/svg+xml'}));
  try{
   const image=new Image();image.src=url;await image.decode();
   const canvas=window.document.createElement('canvas');canvas.width=1280;canvas.height=800;
   const context=canvas.getContext('2d');if(!context)throw Error('手写图片未能生成，请稍后重试。');
   context.drawImage(image,0,0,canvas.width,canvas.height);images[id]=canvas.toDataURL('image/png');
  }finally{URL.revokeObjectURL(url);}
 }
 return images;
}

export async function waitForNotebookPrint(target:Window){
 await Promise.all([target.document.fonts.ready,...Array.from(target.document.images,image=>image.decode())]);
}
