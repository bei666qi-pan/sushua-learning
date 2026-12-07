import React from 'react';
import dynamic from 'next/dynamic';
const QuestionRichText=dynamic(()=>import('./question-rich-text').then(module=>module.QuestionRichText));

/** Plain questions do not wait for Markdown, TeX or HTML-table parsers. */
export function QuestionText({text}:{text:string}){
 return /\$|(?:^|\n)\s*\||<table\b/i.test(text)?<QuestionRichText text={text}/>:<span className="whitespace-pre-wrap">{text}</span>;
}
