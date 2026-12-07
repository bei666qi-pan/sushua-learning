
import {useUiText} from '@/i18n/text';
import {useDisplayTimeZone} from '@/i18n/time-zone';
import React from 'react';
import Link from 'next/link';
import type { WrongQuestion } from './wrong-question-read-module';
import { SourceDisclosure } from '../quiz/practice-sources';
import {Button} from '@/components/ui/button';
import {MoreMenu} from '@/components/study/primitives';
import {ChevronDown} from 'lucide-react';

const correctness = { correct: '答对', incorrect: '答错', partial: '部分正确', ungraded: '尚未判分' };
const attribution = { learner: '自己记录', rule: '规则判断', ai: 'AI 推测' };

export function WrongQuestionCard({ item, practiceEnabled = false, variantsEnabled=false }: { item: WrongQuestion; practiceEnabled?: boolean;variantsEnabled?:boolean }) {
 const uiText = useUiText(), timeZone = useDisplayTimeZone();

  return <article className="review-wrong-row">
    <div className="review-wrong-meta">
      <span>{uiText('答错 {v0} 次',{v0:item.wrongCount})}</span>
      <span>{uiText('最近：{v0}',{v0:uiText(correctness[item.lastCorrectness])})}</span>
    </div>
    <h2>{item.stem}</h2>
    <details className="review-record-details"><summary><ChevronDown aria-hidden="true"/>{uiText("记录详情")}</summary>
    {item.chapter && <p>{uiText("章节：")}{item.chapter}</p>}
    {item.concepts.length > 0 && <p>{uiText("相关概念：")}{item.concepts.map(concept=>concept.name).join('、')}</p>}
    {item.latestError && <p>
      {uiText(attribution[item.latestError.source])}：{item.latestError.type}
      {item.latestError.source === 'ai' && <>{uiText("（AI 建议，请结合实际作答判断）")}</>}
    </p>}
    <p>{uiText("最近错误：")}<time dateTime={item.lastWrongAt}>{new Date(item.lastWrongAt).toLocaleString(uiText.locale,{timeZone,hour12:false})}</time></p>
    </details>
    <div className="review-wrong-actions">
     {practiceEnabled && <Button asChild variant="outline"><Link href={`/practice/${encodeURIComponent(item.workspaceId)}?version=${encodeURIComponent(item.questionVersionId)}`}>{uiText("再练一次")}</Link></Button>}
     {(practiceEnabled||variantsEnabled)&&<Link href={`/question-review/${encodeURIComponent(item.questionVersionId)}`} className="study-text-link">{uiText("查看解析")}</Link>}
     <SourceDisclosure versionId={item.questionVersionId} label={uiText("来源")}/>
     {variantsEnabled&&<MoreMenu label={uiText("更多错题操作")}><Link href={`/question-review/${encodeURIComponent(item.questionVersionId)}#variant`}>{uiText("生成变式题")}</Link></MoreMenu>}
    </div>
  </article>;
}
