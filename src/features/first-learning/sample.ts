import type {NoteNode,CourseSource} from '@/features/courses/model';
import type {StudyQuestionData} from '@/features/quiz/study-model';

// Original, reviewed teaching example. Versioned separately from personal learning data.
export const SAMPLE_VERSION='correlation-v1';
export const STARTER_IMPORT_HREF='/upload?entry=starter&method=file&mode=material&action=add&returnTo=%2Fhome';
export const SAMPLE_TITLE='相关，不一定是因果';
export const SAMPLE_SOURCE=`假设我们发现：天气越热，一个街区的冰淇淋销量越高，游泳馆的入场人数也越多。两个数量一起变化，说明它们可能存在相关关系，但不能仅凭这一点断定“吃冰淇淋让人想游泳”，也不能断定“游泳让人想吃冰淇淋”。

在这个例子里，气温可能同时影响购买冰淇淋和去游泳的意愿。气温就是需要考虑的第三个因素。判断因果关系，需要进一步的证据，例如比较温度相近时两者的变化，并考虑其他可能的解释。记住：一起变化是观察到的现象，谁导致谁则需要另外验证。`;
const paragraph=(text:string):NoteNode=>({type:'paragraph',content:[{type:'text',text}]});
export const SAMPLE_NOTE:NoteNode={type:'doc',content:[
 {type:'heading',attrs:{level:2},content:[{type:'text',text:'把「一起变化」和「谁导致谁」分开'}]},
 {type:'bulletList',content:[
  {type:'listItem',content:[paragraph('相关：冰淇淋销量和游泳人数一起增加。')]},
  {type:'listItem',content:[paragraph('另一种解释：气温升高，可能同时影响两者。')]},
  {type:'listItem',content:[paragraph('结论：仅凭相关，还不能确定因果。')]},
 ]},
 {type:'blockquote',content:[paragraph('看到两个现象一起变化，先问：有没有第三个因素？')]},
]};
export const SAMPLE_SOURCES:CourseSource[]=[{id:'starter-source',documentVersionId:SAMPLE_VERSION,title:'相关与因果 · 示例原文',page:1,text:SAMPLE_SOURCE}];
export const SAMPLE_QUESTION:StudyQuestionData={
 id:'starter-question',versionId:SAMPLE_VERSION,type:'single',
 stem:'冰淇淋销量和游泳馆入场人数同时增加。仅凭这条记录，最稳妥的判断是？',
 options:[
  {value:'A',label:'吃冰淇淋会让人更想游泳'},
  {value:'B',label:'游泳会让人更想买冰淇淋'},
  {value:'C',label:'可能都受气温影响，还不能确定因果'},
 ],
 answer:['C'],explanation:'气温可能同时影响两者。观察到一起变化，并不足以判断谁导致谁。',
};

const EN_SOURCE = `Suppose that on hotter days, a neighborhood sells more ice cream and more people visit its swimming pool. The two numbers change together, suggesting a correlation. This alone does not show that eating ice cream makes people want to swim, or that swimming makes people want to buy ice cream.

Temperature may influence both activities. It is a third factor to consider. Establishing causation requires more evidence, such as comparing the activities on days with similar temperatures and considering other explanations. Remember: changing together is an observation; what causes what needs a separate test.`;
const EN_NOTE: NoteNode = {type:'doc',content:[
 {type:'heading',attrs:{level:2},content:[{type:'text',text:'Separate correlation from causation'}]},
 {type:'bulletList',content:[
  {type:'listItem',content:[paragraph('Correlation: ice cream sales and swimming attendance rise together.')]},
  {type:'listItem',content:[paragraph('Another explanation: warmer weather may influence both.')]},
  {type:'listItem',content:[paragraph('Conclusion: correlation alone does not establish causation.')]},
 ]},
 {type:'blockquote',content:[paragraph('When two things change together, ask: could a third factor explain both?')]},
]};
export function learningSample(locale: string) {
 const other:Record<string,{title:string;source:string;heading:string;points:string[];tip:string;sourceTitle:string;stem:string;options:string[];explanation:string}>={
  'zh-Hant':{title:'相關不等於因果',source:'假設天氣越熱，社區裡賣出的冰淇淋越多，游泳池的入場人數也越多。這兩個數字一起變化，表示它們可能相關，但不能因此認定吃冰淇淋會讓人想游泳，或游泳會讓人想買冰淇淋。\n\n氣溫可能同時影響這兩種活動。要確認因果關係，需要更多證據，並考慮其他可能的解釋。',heading:'分開「一起變化」和「誰導致誰」',points:['相關：冰淇淋銷量和游泳人數一起增加。','另一種解釋：氣溫升高可能同時影響兩者。','結論：僅憑相關，還不能確定因果。'],tip:'看到兩個現象一起變化，先問：有沒有第三個因素？',sourceTitle:'相關與因果 · 示例原文',stem:'冰淇淋銷量和游泳池入場人數同時增加。僅憑這個觀察，最穩妥的判斷是？',options:['吃冰淇淋會讓人更想游泳','游泳會讓人更想買冰淇淋','兩者可能都受氣溫影響，還不能確定因果'],explanation:'氣溫可能同時影響兩者。觀察到一起變化，不足以判斷誰導致誰。'},
  ja:{title:'相関関係と因果関係は違う',source:'暑い日に、ある地域ではアイスクリームの売上とプールの利用者数がどちらも増えるとします。二つが一緒に変化していても、アイスを食べると泳ぎたくなる、または泳ぐとアイスを買いたくなるとは限りません。\n\n気温という第三の要因が両方に影響している可能性があります。因果関係を確かめるには、他の説明も考慮し、さらに証拠を集める必要があります。',heading:'相関と因果を分けて考える',points:['相関：アイスの売上とプール利用者数が一緒に増える。','別の説明：気温の上昇が両方に影響する可能性がある。','結論：相関だけでは因果関係は分からない。'],tip:'二つが一緒に変わるときは、第三の要因がないか考えよう。',sourceTitle:'相関と因果・サンプル資料',stem:'アイスの売上とプールの利用者数が同時に増えました。この観察だけから言えることは？',options:['アイスを食べると泳ぎたくなる','泳ぐとアイスを買いたくなる','気温が両方に影響している可能性があり、因果関係は分からない'],explanation:'気温が両方に影響している可能性があります。一緒に変化しただけでは因果関係は分かりません。'},
  ko:{title:'상관관계와 인과관계는 다릅니다',source:'더운 날에는 한 동네의 아이스크림 판매량과 수영장 이용자 수가 함께 증가한다고 가정해 봅시다. 두 수치가 함께 변해도 아이스크림을 먹어서 수영하고 싶어지거나, 수영해서 아이스크림을 사고 싶어진다고 단정할 수는 없습니다.\n\n기온이라는 제3의 요인이 두 활동에 모두 영향을 줄 수 있습니다. 인과관계를 확인하려면 다른 설명을 살피고 추가 증거를 모아야 합니다.',heading:'상관관계와 인과관계 구분하기',points:['상관관계: 아이스크림 판매량과 수영장 이용자 수가 함께 증가합니다.','다른 설명: 기온 상승이 두 활동에 모두 영향을 줄 수 있습니다.','결론: 상관관계만으로는 인과관계를 알 수 없습니다.'],tip:'두 현상이 함께 변한다면 제3의 요인이 있는지 먼저 생각해 보세요.',sourceTitle:'상관관계와 인과관계 · 예시 자료',stem:'아이스크림 판매량과 수영장 이용자 수가 함께 증가했습니다. 이 관찰만으로 내릴 수 있는 판단은?',options:['아이스크림을 먹으면 수영하고 싶어진다','수영하면 아이스크림을 사고 싶어진다','기온이 둘 다에 영향을 줄 수 있으며 인과관계는 확인되지 않았다'],explanation:'기온이 두 활동에 모두 영향을 줄 수 있습니다. 함께 변한다는 사실만으로 인과관계를 알 수는 없습니다.'},
  es:{title:'Correlación no significa causalidad',source:'Supongamos que, en los días calurosos, aumentan tanto las ventas de helados como las visitas a la piscina de un barrio. Que ambas cifras cambien juntas no demuestra que comer helado haga que la gente quiera nadar, ni que nadar la lleve a comprar helado.\n\nLa temperatura podría influir en ambas actividades. Para establecer una relación causal hace falta más evidencia y considerar otras explicaciones.',heading:'Distingue correlación y causalidad',points:['Correlación: las ventas de helados y las visitas a la piscina aumentan juntas.','Otra explicación: el calor podría influir en ambas.','Conclusión: la correlación por sí sola no demuestra causalidad.'],tip:'Cuando dos cosas cambian juntas, pregunta si hay un tercer factor.',sourceTitle:'Correlación y causalidad · Fuente de ejemplo',stem:'Las ventas de helados y las visitas a la piscina aumentan a la vez. ¿Qué podemos concluir solo con esta observación?',options:['Comer helado hace que la gente quiera nadar','Nadar hace que la gente quiera comprar helado','La temperatura podría influir en ambas; no se ha demostrado causalidad'],explanation:'La temperatura podría influir en ambas actividades. Que cambien juntas no demuestra una relación causal.'},
 };
 if (locale === 'zh-CN') return {title:SAMPLE_TITLE,source:SAMPLE_SOURCE,note:SAMPLE_NOTE,sources:SAMPLE_SOURCES,question:SAMPLE_QUESTION};
 const local=other[locale];
 if(local){
  const note:NoteNode={type:'doc',content:[{type:'heading',attrs:{level:2},content:[{type:'text',text:local.heading}]},{type:'bulletList',content:local.points.map(point=>({type:'listItem',content:[paragraph(point)]}))},{type:'blockquote',content:[paragraph(local.tip)]}]};
  return {title:local.title,source:local.source,note,sources:[{...SAMPLE_SOURCES[0],title:local.sourceTitle,text:local.source}],question:{...SAMPLE_QUESTION,stem:local.stem,options:local.options.map((label,index)=>({value:['A','B','C'][index],label})),explanation:local.explanation}};
 }
 return {title:'Correlation is not causation',source:EN_SOURCE,note:EN_NOTE,
  sources:[{...SAMPLE_SOURCES[0],title:'Correlation and causation · Sample source',text:EN_SOURCE}],
  question:{...SAMPLE_QUESTION,stem:'Ice cream sales and swimming pool attendance both rise. What can we safely conclude from this observation alone?',options:[
   {value:'A',label:'Eating ice cream makes people want to swim'},
   {value:'B',label:'Swimming makes people want to buy ice cream'},
   {value:'C',label:'Temperature may affect both; causation is not established'},
  ],explanation:'Temperature may influence both activities. Observing them change together does not establish that one causes the other.'},
 };
}
