export type StudyTask={id:string;title:string;kind:'review'|'practice'|'learn';date:string;minutes:number;completed:boolean;target?:import('./study-plan').StudyTarget;reason?:string;targetCount?:number;progress?:number;startedAt?:string;completedAt?:string;completionBasis?:'review'|'response'|'retest'|'manual';unavailable?:boolean};
export type StudyPlan={examDate?:string;dailyMinutes:number;tasks:StudyTask[];overflow:number};
export function dateKey(date=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);}
function validDate(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;}
export function buildStudyPlan(input:{today:string;examDate?:string;dailyMinutes?:number;topics:string[];dueCount:number;weakTopics?:string[];previous?:StudyTask[]}):StudyPlan{
 const daily=input.dailyMinutes??30;
 if(!validDate(input.today)||(input.examDate&&(!validDate(input.examDate)||input.examDate<input.today))||!Number.isInteger(daily)||daily<15||daily>240)throw Error('invalid_plan');
 const previous=input.previous??[],completed=previous.filter(t=>t.completed),done=new Set(completed.map(t=>t.id));
 const candidates:StudyTask[]=[];
 const add=(id:string,title:string,kind:StudyTask['kind'])=>{if(!done.has(id)&&!candidates.some(t=>t.id===id))candidates.push({id,title,kind,date:input.today,minutes:15,completed:false});};
 if(input.dueCount>0)add('review:'+input.today,`复习 ${input.dueCount} 张到期闪卡`,'review');
 for(const title of input.weakTopics??[])add('practice:'+title,`巩固：${title}`,'practice');
 for(const task of previous.filter(t=>!t.completed&&t.kind!=='review'))add(task.id,task.title,task.kind);
 for(const topic of input.topics.filter(Boolean))add('learn:'+topic,`学习：${topic}`,'learn');
 const days=input.examDate?Math.min(366,Math.floor((Date.parse(input.examDate)-Date.parse(input.today))/86400000)+1):7;
 const available:StudyTask[]=[];let cursor=0;
 for(let day=0;day<days&&cursor<candidates.length;day++){
  const date=new Date(Date.parse(input.today)+day*86400000).toISOString().slice(0,10);
  const used=completed.filter(t=>t.date===date).reduce((n,t)=>n+t.minutes,0);
  const slots=Math.max(0,Math.floor((daily-used)/15));
  for(let slot=0;slot<slots&&cursor<candidates.length;slot++){available.push({...candidates[cursor++],date});}
 }
 return {examDate:input.examDate,dailyMinutes:daily,tasks:[...completed,...available],overflow:Math.max(0,candidates.length-available.length)};
}
export type NoteNode={type:string;text?:string;attrs?:Record<string,unknown>;content?:NoteNode[];marks?:{type:string;attrs?:Record<string,unknown>}[]};
export function textDocument(text:string,sources?:CourseSource[]):NoteNode{return {type:'doc',content:text.split(/\n\n+/).map(line=>{const h=line.match(/^(#{1,3})\s+(.+)$/s);return {type:h?'heading':'paragraph',...(h?{attrs:{level:h[1].length}}:{}),content:citationContent(h?h[2]:line,sources)};})};}
export function tokenize(text:string):string[]{return [...new Set([...new Intl.Segmenter('zh-CN',{granularity:'word'}).segment(text.toLocaleLowerCase())].filter(x=>x.isWordLike).map(x=>x.segment).filter(x=>!['的','是','了','什么','怎么','请','我'].includes(x)))];}
export function retrieveSources<T extends {id:string;text:string;title:string;deleted?:boolean}>(sources:T[],question:string,limit=12):T[]{
 const words=tokenize(question);return sources.filter(x=>!x.deleted&&x.text.trim()).map((source,index)=>({source,index,score:words.reduce((n,w)=>n+(source.title.toLowerCase().includes(w)?3:0)+(source.text.toLowerCase().includes(w)?2:0),0)})).filter(x=>x.score>0||words.length===0).sort((a,b)=>b.score-a.score||a.index-b.index).slice(0,limit).map(x=>x.source);
}
export function citationIds(text:string,count:number){return [...new Set([...text.matchAll(/\[(\d+)\]/g)].map(m=>Number(m[1])).filter(n=>n>0&&n<=count))];}
export function privateAddress(host:string){
 const h=host.toLowerCase().replace(/^\[|\]$/g,'');
 if(h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local')||!h.includes('.')&&!h.includes(':'))return true;
 if(h.includes(':'))return !(h.startsWith('2')||h.startsWith('3'));
 const p=h.split('.').map(Number);if(p.length!==4||p.some(Number.isNaN))return false;
 return p[0]===0||p[0]===10||p[0]===127||p[0]>=224||p[0]===169&&p[1]===254||p[0]===172&&p[1]>=16&&p[1]<=31||p[0]===192&&p[1]===168||p[0]===100&&p[1]>=64&&p[1]<=127||p[0]===198&&[18,19].includes(p[1]);
}
export function validateSourceUrl(value:string,maxLength=2048,allowYouTube=false){let url:URL;try{url=new URL(value);}catch{throw Error('invalid_source_url');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port&&!['80','443'].includes(url.port)||privateAddress(url.hostname)||value.length>maxLength)throw Error('invalid_source_url');if(!allowYouTube&&/(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname.replace(/\.$/,'')))throw Error('source_type_unsupported');return url;}
export type CourseDocument={mimeType?:string;mode?:string;id:string;versionId:string;title:string;status:string;createdAt:string};
export type CourseMaterial={sourceVersionIds?:string[];lessonArchived?:boolean;lessonPinnedAt?:string|null;noteCanRetry?:boolean;noteJobId?:string|null;noteState?:string|null;noteError?:string|null;id:string;title:string;kind:string;status:string;createdAt:string;sessionId?:string|null;episodeId?:string|null;documentVersionId?:string|null;noteId?:string|null;sourceUrl?:string|null;durationMs:number;readySections:number;error?:string|null};
export type CourseSource={workspaceId?:string;id:string;text:string;title:string;documentVersionId:string;page:number;kind?:'document'|'transcript';classroomId?:string;endMs?:number;sourceHash?:string;startMs?:number;recognizedFromImage?:boolean};
export type CourseChatSource=CourseSource&{citation?:number};
export type CourseArtifact={outputLocale?:string|null;id:string;kind:string;title:string;version:number;body:Record<string,unknown>;createdAt:string;updatedAt:string};
export type CourseJob={outputLocale?:string|null;mode?:string;id:string;kind:string;episodeId?:string;scopeKey?:string;question?:string;documentVersionId?:string;state:'queued'|'running'|'complete'|'failed'|'cancelled';error?:string;errorCode?:string;resumeRequestId?:string;resumeWork?:{source:'course'|'work'|'job';id:string};result?:string;createdAt:string};
export type CourseDetail={activeContentCount?:number;reviewAvailable?:boolean;reviewDueCount?:number;id:string;title:string;archived:boolean;documents:CourseDocument[];materials?:CourseMaterial[];artifacts:CourseArtifact[];jobs:CourseJob[];readyCount:number;practiceSourceCount?:number;hasUnscopedPractice?:boolean;cardCount:number;dueCount:number;answeredCount:number;correctCount:number;learnerId:string};

function citationContent(text:string,sources?:CourseSource[]):NoteNode[]{
 if(!sources)return text?[{type:'text',text}]:[];const nodes:NoteNode[]=[];let cursor=0;
 for(const match of text.matchAll(/\[(\d+)\]/g)){const source=sources[Number(match[1])-1];if(!source)continue;const index=match.index!;if(index>cursor)nodes.push({type:'text',text:text.slice(cursor,index)});nodes.push({type:'sourceCitation',attrs:{id:source.id,label:match[1],href:`/api/v1/blocks/${source.id}/source`}});cursor=index+match[0].length;}
 if(cursor<text.length)nodes.push({type:'text',text:text.slice(cursor)});return nodes;
}
export function boundedSources(sources:CourseSource[],maxChars=24000,maxSourceChars=6000){let used=0;const selected:CourseSource[]=[];for(const source of sources){if(used>=maxChars)break;const text=source.text.slice(0,Math.min(maxSourceChars,maxChars-used));if(text){selected.push({...source,text});used+=text.length;}}return selected;}

export function classroomSources(sources:CourseSource[],maxChars=24000){const groups=new Map<string,CourseSource[]>();for(const source of sources){const list=groups.get(source.documentVersionId)??[];list.push(source);groups.set(source.documentVersionId,list);}const ordered:CourseSource[]=[];for(let i=0;ordered.length<sources.length;i++)for(const list of groups.values())if(list[i])ordered.push(list[i]);return boundedSources(ordered,maxChars);}
