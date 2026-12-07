import {Document,Packer} from 'docx';
import {htmlToContent,type HtmlWarning} from 'docx/html';
import {notebookDocumentHtml,notebookDocumentStyles,type NotebookDocument} from './notebook-document';
import {brandName} from '@/i18n/brand';

/** docx handles OOXML, nested numbering, tables and Office Math; no screenshot documents. */
export async function buildNotebookWord(input:NotebookDocument){
 const warnings:HtmlWarning[]=[];
 const children=htmlToContent(notebookDocumentHtml(input),{stylesheet:notebookDocumentStyles(input.presentation),styleMap:{'.document-title':'Title'},maxImageWidth:600,onWarning:warning=>warnings.push(warning)});
 if(warnings.length)throw Error('部分公式或图片未能完整转换，请先导出 PDF 或 Markdown。');
 const heading={paragraph:{keepNext:true,keepLines:true}};
 const document=new Document({title:input.title,creator:brandName(input.locale),styles:{default:{document:{run:{font:input.locale==='ja'?'Yu Gothic':input.locale==='ko'?'Malgun Gothic':input.locale==='zh-Hant'?'Microsoft JhengHei':input.locale==='zh-CN'||!input.locale?'Microsoft YaHei':'Arial',size:24},paragraph:{spacing:{after:180,line:400}}},title:heading,heading1:heading,heading2:heading,heading3:heading,heading4:heading,heading5:heading,heading6:heading}},sections:[{properties:{page:{size:{width:11906,height:16838},margin:{top:1134,bottom:1134,left:1020,right:1020}}},children}]});
 return new Uint8Array(await Packer.toArrayBuffer(document));
}
