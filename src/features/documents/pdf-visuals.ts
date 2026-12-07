import {createHash} from 'node:crypto';
import sharp from 'sharp';
import type {PdfPageAnalysis} from './pdf-page-analysis';
import type {ParsePipelineWriter} from './parse-pipeline';
import {rasterizeOcrPage} from './rasterize-ocr-page';
export type PdfVisualPage={pageNumber:number;lines:Array<{text:string;bbox:number[]}>;figures:Array<{key:string;bbox:number[]}>;renderError?:string};

/** Render original pixels, never synthesize a diagram or run an OCR model. */
export async function savePdfVisuals(content:Buffer,pages:PdfPageAnalysis[],prefix:string,writer:ParsePipelineWriter,signal:AbortSignal,render=rasterizeOcrPage):Promise<PdfVisualPage[]>{
 const results:PdfVisualPage[]=[];
 for(const page of pages){
  if(!page.lines?.length)continue;
  const regions=mergeRegions(sharedChoiceRegions(page),page.visualImages??page.imageRegions.map(([left,bottom,right,top])=>[left/page.width,(page.height-top)/page.height,(right-left)/page.width,(top-bottom)/page.height]));
  const figures:PdfVisualPage['figures']=[];
  if(regions.length){
   const crops:Array<{image:Buffer;bbox:number[]}>=[];
   try{
    const png=await render(content,signal,page.pageNumber),metadata=await sharp(png).metadata();
    if(!metadata.width||!metadata.height)throw Error('invalid_pdf_visual');
    for(const bbox of regions){
     signal.throwIfAborted();
     const left=Math.max(0,Math.floor(bbox[0]*metadata.width)),top=Math.max(0,Math.floor(bbox[1]*metadata.height));
     const width=Math.min(metadata.width-left,Math.max(1,Math.ceil(bbox[2]*metadata.width))),height=Math.min(metadata.height-top,Math.max(1,Math.ceil(bbox[3]*metadata.height)));
     crops.push({image:await sharp(png).extract({left,top,width,height}).png().toBuffer(),bbox});
    }
   }catch(error){
    if(signal.aborted)throw error;
    const code=error instanceof Error&&error.message==='document_page_render_failed'?'document_page_render_failed':'document_page_visual_failed';
    console.warn(JSON.stringify({event:'document.page_visual.failed',pageNumber:page.pageNumber,code}));
    results.push({pageNumber:page.pageNumber,lines:page.lines,figures:[],renderError:code});continue;
   }
   // Storage failures are not page-render failures and must not be swallowed.
   for(const {image,bbox} of crops){
    const key=prefix+'visual/'+createHash('sha256').update(image).digest('hex')+'.png';
    await writer.writeEvidence({key},image,signal);figures.push({key,bbox});
   }
  }
  results.push({pageNumber:page.pageNumber,lines:page.lines,figures});
 }
 return results;
}
function mergeRegions(input:number[][],imageRegions:number[][]=[]){
 if(input.length>512)return [];
 const valid=input.filter(b=>b.length===4&&b.every(Number.isFinite)&&b[2]>0&&b[3]>0&&b[0]>=0&&b[1]>=0&&b[0]+b[2]<=1.001&&b[1]+b[3]<=1.001).map(b=>[...b]);
 const imageKeys=new Set(imageRegions.map(box=>box.join(',')));
 const images=valid.filter(box=>imageKeys.has(box.join(',')));
 const boxes=valid.filter(box=>!imageKeys.has(box.join(','))&&!images.some(image=>box[0]>=image[0]-.001&&box[1]>=image[1]-.001&&box[0]+box[2]<=image[0]+image[2]+.001&&box[1]+box[3]<=image[1]+image[3]+.001));
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
  const a=boxes[i],b=boxes[j],gap=.012;
  if(a[0]<=b[0]+b[2]+gap&&b[0]<=a[0]+a[2]+gap&&a[1]<=b[1]+b[3]+gap&&b[1]<=a[1]+a[3]+gap){
   const x=Math.min(a[0],b[0]),y=Math.min(a[1],b[1]);boxes[i]=[x,y,Math.max(a[0]+a[2],b[0]+b[2])-x,Math.max(a[1]+a[3],b[1]+b[3])-y];boxes.splice(j,1);i=-1;break;
  }
 }
 return [...images,...boxes].map(([x,y,width,height])=>[x,y,Math.min(width,1-x),Math.min(height,1-y)])
  .filter(b=>b[2]>0&&b[3]>0&&b[2]*b[3]>.0001);
}

/** Keep a shared visual option sheet and its printed labels in one crop. */
function sharedChoiceRegions(page:PdfPageAnalysis){
 let regions=page.visualRegions??[];
 const lines=page.lines??[];
 for(const [index,line] of lines.entries()){
  if(!/^\s*第\s*\d+\s*[-~—–]\s*\d+\s*题\s*$/.test(line.text))continue;
  const next=lines.slice(index+1).find(l=>/^\s*(?:(?:例如|例句|Example)\s*[:：]|\d+[.、)]\s*)/i.test(l.text.normalize('NFKC')));
  if(!next)continue;
  const from=line.bbox[1]+line.bbox[3],to=next.bbox[1];
  const selected=regions.filter(b=>b[1]>=from&&b[1]+b[3]<=to);
  if(!selected.length)continue;
  const boxes=[...selected,...lines.filter(l=>l.bbox[1]>=from&&l.bbox[1]+l.bbox[3]<=to).map(l=>l.bbox)];
  const x=Math.min(...boxes.map(b=>b[0])),y=Math.min(...boxes.map(b=>b[1]));
  regions=[...regions.filter(b=>!selected.includes(b)),[x,y,Math.max(...boxes.map(b=>b[0]+b[2]))-x,Math.max(...boxes.map(b=>b[1]+b[3]))-y]];
 }
 return regions;
}
