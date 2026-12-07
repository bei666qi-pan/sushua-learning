'use client';
import React,{memo} from 'react';
import {useUiText} from '@/i18n/text';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type {Root, RootContent} from 'mdast';
import type {CourseChatSource, CourseSource} from './model';
import {assistantSourceCitation} from './assistant-answer';

function remarkAssistantCitations(citations: number[]) {
 const allowed = new Set(citations);
 return (tree: Root) => {
  function visit(parent: {children: RootContent[]}) {
   parent.children = parent.children.flatMap(node => {
    if (node.type === 'text') {
     const parts: RootContent[] = [];
     let offset = 0;
     for (const match of node.value.matchAll(/\[资料(\d+)\]/g)) {
      if (!allowed.has(Number(match[1]))) continue;
      if (match.index! > offset) parts.push({type: 'text', value: node.value.slice(offset, match.index)});
      parts.push({type: 'text', value: match[1], data: {hName: 'button', hProperties: {type: 'button', 'data-citation': match[1]}}});
      offset = match.index! + match[0].length;
     }
     if (!parts.length) return [node];
     if (offset < node.value.length) parts.push({type: 'text', value: node.value.slice(offset)});
     return parts;
    }
    if ('children' in node && !['link', 'linkReference'].includes(node.type)) visit(node as {children: RootContent[]});
    return [node];
   });
  }
  visit(tree);
 };
}

/** No raw HTML, remote images or trusted TeX commands from model output. */
export const AssistantMessage=memo(function AssistantMessage({text,sources=[],onSource}:{text:string;sources?:CourseChatSource[];onSource?:(source:CourseSource)=>void}){
 const uiText=useUiText();
 const citations = new Map(sources.map((source,index) => [assistantSourceCitation(text,sources,index),source]));
 return <div className="v2-answer-markdown"><Markdown skipHtml remarkPlugins={[remarkGfm,remarkMath,[remarkAssistantCitations,onSource?[...citations.keys()]:[]]]} rehypePlugins={[[rehypeKatex,{trust:false,strict:'ignore',maxExpand:1000}]]} components={{
  img:()=>null,
  button:({node,children})=>{
   const number = Number(node?.properties['data-citation']), source = citations.get(number);
   return source&&onSource?<button type="button" className="assistant-inline-citation" aria-label={uiText("查看来源 {v0}",{v0:String(number)})} title={source.title} onClick={()=>onSource(source)}>{children}</button>:<span>{children}</span>;
  },
  a:({href,children})=>href?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
  table:({children})=><div className="v2-answer-table" tabIndex={0} role="region" aria-label={uiText("回答中的表格")}><table>{children}</table></div>,
 }}>{text}</Markdown></div>;
});
