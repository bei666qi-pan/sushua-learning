import {markdownDocument} from './note-content';
import {noteSchema} from './note-schema';
import type {NoteNode} from './model';
export function transcriptOrganizationContent(reply:string):NoteNode{
 const value=JSON.parse(reply);
 if(typeof value.markdown!=='string'||!value.markdown.trim()||value.markdown.length>60000)throw Error('transcript_organization_invalid');
 const content=markdownDocument(value.markdown,[]);noteSchema.nodeFromJSON(content).check();
 function check(node:NoteNode){if(['image','sourceCitation','learningVisual','noteVisual'].includes(node.type)||node.marks?.some(mark=>mark.type==='link'))throw Error('transcript_organization_invalid');for(const child of node.content??[])check(child);}
 check(content);if(!content.content?.length)throw Error('transcript_organization_invalid');return content;
}
