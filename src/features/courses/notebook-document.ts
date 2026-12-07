import {exportCopy} from './export-copy';
import {isLocale} from '@/i18n/locale';
import {visualCaptionParagraphs} from '@/features/visuals/caption';
import katex from 'katex';
import type {CourseSource,NoteNode} from './model';
import type {NotebookCard} from './notebook-model';
import {parsePresentation} from './note-presentation';
import {exportSourceLabel} from './note-export-sources';

export type NotebookDocument={locale?:string;title:string;content:NoteNode;cards?:NotebookCard[];images?:Record<string,string>;presentation?:unknown;sources?:CourseSource[];includeSources?:boolean};
const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const text=(node:NoteNode):string=>node.text??(node.content??[]).map(text).join('');
function safeLink(value:unknown){const href=String(value??'');return /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href)?escape(href):'';}

/** One semantic document for Word and browser printing; content never supplies raw HTML. */
export function notebookDocumentHtml(input:NotebookDocument){
 const render=(node:NoteNode):string=>{
  const children=()=>node.content?.map(render).join('')??'';
  switch(node.type){
   case 'doc':return children();
   case 'text':return (node.marks??[]).reduce((html,mark)=>{
    const tag=({bold:'strong',italic:'em',strike:'s',code:'code',highlight:'mark',underline:'u',superscript:'sup',subscript:'sub'} as Record<string,string>)[mark.type];
    if(tag)return `<${tag}>${html}</${tag}>`;
    const href=mark.type==='link'?safeLink(mark.attrs?.href):'';return href?`<a href="${href}">${html}</a>`:html;
   },escape(node.text));
   case 'paragraph':return `<p>${children()||'<br>'}</p>`;
   case 'heading':{const level=Math.max(2,Math.min(6,Number(node.attrs?.level)||2));return `<h${level}>${children()}</h${level}>`;}
   case 'hardBreak':return '<br>';
   case 'horizontalRule':return '<hr>';
   case 'bulletList':return `<ul>${children()}</ul>`;
   case 'orderedList':return `<ol start="${Math.max(1,Math.floor(Number(node.attrs?.start)||1))}">${children()}</ol>`;
   case 'listItem':return `<li>${children()}</li>`;
   case 'blockquote':return `<blockquote>${children()}</blockquote>`;
   case 'codeBlock':return `<pre><code>${escape(text(node))}</code></pre>`;
   case 'table':return `<table>${children()}</table>`;
   case 'tableRow':return `<tr>${children()}</tr>`;
   case 'tableCell':case 'tableHeader':{
    const tag=node.type==='tableHeader'?'th':'td',span=(key:string)=>Math.max(1,Math.min(100,Math.floor(Number(node.attrs?.[key])||1)));
    return `<${tag} colspan="${span('colspan')}" rowspan="${span('rowspan')}">${children()}</${tag}>`;
   }
   case 'inlineMath':case 'blockMath':{
    const latex=String(node.attrs?.latex??''),block=node.type==='blockMath';
    // MathML stays selectable in PDF and docx/html converts it to editable Office Math.
    const math=katex.renderToString(latex,{output:'mathml',displayMode:block,trust:false,strict:'ignore',throwOnError:false,maxExpand:1000});
    return block?`<p class="equation">${math}</p>`:math;
   }
   case 'sourceCitation':return input.includeSources?`<sup>[${escape(node.attrs?.label??exportCopy(input.locale).sources)}]</sup>`:'';
   case 'learningVisual':{
    const src=input.images?.[String(node.attrs?.id)];
    if(!src||!/^data:image\/png;base64,/i.test(src))throw Error('图解未能读取，请稍后重试导出。');
    return `<p><img src="${escape(src)}" alt="${escape(node.attrs?.title??exportCopy(input.locale).visual)}" width="560"></p><p><strong>${escape(node.attrs?.title??exportCopy(input.locale).visual)}</strong></p>${visualCaptionParagraphs(String(node.attrs?.caption??'')).map(text=>`<p>${escape(text)}</p>`).join('')}`;
   }
   case 'noteVisual':{
    const src=input.images?.[String(node.attrs?.visualId)];if(!src)return `<h3>${escape(node.attrs?.title)}</h3><p>${escape(node.attrs?.description)}</p>`;
    if(!/^data:image\/png;base64,/i.test(src))throw Error('图解图片未能读取，请重试导出。');
    return `<p><img src="${escape(src)}" alt="${escape(node.attrs?.title)}" width="560"></p><p>${escape(node.attrs?.description)}</p>`;
   }
   case 'image':{
    const src=input.images?.[String(node.attrs?.src)]??String(node.attrs?.src??'');
    if(!/^data:image\/(png|jpeg|gif);base64,/i.test(src))throw Error('笔记图片未能读取，请稍后重试。');
    return `<img src="${escape(src)}" alt="${escape(node.attrs?.alt??exportCopy(input.locale).noteImage)}" width="560">`;
   }
   default:if(node.content)return children();throw Error('这篇笔记含暂不支持导出的内容，请先使用 Markdown 备份。');
  }
 };
 const blocks=input.content.content??[],first=blocks[0];
 const titled=first?.type==='heading'&&Number(first.attrs?.level)===1;
 // A generated note often has a descriptive subject inside a generic section filename.
 const title=titled?(first.content??[]).map(render).join(''):escape(input.title);
 let html=`<h1 class="document-title">${title}</h1>${(titled?blocks.slice(1):blocks).map(render).join('')}`;
 if(input.cards?.length){html+=`<h2>${exportCopy(input.locale).annotations}</h2>`;for(const card of input.cards){
  const time=`${Math.floor(card.seconds/60)}:${String(Math.floor(card.seconds%60)).padStart(2,'0')}`;
  html+=`<h3>${card.kind==='ink'?exportCopy(input.locale).handwriting:exportCopy(input.locale).understanding} · ${time}</h3>${card.quote?`<blockquote><p>${escape(card.quote).replace(/\n/g,'<br>')}</p></blockquote>`:''}`;
  if(card.kind==='text')html+=`<p>${escape(card.text).replace(/\n/g,'<br>')}</p>`;
  else {const image=input.images?.[card.id];if(!image)throw Error('手写原稿未能读取，请稍后重试。');html+=`<p><img src="${escape(image)}" alt="${escape(exportCopy(input.locale).handwriting)} ${time}" width="560" height="350"></p>`;}
 }}
 if(input.includeSources&&input.sources?.length)html+=`<h2>${exportCopy(input.locale).sources}</h2>`+input.sources.map((source,i)=>`<p class="source">[${i+1}] ${escape(exportSourceLabel(source,input.locale))}</p>`).join('');
 return html;
}

export function notebookDocumentStyles(presentation?:unknown){
 const p=parsePresentation(presentation),size={small:10.5,default:12,large:14}[p.fontSize],line={compact:1.45,comfortable:1.7,relaxed:1.95}[p.spacing];
 return `body{font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",Arial,sans-serif;font-size:${size}pt;line-height:${line};color:#1f2937;overflow-wrap:anywhere}
 h1,h2,h3,h4,h5,h6{color:#172033;line-height:1.35;page-break-after:avoid;break-after:avoid}
 h1{font-size:23pt;margin:0 0 22pt}h2{font-size:17pt;margin:22pt 0 10pt}h3{font-size:14pt;margin:16pt 0 8pt}
 h4,h5,h6{font-size:12pt;margin:14pt 0 7pt}p{margin:0 0 9pt;orphans:2;widows:2}li p{margin:0 0 4pt}
 ul,ol{padding-left:24pt;margin:0 0 12pt}blockquote{margin:10pt 0;padding:8pt 12pt;border-left:2pt solid #cbd5e1;color:#475569}
 table{border-collapse:collapse;width:100%;margin:12pt 0;font-size:10.5pt;table-layout:fixed}th,td{border:0.5pt solid #cbd5e1;padding:7pt 9pt;vertical-align:top;overflow-wrap:anywhere}
 th{background-color:#f1f5f9;font-weight:bold;text-align:left}td p,th p{margin:0}tr{break-inside:avoid}thead{display:table-header-group}
 img{max-width:100%;height:auto;object-fit:contain}pre{white-space:pre-wrap;overflow-wrap:anywhere;background-color:#f8fafc;padding:10pt;font-size:10pt}
 code{font-family:Consolas,Menlo,monospace;font-size:10pt}mark{background-color:#fff2b3}a{color:#315ea8;text-decoration:underline}
 sup{font-size:8pt;color:#64748b}.source{font-size:10pt;color:#64748b}.equation{margin:14pt 0;text-align:center}math{font-size:1.1em}hr{border:0;border-top:0.5pt solid #cbd5e1;margin:18pt 0}`;
}

export function notebookPrintHtml(input:NotebookDocument){
 return `<!doctype html><html lang="${isLocale(input.locale)?input.locale:'zh-CN'}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escape(input.title)}</title><style>${notebookDocumentStyles(input.presentation)}
 @page{size:A4;margin:20mm 18mm}body{margin:0;background:#f3f4f6}main{box-sizing:border-box;max-width:210mm;min-height:297mm;margin:24px auto;padding:20mm 18mm;background:white}
 @media(max-width:800px){main{margin:0;padding:24px 20px;min-height:0}}
 @media print{body{background:white}main{max-width:none;min-height:0;margin:0;padding:0}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
 </style></head><body><main>${notebookDocumentHtml(input)}</main></body></html>`;
}
