import type {CourseSource,NoteNode} from './model';
import {validateVisualFacts,type VisualFacts} from './note-visual-facts';

export type NoteVisualRequest={title:string;description:string;sourceIds:string[]};
export type VisualParameter={key:string;label:string;min:number;max:number;step:number;value:number;choices?:Array<{value:number;label:string}>};
export type VisualViewport={width:number;height:number};
export type NoteVisualDefinition={version:1;title:string;description:string;sourceIds:string[];parameters:VisualParameter[];data:unknown;code:string;playbackKey?:string;facts?:VisualFacts};
export type NoteVisualRecord={id:string;noteId:string;noteVersion:number;request:NoteVisualRequest;state:string;definition?:NoteVisualDefinition;staticSvg?:string};

export const NOTE_VISUAL_INSTRUCTION='仅在流程、关系或变量变化确实有助于理解时，在对应段落后插入一个 note-visual 代码块。块内只写 JSON：{"title":"简短图名","description":"依据当前资料应展示的关系、公式及允许调整的条件","citations":[1]}。citations 必须是本段实际提供的原文编号；不要编造数据、公式或额外事实，不为装饰配图，同一知识点不重复配图。图解的计算代码由后续独立任务生成，正文不要输出 HTML 或 JavaScript。';

export function visualRequestNode(text:string,sources:CourseSource[],offset=0):NoteNode|undefined{
 try{
  const value=JSON.parse(text) as {title?:unknown;description?:unknown;citations?:unknown;visualId?:unknown;workspaceId?:unknown};
  if(typeof value.title!=='string'||!value.title.trim()||value.title.length>100||typeof value.description!=='string'||!value.description.trim()||value.description.length>2000||!Array.isArray(value.citations)||!value.citations.length||value.citations.length>12)return;
  const ids=value.citations.map(n=>typeof n==='number'&&Number.isInteger(n)&&n>0?sources[n-1+offset]?.id:undefined);
  if(ids.some(id=>!id))return;
  const validId=(id:unknown)=>typeof id==='string'&&/^[a-f\d-]{36}$/i.test(id)?id:'';
  return {type:'noteVisual',attrs:{title:value.title,description:value.description,sourceIds:[...new Set(ids)],citations:value.citations.map(n=>Number(n)+offset),visualId:validId(value.visualId),workspaceId:validId(value.workspaceId)}};
 }catch{return;}
}

export function noteVisualNodes(content:NoteNode):NoteNode[]{return [...(content.type==='noteVisual'?[content]:[]),...(content.content??[]).flatMap(noteVisualNodes)];}

/** ECharts receives data only, never callback strings, image URLs, or arbitrary HTML. */
export function validateVisualOption(value:unknown):Record<string,unknown>{
 const json=JSON.stringify(value);
 if(!json||json.length>300000)throw Error('note_visual_invalid');
 let count=0;
 const forbidden=new Set(['__proto__','prototype','constructor','renderItem','image','href','link','url','transform','onclick','ondrag']);
 const visit=(item:unknown,depth=0)=>{
  if(++count>12000||depth>24)throw Error('note_visual_invalid');
  if(typeof item==='number'&&!Number.isFinite(item))throw Error('note_visual_invalid');
  if(typeof item==='string'&&(item.length>16000||/(?:https?:\/\/|\bdata:|image:\/\/|javascript:|\burl\s*\(|\\[0-9a-f]{1,6})/i.test(item)))throw Error('note_visual_invalid');
  if(Array.isArray(item))item.forEach(child=>visit(child,depth+1));
  else if(item&&typeof item==='object')for(const [key,child] of Object.entries(item)){if(forbidden.has(key)||/^on[a-z]/i.test(key)||key==='formatter'&&(typeof child!=='string'||child.length>500||/[<>]/.test(child)))throw Error('note_visual_invalid');visit(child,depth+1);}
  else if(item!==null&&!['string','number','boolean'].includes(typeof item))throw Error('note_visual_invalid');
 };
 visit(value);
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('note_visual_invalid');
 const option=value as Record<string,unknown>;
 const allowed=new Set(['title','grid','xAxis','yAxis','series','graphic','legend','tooltip','animation','color','backgroundColor','dataZoom','polar','angleAxis','radiusAxis','radar','visualMap']);
 if(Object.keys(option).some(key=>!allowed.has(key)))throw Error('note_visual_invalid');
 const series=option.series===undefined?[]:Array.isArray(option.series)?option.series:[option.series];
 if(!series.length&&(!option.graphic||Array.isArray(option.graphic)&&!option.graphic.length))throw Error('note_visual_invalid');
 if(series.length>20||series.some(s=>!s||typeof s!=='object'||!['line','bar','scatter','pie','graph','tree','sankey','heatmap','radar'].includes(String((s as Record<string,unknown>).type))))throw Error('note_visual_invalid');
 for(const entry of series){const s=entry as Record<string,unknown>;if(Array.isArray(s.data)&&s.data.length>(['graph','tree','sankey'].includes(String(s.type))?120:2000))throw Error('note_visual_invalid');}
 if(Array.isArray(option.graphic)&&option.graphic.length>120)throw Error('note_visual_invalid');
 return option;
}

export function validateVisualDefinition(value:unknown,request:NoteVisualRequest):NoteVisualDefinition{
 const v=value as NoteVisualDefinition;
 if(!v||v.version!==1||typeof v.code!=='string'||!v.facts&&!v.code.trim()||v.code.length>32000||!Array.isArray(v.parameters)||v.parameters.length>8||JSON.stringify(v.data??null).length>32000)throw Error('note_visual_invalid');
 const facts=v.facts?validateVisualFacts(v.facts):undefined;
 if(facts&&(v.parameters.length||v.playbackKey))throw Error('note_visual_invalid');
 const keys=new Set<string>();
 for(const p of v.parameters){if(!p||!/^\w{1,32}$/.test(p.key)||keys.has(p.key)||typeof p.label!=='string'||p.label.length>60||![p.min,p.max,p.step,p.value].every(Number.isFinite)||p.min>=p.max||p.step<=0||p.value<p.min||p.value>p.max)throw Error('note_visual_invalid');keys.add(p.key);
  if(p.choices&&(!Array.isArray(p.choices)||p.choices.length<2||p.choices.length>5||p.choices.some(c=>!c||!Number.isFinite(c.value)||c.value<p.min||c.value>p.max||typeof c.label!=='string'||!c.label.trim()||c.label.length>40)||new Set(p.choices.map(c=>c.value)).size!==p.choices.length||!p.choices.some(c=>c.value===p.value)))throw Error('note_visual_invalid');
 }
 if(v.playbackKey&&!keys.has(v.playbackKey))throw Error('note_visual_invalid');
 return {version:1,...request,parameters:v.parameters.map(p=>({...p})),data:v.data??null,code:v.code,...(v.playbackKey?{playbackKey:v.playbackKey}:{}),...(facts?{facts}:{})};
}

export function visualParameters(definition:NoteVisualDefinition,values:Record<string,number>={}){
 return Object.fromEntries(definition.parameters.map(p=>[p.key,Math.min(p.max,Math.max(p.min,Number.isFinite(values[p.key])?values[p.key]:p.value))]));
}
