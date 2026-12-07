import {DEFAULT_NOTE_SETTINGS,parseNoteSettings,type NoteSettings} from './progressive-model';
import {validateNoteCitations} from './note-content';

/** The generated prose and its citations are authoritative; a descriptive or absent
 * structure label must not discard an otherwise valid, fully received note. */
export const SECTION_NOTE_SCHEMA={type:'object',additionalProperties:false,required:['markdown'],properties:{detectedStructure:{type:'string',description:'如能判断，填写 language、history、concepts、practical、qa 或 custom'},markdown:{type:'string',description:'有来源编号的完整 Markdown 笔记正文'}}};
export function sectionNoteSettings(value:unknown):NoteSettings{
 if(!value||typeof value!=='object'||Array.isArray(value))return DEFAULT_NOTE_SETTINGS;
 return parseNoteSettings({...DEFAULT_NOTE_SETTINGS,...value});
}
export function parseSectionNote(reply:string,sourceCount:number){
 const value=JSON.parse(reply) as {markdown?:unknown;detectedStructure?:unknown};
 if(typeof value.markdown!=='string'||!value.markdown.trim())throw Error('teacher_provider_failed');
 validateNoteCitations(value.markdown,sourceCount);
 const detected=typeof value.detectedStructure==='string'&&['language','history','concepts','practical','qa','custom'].includes(value.detectedStructure)?value.detectedStructure:undefined;
 return {markdown:value.markdown,...(detected?{detectedStructure:detected}:{})};
}
