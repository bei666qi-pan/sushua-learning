/** Text offsets follow the Web Annotation TextPositionSelector model. */
export type InkAnchor={kind:'text';offset:number;dx:number;dy:number}|{kind:'image';index:number;x:number;y:number}|{kind:'paper';x:number;y:number};
type Box={x:number;y:number;width:number;height:number};
export type InkGeometry={width:number;height:number;text:Map<number,Box>;images:Box[]};
const round=(n:number)=>Math.round(n*1000)/1000;
export function readInkGeometry(root:HTMLElement):InkGeometry{
 const bounds=root.getBoundingClientRect(),text=new Map<number,Box>(),walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node:Node|null,offset=0;
 while((node=walker.nextNode())){
  if(node.parentElement?.closest('[aria-hidden=true],.sr-only,.study-choice-result,.katex'))continue;
  const length=node.textContent?.length??0;
  for(let i=0;i<length&&offset+i<12000;i++){
   if(!node.textContent?.[i].trim())continue;
   const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+1);
   const rect=range.getClientRects?.()[0];if(rect&&rect.width>1&&rect.height>1)text.set(offset+i,{x:rect.x-bounds.x,y:rect.y-bounds.y,width:rect.width,height:rect.height});
  }
  offset+=length;
 }
 const images=Array.from(root.querySelectorAll('img,.katex,math,svg[role=img]')).map(element=>{const rect=element.getBoundingClientRect();return {x:rect.x-bounds.x,y:rect.y-bounds.y,width:rect.width,height:rect.height};});
 return {width:Math.max(1,bounds.width),height:Math.max(1,bounds.height),text,images};
}
export function anchorInkPoint(x:number,y:number,geometry:InkGeometry):InkAnchor{
 const image=geometry.images.findIndex(box=>box.width>1&&box.height>1&&x>=box.x&&x<=box.x+box.width&&y>=box.y&&y<=box.y+box.height);
 if(image>=0){const box=geometry.images[image];return {kind:'image',index:image,x:round((x-box.x)/box.width),y:round((y-box.y)/box.height)};}
 let nearest:{offset:number;box:Box}|undefined,best=Infinity;
 for(const [offset,box] of geometry.text){const distance=Math.hypot(Math.max(box.x-x,0,x-box.x-box.width),Math.max(box.y-y,0,y-box.y-box.height));if(distance<best){best=distance;nearest={offset,box};}}
 if(nearest){const {offset,box}=nearest;return {kind:'text',offset,dx:round((x-box.x)/box.height),dy:round((y-box.y)/box.height)};}
 return {kind:'paper',x:round(x/geometry.width),y:round(y/geometry.height)};
}
export function resolveInkPoint(anchor:InkAnchor,geometry:InkGeometry):[number,number]|undefined{
 if(anchor.kind==='text'){const box=geometry.text.get(anchor.offset);return box?[box.x+anchor.dx*box.height,box.y+anchor.dy*box.height]:undefined;}
 if(anchor.kind==='image'){const box=geometry.images[anchor.index];return box?[box.x+anchor.x*box.width,box.y+anchor.y*box.height]:undefined;}
 return [anchor.x*geometry.width,anchor.y*geometry.height];
}
export function projectInkPoints(points:number[],anchors:InkAnchor[]|undefined,target:InkGeometry,legacy?:InkGeometry):number[]{
 const result:number[]=[];
 for(let i=0;i<points.length;i+=2){const anchor=anchors?.[i/2]??(legacy?anchorInkPoint(points[i],points[i+1],legacy):undefined),point=anchor&&resolveInkPoint(anchor,target);result.push(...(point??[points[i]*target.width/640,points[i+1]]));}
 return result;
}
export function validInkAnchors(value:unknown,count:number):value is InkAnchor[]{
 return Array.isArray(value)&&value.length===count&&value.every(a=>a&&typeof a==='object'&&
  (a.kind==='text'?Number.isSafeInteger(a.offset)&&a.offset>=0&&a.offset<1000000&&Number.isFinite(a.dx)&&Math.abs(a.dx)<=100000&&Number.isFinite(a.dy)&&Math.abs(a.dy)<=100000:
   (a.kind==='paper'||a.kind==='image')&&Number.isFinite(a.x)&&a.x>=0&&a.x<=1&&Number.isFinite(a.y)&&a.y>=0&&a.y<=1&&(a.kind==='paper'||Number.isSafeInteger(a.index)&&a.index>=0&&a.index<10000)));
}
