import type {ModelGenerationRequest} from './model-provider';
import {compactGenerationTransport,type CompactGenerationRejection} from './compact-generation-transport';
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function partition(text:string){const parts:string[]=[];let start=0;while(start<text.length){let end=Math.min(start+60,text.length);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;const cut=text.slice(start,end);const boundary=[...cut.matchAll(/[。！？；;\n]/g)].at(-1);if(boundary&&boundary.index!+1>=12)end=start+boundary.index!+1;parts.push(text.slice(start,end));start=end;}return parts;}
/** Exact source partitions, not summaries: the model selects evidence, the program copies it. */
export function anchoredGenerationTransport(request:ModelGenerationRequest,options:{relationSlots?:boolean;preciseQuestions?:boolean;conciseQuestions?:boolean;evidenceBoundAngles?:boolean;preserveFactRoles?:boolean}={},onRejected?:(reason:CompactGenerationRejection|'invalid_envelope_type'|'missing_questions'|'invalid_questions_type')=>void){
 const reject=(reason:CompactGenerationRejection|'invalid_envelope_type'|'missing_questions'|'invalid_questions_type')=>{try{onRejected?.(reason);}catch{/* Diagnostics cannot alter acceptance. */}};
 const base=compactGenerationTransport(request,reject,{resolvedAnchorQuotes:true});if(!base||!Array.isArray(request.input.sources))return;
 const anchors=new Map<string,{source_id:string;source_quote:string}>();
 const sources:Array<{source_id:string;segments:Record<string,string>;uncertain_terms?:unknown}>=[];
 for(const raw of request.input.sources){if(!record(raw)||typeof raw.source_id!=='string'||typeof raw.text!=='string')return;
  const sourceId=raw.source_id;
  const factRanges=base.input.items.flatMap((item:Record<string,unknown>)=>{
   if(!record(item.focus)||!Array.isArray(item.focus.facts)||!Array.isArray(item.source_ids)||!item.source_ids.includes(sourceId))return [];
   return item.focus.facts.flatMap((fact:unknown)=>{if(typeof fact!=='string'||!fact)return [];const start=(raw.text as string).indexOf(fact);return start<0?[]:[{start,end:start+fact.length}];});
  });
  // Keep selected facts whole without omitting or duplicating any source text.
  const parts:string[]=[];let pending='',offset=0;
  for(const part of partition(raw.text)){pending+=part;offset+=part.length;if(!factRanges.some(range=>range.start<offset&&offset<range.end)){parts.push(pending);pending='';}}
  if(pending)parts.push(pending);
  const segments=Object.fromEntries(parts.map((text,n)=>{const quote_id=`${sourceId}q${n+1}`;anchors.set(quote_id,{source_id:sourceId,source_quote:text});return [quote_id,text];}));sources.push({source_id:sourceId,segments,...(Array.isArray(raw.uncertain_terms)?{uncertain_terms:raw.uncertain_terms}:{})});
 }
 const items=base.input.items.map((item:Record<string,unknown>)=>{
  if(!record(item.focus)||!Array.isArray(item.focus.facts)||!Array.isArray(item.source_ids))return item;
  if(item.focus.facts.length===0||item.focus.facts.length>4)throw Error('invalid_generation_focus');
  const ids=new Set<string>();
  for(const fact of item.focus.facts){
   if(typeof fact!=='string'||!fact)throw Error('invalid_generation_focus');
   let found=false;
   for(const source of sources.filter(source=>(item.source_ids as unknown[]).includes(source.source_id))){
    const original=Object.values(source.segments).join(''),start=original.indexOf(fact);if(start<0)continue;
    let offset=0;for(const [id,text] of Object.entries(source.segments)){if(offset<start+fact.length&&offset+text.length>start)ids.add(id);offset+=text.length;}
    found=true;break;
   }
   if(!found)throw Error('generation_focus_not_in_selected_sources');
  }
  const evidenceIds=[...anchors.keys()].filter(id=>ids.has(id));
  if(evidenceIds.length>8)throw Error('invalid_generation_focus');
  return {...item,focus:{...(item.focus.form?{form:item.focus.form}:{}),topic:item.focus.topic,dimension:item.focus.dimension,evidence_quote_ids:evidenceIds}};
 });
 const schema=structuredClone(base.schema);
 const sourceSchema=schema.properties.questions.items.properties.sources.items;
 const {supports}=sourceSchema.properties;
 const updatedSchema={...schema,properties:{questions:{...schema.properties.questions,items:{...schema.properties.questions.items,properties:{...schema.properties.questions.items.properties,sources:{...schema.properties.questions.items.properties.sources,items:{type:'object',additionalProperties:false,required:['quote_id','supports'],properties:{quote_id:{type:'string',pattern:'^s[1-9][0-9]*q[1-9][0-9]*$'},supports}}}}}}}};
 const itemSchema=updatedSchema.properties.questions.items;
 const quoteList={type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string',pattern:'^s[1-9][0-9]*q[1-9][0-9]*$'}};
 const finalSchema=options.relationSlots?{...updatedSchema,properties:{questions:{...updatedSchema.properties.questions,items:{...itemSchema,required:[...itemSchema.required.filter(key=>key!=='sources'),'stem_quotes','answer_quotes'],properties:{...Object.fromEntries(Object.entries(itemSchema.properties).filter(([key])=>key!=='sources')),stem_quotes:quoteList,answer_quotes:quoteList}}}}}:updatedSchema;
 let instructions=base.instructions.replace('facts 是必须覆盖的原文依据','evidence_quote_ids 指向必须覆盖的原文依据').replace('每题 sources 提供连续原文引文，不改写或拼接，source_quote 最多60字；supports 标明这条引文支持 stem、answer 或二者，每题必须覆盖这两种关系。','sources 中的 segments 按原文顺序完整呈现资料，键是 quote_id，值是对应原文。每题 sources 只返回所需原文片段的 quote_id 和 supports，不复制、不改写引文。quote_id 必须来自当前任务 source_ids 下的片段；supports 标明这段原文直接支持 stem、answer 或二者，每题必须覆盖两种关系。依据跨片段时分别选择必要片段，不用无关片段凑引用。');
 if(options.relationSlots){instructions=instructions.replace('每题 sources 只返回所需原文片段的 quote_id 和 supports，不复制、不改写引文。','每题必须分别返回 stem_quotes 和 answer_quotes 两个 quote_id 数组，分别选择支持题干和答案的必要原文片段；同一片段支持两者时，在两个数组中都填入。不要返回 sources 或复制引文。').replace('supports 标明这段原文直接支持 stem、answer 或二者，每题必须覆盖两种关系。','两个数组都不得为空，不能凭空补造依据。');instructions+=' 应用题必须写清得出唯一答案所需的比较条件和假设，结论只依赖原文明示的关系，不用常识补全隐含条件。条件无法给全时换为资料足以支持的同角度问题；该角度确无依据则跳过。';}
 if(options.relationSlots&&items.some((item:Record<string,unknown>)=>record(item.focus)))instructions+=' 有 focus 的任务，answer_quotes 必须包含该任务 focus.evidence_quote_ids 中的全部引用编号；这些依据共同支撑指定比较或结论，不可只引其中一方。仍只返回当前任务提供的编号。';
 if(options.preciseQuestions)instructions+=' 每题只考一个清楚的关系，不混用不同概念或问题。比较所需的量和条件必须在题干中明确给定，不能从对象名称推测。只给出定性关系的资料不延伸到未给出的计算公式。每个选项都应能依据资料明确判定；未提及不等于错误，不把真实但未提及的事实当成错误选项。选择题的正确选项必须全部列入答案且不得漏选。题干和选项尽量简洁，但不能省去必要条件。';
 if(options.conciseQuestions)instructions+=' 用最短但充分的表达：共同条件统一放在题干，选项仅写要比较的差异或术语，不重复题干、背景和解释。每题聚焦一个属性或关系，避免把整段资料抄入选项；必要限定条件不能省略。';
 if(options.evidenceBoundAngles)instructions+=' 严格遵守程序指定角度：understand：解释原文明示的定义或关系，不追问原文未说明的后续现象或性质；compare：只比较原文明示的维度，明确谁与谁比较、哪个对象满足哪个条件；apply：只代入原文明示的规则或公式，把得出唯一答案所需的前提全部写入题干。所有角度都不得扩大原文结论的适用对象或条件。资料没有给出所问性质时，改问同一指定角度内有充分依据的内容；不存在这样的内容才跳过。';
 if(options.preserveFactRoles)instructions+=' 保留原文事实的主体、客体、动作方向、先后关系和限定条件，不能把一方的行为改写成另一方的行为。题干共同前提与正确选项必须能同时成立；原文并列的不同情形不能拼成同一个情形。无法保留这些关系时，改问同一指定角度内有直接依据的内容，仍不足则跳过。';
 return {schema:finalSchema,input:{...base.input,items,sources},instructions,decode(value:unknown):unknown{
  if(!record(value)){reject('invalid_envelope_type');return undefined;}
  if(!Object.hasOwn(value,'questions')){reject('missing_questions');return undefined;}
  if(!Array.isArray(value.questions)){reject('invalid_questions_type');return undefined;}
  return base.decode({questions:value.questions.map(raw=>{
   if(!record(raw))return raw;
   if(options.relationSlots){
    const lists=[raw.stem_quotes,raw.answer_quotes];
    if(!lists.every(list=>Array.isArray(list)&&list.length>0&&list.length<=8&&list.every(id=>typeof id==='string'&&anchors.has(id))&&new Set(list).size===list.length))return {...raw,sources:[]};
    const selected=new Map<string,string[]>();
    for(const [i,list] of lists.entries())for(const id of list as string[]){const roles=selected.get(id)??[];roles.push(i===0?'stem':'answer');selected.set(id,roles);}
    raw={...raw,sources:[...selected].map(([quote_id,supports])=>({quote_id,supports}))};
   }
   if(!record(raw)||!Array.isArray(raw.sources))return raw;
   return {...raw,sources:raw.sources.map(s=>{if(!record(s)||typeof s.quote_id!=='string')return {};const anchor=anchors.get(s.quote_id);return anchor?{...anchor,supports:s.supports}:{};})};
  })});
 }};
}
