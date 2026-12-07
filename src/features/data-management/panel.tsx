'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';import Link from 'next/link';
import {useRouter} from 'next/navigation';
import {Info} from 'lucide-react';
import {Button} from '@/components/ui/button';import {FieldSet,FieldLegend,FieldGroup,Field,FieldLabel} from '@/components/ui/field';
import {SectionHeading,CourseError,CourseLoading} from '@/features/courses/common';import {courseRequest} from '@/features/courses/client';import type {CourseSummary} from '@/features/courses/library';
import {submitDataOperation} from './client';import {DataOperationRows,useDataOperations} from './operations';

const lastExportKey=(learnerId:string)=>`sushua:data-export:${learnerId}`;
export function DataManagementPanel(){
 const uiText = useUiText();

 const router=useRouter();
 const [includeSources,setIncludeSources]=useState(false),[currentId,setCurrentId]=useState<string>();
 const [courses,setCourses]=useState<CourseSummary[]>([]),[selected,setSelected]=useState<string[]>([]),[all,setAll]=useState(true),[kind,setKind]=useState<'notes'|'records'>('notes'),[loading,setLoading]=useState(true),[submittingNow,setSubmittingNow]=useState(false),[notice,setNotice]=useState('');
 const {overview,error,setError,busy,load,retry,download}=useDataOperations(currentId);
 const submitting=useRef(false),pending=useRef<{fingerprint:string;id:string}|null>(null);
 useEffect(()=>{if(location.hash==='#operations'){router.replace('/account/operations');return;}let live=true;Promise.all([courseRequest<{items:CourseSummary[]}>(''),load()]).then(([c,d])=>{if(!live)return;setCourses(c.items);const pre=new URLSearchParams(location.search).get('course');if(pre&&c.items.some(c=>c.id===pre)){setAll(false);setSelected([pre]);}try{const id=sessionStorage.getItem(lastExportKey(d.learnerId));const op=d.items.find(item=>item.id===id);if(op&&op.kind!=='delete'&&op.state!=='expired'&&(!op.expiresAt||new Date(op.expiresAt).getTime()>Date.now()))setCurrentId(op.id);}catch{/* The export remains available in account history. */}}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[load,router,setError]);
 async function submit(e:React.FormEvent){e.preventDefault();if(submitting.current||!all&&!selected.length)return;submitting.current=true;setSubmittingNow(true);setError('');
  const input={kind,scope:all?'all' as const:'selected' as const,courseIds:all?[]:selected,confirmation:'',...(includeSources?{includeSources:true}:{})};const fingerprint=JSON.stringify(input);if(pending.current?.fingerprint!==fingerprint)pending.current={fingerprint,id:crypto.randomUUID()};
  try{const result=await submitDataOperation(input,pending.current.id);pending.current=null;setCurrentId(result.id);if(overview?.learnerId)try{sessionStorage.setItem(lastExportKey(overview.learnerId),result.id);}catch{/* The server retains the operation. */}setNotice('导出已开始，离开页面不会中断处理。');await load();}catch(e){setError((e as Error).message);}finally{submitting.current=false;setSubmittingNow(false);}}
 const current=overview?.items.find(op=>op.id===currentId);
 return <main className="v2-page v2-data-page"><SectionHeading title={uiText("学习数据")}/><CourseError message={uiText.error(error)}/>
 {loading?<CourseLoading/>:<form onSubmit={submit} className="v2-data-form"><FieldGroup>
  <FieldSet><FieldLegend>{uiText("导出内容")}</FieldLegend><div className="v2-data-options">
   <label><input type="radio" name="export-kind" checked={kind==='notes'} onChange={()=>setKind('notes')}/><span><strong>{uiText("笔记")}</strong><small>{uiText("Word 与 Markdown，按课程整理")}</small></span></label>
   <label><input type="radio" name="export-kind" checked={kind==='records'} onChange={()=>setKind('records')}/><span><strong>{uiText("完整学习记录")}</strong><small>{uiText("含笔记、题目、作答、闪卡、计划与批注")}</small></span></label>
  </div></FieldSet>
  <FieldSet><FieldLegend>{uiText("课程范围")}</FieldLegend><Field orientation="horizontal" className="v2-data-all"><input id="export-all" type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/><FieldLabel htmlFor="export-all">{uiText("全部课程")}<span className="v2-data-archived">{uiText("含已归档")}</span></FieldLabel></Field>
   {!all&&<div className="v2-data-course-selection">{courses.length?courses.map(c=><label key={c.id}><input type="checkbox" checked={selected.includes(c.id)} onChange={e=>setSelected(previous=>e.target.checked?[...previous,c.id]:previous.filter(id=>id!==c.id))}/><span>{c.title}{c.archived?uiText(" · 已归档"):''}</span></label>):<p>{uiText("暂无课程，可选择全部课程导出个人学习记录。")}</p>}</div>}
  </FieldSet>
  <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={includeSources} onChange={event=>setIncludeSources(event.target.checked)}/>{uiText("附带来源")}</label>
  <div className="v2-data-guidance"><Info aria-hidden="true"/><p>{uiText("仅包含已保存的数据，不含原始课件、音视频和未同步的本地草稿。")}<br/>{uiText("文件生成后保留 24 小时。")}</p></div>
  <div className="v2-actions"><Button type="submit" disabled={busy||submittingNow||!all&&!selected.length}>{submittingNow?uiText("正在处理…"):uiText("开始导出")}</Button><Button variant="ghost" asChild><Link href="/courses">{uiText("管理课程")}</Link></Button></div>
  {notice&&<p className="v2-data-notice" role="status">{notice}</p>}
 </FieldGroup></form>}
 {current&&<section className="v2-data-current" aria-labelledby="data-current-title"><h2 id="data-current-title">{uiText("本次导出")}</h2><DataOperationRows operations={[current]} busy={busy} onRetry={retry} onDownload={download}/></section>}
 </main>;
}
