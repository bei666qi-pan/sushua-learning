
import {useUiText} from '@/i18n/text';
import React from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

/** Plain files are data, not Markdown: interpreting their tags or backticks loses source text. */
export function SourceText({text,blockType,format}:{text:string;blockType:string;format?:'plain'|'markdown'}){
 const uiText = useUiText();

 if(format==='plain')return <div className="whitespace-pre-wrap break-words">{text}</div>;
 if(blockType==='heading'&&!/^#+\s/.test(text))return <h2>{text}</h2>;
 return <Markdown remarkPlugins={[remarkGfm,remarkMath]} rehypePlugins={[rehypeKatex]} skipHtml components={{img:()=> <span>{uiText("图形见对应原资料")}</span>}}>{text}</Markdown>;
}
