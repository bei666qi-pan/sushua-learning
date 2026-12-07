import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ScriptedModelProvider} from '../src/features/ai/model-provider';
import {createMaterialGenerationPipeline,questionGenerationModelRequest} from '../src/features/questions/question-generation-pipeline';
import {compactGenerationTransport} from '../src/features/ai/compact-generation-transport';
import {anchoredGenerationTransport} from '../src/features/ai/anchored-generation-transport';
import {taskInstructions} from '../src/features/ai/sdk-model-provider';
import type {GroundingSource} from '../src/features/questions/grounding-source-module';
import {bindGeneratedSources} from '../src/features/questions/generated-source-references';

const id=(n:number)=>`01900000-0000-7000-8000-${String(n).padStart(12,'0')}`;
const water='第一章：水的性质。水的化学式是H2O，在标准大气压下，纯水的沸点是一百摄氏度。';
const energy='绿色植物属于生产者，能量沿食物链单向流动。';
const source=(text:string):GroundingSource=>({documentVersionId:id(1),pageId:id(2),blockId:id(3),bbox:[0,0,1,1],sourceQuote:text,sourceHash:'a'.repeat(64)});
function draft(stem:string,quote:string,options:Array<{id:string;text:string}>,answer=['A'],type='single_choice'){
 return {type,stem,options,answer,rubric:{},difficulty:3,cognitive_level:'understand',confidence:.9,sources:['supports_stem','supports_answer'].map(relation=>({document_version_id:id(1),page_id:id(2),block_id:id(3),bbox:[0,0,1,1],source_quote:quote,source_hash:'a'.repeat(64),relation}))};
}
const boiling=draft('在标准大气压下，纯水的沸点由什么决定？',water,[{id:'A',text:'由水的化学式H2O决定'},{id:'B',text:'由外部气压的高低决定'}]);
const factual=draft('在标准大气压下，纯水的沸点是多少？',water,[{id:'A',text:'一百摄氏度'},{id:'B',text:'零摄氏度'}]);
async function generate(text:string,questions:unknown[],questionTypes?:readonly ['short_answer']){
 const model=new ScriptedModelProvider([{object:{questions}}]);const saved:unknown[]=[];
 const result=await createMaterialGenerationPipeline({sources:{async getSources(){return [source(text)];}},model}).generateFromSources({documentVersionId:id(1),maxSourceCharacters:2000,requestedCount:questions.length,questionTypes},[source(text)],{onValidated:async q=>{saved.push(q);}});
 return {result,model,saved};
}

test('document metadata and exercise-title tautologies are not delivered as learning questions', async () => {
  const cases = [
    {text:'例7 求极限。解：上下界均趋于1，由夹逼定理得极限为1。', stem:'资料中“例7 求极限”的题目，属于极限计算类的例题。'},
    {text:'第二章 光合作用。叶绿体是光合作用的主要场所。', stem:'该资料第二章的标题是什么？'},
    {text:'Example 3: Calculate the limit. Both bounds converge to 1.', stem:'Example 3 is a limit calculation exercise.'},
  ];
  for(const item of cases){
    const q=draft(item.stem,item.text,[{id:'A',text:'对'},{id:'B',text:'错'}],['对'],'true_false');
    const {result,saved,model}=await generate(item.text,[q]);
    assert.equal(saved.length,0,item.stem);
    assert.equal(result.rejected[0].code,'document_metadata_question');
    assert.equal(model.requests.length,1,'no extra paid review');
  }
  assert.equal((await generate(water,[factual])).result.status,'succeeded');
});
test('metadata filtering preserves lessons about writing titles and genuine subject classification',async()=>{
 const text='新闻标题的作用是概括主要事实、吸引读者。';
 for(const stem of ['根据资料，新闻标题的作用是什么？','新闻标题有何作用？']){
  const question=draft(stem,text,[{id:'A',text:'概括主要事实、吸引读者'},{id:'B',text:'替代全部正文'}]);
  assert.equal((await generate(text,[question])).result.status,'succeeded',stem);
 }
});
test('publication or citation notice links are not mistaken for subject knowledge',async()=>{
 const notice='For information about citing these teaching materials or the Terms of Use, visit https://example.org/terms.';
 for(const stem of ['根据资料，若需要了解引用这些材料或使用条款的信息，资料给出的网址是？','课件中的版权说明链接是什么？','Where does this document say to find its terms of use?']){
  const {result,saved}=await generate(notice,[draft(stem,notice,[{id:'A',text:'https://example.org/terms'},{id:'B',text:'https://example.org/about'}])]);
  assert.deepEqual(result.rejected,[{index:0,code:'document_metadata_question'}],stem);assert.equal(saved.length,0);
 }
 const license='知识共享许可中的署名条件要求使用者标明作者。';
 assert.equal((await generate(license,[draft('根据资料，知识共享许可的署名条件要求使用者做什么？',license,[{id:'A',text:'标明作者'},{id:'B',text:'禁止转载'}])])).result.status,'succeeded');
 const web='使用 HTTPS 访问网站时，浏览器会校验服务器证书的有效性。';
 assert.equal((await generate(web,[draft('根据资料，访问 HTTPS 网站时浏览器会检查什么？',web,[{id:'A',text:'服务器证书的有效性'},{id:'B',text:'显示器的分辨率'}])])).result.status,'succeeded');
});
test('course publication dates are not the learning objective',async()=>{
 const notice='Introduction to Biology\nSpring 2022\nOpen teaching materials.';
 for(const stem of ['根据所给资料，这门课程的开课学期是哪个？','课件中该课程在哪一年开设？','When was this course offered?']){
  const {result,saved}=await generate(notice,[draft(stem,notice,[{id:'A',text:'Spring 2022'},{id:'B',text:'Fall 2023'}])]);
  assert.deepEqual(result.rejected,[{index:0,code:'document_metadata_question'}],stem);assert.equal(saved.length,0);
 }
 const subject='秋季学期的学习计划应先设定目标，再安排每周进度。';
 const q=draft('制定秋季学期的学习计划时，应先做什么？',subject,[{id:'A',text:'设定目标'},{id:'B',text:'放弃计划'}]);
 assert.equal((await generate(subject,[q])).result.status,'succeeded');
});
test('the origin and course number of the supplied learning resource are not practice content',async()=>{
 const notice='OpenCourse Institute\nBIO 101: Introduction to Biology\nSpring 2022\nTerms of use: example.org/terms.';
 for(const stem of ['该学习资源的发布机构与课程编号是什么？','这份课件的出版单位是哪家？','Which institution published this learning resource?','What is the course number of this material?']){
  const {result,saved}=await generate(notice,[draft(stem,notice,[{id:'A',text:'OpenCourse Institute，BIO 101'},{id:'B',text:'Example Institute，BIO 201'}])]);
  assert.deepEqual(result.rejected,[{index:0,code:'document_metadata_question'}],stem);assert.equal(saved.length,0);
 }
 const subject='课程编号制度有助于学生根据学科和层次识别不同课程。';
 const q=draft('根据资料，课程编号制度有什么作用？',subject,[{id:'A',text:'帮助识别不同课程'},{id:'B',text:'取代所有教学内容'}]);
 assert.equal((await generate(subject,[q])).result.status,'succeeded');
});
test('course cover identity is not a learning objective, while teaching methods remain usable',async()=>{
 const cover='二进制攻防原理和实践\n复旦大学 计算与智能创新学院\n戴嘉润\n2026/6/17';
 for(const stem of ['请说明二进制攻防课程所属的课程名称、开设单位以及授课教师。','本课件的主讲教师和所属机构分别是什么？','Who is the instructor and which institution offers this course?']){
  const q=draft(stem,cover,[{id:'A',text:'课程名称、开设单位和教师'},{id:'B',text:'其他信息'}]);
  const {result,saved}=await generate(cover,[q]);
  assert.deepEqual(result.rejected,[{index:0,code:'document_metadata_question'}],stem);assert.equal(saved.length,0);
 }
 const short={...draft('请说明二进制攻防课程所属的课程名称、开设单位以及授课教师。',cover,[],['课程名称、开设单位和教师'],'short_answer'),rubric:{criteria:[{id:'institution',text:'开设单位为复旦大学计算与智能创新学院',sourceQuote:'复旦大学 计算与智能创新学院'}]}};
 assert.deepEqual((await generate(cover,[short],['short_answer'])).result.rejected,[{index:0,code:'document_metadata_question'}]);
 for(const stem of ['二进制攻防原理和实践这一课程名称与授课教师信息在同一份资料材料中出现。','资料中给出了「二进制攻防原理和实践」这一课程名称、开设单位与授课教师信息。']){
  const q=draft(stem,cover,[],['对'],'true_false');assert.deepEqual((await generate(cover,[q])).result.rejected,[{index:0,code:'document_metadata_question'}],stem);
 }
 const lesson='课程设计中，教师使用形成性评价了解学生的掌握情况，并据此调整教学。';
 const useful=draft('教师如何利用形成性评价调整课程教学？',lesson,[{id:'A',text:'了解学生掌握情况并调整教学'},{id:'B',text:'取消全部反馈'}]);
 assert.equal((await generate(lesson,[useful])).result.status,'succeeded');
});
test('publication questions are rejected even when the same source contains actual teaching material',async()=>{
 const text='Example University\nBIO 101 Introduction to Biology\nFall 2022\nTerms of use: https://example.org/terms\n细胞膜控制物质进出细胞。';
 for(const stem of ['该学习资源的发布机构与课程编号是什么？','这门课程的开课学期是哪个？','资料的使用条款网址是什么？']){
  const {result}=await generate(text,[draft(stem,text,[{id:'A',text:'Fall 2022'},{id:'B',text:'Spring 2023'}])]);
  assert.deepEqual(result.rejected,[{index:0,code:'document_metadata_question'}],stem);
 }
 const factual=draft('细胞膜的作用是什么？',text,[{id:'A',text:'控制物质进出细胞'},{id:'B',text:'存储遗传信息'}]);
 assert.equal((await generate(text,[factual])).result.questions.length,1);
});
test('generation instructions warn against negating unsupported cases in true-false questions',()=>{
 const request=questionGenerationModelRequest(1,[source(water)]);
 assert.match(taskInstructions(request),/不能因为原文只说明某条件下成立就断言其他条件下不成立/);
});
test('grounded subjective questions retain their reference answer and evidence-based criteria',async()=>{
 const text='夹逼定理要求上下界收敛到同一个极限；只有单侧有界不能推出数列收敛。';
 const question={...draft('应用夹逼定理时，上下界需要满足什么条件？',text,[],['上下界必须收敛到同一个极限。'],'short_answer'),rubric:{criteria:[{id:'same-limit',text:'指出上下界均收敛到同一个极限',sourceQuote:'上下界收敛到同一个极限'}]}};
 const {result,saved,model}=await generate(text,[question],['short_answer']);
 assert.equal(result.status,'succeeded');assert.deepEqual(saved,[question]);assert.equal(model.requests.length,1);
 const invalid={...question,rubric:{criteria:[{id:'invented',text:'错误得分点',sourceQuote:'原文没有的关系'}]}};
 assert.equal((await generate(text,[invalid],['short_answer'])).result.rejected[0].code,'insufficient_short_answer_rubric');
});
test('questions claiming to reproduce a source formula cannot change its numerator or invent a sum',async()=>{
 const text='原式为 $\\frac{i}{n^{2}+n+i}$，对各项作放缩后可求极限。';
 const options=[{id:'A',text:'1/2'},{id:'B',text:'1'}];
 for(const formula of ['\\frac{i^{2}}{n^{2}+n+i}','\\sum_{i=1}^{n}\\frac{i}{n^{2}+n+i}']){
  const {result,saved}=await generate(text,[draft(`资料中的原式 ${formula} 的极限为？`,text,options)]);
  assert.equal(saved.length,0);assert.equal(result.rejected[0].code,'unsupported_source_formula');
 }
 const preserved=draft('资料中的原式 $\\dfrac {i}{n^{2}+n+i}$ 需要采用什么方法？',text,[{id:'A',text:'放缩'},{id:'B',text:'直接判定为零'}]);
 assert.equal((await generate(text,[preserved])).result.status,'succeeded','spacing and fraction presentation do not change the source formula');
});

test('a fact about H2O and a boiling point cannot support a causal answer',async()=>{
 const {result,model,saved}=await generate(water,[boiling]);
 assert.equal(result.status,'failed_validation');assert.deepEqual(result.rejected,[{index:0,code:'unsupported_causal_claim'}]);
 assert.equal(saved.length,0);assert.equal(model.requests.length,1,'local refusal never adds a paid review');
});
test('an unrelated causal sentence cannot make a water-property claim supported',async()=>{
 const text=water+'光照增强使植物生长加快。';
 const {result}=await generate(text,[{...boiling,sources:boiling.sources.map(s=>({...s,source_quote:text}))}]);
 assert.deepEqual(result.rejected,[{index:0,code:'unsupported_causal_claim'}]);
});
test('an unrelated causal clause in the same sentence cannot justify a boiling-point answer',async()=>{
 const text='水的沸点是一百摄氏度，温度升高导致蒸发速度加快。';
 const question=draft('水的沸点由什么决定？',text,[{id:'A',text:'温度'},{id:'B',text:'光照'}]);
 const {result}=await generate(text,[question]);assert.deepEqual(result.rejected,[{index:0,code:'unsupported_causal_claim'}]);
});
test('quality rejection preserves a factual sibling and does not rewrite either candidate',async()=>{
 const before=JSON.stringify([boiling,factual]);const {result,saved,model}=await generate(water,[boiling,factual]);
 assert.equal(result.status,'partially_succeeded');assert.deepEqual(result.questions,[factual]);assert.deepEqual(saved,[factual]);
 assert.equal(JSON.stringify([boiling,factual]),before);assert.equal(model.requests.length,1);
});
test('an explicit causal relationship with the named cause remains publishable',async()=>{
 const text='外部气压决定纯水的沸点，气压降低会使沸点降低。';
 const question=draft('纯水的沸点由什么决定？',text,[{id:'A',text:'由外部气压决定'},{id:'B',text:'由光照决定'}]);
 const {result}=await generate(text,[question]);assert.equal(result.status,'succeeded');assert.deepEqual(result.questions,[question]);
 const connected='由于外部气压降低，纯水的沸点降低。';
 const connectedQuestion=draft('纯水的沸点为什么降低？',connected,[{id:'A',text:'外部气压降低'},{id:'B',text:'光照增强'}]);
 assert.equal((await generate(connected,[connectedQuestion])).result.status,'succeeded');
});
test('explicit composition and structure are factual relationships, not causal claims',async()=>{
 const cases=[
  {text:'细胞膜由磷脂和蛋白质组成。',stem:'细胞膜由什么组成？',correct:'磷脂和蛋白质'},
  {text:'植物细胞由细胞壁、细胞膜、细胞质和细胞核等部分构成。',stem:'植物细胞由哪些部分构成？',correct:'细胞壁、细胞膜、细胞质和细胞核'},
  {text:'该塑料瓶由聚乙烯这种材料制作。',stem:'塑料瓶由什么制作？',correct:'聚乙烯'},
 ];
 for(const c of cases){
  const question=draft(c.stem,c.text,[{id:'A',text:c.correct},{id:'B',text:'其他材料'}]);
  const {result}=await generate(c.text,[question]);assert.equal(result.status,'succeeded',c.stem);assert.deepEqual(result.questions,[question]);
 }
});
test('a nested possessive and passive reflexive does not describe a clear energy flow',async()=>{
 const question=draft('在食物链中，绿色植物作为生产者，其能量可被自身逆向利用。',energy,[],['错'],'true_false');
 const {result,saved}=await generate(energy,[question]);assert.deepEqual(result.rejected,[{index:0,code:'ambiguous_reflexive_reference'}]);assert.equal(saved.length,0);
});
test('a named actor and direct factual question do not forbid all reflexive language',async()=>{
 const text='绿色植物将自身合成的有机物用于呼吸作用。';
 const question=draft('绿色植物能将自身合成的有机物用于呼吸作用。',text,[],['对'],'true_false');
 const {result}=await generate(text,[question]);assert.equal(result.status,'succeeded');
 const direct=draft('食物链中的能量流动是单向的。',energy,[],['对'],'true_false');
 assert.equal((await generate(energy,[direct])).result.status,'succeeded');
});
const docTitle='合成教学资料：水、光合作用与食物\n链\nF01 H2O';
const docTopics=draft('根据标题“水、光合作用与食物链”，该教学资料涵盖的主题范围是？',docTitle,[{id:'A',text:'光合作用'},{id:'B',text:'食物链'},{id:'C',text:'水的循环'},{id:'D',text:'上述全部主题'}],['D']);
const producerLabel='答案： （生产者）';
const docOriginal='生A.态系统中绿色植物通常属于哪一类生物？\nB. 分解者\nC. 初级消费者\nD. 生产者\n次级C消费者\n答案： （生产者）';
const docProducer=draft('在生态系统中，绿色植物通常属于生产者。',producerLabel,[{id:'A',text:'对'},{id:'B',text:'错'}],['对'],'true_false');
test('the exact DOC all-topics answer cannot add a water-cycle topic absent from its selected quote',async()=>{
 const {result,saved}=await generate(docTitle,[docTopics]);
 assert.deepEqual(result.rejected,[{index:0,code:'document_metadata_question'}]);assert.equal(saved.length,0);
});
test('all-topics evidence cannot combine water with a separate reference to cycling',async()=>{
 const text=docTitle+'。能量不能循环利用。';
 const question={...docTopics,sources:docTopics.sources.map(s=>({...s,source_quote:text}))};
 assert.deepEqual((await generate(text,[question])).result.rejected,[{index:0,code:'document_metadata_question'}]);
});
test('all-options factual answers still require every actual option to be supported',async()=>{
 const text='植物生长需要水、光照和无机盐。';
 const options=[{id:'A',text:'水'},{id:'B',text:'光照'},{id:'C',text:'有机盐'},{id:'D',text:'上述全部'}];
 const question=draft('植物生长需要哪些条件？',text,options,['D']);
 assert.deepEqual((await generate(text,[question])).result.rejected,[{index:0,code:'unsupported_all_options'}]);
 const valid={...question,options:options.map(o=>o.id==='C'?{...o,text:'无机盐'}:o)};
 assert.equal((await generate(text,[valid])).result.status,'succeeded');
});
test('the exact DOC answer-only label cannot establish the green-plant producer relationship',async()=>{
 const {result,saved}=await generate(docOriginal,[docProducer]);
 assert.deepEqual(result.rejected,[{index:0,code:'answer_label_without_context'}]);assert.equal(saved.length,0);
});
test('an unrelated complete quote cannot supply the subject missing from an answer label',async()=>{
 const other='光合作用的主要场所是叶绿体。';const text=docOriginal+'\n'+other;
 const question={...docProducer,sources:docProducer.sources.map(s=>s.relation==='supports_stem'?{...s,source_quote:other}:s)};
 assert.deepEqual((await generate(text,[question])).result.rejected,[{index:0,code:'answer_label_without_context'}]);
});
test('an answer label may coexist with the explicitly cited original question and corresponding answer',async()=>{
 const question={...docProducer,sources:docProducer.sources.map(s=>s.relation==='supports_stem'?{...s,source_quote:docOriginal}:s)};
 assert.equal((await generate(docOriginal,[question])).result.status,'succeeded');
 const fact='生态系统中的绿色植物通常属于生产者。';
 const direct={...docProducer,sources:docProducer.sources.map(s=>s.relation==='supports_stem'?{...s,source_quote:fact}:s)};
 assert.equal((await generate(docOriginal+'\n'+fact,[direct])).result.status,'succeeded');
});
test('the actual DOCX title-only reference cannot support a factual water-role question',async()=>{
 const title='合成教学资料：水、光合作用与食物链';
 const question=draft('在“水→光合作用→食物链”这一过程中，水所起的关键作用是：',title,[{id:'A',text:'为光合作用提供必需的原料之一'},{id:'B',text:'作为光合作用唯一的能量来源'}]);
 assert.deepEqual((await generate(title,[question])).result.rejected,[{index:0,code:'heading_without_fact_context'}]);
 const topics=draft('标题涵盖哪些主题？',title,[{id:'A',text:'水、光合作用与食物链'},{id:'B',text:'动物分类'}]);
 assert.deepEqual((await generate(title,[topics])).result.rejected,[{index:0,code:'document_metadata_question'}]);
});
const newDocTitle='合成教学资料：水、光合作用与食物\n链';
const newDocRoleStem='根据“水、光合作用与食物链”这一主题，下列哪项最准确地概括了绿色植物在食物链中的作用？';
const newDocRoleOptions=[{id:'A',text:'绿色植物是食物链的消费者'},{id:'B',text:'绿色植物是食物链的生产者'},{id:'C',text:'绿色植物是食物链的分解者'},{id:'D',text:'绿色植物与食物链无关'}];
test('the exact new DOC soft-wrapped cover cannot support a plant-role claim introduced by its theme',async()=>{
 const question=draft(newDocRoleStem,newDocTitle,newDocRoleOptions,['B']);
 const before=JSON.stringify(question);const {result,saved,model}=await generate(newDocTitle,[question]);
 assert.deepEqual(result.rejected,[{index:0,code:'heading_without_fact_context'}]);assert.equal(saved.length,0);
 assert.equal(JSON.stringify(question),before);assert.equal(model.requests.length,1,'refusal adds no paid review');
});
test('a title mention in a factual question is not a question about the title itself',async()=>{
 for(const stem of [newDocRoleStem,'根据该标题，绿色植物在食物链中起什么作用？','根据第四章食物链章节，绿色植物在食物链中起什么作用？']){
  const title=newDocTitle.replace('\n','');
  assert.deepEqual((await generate(title,[draft(stem,title,newDocRoleOptions,['B'])])).result.rejected,[{index:0,code:'heading_without_fact_context'}],stem);
 }
 const wrappedChapter='第三章 食物\n链';
 assert.deepEqual((await generate(wrappedChapter+'\n合成资料包括练习和示例。',[draft('绿色植物在食物链中起什么作用？',wrappedChapter,newDocRoleOptions,['B'])])).result.rejected,[{index:0,code:'heading_without_fact_context'}]);
});
test('soft-wrapped title questions are filtered while multiline facts and original QA remain usable',async()=>{
 const topics=[
  '根据标题“水、光合作用与食物链”，该教学资料涵盖的主题范围是？',
  '这一资料的主题是什么？',
  '下列哪项概括了该标题的主题？',
 ];
 for(const stem of topics){assert.deepEqual((await generate(newDocTitle,[draft(stem,newDocTitle,[{id:'A',text:'水、光合作用与食物链'},{id:'B',text:'人体消化'}])])).result.rejected,[{index:0,code:'document_metadata_question'}],stem);}
 const fact=newDocTitle+'\nF09：生态系统中的绿色植物通常属于生产者。';
 assert.equal((await generate(fact,[draft(newDocRoleStem,fact,newDocRoleOptions,['B'])])).result.status,'succeeded');
 const qa='第四章 原题练习\n绿色植物进行光合作用的主要场所是什么？\nA. 叶绿体\nB. 细胞核\nC. 液泡\nD. 细胞壁\n答案：A（叶绿体）';
 assert.equal((await generate(qa,[draft('在原题练习中，绿色植物进行光合作用的主要场所是哪里？',qa,[{id:'A',text:'叶绿体'},{id:'B',text:'细胞核'}])])).result.status,'succeeded');
});
function referenced(quote:string,other=quote){return {sources:[{source_id:'s1',source_quote:quote,relation:'supports_stem'},{source_id:'s1',source_quote:other,relation:'supports_answer'}]};}
function boundQuotes(d:unknown){return (d as {sources:Array<{source_quote:string;block_id:string}>}).sources;}
test('the actual PDF clipped consumer/arrow citation retains the same sent block containing the energy fact',()=>{
 const text='第三章 食物链\nF09：生态系统中的绿色植物通常属于生产者。\nF10：能量沿食物链单向流动，不能循环利用。\nF11：以植物为食的食草动物通常属于初级消费者。\nF12：食物链箭头从被捕食者指向捕食者，例如草 → 兔 → 狐。\nSynthetic teaching fixture. No user data.';
 const quote='F11：以植物为食的食草动物通常属于初级消费者。\nF12：食物链箭头从被捕食者指向捕食者，例如草 → 兔 → 狐。';
 const original=referenced(quote);const before=JSON.stringify(original);
 const refs=boundQuotes(bindGeneratedSources(original,[source(text)]));
 assert.ok(refs.every(r=>r.source_quote===text));assert.ok(refs.every(r=>r.block_id===id(3)));assert.equal(JSON.stringify(original),before);
});
test('the actual XLSX clipped question and next question retain the same sent markdown with the explicit 100 answer',()=>{
 const text='| 编号 | 教学内容 |\n| --- | --- |\n| 1 | 在标准大气压下，纯水的沸点是多少？ |\n| 2 | A. 0 摄氏度 |\n| 3 | B. 50 摄氏度 |\n| 4 | C. 100 摄氏度 |\n| 5 | D. 200 摄氏度 |\n| 6 | 答案：C（100 摄氏度） |\n| 7 | 绿色植物进行光合作用的主要场所是什么？ |\n| 8 | A. 叶绿体 |\n| 9 | B. 细胞核 |';
 const raw=referenced('| 编号 | 教学内容 |\n| --- | --- |\n| 1 | 在标准大气压下，纯水的沸点是多少？ |','| 7 | 绿色植物进行光合作用的主要场所是什么？ |\n| 8 | A. 叶绿体 |\n| 9 | B. 细胞核 |');
 const refs=boundQuotes(bindGeneratedSources(raw,[{...source(text),sourceRepresentation:'markdown'}]));
 assert.ok(refs.every(r=>r.source_quote===text));
});
test('a referenced answer label retains original QA context only from its own sent source',()=>{
 const refs=boundQuotes(bindGeneratedSources(referenced(producerLabel),[source(docOriginal)]));
 assert.ok(refs.every(r=>r.source_quote===docOriginal));
});
test('context retention cannot heal forged excerpts or borrow an unsent or different block',()=>{
 const sent=source('第三章 食物链\nF11：食草动物属于初级消费者。');
 const other={...source(energy),blockId:id(4)};
 const refs=boundQuotes(bindGeneratedSources(referenced('F11：食草动物属于初级消费者。','不存在的引用'),[sent,other]));
 assert.equal(refs[0].source_quote,sent.sourceQuote);assert.equal(refs[1].source_quote,'不存在的引用');
 assert.ok(refs.every(r=>r.block_id===id(3)));assert.ok(refs.every(r=>!r.source_quote.includes('单向流动')));
});
test('a bounded long source retains complete local sentences and never joins separate sent fragments',()=>{
 const local='在标准大气压下，纯水的沸点是一百摄氏度。';
 const text='无关背景。'.repeat(500)+local+'后续背景。'.repeat(500);
 const refs=boundQuotes(bindGeneratedSources(referenced('沸点是一百摄氏度'),[source(text)]));
 assert.ok(refs.every(r=>r.source_quote===local));assert.ok(refs.every(r=>r.source_quote.length<=2000&&text.includes(r.source_quote)));
 const a=source('水的化学式是H2O。'),b=source('纯水的沸点是一百摄氏度。');
 const raw={sources:[{source_id:'s1',source_quote:a.sourceQuote,relation:'supports_stem'},{source_id:'s1',source_quote:a.sourceQuote,relation:'supports_answer'},{source_id:'s2',source_quote:b.sourceQuote,relation:'supports_answer'}]};
 const separate=boundQuotes(bindGeneratedSources(raw,[a,b]));
 assert.equal(separate.length,3,'two non-overlapping model-visible fragments must stay separate');
 assert.ok(separate.every(r=>r.source_quote===a.sourceQuote||r.source_quote===b.sourceQuote));
});
test('standard, compact, anchored generation and requested grounding review share the evidence constraint',()=>{
 const s=source(water);s.chunkId='b'.repeat(64);s.generationItems=[{id:'c'.repeat(64),chunkId:s.chunkId,angle:'understand',ordinal:0}];
 const request=questionGenerationModelRequest(1,[s]);
 const instructions=[taskInstructions(request),compactGenerationTransport(request)!.instructions,anchoredGenerationTransport(request)!.instructions,
  taskInstructions({schemaVersion:1,taskType:'question.validate',responseSchema:{},input:{groundingReview:true}})];
 for(const text of instructions){assert.match(text,/因果/);assert.match(text,/并列/);assert.match(text,/指代/);assert.match(text,/主体/);assert.match(text,/每个.*选项/);assert.match(text,/答案标签/);}
 const originals=taskInstructions({schemaVersion:1,taskType:'question.validate',responseSchema:{},input:{originalAnswers:true}});
 assert.match(originals,/可以用学科知识推理解题/,'original answer completion retains its existing contract');
});

test('Chinese questions grounded in foreign-language prose are not rejected by a Chinese lexical causal matcher',async()=>{
 for(const text of ['Mass determines inertia. Speed does not determine inertia.','Die Masse bestimmt die Trägheit. Die Geschwindigkeit bestimmt sie nicht.']){
  const question=draft('惯性由什么决定？',text,[{id:'A',text:'质量'},{id:'B',text:'速度'}]);
  const {result,saved}=await generate(text,[question]);
  assert.equal(result.status,'succeeded');assert.deepEqual(saved,[question]);
 }
});

test('frequency rankings cannot be inferred from an ordinary occurrence or a common mistake',async()=>{
 const text='Many students forget to state the ranges of functions.';
 const cases=[
  '求函数表达式时，最容易出错的环节是忘记写出值域。',
  'What is the most common mistake when giving a function expression?',
  '写出函数表达式时，出现频率最高的错误是什么？',
 ];
 for(const stem of cases){
  const q=draft(stem,text,[{id:'A',text:'忘记写出值域'},{id:'B',text:'写出值域'}]);
  const {result,saved}=await generate(text,[q]);
  assert.equal(saved.length,0,stem);assert.equal(result.rejected[0].code,'unsupported_frequency_claim');
 }
 const direct=draft('求函数表达式时，还需要写出什么？',text,[{id:'A',text:'值域'},{id:'B',text:'学校名称'}]);
 assert.equal((await generate(text,[direct])).result.status,'succeeded');
 const ranked='The most common mistake is forgetting the range.';
 const supported=draft('What is the most common mistake?',ranked,[{id:'A',text:'Forgetting the range'},{id:'B',text:'Stating the range'}]);
 assert.equal((await generate(ranked,[supported])).result.status,'succeeded');
});
