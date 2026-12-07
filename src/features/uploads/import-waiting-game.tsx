'use client';
import {useUiText} from '@/i18n/text';
import React from 'react';
import {WaitingRunner} from './waiting-runner';
import type {ImportSession} from './import-session';
import type {PreparationView} from '../learning/preparation';
export type ImportGameProgress={value?:PreparationView;error?:string;courseState?:'processing'|'complete'|'partial'|'failed';courseNotesReady?:boolean};
/** One game per batch: changing files or processing results must not restart play. */
export function ImportWaitingGame({session,progress,busy,onCancel}:{session:ImportSession;progress:Record<string,ImportGameProgress>;busy:boolean;onCancel?:()=>void}){
 const uiText=useUiText();
 const rows=session.items.map(item=>({item,...progress[item.id]}));
 const readableNote=rows.find(row=>row.value?.notes?.href)?.value?.notes;
 const readyCount=rows.reduce((total,row)=>total+(row.value?.readyCount??0),0);
 const transferring=rows.some(({item})=>['queued','uploading'].includes(item.status));
 const courseNotesReady=rows.some(row=>row.courseNotesReady);
 const active=rows.filter(({item,value,courseState})=>(['queued','uploading','uploaded'].includes(item.status)||(item.status==='submitted'&&(item.deferPreparation?!courseState||courseState==='processing':!value||(['waiting','running'].includes(value.state)||['queued','running'].includes(value.notes?.state??''))))));
 const processing=active.length>0;
 const incomplete=rows.some(({item,value,courseState})=>['failed','needs-file'].includes(item.status)||['failed','partial'].includes(courseState??'')||(value&&(['failed','partial','paused'].includes(value.state)||['failed','cancelled'].includes(value.notes?.state??''))));
 const state=processing?'processing':incomplete?readyCount||readableNote||courseNotesReady?'partial':'failed':'complete';
 const disconnected=rows.some(({item,error})=>item.status==='submitted'&&!!error);
 const queued=!disconnected&&processing&&active.every(({item,value})=>
  (item.status!=='submitted'&&item.capacityWaiting===true)||
  (item.status==='submitted'&&['waiting','running'].includes(value?.state??'')&&value?.notes?.state!=='running'&&value?.queue?.reason==='capacity'));
 const queue=queued?active.find(row=>row.value?.queue?.reason==='capacity')?.value?.queue:undefined;
 const message=readableNote&&!readyCount?'总结笔记已可阅读':readyCount?'练习已就绪':processing&&disconnected?'任务已提交，暂时无法读取进度':queued?'当前繁忙，正在排队，空闲后自动继续':transferring?'正在上传资料':processing?'正在整理资料':incomplete?'部分资料未完成，请查看下方进度并重试':courseNotesReady?'整理结果可查看':'资料已整理完成';
 return <div className="v2-panel unified-import-game"><WaitingRunner footer={null} filename={session.items.length===1?session.items[0].name:uiText('本次导入 {v0} 份资料',{v0:session.items.length})} message={message} state={state} readyCount={readyCount} canLeave={!busy&&!transferring} queued={queued} queue={queue} fileSaved={rows.every(row=>!!row.item.upload)} stale={disconnected} onCancelWait={onCancel}/></div>;
}
