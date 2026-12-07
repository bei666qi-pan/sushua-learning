import {validInkAnchors,type InkAnchor} from './ink-geometry';
export type AnnotationScope =
 | {kind:'workspace';workspaceId:string;versionId:string}
 | {kind:'notebook';workspaceId:string;notebookId:string;cardId:string}
 | {kind:'bank';bankSlug:string;questionId:number;contentHash:string};
export type Stroke={id:string;tool:'pen'|'highlighter';color:string;width:number;points:number[];pressures?:number[];anchors?:InkAnchor[]};
export type AnnotationOperation={id:string;kind:'add';stroke:Stroke}|{id:string;kind:'visibility';ids:string[];visible:boolean}|{id:string;kind:'initialize'};
export type AnnotationDocument={layoutVersion:1;width:640;initialized:boolean;revision:number;strokes:Record<string,{stroke:Stroke;visible:boolean}>};
export const emptyDocument=():AnnotationDocument=>({layoutVersion:1,width:640,initialized:false,revision:0,strokes:{}});
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function validScope(v:unknown):v is AnnotationScope{
 if(!object(v))return false;
 if(v.kind==='notebook')return uuid(v.workspaceId)&&uuid(v.notebookId)&&uuid(v.cardId);
 return v.kind==='workspace'?uuid(v.workspaceId)&&uuid(v.versionId):v.kind==='bank'&&typeof v.bankSlug==='string'&&v.bankSlug.length>0&&v.bankSlug.length<=200&&Number.isSafeInteger(v.questionId)&&Number(v.questionId)>0&&typeof v.contentHash==='string'&&/^[a-f0-9]{64}$/.test(v.contentHash);
}
export function scopeKey(s:AnnotationScope){if(s.kind==='notebook')return `notebook:${s.workspaceId}:${s.notebookId}:${s.cardId}`;return s.kind==='workspace'?`workspace:${s.workspaceId}:${s.versionId}`:`bank:${s.bankSlug}:${s.questionId}:${s.contentHash}`;}
export function validOperation(v:unknown):v is AnnotationOperation{
 if(!object(v)||!uuid(v.id))return false;
 if(v.kind==='initialize')return true;
 if(v.kind==='visibility')return typeof v.visible==='boolean'&&Array.isArray(v.ids)&&v.ids.length>0&&v.ids.length<=2000&&v.ids.every(uuid)&&new Set(v.ids).size===v.ids.length;
 const s=v.stroke;
 return v.kind==='add'&&object(s)&&(s.anchors===undefined||Array.isArray(s.points)&&validInkAnchors(s.anchors,s.points.length/2))&&(s.pressures===undefined||Array.isArray(s.pressures)&&Array.isArray(s.points)&&s.pressures.length===s.points.length/2&&s.pressures.every(p=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=1))&&uuid(s.id)&&['pen','highlighter'].includes(String(s.tool))&&typeof s.color==='string'&&/^#[a-f0-9]{6}$/i.test(s.color)&&typeof s.width==='number'&&Number.isFinite(s.width)&&s.width>=1&&s.width<=40&&Array.isArray(s.points)&&s.points.length>=2&&s.points.length<=20000&&s.points.length%2===0&&s.points.every((p,i)=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=(i%2?100000:640));
}
export function applyOperation(doc:AnnotationDocument,op:AnnotationOperation):AnnotationDocument{
 const strokes={...doc.strokes};
 if(op.kind==='add'){
  const old=strokes[op.stroke.id];
  if(old&&(old.stroke.tool!==op.stroke.tool||old.stroke.color!==op.stroke.color||old.stroke.width!==op.stroke.width||JSON.stringify(old.stroke.pressures)!==JSON.stringify(op.stroke.pressures)||JSON.stringify(old.stroke.anchors)!==JSON.stringify(op.stroke.anchors)||old.stroke.points.length!==op.stroke.points.length||old.stroke.points.some((p,i)=>p!==op.stroke.points[i])))throw Error('annotation_stroke_conflict');
  if(!old){if(Object.keys(strokes).length>=2000)throw Error('annotation_full');strokes[op.stroke.id]={stroke:op.stroke,visible:true};}
 }else if(op.kind==='visibility')for(const id of op.ids){if(strokes[id])strokes[id]={...strokes[id],visible:op.visible};}
 return {...doc,initialized:true,strokes};
}
export const visibleStrokes=(doc:AnnotationDocument)=>Object.values(doc.strokes).filter(s=>s.visible).map(s=>s.stroke);
export function paperPoint(x:number,y:number,t:{left:number;top:number;scale:number}):[number,number]{return [(x-t.left)/t.scale,(y-t.top)/t.scale];}
export function hitStroke(s:Stroke,x:number,y:number,radius:number){
 const r=(radius+s.width/2)**2,p=s.points;
 for(let i=0;i<p.length;i+=2){const ax=p[i],ay=p[i+1],bx=p[i+2]??ax,by=p[i+3]??ay,dx=bx-ax,dy=by-ay,t=dx||dy?Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy))):0;if((x-ax-t*dx)**2+(y-ay-t*dy)**2<=r)return true;}
 return false;
}
export function createHistory(){
 type Entry={ids:string[];visible:boolean};let past:Entry[]=[],future:Entry[]=[];
 return {record(ids:string[],visible:boolean){if(ids.length){past.push({ids,visible});past=past.slice(-100);future=[];}},undo(){const op=past.pop();if(!op)return null;future.push(op);return {ids:op.ids,visible:!op.visible};},redo(){const op=future.pop();if(!op)return null;past.push(op);return op;},get canUndo(){return !!past.length;},get canRedo(){return !!future.length;}};
}
export function questionFingerprintInput(q:{type:string;stem:string;options:{value:string;label:string}[]}){return JSON.stringify([q.type,q.stem,q.options.map(o=>[o.value,o.label])]);}
