export type VisualFacts={items:Array<{label:string;value:string}>;notes:string[]};
type Option=Record<string,unknown>;
const object=(value:unknown):Option=>value&&typeof value==='object'&&!Array.isArray(value)?value as Option:{};

export function validateVisualFacts(value:unknown):VisualFacts{
 const v=value as VisualFacts;
 if(!v||!Array.isArray(v.items)||v.items.length<2||v.items.length>8||v.items.some(item=>!item||typeof item.label!=='string'||!item.label.trim()||item.label.length>60||typeof item.value!=='string'||!item.value.trim()||item.value.length>80)||!Array.isArray(v.notes)||v.notes.length>4||v.notes.some(note=>typeof note!=='string'||!note.trim()||note.length>200))throw Error('note_visual_invalid');
 return {items:v.items.map(item=>({...item})),notes:[...v.notes]};
}

/** Old charts with literal labels and unlike units are records, not comparable magnitudes. */
export function mixedUnitFacts(option:Option|undefined):VisualFacts|undefined{
 if(!option)return;
 const series=Array.isArray(option.series)?option.series:[option.series];
 const axes=[option.xAxis,option.yAxis].flatMap(axis=>Array.isArray(axis)?axis:[axis]).map(object).filter(axis=>axis.type==='category');
 if(axes.length!==1)return;
 const axis=axes[0];
 if(series.length!==1||object(series[0]).type!=='bar'||axis.type!=='category'||!Array.isArray(axis.data))return;
 const data=object(series[0]).data;
 if(!Array.isArray(data)||data.length<2||data.length>8||data.length!==axis.data.length)return;
 const items:Array<{label:string;value:string}>=[],units=new Set<string>();
 for(let i=0;i<data.length;i++){
  const point=object(data[i]),label=object(point.label),value=point.value;
  const match=typeof label.formatter==='string'?label.formatter.trim().match(/^(-?\d+(?:\.\d+)?)\s*([^\d\s{}]+)$/):undefined;
  if(!match||typeof value!=='number'||Number(match[1])!==value||typeof axis.data[i]!=='string')return;
  units.add(match[2]);items.push({label:axis.data[i],value:label.formatter as string});
 }
 return units.size>1?{items,notes:[]}:undefined;
}

/** Static export uses the same facts, laid out by trusted code rather than model coordinates. */
export function visualFactsOption(facts:VisualFacts,width=900,height=480):Option{
 const columns=facts.items.length>4?2:1,rows=Math.ceil(facts.items.length/columns),gap=24,padding=32;
 const cellWidth=(width-padding*2-gap*(columns-1))/columns,rowHeight=Math.min(64,(height-100)/rows);
 const graphic:Option[]=[];
 facts.items.forEach((item,i)=>{
  const x=padding+(i%columns)*(cellWidth+gap),y=padding+Math.floor(i/columns)*rowHeight;
  graphic.push({type:'text',left:x,top:y,style:{text:item.label,fill:'#64748b',fontSize:16,width:cellWidth*.56,overflow:'break'}});
  graphic.push({type:'text',left:x+cellWidth*.6,top:y,style:{text:item.value,fill:'#1e293b',fontSize:20,width:cellWidth*.4,overflow:'break'}});
 });
 graphic.push({type:'text',left:padding,top:padding+rows*rowHeight+12,style:{text:facts.notes.join('\n'),fill:'#475569',fontSize:14,lineHeight:23,width:width-padding*2,overflow:'break'}});
 return {backgroundColor:'#ffffff',animation:false,graphic};
}
