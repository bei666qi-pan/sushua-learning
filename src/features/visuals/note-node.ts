import {Node} from '@tiptap/core';
import {visualCaptionParagraphs} from './caption';
import {visualMedia} from './model';

export const LearningVisualNode=Node.create({
 name:'learningVisual',group:'block',atom:true,draggable:true,
 addAttributes(){return {id:{default:''},title:{default:'图解'},caption:{default:''}};},
 parseHTML(){return [{tag:'figure[data-learning-visual]'}];},
 renderHTML({node}){return ['figure',{'data-learning-visual':node.attrs.id,class:'learning-visual-figure',contenteditable:'false'},['img',{src:visualMedia(String(node.attrs.id)),alt:node.attrs.title,loading:'lazy',width:1152,height:864}],['figcaption',{class:'visual-caption'},['strong',{},String(node.attrs.title)],...visualCaptionParagraphs(String(node.attrs.caption??'')).map(text=>['p',{},text])]];},
 renderMarkdown(node){return `![${String(node.attrs?.title??'图解').replace(/[\[\]\n]/g,'')}](图解/${String(node.attrs?.id)}.png)\n\n${String(node.attrs?.caption??'')}\n`;},
 addNodeView(){return ({node})=>{
  const dom=document.createElement('figure'),image=document.createElement('img'),caption=document.createElement('figcaption');dom.className='learning-visual-figure';dom.dataset.learningVisual=String(node.attrs.id);dom.contentEditable='false';image.alt=String(node.attrs.title??'配图');image.loading='lazy';image.width=1152;image.height=864;caption.className='visual-caption';const title=document.createElement('strong');title.textContent=String(node.attrs.title??'配图');caption.append(title);for(const text of visualCaptionParagraphs(String(node.attrs.caption??''))){const paragraph=document.createElement('p');paragraph.textContent=text;caption.append(paragraph);}dom.append(image,caption);let alive=true,retry:HTMLButtonElement|undefined;
  // Inserted nodes always have persisted PNGs; the media endpoint rechecks access.
  image.onerror=()=>{if(!alive||retry)return;retry=document.createElement('button');retry.type='button';retry.textContent='配图读取失败，点击重试';retry.onclick=()=>{image.src=visualMedia(String(node.attrs.id));retry?.remove();retry=undefined;};dom.prepend(retry);};
  image.src=visualMedia(String(node.attrs.id));
  image.tabIndex=0;image.setAttribute('role','button');image.setAttribute('aria-label','放大查看'+String(node.attrs.title??'图解'));
  const enlarge=()=>{if(image.src)window.open(image.src,'_blank','noopener,noreferrer');};image.onclick=enlarge;image.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();enlarge();}};
  return {dom,stopEvent:()=>true,destroy(){alive=false;image.onerror=null;}};
 };},
});
