import {hasDuplicatedGlyphs} from '../documents/source-text-quality';
import {currentGenerationLocale} from '@/i18n/generation';
/** Shared by generation transports and the user's requested grounding review. */
export const QUESTION_EVIDENCE_RULES='题干与正确答案的每个关系都必须由所引原文明示支持。保留原文的程度和比较范围，不能将“许多、常有、可能”升级为“最常见、最容易、最高频”等排序结论；错误反馈应转为对知识与正确做法的练习，不考查学生犯错的频率。引文须保留完整句子或完整原题与对应答案的上下文，不能只引标题、答案标签或孤立关键词支持知识关系；只在标题主题题中用标题作依据。“上述全部”“全选”类答案的每个实际选项都须有所引原文中的完整概念依据，不能拼合不同词语创造新概念。因果、原因、决定、导致等关系不能从事实并列或关键词共现推断；原文只列性质、数值或条件时，不得改问其成因或决定因素。每题必须考查可迁移的学科知识、推理或应用，不得考查资料标题、主题列表、页码、题号、列表在文档中的前后位置、例题所属题型、资料的发布机构、课程名称、开设单位、授课教师、课程编号和开课时间、资料的版权或引用说明查阅网址等文档元信息，不生成复述题干类别的判断题。直接引用资料中的数学式时保留原式的分子、分母、上下标与运算符，不擅自改写求和、积分等表达；公式、条件或推导残缺、或原式与结论明显矛盾时，换成可靠知识点或跳过该任务，不猜测符号或照抄矛盾结论。不得用题干中已给结论的同义重复、数值记法变化凑题，同一依据的不同角度必须有不同的思考任务。判断题若判为错误，必须能从原文或明确推理证明该判断不成立；不能因为原文只说明某条件下成立就断言其他条件下不成立，证据不足时跳过。保留原文的主体、作用对象、动作方向和限定条件；“其”“自身”“该”等指代必须有唯一明确的对象，不使用嵌套指代和含糊的被动关系，必要时直接写出对象名称。不能把“单向流动”等明确关系改成未定义的“自身逆向利用”。';

type QualityIssue={code:'unreliable_source_text'|'unsupported_causal_claim'|'unsupported_frequency_claim'|'ambiguous_reflexive_reference'|'unsupported_all_options'|'answer_label_without_context'|'heading_without_fact_context'|'document_metadata_question'|'unsupported_source_formula';path:string};
const causal=/导致|造成|引起|致使|促使|决定|取决于|原因|成因|因为|由于|因此|所以|使(?!用|命|者)/;
const causalQuestion=/取决于|决定|原因|成因|为什么|为何|导致|造成|引起/;
const normalized=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\s的]/g,'');
const allOptions=/^(?:(?:上述|以上|前述|这些|所有).*(?:全部|全都|都|均|皆)|全选|全部(?:选项|主题)?|所有选项)/;
const answerLabel=/^(?:(?:参考|标准|正确)答案|答案|答)\s*[:：]/;
const frequencyRanking=/最(?:容易|常见|普遍)|最高频|频率最高|\bmost\s+(?:common|frequent|likely)\b/i;

/** A narrow local evidence gate for new model candidates, not a general truth
 * verifier. Original imports and already-published versions do not pass here. */
export function generatedQuestionQuality(value:Record<string,unknown>):QualityIssue|undefined {
 const stem=String(value.stem);
 const criteria=value.type==='short_answer'&&value.rubric&&typeof value.rubric==='object'&&(value.rubric as {criteria?:unknown}).criteria;
 if(Array.isArray(criteria))for(const item of criteria){
  if(!item||typeof item!=='object')continue;
  const c=item as {text?:unknown;sourceQuote?:unknown};
  if(typeof c.sourceQuote!=='string'||typeof c.text!=='string')continue;
  if(hasDuplicatedGlyphs(c.sourceQuote)||/\?{2,}|\uFFFD/.test(c.sourceQuote))return {code:'unreliable_source_text',path:'rubric'};
  if(unsupportedCriterionFormula(c.text,c.sourceQuote))return {code:'unsupported_source_formula',path:'rubric'};
 }

 if(documentMetadataQuestion(stem))return {code:'document_metadata_question',path:'stem'};
 const answer=Array.isArray(value.answer)?value.answer:[];
 const selected=Array.isArray(value.options)?value.options.flatMap(option=>{
  if(!option||typeof option!=='object')return [];
  const row=option as {id?:unknown;text?:unknown};return answer.includes(row.id)&&typeof row.text==='string'?[row.text]:[];
 }):[];
 if([stem,...selected].some(text=>/(?:其|该|上述)[^。；;，,？！?!]{1,20}被自身/.test(text)))return {code:'ambiguous_reflexive_reference',path:'stem'};
 const sources=Array.isArray(value.sources)?value.sources:[];
 const quotes=sources.flatMap(source=>{
  if(!source||typeof source!=='object')return [];
  const row=source as {relation?:unknown;source_quote?:unknown};
  return ['supports_stem','supports_answer'].includes(String(row.relation))&&typeof row.source_quote==='string'?[row.source_quote]:[];
 });
 if(unsupportedSourceFormula(stem,quotes))return {code:'unsupported_source_formula',path:'stem'};
 if(selected.some(text=>allOptions.test(text.trim()))&&Array.isArray(value.options)){
  const concepts=value.options.flatMap(option=>option&&typeof option==='object'&&typeof (option as {text?:unknown}).text==='string'?[(option as {text:string}).text]:[]).filter(text=>!allOptions.test(text.trim()));
  if(concepts.some(concept=>!quotes.some(quote=>normalized(quote).includes(normalized(concept)))))return {code:'unsupported_all_options',path:'sources'};
 }
 const answerQuotes=sources.flatMap(source=>source&&typeof source==='object'&&(source as {relation?:unknown}).relation==='supports_answer'&&typeof (source as {source_quote?:unknown}).source_quote==='string'?[(source as {source_quote:string}).source_quote]:[]);
 // A report of some/many occurrences does not establish a ranking. Require
 // explicit evidence of the degree claimed, including across translations.
 const claims=[stem,...selected,...(value.type==='short_answer'?answer.filter((text):text is string=>typeof text==='string'):[])];
 if(claims.some(text=>frequencyRanking.test(text))&&!answerQuotes.some(quote=>frequencyRanking.test(quote)))return {code:'unsupported_frequency_claim',path:'sources'};
 if(answerQuotes.some(hasDuplicatedGlyphs))return {code:'unreliable_source_text',path:'sources'};
 if(answerQuotes.length&&answerQuotes.every(quote=>answerLabel.test(quote.trim())&&!/[\n。？！?!]/.test(quote.trim().replace(/[。.]$/,'')))){
  if(!quotes.some(quote=>labelHasContext(stem,quote,answerQuotes)))return {code:'answer_label_without_context',path:'sources'};
 }
 if(answerQuotes.length&&answerQuotes.every(headingOnly))return {code:'heading_without_fact_context',path:'sources'};
 if(!causalQuestion.test(stem)&&!selected.some(text=>causalQuestion.test(text)))return;
 // This matcher compares Chinese lexical terms, not translated meaning.
 // Foreign prose remains subject to the exact-quote/source checks upstream.
 if(currentGenerationLocale()!=='zh-CN'||answerQuotes.some(quote=>/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(quote))||!answerQuotes.some(quote=>/\p{Script=Han}/u.test(quote)))return;
 const evidence=sources.flatMap(source=>{
  if(!source||typeof source!=='object')return [];
  const row=source as {relation?:unknown;source_quote?:unknown};
  return row.relation==='supports_answer'&&typeof row.source_quote==='string'?causalEvidence(row.source_quote):[];
 });
 const target=causalTarget(stem);
 const causalClaims=selected.length?selected:[stem];
 for(const claim of causalClaims){
  const cause=causalCause(claim,causalQuestion.test(stem));
  if(!evidence.some(text=>(!target||text.includes(target))&&(!cause||text.includes(cause))))return {code:'unsupported_causal_claim',path:'sources'};
 }
}

/** Literal source-formula fidelity, not symbolic solving or a proof of answer correctness. */
function unsupportedSourceFormula(stem:string,quotes:string[]){
 if(!/(?:资料|原文|原式|例题|例\s*\d|\b(?:source|document|example)\b)/i.test(stem))return false;
 const normalize=(text:string)=>text.replace(/\\(?:left|right|displaystyle)\b/g,'').replace(/\\[dt]frac\b/g,'\\frac').replace(/\\[,;!]|\s/g,'');
 const evidence=quotes.map(normalize);
 for(const op of stem.match(/\\(?:sum|prod|int)(?![A-Za-z])/g)??[])if(!evidence.some(quote=>quote.includes(op)))return true;
 const text=normalize(stem);
 for(const command of text.matchAll(/\\(frac|sqrt)\b/g)){
  let end=command.index!+command[0].length,complete=true;
  for(let group=0;group<(command[1]==='frac'?2:1);group++){
   if(text[end]!=='{'){complete=false;break;}
   let depth=0;
   do{if(text[end]==='{')depth++;else if(text[end]==='}')depth--;end++;}while(depth>0&&end<text.length);
   if(depth){complete=false;break;}
  }
  if(complete&&!evidence.some(quote=>quote.includes(text.slice(command.index!,end))))return true;
 }
 return false;
}

function documentMetadataQuestion(stem:string){
 if(asksAboutHeading(stem)||publicationProvenanceQuestion(stem))return true;
 if(/(?:资料|课件|文档)(?:中|里|按顺序|中按顺序)?列出[^？！?！]{0,140}(?:紧接|下一项|后一项|前一项)/.test(stem))return true;
 if(/(?:资料|原文|文档|笔记|章节|例题|题目|目录).{0,20}(?:题号|页码|第几页|多少页|几道题|几个例题|文件名)/.test(stem))return true;
 // Exercise labels are provenance, not a learning objective. Actual subject classification remains allowed.
 if(/(?:例题?\s*[0-9一二三四五六七八九十]+|第\s*\d+\s*题)[^。？！?!]{0,60}(?:属于|是)[^。？！?!]{0,25}(?:类(?:的)?(?:例题|题目)|计算(?:类)?(?:的)?(?:例题|题目))/.test(stem))return true;
 return /\b(?:example|exercise|problem)\s+\d+.{0,80}\b(?:is|belongs to)\b.{0,45}\b(?:exercise|problem|question|calculation)\b/i.test(stem)
  ||/\b(?:what|which)\b.{0,20}\b(?:title|filename|page number)\b.{0,30}\b(?:document|chapter|section|file)\b|\b(?:document|chapter|section|file)(?:'s)?\s+(?:title|filename|page number)\s*(?:is|was|[:?])/i.test(stem);
}

/** Publication questions still need filtering when a source also has lessons. */
function publicationProvenanceQuestion(stem:string){
 // Treat a request for the course's own identifying fields as metadata, not
 // a lesson about teaching. Multiple fields are unambiguous even without “this”.
 const courseAsset=/(?:课程|课件|教材|讲义|教学资料|学习资料)/.test(stem);
 const identityFields=[
  /(?:课程|课件|教材|讲义|资料)(?:所属的|的)?(?:名称|名字|标题)/,
  /(?:开设|主办|授课|所属|发布|出版)(?:的)?(?:单位|机构|学校|院校|学院)/,
  /(?:授课|主讲|任课)(?:的)?(?:教师|老师|讲师|教授|人员)|(?:教师|老师|讲师|教授)(?:的)?(?:姓名|名字|是谁|哪位)/,
 ].filter(pattern=>pattern.test(stem)).length;
 const currentCourse=/(?:这(?:门|份|个|套)?|该|本|当前|上述|所给)(?:课程|课件|教材|资料|讲义)/.test(stem);
 if(courseAsset&&(identityFields>1||(identityFields===1&&currentCourse&&/(?:什么|哪位|哪家|哪个|哪些|是谁|分别|说明|列出|指出|写出|介绍)/.test(stem))))return true;
 const document=/(?:资料|材料|课件|教材|原文|文档|文件|本文|本书|资源|这门课|该课程|本课程)/.test(stem);
 if(document){
  if(/(?:该|本|这(?:份|个|套)?)(?:学习|教学)?(?:资源|资料|教材|课件|材料|文档|课程)/.test(stem)&&/(?:发布机构|出版机构|出版单位|发布单位|主办单位|授课机构|课程编号|课程代码)/.test(stem)&&/(?:是什么|哪家|是谁|哪个|哪些|何处|什么)/.test(stem))return true;
  if(/(?:课程|课件|这门课)/.test(stem)&&/(?:开课|开设|授课)/.test(stem)&&/(?:学期|年份|学年|哪一年|何年|时间|何时|什么时候)/.test(stem))return true;
  if(/(?:引用|版权|著作权|使用条款|许可协议|授权声明)/.test(stem)&&/(?:网址|网站|链接|地址)/.test(stem))return true;
 }
 const englishDocument=/\b(?:document|materials?|file|article|textbook|resource|course|lecture|class)\b/i.test(stem);
 if(!englishDocument)return false;
 const englishPerson=/\b(?:instructor|lecturer|teacher|professor)\b/i.test(stem),englishInstitution=/\b(?:institution|university|college|school|provider)\b/i.test(stem);
 if(/\b(?:what|which|who|name|list|identify|state)\b/i.test(stem)&&((englishPerson&&englishInstitution)||(/\bthis\s+(?:course|lecture|class|resource|material)\b/i.test(stem)&&(englishPerson||englishInstitution))))return true;
 return /\b(?:this|the)\s+(?:learning\s+|teaching\s+)?(?:resource|document|materials?|course)\b/i.test(stem)&&/\b(?:what|which|who)\b/i.test(stem)&&/(?:\b(?:publisher|course number|course code)\b|\binstitution\b.*\bpublish(?:ed|es)?\b)/i.test(stem)
  ||/\b(?:when|year|semester|term)\b/i.test(stem)&&/\b(?:this|the)\s+(?:course|lecture|class)\b/i.test(stem)&&/\b(?:offered|held|taught|started|semester|term)\b/i.test(stem)
  ||/\b(?:where|url|link|address|website)\b/i.test(stem)&&/\b(?:cit(?:e|ing|ation)|copyright|terms of use|licen[sc](?:e|ing))\b/i.test(stem);
}

function headingOnly(quote:string){
 // OCR can soft-wrap a single cover/section title. Whitespace alone does not
 // turn that heading into supporting factual context.
 const text=quote.replace(/\s+/g,' ').trim();
 return /^(?:第[一二三四五六七八九十百\d]+[章节]|(?:合成)?教学资料\s*[:：])[^。？！?!]+$/.test(text)&&!/(?:F\d+\s*[:：]|答案\s*[:：]|属于)/.test(text);
}

function asksAboutHeading(stem:string){
 // A heading in the premise ("根据…主题，…绿色植物的作用") is not
 // the object being asked about. Match the actual requested metadata instead.
 const asked=stem.split(/[，,。；;]/).at(-1)??stem;
 return /(?:标题|主题|章节|目录)(?:的(?:名称|内容|主题|范围))?(?:范围)?(?:是|为|包括|涵盖|涉及|有哪些|叫什么)/.test(asked)
  ||/(?:涵盖|包含|包括|涉及)(?:的)?(?:主题|章节|内容|范围)/.test(asked)
  ||/(?:概括|总结|描述)(?:了|出)?(?:该|上述|这(?:一|个))?(?:标题|主题|章节|目录)/.test(asked);
}

function labelHasContext(stem:string,quote:string,labels:string[]){
 if(answerLabel.test(quote.trim()))return false;
 const clause=stem.split(/[，,]/).at(-1)??stem;
 const subject=normalized(clause.match(/^(.*?)(?:通常|一般|主要)?(?:属于|是|为)/)?.[1]??clause.replace(/[。？！?!]/g,''));
 if(subject.length<2)return false;
 const terms=labels.map(label=>normalized(label.replace(answerLabel,'').replace(/[()（）\[\]【】。\.]/g,''))).filter(Boolean);
 // A complete factual clause, or the explicitly cited original question and
 // its corresponding answer, supplies the subject missing from a bare label.
 return quote.split(/[。；;]/).some(sentence=>{
  const text=normalized(sentence);
  if(!text.includes(subject))return false;
  if(!terms.some(term=>text.includes(term)))return false;
  return /属于|是|为/.test(text)&&(!/[？?]/.test(text)||/(?:答案|答)[:：]/.test(text));
 });
}

function causalEvidence(quote:string){
 return quote.split(/[。；;？！?!\n]/).flatMap(sentence=>{
  const clauses=sentence.split(/[，,]/).map(normalized).filter(Boolean);
  return clauses.flatMap((clause,index)=>{
   if(!causal.test(clause))return [];
   // Keep explicit connecting words, but do not borrow a target from an
   // unrelated factual clause merely because both appear in one sentence.
   if(/^(?:因为|由于)/.test(clause)&&clauses[index+1])return [clause+','+clauses[index+1]];
   if(/^(?:是因为|是由于|因此|所以)/.test(clause)&&clauses[index-1])return [clauses[index-1]+','+clause];
   return [clause];
  });
 });
}

function causalTarget(stem:string){
 const clause=stem.split(/[，,。；;]/).at(-1)??stem;
 const asked=clause.match(/^(.*?)(?:由(?:什么|哪|何)|取决于|的(?:原因|成因))/)?.[1]
  ??clause.match(/(?:为什么|为何)([^？！?！]+)/)?.[1]
  ??clause.match(/^(.*?)由.+(?:决定|造成|引起)/)?.[1];
 if(!asked)return;
 const property=asked.split('的').at(-1)??asked;
 const term=normalized(property.replace(/^(?:资料中|原文中|根据资料)/,''));
 return term.length>=2?term:undefined;
}

function causalCause(claim:string,asked:boolean){
 const explicit=claim.match(/(?:^|[，,])(?:因为|由于|由)([^，,。；;？！?!]+?)(?:所)?(?:决定|造成|引起|导致)/)?.[1];
 if(explicit)return normalized(explicit);
 if(!asked||/^(?:对|错|正确|错误)$/.test(claim.trim()))return;
 const term=normalized(claim.replace(/^(?:因为|由于|由)/,'').replace(/[。；;？！?!]/g,''));
 return term.length>=2?term:undefined;
}

/** Scoring points explicitly claim their formula is supported by this quote. */
function unsupportedCriterionFormula(text:string,quote:string){
 if(unsupportedSourceFormula('原式 '+text,[quote]))return true;
 const formulas=text.match(/[A-Za-z][A-Za-z0-9_'′]*\s*=\s*[^，,。；;\n（）()]+/g)??[];
 const operators=[[/[-−]/,/[-−]|相反|取反|负|减|negat|subtract|opposite/i],[/[+＋]/,/[+＋]|加|add|sum/i],[/[*×]/,/[*×·]|\\times|乘|product|multipl/i],[/[\/÷]/,/[\/÷]|\\frac|除|比值|ratio|divid|quotient/i]] as const;
 return formulas.some(formula=>operators.some(([operator,evidence])=>operator.test(formula)&&!evidence.test(quote)));
}
