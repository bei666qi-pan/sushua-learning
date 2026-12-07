import type {NoteVisualDefinition,NoteVisualRecord,VisualParameter} from './note-visual-contract';
import type {LabelLayoutOptionCallbackParams} from 'echarts';
import {mixedUnitFacts} from './note-visual-facts';
import {layoutNoteGraph} from './note-visual-graph';

type Option=Record<string,unknown>;
const object=(value:unknown):Option=>value&&typeof value==='object'&&!Array.isArray(value)?value as Option:{};
const list=(value:unknown):Option[]=>(Array.isArray(value)?value:value?[value]:[]).map(object);
const text=(value:unknown)=>typeof value==='string'?value.replace(/\{[^{}|]+\|([^{}]*)\}/g,'$1').trim():'';
function footerText(node:unknown):string[]|undefined{
 const item=object(node);
 if(item.type==='rect')return [];
 if(item.type==='text')return text(object(item.style).text).split('\n').filter(Boolean);
 if(item.type!=='group'||!Array.isArray(item.children))return;
 const children=item.children.map(footerText);if(children.some(child=>child===undefined))return;
 return children.flatMap(child=>child??[]);
}

/** Keep prose in normal document flow; leave plotted data and diagram nodes intact. */
export function presentNoteVisual(value:Option,title:string,width:number,height=360){
 const option=structuredClone(value),subtitles:string[]=[],notes:string[]=[],references:Array<{text:string;color:string}>=[],sections:Array<{heading:string;lines:string[];supplemental:boolean}>=[];
 const series=list(option.series),cartesian=series.length>0&&series.every(s=>['line','bar','scatter','heatmap'].includes(String(s.type))),singleChart=cartesian&&list(option.grid).length<=1,facts=mixedUnitFacts(option);
 const titles=list(option.title),remainingTitles=titles.filter(item=>{
  if(text(item.text)&&text(item.text)!==title){if(!singleChart)return true;subtitles.push(text(item.text));}
  if(text(item.subtext))subtitles.push(text(item.subtext));return false;
 });
 if(titles.length)option.title=remainingTitles;
 const graphic=object(option.graphic),graphics=Array.isArray(option.graphic)?option.graphic:Array.isArray(graphic.elements)?graphic.elements:option.graphic?[option.graphic]:[];
 const flowGraph=series.length===1&&series[0].type==='graph';
 const footnotes=cartesian||flowGraph?graphics.filter(item=>object(item).bottom!==undefined&&footerText(item)!==undefined):[];
 footnotes.sort((a,b)=>Number(object(b).bottom)-Number(object(a).bottom)).forEach(item=>{
  const lines=footerText(item)??[];
  if(object(item).type==='text')notes.push(...lines);
  else if(lines.length){const [heading,...body]=lines;sections.push({heading,lines:body,supplemental:!!facts&&facts.items.every(fact=>body.some(line=>line.includes(fact.label)&&line.includes(fact.value)))});}
 });
 if(footnotes.length){const remaining=graphics.filter(item=>!footnotes.includes(item));option.graphic=Array.isArray(graphic.elements)?{...graphic,elements:remaining}:remaining;}
 const compact=width<560;
 if(cartesian&&list(option.grid).length<=1){
  const grid=object(Array.isArray(option.grid)?option.grid[0]:option.grid);
  const right=typeof grid.right==='number'?Math.min(Math.max(grid.right,16),width/4):grid.right??16;
  option.grid={...grid,containLabel:true,left:8,right,...(!remainingTitles.length?{top:32}:{}),...(footnotes.length?{bottom:option.dataZoom?72:40}:{})};
 }
 for(const axisKey of ['xAxis','yAxis'])if(option[axisKey]){
  const axes=list(option[axisKey]).map(axis=>({...axis,...(compact&&axis.type==='value'?{splitNumber:4}:{}),axisLabel:{...object(axis.axisLabel),hideOverlap:true,...(axis.type==='category'?{width:compact?72:120,overflow:'break'}:{})}}));
  option[axisKey]=Array.isArray(option[axisKey])?axes:axes[0];
 }
 const canvas=layoutNoteGraph(option,width);
 for(const s of series){
  const label=object(s.label);
  if(s.type==='line'&&label.show&&text(label.formatter)&&!/[{}]/.test(text(label.formatter))){
   s.endLabel={...label,...object(s.endLabel),show:true,align:'right',verticalAlign:'bottom'};
   s.label={...label,show:false};
  }
  const layout=object(s.labelLayout);
  // Trusted ECharts layout callback; generated code still returns JSON only.
  if(cartesian)s.labelLayout=({labelRect:r}:LabelLayoutOptionCallbackParams)=>({...layout,hideOverlap:true,
   dx:Math.max(4-r.x,Math.min(0,width-4-r.x-r.width)),
   dy:Math.max(4-r.y,Math.min(0,height-4-r.y-r.height)),
  });
  if(!compact)continue;
  const mark=object(s.markLine);
  const entries=Array.isArray(mark.data)?mark.data:[];
  for(const entry of entries){
   const item=object(entry),label={...object(mark.label),...object(item.label)};
   if(label.show===false)continue;
   const format=text(label.formatter);
   // Only move literal labels: ECharts remains responsible for templates and coordinates.
   if(!format||/[{}]/.test(format))continue;
   references.push({text:format,color:text(object(item.lineStyle).color)||text(object(mark.lineStyle).color)||'var(--primary)'});
   item.label={...label,show:false};
  }
 }
 if(option.series)option.series=Array.isArray(option.series)?series:series[0];
 option.animation=false;
 option.tooltip={...object(option.tooltip),renderMode:'richText',confine:true};
 return {option,canvas,subtitles:[...new Set(subtitles)],notes:[...new Set(notes)],references:[...new Map(references.map(reference=>[reference.text+'\0'+reference.color,reference])).values()],sections,facts};
}

export function visualChoices(parameter:VisualParameter){
 if(parameter.choices)return parameter.choices;
 const steps=(parameter.max-parameter.min)/parameter.step;
 if(!Number.isInteger(steps)||steps<1||steps>4)return;
 const names=new Map([...parameter.label.matchAll(/(-?\d+(?:\.\d+)?)\s*[=＝]\s*([^，,；;（）()]+)/g)].map(match=>[Number(match[1]),match[2].trim()]));
 return Array.from({length:steps+1},(_,i)=>{const value=Number((parameter.min+i*parameter.step).toFixed(8));return {value,label:names.get(value)??String(value)};}).sort((a,b)=>Number(b.value===parameter.value)-Number(a.value===parameter.value));
}
export function visualParameterLabel(parameter:VisualParameter){return visualChoices(parameter)?parameter.label.replace(/[（(][^）)]*[）)]/g,'').trim():parameter.label;}
export function visualPlaybackParameter(definition:NoteVisualDefinition){return definition.parameters.find(p=>p.key===definition.playbackKey&&!visualChoices(p));}

export function noteVisualRecovery(record:NoteVisualRecord|undefined){
 if(!record||!['failed','cancelled'].includes(record.state))return;
 return {message:record.definition?'这次未能更新，仍显示上次图解。':'这次图解未完成，正文仍可阅读。'};
}
