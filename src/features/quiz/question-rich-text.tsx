
import {useUiText} from '@/i18n/text';
import React from 'react';
import {fromHtml} from 'hast-util-from-html';
import type {Element,Text} from 'hast';
import {AssistantMessage} from '../courses/assistant-message';
/** Only table structure from OCR is rendered; arbitrary HTML, images, links,
 * handlers and styles never enter the DOM. TeX uses the shared safe renderer. */
export function QuestionRichText({text}:{text:string}){
 const uiText = useUiText();

 if(/<table\b[^>]*>[\s\S]*?<\/table>/i.test(text))return <>{text.split(/(<table\b[^>]*>[\s\S]*?<\/table>)/gi).map((part,index)=>/^<table\b/i.test(part)
  ?<div className="v2-answer-table" tabIndex={0} role="region" aria-label={uiText("原题表格")} key={index}>{fromHtml(part,{fragment:true}).children.map((node,i)=>tableNode(node as Element|Text,i))}</div>
  :<QuestionRichText text={part} key={index}/>)}</>;
 return /\$|(?:^|\n)\s*\||<table\b/i.test(text)?<AssistantMessage text={text}/>:<span className="whitespace-pre-wrap">{text}</span>;
}
function tableNode(node:Element|Text,key:number):React.ReactNode{
 if(node.type==='text')return /\$/.test(node.value)?<AssistantMessage key={key} text={node.value}/>:node.value;
 if(node.type!=='element'||!['table','thead','tbody','tfoot','tr','td','th','caption'].includes(node.tagName))return null;
 const span=(value:unknown)=>Number.isInteger(Number(value))&&Number(value)>0&&Number(value)<=100?Number(value):undefined;
 const children=node.children.map((child,i)=>tableNode(child as Element|Text,i));
 const props={key,...(['td','th'].includes(node.tagName)?{colSpan:span(node.properties.colSpan),rowSpan:span(node.properties.rowSpan)}:{})};
 return React.createElement(node.tagName,props,children);
}
