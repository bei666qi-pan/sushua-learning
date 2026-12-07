'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {AiActivity} from '@/components/ui/ai-activity';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {queueTimeLabel,type QueueStatus} from '@/features/capacity/queue-status';

/** Saved server work and a live browser request have different leave guarantees. */
export function QueueNotice({saved=true,chat=false,fileSaved=false,onCancel,queue,embedded=false,stale=false,elapsedLabel,readyCount=0,learnHref,onPractice}:{saved?:boolean;chat?:boolean;fileSaved?:boolean;onCancel?:()=>void;queue?:QueueStatus;embedded?:boolean;stale?:boolean;elapsedLabel?:string;readyCount?:number;learnHref?:string;onPractice?:()=>void}){
 const uiText = useUiText();

 const people=queue?.aheadPeople,tasks=queue?.aheadTasks;
 const scheduled=queue?.reason==='scheduled';
 const showPeople=people!=null&&(people>0||tasks===0);
 const ahead=showPeople?people:tasks;
 const estimate=stale?null:queue?.estimate;
 const description=stale?'正在重新连接，已有内容会保留。':scheduled?'进度会自动保存，可稍后回来':readyCount>0?'其余内容已排队，完成后会自动加入。':saved?'已保存，可稍后回来查看。':chat?'保持页面打开，轮到后会自动回答。':fileSaved?'文件已保存，请保持页面打开，空闲后自动开始整理。':'文件仍在本机，请保持页面打开，空闲后自动上传。';
 return <AiActivity variant="content" state={stale?'reconnecting':scheduled?'running':'queued'} className={cn('queue-notice',embedded&&'queue-notice-embedded')}
  label={readyCount>0?uiText("已有 {v0} 道题，可以先练习", {v0: String(readyCount)}):stale?uiText("正在重新连接"):scheduled?uiText("正在准备"):saved?uiText("已排队，空闲后继续处理"):chat?uiText("正在排队"):fileSaved?uiText("文件已保存，正在等候整理"):uiText("正在等候上传名额")}
  detail={description} facts={<>{elapsedLabel&&<span className="queue-notice-elapsed" aria-hidden="true">{elapsedLabel}</span>}
   {queue&&!scheduled&&<>
    <dl className="queue-notice-metrics" aria-label={uiText("排队情况")}>
     <div><dt>{stale?uiText("上次排队情况"):showPeople?uiText("前方约"):uiText("前方任务")}</dt><dd>{ahead==null?<span className="queue-notice-unknown">{uiText("正在等候")}</span>:<><strong>{ahead}</strong><span>{showPeople?uiText("人"):uiText("个")}</span></>}</dd></div>
     <div><dt>{uiText("预计等待")}</dt><dd className="queue-notice-time">{queueTimeLabel(estimate)}</dd></div>
    </dl>
    {stale&&<p className="queue-notice-note">{uiText("连接恢复后会更新")}{saved?uiText("，已保存的任务不会丢失。"):'。'}</p>}
   </>}
   </>} actions={(onCancel||embedded&&saved)?<div className="queue-notice-actions">{embedded&&saved&&(learnHref?<Button asChild><a href={learnHref} onClick={onPractice}>{uiText("开始练习")}</a></Button>:<Button variant="outline" asChild><a href="/home">{uiText("先学其他内容")}</a></Button>)}{onCancel&&<Button variant="ghost" onClick={onCancel}>{chat?uiText("取消等待"):uiText("停止等候")}</Button>}</div>:undefined}/>;
}
