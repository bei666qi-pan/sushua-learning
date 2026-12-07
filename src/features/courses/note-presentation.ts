export type NotePresentation={fontSize:'small'|'default'|'large';spacing:'compact'|'comfortable'|'relaxed';width:'narrow'|'standard'|'wide'};
export const DEFAULT_NOTE_PRESENTATION:NotePresentation={fontSize:'default',spacing:'comfortable',width:'standard'};
export const presentationChoices={fontSize:['small','default','large'],spacing:['compact','comfortable','relaxed'],width:['narrow','standard','wide']} as const;
export function parsePresentation(value:unknown):NotePresentation{
 if(value===undefined)return {...DEFAULT_NOTE_PRESENTATION};
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!(k in presentationChoices)))throw Error('invalid_note_presentation');
 const result={...DEFAULT_NOTE_PRESENTATION};
 for(const key of Object.keys(presentationChoices) as Array<keyof NotePresentation>){const selected=(value as Record<string,unknown>)[key];if(selected!==undefined){if(!(presentationChoices[key] as readonly unknown[]).includes(selected))throw Error('invalid_note_presentation');Object.assign(result,{[key]:selected});}}
 return result;
}
export function notePresentationAttributes(value:unknown){const p=parsePresentation(value);return {'data-note-font':p.fontSize,'data-note-spacing':p.spacing,'data-note-width':p.width};}
export function noteChangeSummary(text:string){const words:Record<string,string>={small:'较小',default:'标准',large:'较大',compact:'紧凑',comfortable:'舒适',relaxed:'宽松',narrow:'较窄',standard:'标准',wide:'较宽'};return text.replace(/\b(small|default|large|compact|comfortable|relaxed|narrow|standard|wide)\b/g,word=>words[word]);}
