import {graphlib,layout,type Point} from '@dagrejs/dagre';
import {graphic} from 'echarts/core';

type Option=Record<string,unknown>;
const object=(value:unknown):Option=>value&&typeof value==='object'&&!Array.isArray(value)?value as Option:{};
const list=(value:unknown):Option[]=>Array.isArray(value)?value.map(object):[];
function labelText(label:Option,item:Option,series:Option){
 const format=typeof label.formatter==='string'?label.formatter:'{b}';
 return format.replace(/\{[^{}|]+\|([^{}]*)\}/g,'$1').replace(/\{([abc])\}/g,(_,key:string)=>String((key==='b'?item.name:key==='c'?item.value:series.name)??''));
}

/** Reflow standalone boxed flowcharts; leave spatial graphs and mixed diagrams intact. */
export function layoutNoteGraph(option:Option,width:number){
 const series=Array.isArray(option.series)?option.series:[option.series];
 if(series.length!==1)return;
 const s=object(series[0]),nodes=list(s.data??s.nodes),edges=list(s.links??s.edges);
 if(s.type!=='graph'||s.layout&&s.layout!=='none'||s.coordinateSystem&&s.coordinateSystem!=='view'||option.legend||!nodes.length||!edges.length)return;
 const graphics=Array.isArray(option.graphic)?option.graphic:object(option.graphic).elements??option.graphic;
 if(graphics&&(!Array.isArray(graphics)||graphics.length))return;
 const categories=list(s.categories);
 const labels=nodes.map(node=>({...object(s.label),...object(categories[Number(node.category)]?.label),...object(node.label)}));
 if(nodes.some((node,i)=>!['rect','roundRect'].includes(String(node.symbol??categories[Number(node.category)]?.symbol??s.symbol))||Number(node.symbolRotate??s.symbolRotate??0)!==0||labels[i].show===false||/\{[^}]*\}/.test(labelText(labels[i],node,s))))return;
 const ids=nodes.map((node,i)=>String(node.id??node.name??i));
 if(new Set(ids).size!==ids.length)return;
 const endpoint=(value:unknown)=>typeof value==='number'?ids[value]:ids.find(id=>id===String(value));
 const endpoints=edges.map(edge=>[endpoint(edge.source),endpoint(edge.target)]);
 if(endpoints.some(pair=>pair.some(id=>id===undefined)))return;
 if(edges.some(edge=>{
  const symbols=edge.symbol??s.edgeSymbol;
  return (Array.isArray(symbols)?symbols:[symbols]).some(symbol=>symbol!=null&&!['none','arrow','circle'].includes(String(symbol)));
 }))return;

 const graph=new graphlib.Graph({multigraph:true});
 graph.setGraph({rankdir:'TB',nodesep:24,ranksep:44,marginx:10,marginy:12});
 const nodeWidth=Math.max(112,Math.min(168,Math.floor((width-44)/2)));
 const sizes=nodes.map((node,i)=>{
  const text=labelText(labels[i],node,s),fontSize=14,lineHeight=21;
  const textStyle={text,fontSize,fontFamily:'sans-serif',lineHeight,width:nodeWidth-24,overflow:'break' as const};
  const height=Math.max(44,new graphic.Text({style:textStyle}).getBoundingRect().height+20);
  graph.setNode(ids[i],{width:nodeWidth,height});
  return {text,height,fontSize,lineHeight};
 });
 const edgeLabels=edges.map(edge=>{
  const label={...object(s.edgeLabel),...object(edge.label)};
  return label.show?labelText(label,edge,s):'';
 });
 if(edgeLabels.some(label=>/\{[^}]*\}/.test(label)))return;
 endpoints.forEach(([source,target],i)=>{
  const label=edgeLabels[i],bounds=new graphic.Text({style:{text:label,fontSize:12,lineHeight:18}}).getBoundingRect();
  graph.setEdge(source!,target!,{width:label?bounds.width+12:0,height:label?bounds.height+8:0,labelpos:'c'},String(i));
 });
 layout(graph);
 const canvas={width:Math.ceil(Math.max(width,graph.graph().width??width)),height:Math.ceil(graph.graph().height??260)};
 const offset=(canvas.width-(graph.graph().width??canvas.width))/2;
 const placed=nodes.map((node,i)=>{
  const point=graph.node(ids[i]),size=sizes[i];
  return {...node,x:point.x+offset,y:point.y,symbolSize:[nodeWidth,size.height],symbolOffset:[0,0],draggable:false,
   label:{...labels[i],show:true,position:'inside',formatter:size.text,rich:{},fontSize:size.fontSize,fontFamily:'sans-serif',lineHeight:size.lineHeight,width:nodeWidth-24,height:undefined,overflow:'break',align:'center',verticalAlign:'middle',offset:[0,0],rotate:0,padding:0},
  };
 });
 const xs=placed.map(node=>node.x),ys=placed.map(node=>node.y),minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
 // Matching the view extent to the data extent keeps ECharts' node scale at exactly 1.
 Object.assign(s,{data:placed,links:[],edges:[],left:minX===maxX?minX-1:minX,top:minY===maxY?minY-1:minY,width:maxX===minX?2:maxX-minX,height:maxY===minY?2:maxY-minY,right:null,bottom:null,center:null,zoom:1,roam:false,draggable:false,preserveAspect:'contain',labelLayout:{hideOverlap:false}});
 const routes:Option[]=[];
 endpoints.forEach(([source,target],i)=>{
  const edge=edges[i],route=graph.edge({v:source!,w:target!,name:String(i)}),points=route.points.map((point:Point)=>[point.x+offset,point.y]);
  const style={...object(s.lineStyle),...object(edge.lineStyle)},color=typeof style.color==='string'&&!['source','target'].includes(style.color)?style.color:'#64748b';
  routes.push({type:'polyline',silent:true,z:1,shape:{points},style:{stroke:color,lineWidth:Number(style.width)||1.5,opacity:style.opacity??.8,fill:null,...(style.type==='dashed'?{lineDash:[5,4]}:{})}});
  const symbols=edge.symbol??s.edgeSymbol;
  const ends=Array.isArray(symbols)?symbols:[symbols,symbols];
  ends.forEach((symbol,index)=>{
   if(!symbol||symbol==='none')return;
   const at=index===0?points[0]:points.at(-1)!,before=index===0?points[1]:points.at(-2)!;
   if(symbol==='circle'){routes.push({type:'circle',silent:true,z:2,shape:{cx:at[0],cy:at[1],r:3},style:{fill:color}});return;}
   if(symbol!=='arrow')return;
   const angle=Math.atan2(at[1]-before[1],at[0]-before[0]),length=8,half=4;
   routes.push({type:'polygon',silent:true,z:2,shape:{points:[at,[at[0]-length*Math.cos(angle)+half*Math.sin(angle),at[1]-length*Math.sin(angle)-half*Math.cos(angle)],[at[0]-length*Math.cos(angle)-half*Math.sin(angle),at[1]-length*Math.sin(angle)+half*Math.cos(angle)]]},style:{fill:color}});
  });
  if(edgeLabels[i])routes.push({type:'text',silent:true,z:3,x:route.x!+offset,y:route.y!,style:{text:edgeLabels[i],fontSize:12,fontFamily:'sans-serif',lineHeight:18,align:'center',verticalAlign:'middle',fill:color,backgroundColor:'#fff',padding:[3,5]}});
 });
 option.graphic=routes;
 return canvas;
}
