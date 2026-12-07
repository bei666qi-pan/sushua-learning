'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {AICheckButton} from '../courses/ai-check-panel';
import React,{useEffect,useState} from 'react';
import {ReviewLayout} from '@/components/study/review-layout';
import {QuestionConfirmationPanel} from './question-confirmation-panel';
import {PracticeSources} from '../quiz/practice-sources';
import {VariantPanel} from './variant-panel';
import {originalDisplayText} from '../learning/original-display';
import {unresolvedOriginalVisual} from '../learning/original-structure';

type Review={reviewed?:boolean;id:string;workspaceId:string;learnerId:string;versionId:string;origin:string;parentQuestionId:string|null;status:string;stem:string;answer:string[];options:{id:string;text:string}[];rubric?:unknown;explanation:string|null;answerValidation?:'agreed'|'disagreed'|'manual_review_required'};
export function QuestionReviewPanel({versionId,variantsEnabled=false,batch=[],returnTo}:{versionId:string;variantsEnabled?:boolean;batch?:string[];returnTo?:string}) {
  return <ReviewContent returnTo={returnTo} batch={batch} key={versionId} versionId={versionId} variantsEnabled={variantsEnabled}/>;
}
function ReviewContent({versionId,variantsEnabled,batch,returnTo}:{versionId:string;variantsEnabled:boolean;batch:string[];returnTo?:string}) {
 const uiText = useUiText();

  const position=batch.indexOf(versionId);
  const nextVersion=position>=0?batch[position+1]:undefined;
  const reviewHref=(id:string)=>`/question-review/${id}?batch=${batch.join(',')}${returnTo?`&returnTo=${encodeURIComponent(returnTo)}`:""}`;
  const [question,setQuestion]=useState<Review|null>(null);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      setLoading(true);setError('');setQuestion(null);
      try {
        const response=await fetch(`/api/v1/question-versions/${versionId}/review`,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
        if(!response.ok) throw new Error(response.status===404?'题目不可核对或没有编辑权限。':'读取失败，请重试。');
        const body=await response.json();const data=body?.data;
        if(body?.meta?.schema_version!=='sushua.api.v1'||!uuid(body?.meta?.learner_id)||!data||data.versionId!==versionId||!uuid(data.id)||!uuid(data.workspaceId)
          ||typeof data.stem!=='string'||!['draft','ready'].includes(data.status)||!Array.isArray(data.answer)||!data.answer.every((v:unknown)=>typeof v==='string')
          ||!Array.isArray(data.options)||!data.options.every((v:unknown)=>v&&typeof v==='object'&&'id' in v&&typeof v.id==='string'&&'text' in v&&typeof v.text==='string')
          ||(data.explanation!==null&&typeof data.explanation!=='string')
          ||(data.answerValidation!=null&&!['agreed','disagreed','manual_review_required'].includes(data.answerValidation))) throw new Error('核对数据不完整，请重试。');
        if(!controller.signal.aborted) setQuestion({...data,learnerId:body.meta.learner_id,...(data.answerValidation?{answerValidation:data.answerValidation}:{})});
      }catch(caught){if(!controller.signal.aborted) setError(caught instanceof Error?caught.message:'读取失败，请重试。');}
      finally{if(!controller.signal.aborted) setLoading(false);}
    }
    void load();return ()=>controller.abort();
  },[versionId,revision]);
  return <main className="study-shell study-review-page">
    <a href={returnTo??"/workspaces"} className="study-secondary-link review-back">← {returnTo?uiText("返回学习"):uiText("返回学习记录")}</a>
    <header className="review-page-heading"><div><h1>{uiText("题目核对")}</h1><p>{uiText("对照原文检查答案，核对后保存记录。")}</p></div>
    {position>=0&&<nav aria-label={uiText("本组题目核对")} className="review-sequence">
      <span className="text-ink-soft">{uiText("第")}{position+1} / {batch.length} {uiText("题")}</span>
      {position>0&&<a className="inline-flex min-h-11 items-center text-pine underline" href={reviewHref(batch[position-1])}>{uiText("上一题")}</a>}
    </nav>}</header>
    {loading?<p className="mt-6" role="status" aria-busy="true">{uiText("正在读取待核对题目…")}</p>:null}
    {error?<p role="alert" className="mt-6">{uiText.error(error)}</p>:null}
    {error?<button className="my-4 min-h-11 text-pine underline" onClick={()=>setRevision(value=>value+1)}>{uiText("重新读取核对状态")}</button>:null}
    {question?<ReviewLayout source={<PracticeSources key={versionId} versionId={versionId} autoLoad/>}><article className="space-y-5 review-question">
      <div className="review-question-meta"><span>{question.origin==='variant'?uiText("AI 相似题"):question.origin==='ai'?uiText("AI 生成题"):uiText("资料题目")}</span><span className={question.reviewed?'reviewed':''}>{question.reviewed?uiText("已核对"):uiText("待核对")}</span></div>
      {question.answerValidation==='disagreed'||question.answerValidation==='manual_review_required'?<p className="review-answer-notice" role="status">{question.answerValidation==='disagreed'?uiText("AI 复核发现答案可能有误，请仔细对照原文。"):uiText("这道题的答案需要进一步核对。")}</p>:null}
      <AICheckButton workspaceId={question.workspaceId} learnerId={question.learnerId} target={{kind:'question',id:question.id,version:versionId}} onApplied={value=>{const applied=(value as {applied?:{result?:{version?:{id?:string}}}})?.applied;const next=applied?.result?.version?.id;if(next)window.location.assign(reviewHref(next));}}/>
      <h2 className="whitespace-pre-wrap text-xl">{originalDisplayText(question.stem)}</h2>
      <ul className="review-options">{question.options.map(option=><li key={option.id}><span>{option.id}</span><p>{originalDisplayText(option.text)}</p></li>)}</ul>
      <section className="review-answer" aria-label={uiText("参考答案")}><h3>{uiText("参考答案")}</h3><p className="review-answer-value">{question.answer.join('、')}</p>{question.explanation?<p className="review-explanation">{question.explanation}</p>:null}</section>
      {unresolvedOriginalVisual(question.rubric)?<p role="status">{uiText("题目中的图形或相关材料尚未完整，请查看原资料。")}</p>:!question.reviewed&&<QuestionConfirmationPanel questionId={question.id} questionVersionId={versionId} alreadyLearnable={question.status==='ready'}
        onConfirmed={()=>setQuestion(current=>current?.versionId===versionId?{...current,status:'ready',reviewed:true}:current)}/>}{question.status==='ready'&&<>
        {question.reviewed?<p role="status" className="review-saved">{uiText("✓ 核对记录已保存")}</p>:<p className="review-optional">{uiText("核对是可选的，这道题也可以直接练习。")}</p>}
        <div className="review-next-actions">
          {nextVersion?<a className={question.reviewed?'study-button':'study-outline-button'} href={reviewHref(nextVersion)}>{uiText("继续核对下一题")}</a>:position>=0?<a className={question.reviewed?'study-button':'study-outline-button'} href={returnTo??`/practice/${question.workspaceId}`}>{returnTo?uiText("返回学习"):uiText("进入题库刷题")}</a>:null}
          <a className="study-secondary-link" href={`/practice/${question.workspaceId}?version=${versionId}&from=review`}>{position>=0?uiText("先刷这一题"):uiText("开始练习")}</a>
        </div>
        {variantsEnabled?<VariantPanel learnerId={question.learnerId} workspaceId={question.workspaceId} questionId={question.id} parentVersionId={versionId}/>:null}
      </>}
    </article></ReviewLayout>:null}
  </main>;
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
