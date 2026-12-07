export const SUBJECTS = ['计算机','数学','语文','外语','物理','化学','生物','历史','地理','政治','经济管理','法律','医学','工程技术','其他'] as const;
export const STAGES = ['小学','初中','高中','大学','职业学习','通识'] as const;
export const BRAND_TAG = '速刷';
export type Catalog = {
  displayTitle: string;
  subjects: string[];
  tags: string[];
  stages: string[];
  grade: {stage: '小学'|'初中'|'高中'; from: number; to: number} | null;
};
export type CatalogStatus = 'pending'|'running'|'ready'|'paused'|'failed';
import type {Locale} from '@/i18n/locale';
export type BankLanguage = Locale|'unknown';
export type PublicBank = {contentLanguage?:BankLanguage;slug:string;title:string;question_count?:number;displayTitle?:string;subjects?:string[];tags?:string[];stages?:string[];grade?:Catalog['grade'];catalogStatus?:CatalogStatus};
export type CatalogFilters = {q?:string;subject?:string;stage?:string;page?:number;pageSize?:number};
export type CatalogPage = {banks:PublicBank[];total:number;page:number;pageSize:number};
export const CATALOG_VERSION = 1;
const HAN_TEXT=/\p{Script=Han}/u;

function hasChineseText(value:string):boolean{return HAN_TEXT.test(value);}
function usesChineseExpression(value:string):boolean {
 const han=value.match(/\p{Script=Han}/gu)?.length??0;
 const prose=value
  .replace(/\b(?:JavaScript|TypeScript|Node\.?js|NodeJsRestful|Java|Python|Matlab|Simulink|Laplace|Petri|Cookie|Session|Web\s*Service|RESTful)\b/gi,'')
  .replace(/\b[A-Z]{2,10}\b/g,'');
 const latin=prose.match(/[A-Za-z]/g)?.length??0;
 // One short technical abbreviation may accompany a real Chinese phrase, but
 // appending "练习" to an English title is not a Chinese name.
 return han>0&&han+1>=latin;
}

/** 公开题库的用户可见名称与知识标签必须使用中文表达；技术缩写只能作为中文表达的一部分。 */
export function hasChineseCatalogLabels(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 return typeof v.displayTitle==='string'&&usesChineseExpression(v.displayTitle)
  &&Array.isArray(v.tags)&&v.tags.every(tag=>typeof tag==='string'&&(tag===BRAND_TAG||usesChineseExpression(tag)));
}

function text(value:unknown,max:number):string {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max||/[<>\u0000-\u001f\u007f]/.test(value))throw Error('invalid_catalog_text');
  return value.trim();
}
function strings(value:unknown,max:number,allowed?:readonly string[]):string[]{
  if(!Array.isArray(value)||value.length>max)throw Error('invalid_catalog_list');
  const result=value.map(v=>text(v,20));
  if(new Set(result).size!==result.length||result.some(v=>allowed&&!allowed.includes(v)))throw Error('invalid_catalog_values');
  return result;
}
export function parseCatalog(value:unknown, language:BankLanguage='unknown'):Catalog {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_catalog');
  const v=value as Record<string,unknown>;
  const displayTitle=text(v.displayTitle,40);
  if(/https?:|www\.|\.(pdf|docx?|xlsx?|txt)\b/i.test(displayTitle))throw Error('invalid_catalog_title');
  const subjects=strings(v.subjects,15,SUBJECTS),tags=strings(v.tags,4),stages=strings(v.stages,6,STAGES);
  if((language==='unknown'||language==='zh-CN')&&(!usesChineseExpression(displayTitle)||tags.some(tag=>tag!==BRAND_TAG&&!usesChineseExpression(tag))))throw Error('catalog_labels_must_be_chinese');
  if(!subjects.length)throw Error('invalid_catalog_subjects');
  let grade:Catalog['grade']=null;
  if(v.grade!==null){
    if(!v.grade||typeof v.grade!=='object')throw Error('invalid_catalog_grade');
    const g=v.grade as NonNullable<Catalog['grade']>;
    const max={小学:6,初中:3,高中:3}[g.stage];
    if(!max||!stages.includes(g.stage)||!Number.isInteger(g.from)||!Number.isInteger(g.to)||g.from<1||g.to<g.from||g.to>max)throw Error('invalid_catalog_grade');
    grade={stage:g.stage,from:g.from,to:g.to};
  }
  return withBrandTag({displayTitle,subjects,tags,stages,grade});
}
/** 公开题库广场品牌标签：规则强制写入，不占用模型编造空间。知识点最多保留 3 个。 */
export function withBrandTag(catalog:Catalog):Catalog{
  const knowledge=catalog.tags.filter(t=>t!==BRAND_TAG).slice(0,3);
  return {...catalog,tags:[BRAND_TAG,...knowledge]};
}
export function stageLabel(bank:Pick<PublicBank,'grade'|'stages'>,translate:(text:string,values?:Record<string,string|number>)=>string=(text,values)=>values?(text==='第 {v0} 年级'?`${values.v0}年级`:text.replace('{v0}',String(values.v0))):text):string {
  const g=bank.grade;
  const stages=(bank.stages??[]).map(s=>g?.stage===s?`${translate(s)}${translate('第 {v0} 年级',{v0:`${g.from}${g.to===g.from?'':`–${g.to}`}`})}`:translate(s));
  return stages.length?translate('适用阶段：{v0}',{v0:stages.join(translate('、'))}):translate('适用阶段待确认');
}
export function publicBankDisplayTitle(bank:Pick<PublicBank,'title'|'displayTitle'|'catalogStatus'|'contentLanguage'>):string{
 if(bank.contentLanguage&&bank.contentLanguage!=='unknown'&&bank.contentLanguage!=='zh-CN')return bank.displayTitle||bank.title;
 if(bank.displayTitle&&hasChineseText(bank.displayTitle))return bank.displayTitle;
 if(hasChineseText(bank.title))return bank.title;
 return bank.catalogStatus==='ready'?'公开题库':'题库名称整理中';
}
export function catalogFilters(params:URLSearchParams):CatalogFilters {
  return {q:params.get('q')??'',subject:params.get('subject')??'',stage:params.get('stage')??'',page:Number(params.get('page')??1),pageSize:Number(params.get('pageSize')??24)};
}

const SUBJECT_RULES: Array<{re:RegExp;subject:(typeof SUBJECTS)[number];tag?:string}> = [
  {re:/会计|审计|银行|金融|证券|基金|保险|经济|cma|cpa|fineval/i,subject:'经济管理',tag:'财会金融'},
  {re:/民法|刑法|法学|法律|司法|logiqa|jec-qa/i,subject:'法律',tag:'逻辑推理'},
  {re:/中医|医学|药学|护理|病理/i,subject:'医学'},
  {re:/计算机视觉|机器学习|深度学习|人工智能|模式识别|图像处理/i,subject:'计算机',tag:'视觉智能'},
  {re:/操作系统|数据结构|计算机|网络|编程|互联网/i,subject:'计算机'},
  {re:/信号分析|信号处理|自动控制|控制理论|模拟电路|数字电路/i,subject:'工程技术',tag:'电路信号'},
  {re:/生物|biology/i,subject:'生物'},
  {re:/化学|chemistry/i,subject:'化学'},
  {re:/物理|physics/i,subject:'物理'},
  {re:/计算方法|数值分析|线性代数|高等数学|微积分|数学|math|ape210k|cmath|aqua-rat/i,subject:'数学',tag:'应用题'},
  {re:/语文|chinese/i,subject:'语文'},
  {re:/英语|english|sat[-_]?en|外语/i,subject:'外语'},
  {re:/历史|history/i,subject:'历史'},
  {re:/地理|geography/i,subject:'地理'},
  {re:/政治|politics|马克思/i,subject:'政治'},
  {re:/工程|机械|电子|电路/i,subject:'工程技术'},
];

function clipCatalogTitle(title:string):string {
  const cleaned=title
    .replace(/APE210K|CMATH|agieval|FinEval|M3KE/gi,'')
    .replace(/第\s*\d+\s*\/\s*\d+\s*部分/g,'')
    .replace(/[（(]\s*\d+\s*\/\s*\d+\s*[）)]/g,'')
    .replace(/\b(test|train|dev|p\d+)\b/gi,'')
    .replace(/[-_]+/g,' ')
    .replace(/\s+/g,' ')
    .trim() || title.trim();
  const named:Record<string,string>={
    'gaokao biology':'高考生物练习','gaokao chemistry':'高考化学练习','gaokao chinese':'高考语文练习',
    'gaokao english':'高考英语练习','gaokao geography':'高考地理练习','gaokao history':'高考历史练习',
    'gaokao mathqa':'高考数学练习','gaokao physics':'高考物理练习','gaokao politics':'高考政治练习',
    'logiqa zh':'逻辑推理练习','logiqa en':'逻辑推理练习','sat en':'SAT 英语练习',
  };
  const key=cleaned.toLowerCase().replace(/[（(].*$/,'').replace(/\s+/g,' ').trim();
  const mapped=named[key] ?? (cleaned.endsWith('练习')?cleaned:`${cleaned}练习`);
  const chars=[...mapped.replace(/\s+/g,' ').trim()];
  return chars.slice(0,40).join('') || '综合练习';
}

/** 文件名/资料库标题足够明确时走规则分类，不阻塞投放等模型。不确定则返回 null 交给 AI。 */
export function ruleCatalog(title:string):Catalog|null {
  const source=String(title??'').normalize('NFKC');
  if(!source.trim())return null;
  const subjects:Array<(typeof SUBJECTS)[number]>=[];
  const tags:string[]=[];
  for(const rule of SUBJECT_RULES){
    if(!rule.re.test(source))continue;
    if(!subjects.includes(rule.subject))subjects.push(rule.subject);
    if(rule.tag&&!tags.includes(rule.tag))tags.push(rule.tag);
    if(subjects.length>=2)break;
  }
  if(!subjects.length)return null;
  const stages:Array<(typeof STAGES)[number]>=[];
  let grade:Catalog['grade']=null;
  if(/小学|ape210k|cmath/i.test(source)){
    stages.push('小学');
    const gradeHit=source.match(/([1-6])\s*年级/);
    grade=gradeHit?{stage:'小学',from:Number(gradeHit[1]),to:Number(gradeHit[1])}:{stage:'小学',from:1,to:6};
  }else if(/初中|junior/i.test(source))stages.push('初中');
  else if(/高考|gaokao|高中|sat/i.test(source)){
    stages.push('高中');
    if(/高考|gaokao/i.test(source))grade={stage:'高中',from:3,to:3};
  }else if(/大学|college|本科|华科|HUST|学期/i.test(source))stages.push('大学');
  else if(/职业|资格|驾照|驾驶/i.test(source))stages.push('职业学习');
  if(/华科|HUST/i.test(source)&&!tags.includes('华科AIA'))tags.unshift('华科AIA');
  const displayTitle=clipCatalogTitle(source);
  if(/https?:|www\.|\.(pdf|docx?|xlsx?|txt)\b/i.test(displayTitle))return null;
  const result=withBrandTag({displayTitle,subjects,tags,stages,grade});
  return hasChineseCatalogLabels(result)?result:null;
}
