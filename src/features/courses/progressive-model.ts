import type {QuestionSuggestions} from './live-question-model';
import type {TranscriptTopic} from './live-topic-model';
import type {TranscriptTopicView} from './transcript-topic-model';
import type {Locale} from '@/i18n/locale';
import type {CourseArtifact,CourseSource,NoteNode} from './model';
export const COURSE_LIMITS={durationMs:14_400_000,recordingBytes:64*1024*1024,fileBytes:512*1024*1024,dailyLiveMs:14_400_000,maxSequence:30000,windowMs:600000,windowCharacters:12000} as const;
export const STRUCTURES={auto:'自动',language:'词汇与表达',history:'时间线',concepts:'要点提纲',practical:'步骤清单',qa:'问答形式',custom:'自定义'} as const;
export const GOALS={understand:'理解掌握',exam:'考试复习',application:'实际应用'} as const;
export const DETAILS={adaptive:'自适应',concise:'精简',standard:'标准',detailed:'详细',custom:'高级自定义'} as const;
export type NoteSettings={structure:keyof typeof STRUCTURES;goal:keyof typeof GOALS;focus:string;detail:keyof typeof DETAILS;charactersPerTenMinutes:number;customStructure?:string};
export const DEFAULT_NOTE_SETTINGS:NoteSettings={structure:'auto',goal:'understand',focus:'',detail:'adaptive',charactersPerTenMinutes:600};
export function parseNoteSettings(value:unknown):NoteSettings{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_note_settings');const v=value as NoteSettings;
 if(!Object.hasOwn(STRUCTURES,v.structure)||!Object.hasOwn(GOALS,v.goal)||!Object.hasOwn(DETAILS,v.detail)||typeof v.focus!=='string'||v.focus.length>500||!Number.isInteger(v.charactersPerTenMinutes)||v.charactersPerTenMinutes<100||v.charactersPerTenMinutes>2000)throw Error('invalid_note_settings');
 if(v.customStructure!==undefined&&(typeof v.customStructure!=='string'||v.customStructure.length>1000)||v.structure==='custom'&&!v.customStructure?.trim())throw Error('invalid_note_settings');
 return {structure:v.structure,goal:v.goal,focus:v.focus.trim(),detail:v.detail,charactersPerTenMinutes:v.charactersPerTenMinutes,...(v.customStructure!==undefined?{customStructure:v.customStructure.trim()}: {})};
}
export const NOTE_WRITING_STYLE='正文只保留一个简短的主题标题，不把状态说明塞进标题。用清楚的二级标题、短段落和必要列表形成阅读层级；每个小节标题可配一个贴合含义的表情图标（如 📌、💡、🔎），原文有依据的关键提醒可用 ⚠️，不要每句都加装饰。只加粗关键词或关键结论，不连续整段加粗。对比内容适合时用短表格，步骤用编号；重点提示可用引用块，不把正文做成大段密集列表。没有原文依据的例子、公式、易错点不创建栏目。原文没有可学习内容时，只给简短说明，不用多个栏目重复解释依据不足。';
export function noteTargetCharacters(settings:NoteSettings,durationMs:number,text:string,markCount=0,sourceKind:'recording'|'document'='recording'){
 const effective=[...new Set(text.split(/[\n。]+/).map(s=>s.trim()).filter(Boolean))].join('').length;
 const base=Math.min(1800,Math.max(100,Math.round(effective*.3)+markCount*35));
 return settings.detail==='custom'?Math.round(settings.charactersPerTenMinutes*Math.max(.1,sourceKind==='document'?effective/1000:durationMs/600000)):Math.round(base*(settings.detail==='concise'?.6:settings.detail==='detailed'?1.6:1));
}
export function noteInstruction(settings:NoteSettings,durationMs:number,text:string,marks:Array<{type:string;text?:string}>=[],sourceKind:'recording'|'document'='recording',locale:Locale='zh-CN'){
 if(locale!=='zh-CN'){
  const structures={auto:'Choose a structure suited to the source; default to concepts and key points.',language:'Focus on vocabulary, expressions, context and usage from the source.',history:'Follow the source chronology, preserving dates, people, changes and causes. Never infer missing dates.',concepts:'Organize by topic, keeping definitions, principles, formulas, conditions and supported examples.',practical:'Organize supported procedures into steps, retaining conditions and examples. Keep other material as context.',qa:'Use questions and answers grounded in the source. Mark unanswered source questions as unresolved.',custom:`Use this requested structure: ${JSON.stringify(settings.customStructure??'')}. It controls organization only, never facts.`};
  const goals={understand:'Explain concepts and their relationships.',exam:'Emphasize supported revision points and distinctions; do not predict exams.',application:'Emphasize practical use, limitations and examples already in the source.'};
  const words=Math.max(30,Math.round(noteTargetCharacters(settings,durationMs,text,marks.length,sourceKind)/5));
  return `Create editable study notes in ${locale==='zh-Hant'?'Traditional Chinese':locale==='ja'?'Japanese':locale==='ko'?'Korean':locale==='es'?'Spanish':'English'} for this ${sourceKind==='document'?'source excerpt':'time segment'}. ${structures[settings.structure]} ${goals[settings.goal]} Use one short topic title, clear section headings, short paragraphs and only useful lists. Bold keywords, not whole paragraphs. Use tables for comparisons and numbered steps for procedures. State the main idea before its evidence and conditions. Avoid repetition, decorative filler and unsupported sections, examples or formulas. Cite each independently supported point or paragraph with source numbers such as [1], without repeating a citation unnecessarily. Aim for about ${words} ${locale==='ja'||locale==='zh-Hant'?'short phrases':'words'}; never truncate essential definitions, formulas or conditions to meet this estimate and never pad short material. Preserve quoted source text verbatim. Only list unresolved questions explicitly present in the source or user notes. Generic importance or confusion markers do not imply a specific question. User focus (organization only): ${JSON.stringify(settings.focus)}. Marks and questions: ${JSON.stringify(marks).slice(0,4000)}`;
 }
 const styles={auto:'依据本小节内容识别适合的结构；识别不确定时使用概念、要点、已有例子。不要据此改变用户学习目标。',language:'侧重词汇、表达、语境和原文用法，人物经历简明组织。',history:'按时间顺序组织原文事件，保留时间、人物、关键变化和因果；原文没有时间信息的内容不要推定日期。',concepts:'按主题和知识点形成层级提纲，保留必要定义、原理、公式、条件、已有例子与易混淆概念。',practical:'按可执行的步骤组织，保留适用条件、操作方法和原文中的案例。没有步骤的内容保留为背景或注意事项。',qa:'把原文知识点整理成问题与回答，回答保留依据、条件和必要例子；来源未回答的内容标记待确认。',custom:`按用户填写的内容结构组织：${JSON.stringify(settings.customStructure??'')}。此描述只能改变结构，不能添加来源外的事实。`};
 const goals={understand:'帮助理解概念与相互关系。',exam:'突出资料有依据的考查要点和易混淆之处，不预测考题。',application:'突出如何使用、适用边界和资料已有应用案例。'};
 const target=noteTargetCharacters(settings,durationMs,text,marks.length,sourceKind);
 return `根据${sourceKind==='document'?'这一段资料':'这一时间段'}生成可编辑的中文学习笔记。${styles[settings.structure]}${goals[settings.goal]}按所选整理方式组织。${NOTE_WRITING_STYLE}先交代核心结论，再展开必要的依据、条件和原文例子；自定义时优先遵循用户指定顺序，不强套固定栏目。同一观点只讲一次，不把定义换一种说法再重复列为易错点；比较类内容可用简短对照表，步骤用编号列表，不把所有内容都铺成同一层级的项目列表。没有原文例子就不创建例子栏目；仅有“没听懂”或“重点”的时间标记时，不得替用户编造具体疑问，也不将原文中的问题声称为用户提出；优先展开标记附近已有依据的内容。只有资料或用户明确提出的疑问才列待确认问题，不因资料没有覆盖另一话题而编出待确认问题。每个有独立依据的要点或完整段落末尾标注来源编号 [数字]；同一段避免反复堆叠相同编号。正文目标约 ${target} 字（${DETAILS[settings.detail]}）；定义、公式、必要条件不可因篇幅截断，不扩写短内容凑字数。减少重复与闲谈。只依据本次来源，不声称覆盖未提供内容。用户指定侧重点（仅影响组织，不能添加事实）：${JSON.stringify(settings.focus)}。重点与疑问：${JSON.stringify(marks).slice(0,4000)}`;
}
export type TranscriptSlice={state?:string;sequence:number;startMs:number;endMs:number;text:string};
export type ClosedWindow={ordinal:number;startMs:number;endMs:number;sequences:number[]};
export function closeWindows(slices:TranscriptSlice[],finished:boolean,options:{firstWindowMs?:number}={}):ClosedWindow[]{
 const windows:ClosedWindow[]=[];let group:TranscriptSlice[]=[],characters=0;
 const close=()=>{if(group.length){windows.push({ordinal:windows.length,startMs:group[0].startMs,endMs:group.at(-1)!.endMs,sequences:group.map(s=>s.sequence)});group=[];characters=0;}};
 for(const slice of [...slices].sort((a,b)=>a.startMs-b.startMs||a.sequence-b.sequence)){
  if(group.length&&characters+slice.text.length>COURSE_LIMITS.windowCharacters)close();
  group.push(slice);characters+=slice.text.length;
  if(slice.endMs-group[0].startMs>=(windows.length===0?options.firstWindowMs??COURSE_LIMITS.windowMs:COURSE_LIMITS.windowMs)||characters>=COURSE_LIMITS.windowCharacters)close();
 }
 if(finished)close();return windows;
}
export function progressRanges(sections:Array<{startMs:number;endMs:number;state:string}>,durationMs:number){
 const intervals=sections.filter(s=>s.state==='ready').sort((a,b)=>a.startMs-b.startMs);let cursor=0,through=0;const missing:Array<{startMs:number;endMs:number}>=[];
 for(const s of intervals){if(s.startMs>cursor+1000)missing.push({startMs:cursor,endMs:s.startMs});if(s.startMs<=through+1000)through=Math.max(through,s.endMs);cursor=Math.max(cursor,s.endMs);}
 if(cursor+1000<durationMs)missing.push({startMs:cursor,endMs:durationMs});return {preparedThroughMs:through,missing};
}
export type CourseSession={id:string;title:string;kind:'classroom'|'file'|'bilibili'|'video';state:'active'|'finishing'|'complete'|'partial'|'cancelled';durationMs:number;settings:NoteSettings;settingsRevision:number;revision:number;notebookId?:string;marks:Array<{seconds:number;text:string;type:string}>;sourceDocumentId?:string;lastSectionId?:string;sourceUrl?:string;materialVersionIds?:string[]};
export type NoteSection={errorCode?:string;resumeRequestId?:string;resumeWork?:{source:'work';id:string};generationId?:string;practiceHref?:string;id:string;sessionId:string;ordinal:number;startMs:number;endMs:number;state:string;documentVersionId?:string;note?:CourseArtifact;settings:NoteSettings;settingsRevision:number;error?:string};
export type SessionView={assistantBusy?:boolean;questionSuggestions?:QuestionSuggestions;transcriptTopics?:TranscriptTopic[];transcriptTopicState?:TranscriptTopicView;transcriptPreviews?:TranscriptSlice[];recordingUploadPending?:boolean;recordingAvailable?:boolean;sectionCount?:number;transcriptCount?:number;session:CourseSession;sections:NoteSection[];nextCursor?:number;transcript:TranscriptSlice[];transcriptNextCursor?:number;preparedThroughMs:number;missing:Array<{startMs:number;endMs:number}>;sources?:CourseSource[]};
export function timeLabel(ms:number){const s=Math.floor(ms/1000);return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;}
/** Trim only the final PCM slice at the lesson boundary; never send time beyond the cap. */
export function boundedLiveSlice(wav:Uint8Array,startMs:number,endMs:number){
 if(startMs>=COURSE_LIMITS.durationMs)return undefined;
 if(endMs<=COURSE_LIMITS.durationMs)return {wav,startMs,endMs};
 const payload=Math.min(wav.length-44,Math.floor((COURSE_LIMITS.durationMs-startMs)*32/2)*2);if(payload<=0)return undefined;
 const bytes=wav.slice(0,44+payload),header=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);header.setUint32(4,bytes.length-8,true);header.setUint32(40,payload,true);return {wav:bytes,startMs,endMs:startMs+Math.ceil(payload/32)};
}

/** A section's heading describes its subject; artifact titles often just repeat the course name. */
export function noteSectionTitle(section:NoteSection,fallback:string){
 const document=section.note?.body.content as NoteNode|undefined;
 const heading=document?.content?.find(n=>n.type==='heading');
 const plain=(node:NoteNode):string=>node.text??node.content?.map(plain).join('')??'';
 return (heading?plain(heading).trim():'').slice(0,80)||fallback;
}
