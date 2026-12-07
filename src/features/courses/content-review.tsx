'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useId,useMemo,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {createPortal} from 'react-dom';
import {PlusCircle,Layers3,RotateCcw,Headphones,ArrowLeft,ArrowRight,ChevronUp,SlidersHorizontal,X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {LoadingState} from '@/components/ui/loading-state';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {ReviewPanel} from '../flashcards/review-panel';
import {useCourseRead} from './use-course-read';
import {noteSourceVersions} from './materials-model';
import {reviewScopeQuery,sameReviewScope,type ReviewScope} from './review-scope';
import type {ContentReviewSummary} from './content-review-model';
import type {CourseSource} from './model';

const CourseFlashcards=dynamic(()=>import('./flashcards').then(module=>module.CourseFlashcards),{loading:()=> <LoadingState label="正在读取生成设置…"/>});
const CourseAudio=dynamic(()=>import('./audio').then(module=>module.CourseAudio));
const AudioPlayer=dynamic(()=>import('./audio-player').then(module=>module.AudioPlayer));
const WrongQuestionPanel=dynamic(()=>import('../wrong-questions/wrong-question-panel').then(module=>module.WrongQuestionPanel));
const SourceReviewPanel=dynamic(()=>import('../documents/source-review-panel').then(module=>module.SourceReviewPanel));
type Mode='flashcards'|'wrong'|'audio';
type Choice={key:string;mode?:Mode;queue:'due'|'new'};

function ScopeSelect({label,value,onChange,items}:{label:string;value:string;onChange:(value:string)=>void;items:Array<{id:string;title:string}>}){
 return <Select value={value} onValueChange={onChange}><SelectTrigger className="content-review-scope" aria-label={label}><SelectValue/></SelectTrigger><SelectContent className="content-review-scope-options"><SelectGroup>{items.map(item=><SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}</SelectGroup></SelectContent></Select>;
}

export function ContentReviewWorkspace({scope:initialScope,learnerId,onSource,initialMode='hub',audioId,controlsTarget,onPractice}:{onPractice?:()=>void;scope:ReviewScope;learnerId:string;onSource?:(source:CourseSource)=>void;initialMode?:Mode|'hub';audioId?:string;controlsTarget?:HTMLElement|null}){
 const uiText = useUiText();

 const [source,setSource]=useState<CourseSource>(),[content,setContent]=useState(initialScope.contentId??''),[section,setSection]=useState(initialScope.sectionId??'');
 const [result,setResult]=useState<{key:string;data:ContentReviewSummary}>(),[choice,setChoice]=useState<Choice>();
 const [startRequested,setStartRequested]=useState(false),[preparing,setPreparing]=useState<Mode>(),[documentId,setDocumentId]=useState('');
 const [reviewRound,setReviewRound]=useState(0);
 const preparationId=useId();
 const focusPreparation=useCallback((node:HTMLDivElement|null)=>node?.focus(),[]);
 const preparationReturnFocus=useRef<HTMLElement|null>(null),addTrigger=useRef<HTMLButtonElement>(null),openSource=onSource??setSource;
 const scope=useMemo(()=>({courseId:initialScope.courseId,...(content?{contentId:content}:{}),...(section?{sectionId:section}:{})}),[initialScope.courseId,content,section]);
 const query=reviewScopeQuery(scope).toString();
 const read=useCallback(async(signal:AbortSignal)=>{
  const response=await fetch(`/api/v1/review-summary?${query}`,{signal,credentials:'same-origin',cache:'no-store',headers:{'x-sushua-learner-id':learnerId}});
  const body=await response.json();
  if(!response.ok)throw Error(body.error?.message??'复习内容暂时无法读取。');
  const data=body.data as ContentReviewSummary;
  if(data.learnerId!==learnerId||!sameReviewScope(data.scope,scope))throw Error('学习内容已变化，请重新打开。');
  return {key:query,data};
 },[query,learnerId,scope]);
 const {error,reload}=useResumableRead(read,setResult);
 useEffect(()=>{const changed=()=>void reload();const events=['sushua:review-changed','classroom-library-changed'];for(const event of events)window.addEventListener(event,changed);return()=>{for(const event of events)window.removeEventListener(event,changed);};},[reload]);
 const data=result?.key===query?result.data:undefined;
 const chosen=data?.contents.find(item=>item.id===content);
 const filterContents=result?.data.contents??[],filterChosen=filterContents.find(item=>item.id===content),available=filterContents.filter(item=>!item.archived||item.id===initialScope.contentId);
 const sectionIds=chosen?.sections.map(item=>item.documentVersionId)??[];
 const documents=(data?.documents??[]).filter((item,index,items)=>items.findIndex(other=>other.id===item.id)===index&&(!chosen?.sessionId||!sectionIds.length||sectionIds.includes(item.versionId)));
 const document=documents.find(item=>item.versionId===documentId)??documents[0];
 const owner=data?.contents.find(item=>item.documentVersionIds.includes(document?.versionId??''));
 const documentSection=owner?.sections.find(item=>item.documentVersionId===document?.versionId);
 const modes=data?[
  {id:'flashcards' as const,title:uiText('闪卡'),state:data.flashcards.state,count:data.flashcards.count},
  {id:'audio' as const,title:uiText('听重点'),state:data.audio.state,count:data.audio.items.length},
  {id:'wrong' as const,title:uiText('错题'),state:data.wrong.state,count:data.wrong.count},
 ]:[];
  const defaultMode=initialMode!=='hub'?initialMode:undefined;
 const defaultQueue=data?.flashcards.dueCount?'due':'new';
 const current=choice?.key===query?choice:{key:query,mode:defaultMode,queue:defaultQueue as 'due'|'new'};
 useEffect(()=>{if(data&&(choice?.key!==query||!choice.mode&&defaultMode))setChoice({key:query,mode:defaultMode,queue:defaultQueue});},[data,query,choice,defaultMode,defaultQueue]);
 const visibleModes=modes.filter(item=>item.state!=='disabled');
 const canGenerate=documents.length>0;
 function closePreparation(){setPreparing(undefined);(preparationReturnFocus.current?.isConnected?preparationReturnFocus.current:addTrigger.current)?.focus();}
 function openPreparation(mode:Mode,trigger?:HTMLElement,generate=false){setStartRequested(generate&&documents.length===1);preparationReturnFocus.current=trigger?.closest('.content-review-method')?.querySelector<HTMLButtonElement>('.content-review-method-actions>button:last-child')??trigger??addTrigger.current;setPreparing(mode);}
 function chooseMode(mode:Mode,trigger?:HTMLElement){const item=modes.find(item=>item.id===mode);if(item?.state==='error'){void reload();return;}if(mode!=='wrong'&&!item?.count&&canGenerate){openPreparation(mode,trigger,true);return;}setChoice({...current,mode});}
 const icons={flashcards:Layers3,wrong:RotateCcw,audio:Headphones};
 function reset(){setPreparing(undefined);setDocumentId('');setChoice(undefined);}
 async function startGeneratedReview(){
  const nextScope={courseId:scope.courseId,...(owner?{contentId:owner.id}:{}),...(documentSection?{sectionId:documentSection.id}:{})};
  await reload();
  setContent(nextScope.contentId??'');setSection(nextScope.sectionId??'');setPreparing(undefined);
  setChoice({key:reviewScopeQuery(nextScope).toString(),mode:'flashcards',queue:'new'});setReviewRound(value=>value+1);
 }
 const sectionOptions=[{id:'all',title:uiText('全部小节')},...(filterChosen?.sections.map((item,index)=>({id:item.id,title:uiText('第 {v0} 节',{v0:index+1})}))??[])];
 const sourceTitle=(versionId:string,title:string)=>{const content=data?.contents.find(item=>item.documentVersionIds.includes(versionId)),index=content?.sections.findIndex(item=>item.documentVersionId===versionId)??-1;return index>=0?`${initialScope.contentId?'':(content?.title??'')+' · '}${uiText('第 {v0} 节',{v0:index+1})}`:title;};
 const filters=<div className={controlsTarget?"course-section-heading course-section-header-controls":"content-review-filters"}>
    {!initialScope.contentId&&available.length>1&&<ScopeSelect label={uiText("复习内容范围")} value={content||'all'} onChange={value=>{setContent(value==='all'?'':value);setSection('');reset();}} items={[{id:'all',title:uiText('全课程')},...available.map(item=>({id:item.id,title:item.title}))]}/>}
    {filterChosen&&filterChosen.sections.length>1&&<ScopeSelect label={uiText("复习小节范围")} value={section||'all'} onChange={value=>{setSection(value==='all'?'':value);reset();}} items={sectionOptions}/>}
   </div>;
 const preparation=preparing&&<div ref={focusPreparation} tabIndex={-1} id={preparationId} className="content-review-preparation" role="region" aria-label={preparing==='audio'?uiText("生成讲解设置"):uiText("生成闪卡设置")}>
  {documents.length===1&&!initialScope.contentId&&<p className="content-review-preparation-source">{sourceTitle(document?.versionId??'',document?.title??'')}</p>}
  {documents.length>1&&<label className="content-review-generation-source">{chosen?.sessionId?uiText("小节"):uiText("来源")}<ScopeSelect label={uiText("准备复习来源")} value={document?.versionId??''} onChange={setDocumentId} items={documents.map(item=>({id:item.versionId,title:sourceTitle(item.versionId,item.title)}))}/></label>}
  {document&&(preparing==='flashcards'?<CourseFlashcards createNew startRequested={startRequested} key={document.versionId} courseId={document.workspaceId} documents={[document]} documentVersionId={document.versionId} section={documentSection&&owner?.sessionId?{sessionId:owner.sessionId,sectionId:documentSection.id,learnerId}:undefined} onStartReview={startGeneratedReview}/>:preparing==='audio'?<AudioPreparation startRequested={startRequested} key={document.versionId} document={document} learnerId={learnerId} onStarted={()=>void reload()} onSource={openSource}/>:null)}
 </div>;
 return <section className="content-review-workspace" aria-label={uiText("当前范围复习")}>
  {controlsTarget&&createPortal(filters,controlsTarget)}
  <div className={`content-review-toolbar ${controlsTarget?'has-header-filters':''}`}>
   {!controlsTarget&&filters}
   {data&&current.mode&&documents.length>0&&<ActionMenu trigger={<Button ref={addTrigger} variant="ghost" className="content-review-add" aria-label={uiText("新增复习内容")}><PlusCircle data-icon="inline-start"/>{uiText("生成内容")}</Button>}>
    {data.flashcards.state!=='disabled'&&<ActionMenuItem onSelect={()=>openPreparation('flashcards')}>{uiText("生成闪卡")}</ActionMenuItem>}
    <ActionMenuItem onSelect={()=>openPreparation('audio')}>{uiText("生成听重点")}</ActionMenuItem>
   </ActionMenu>}
  </div>
  {error&&<div className="content-review-error" role="alert"><p>{uiText.error(error)}</p><Button variant="ghost" onClick={()=>void reload()}>{uiText("重新读取")}</Button></div>}
  {!data&&!error&&<LoadingState label={uiText("正在读取复习内容…")}/>}
  {data&&<>
   {!current.mode?<div className="content-review-overview">{visibleModes.map(item=>{
    const Icon=icons[item.id],empty=!item.count,isPreparing=preparing===item.id;
    const status=item.state==='error'?uiText('暂时无法读取'):item.id==='flashcards'?item.count?uiText('{v0} 张待复习 · {v1} 张新卡',{v0:data.flashcards.dueCount,v1:data.flashcards.newCount}):'':item.id==='wrong'?item.count?uiText('{v0} 道历史错题',{v0:item.count}):'':item.count?uiText('{v0} 段讲解',{v0:item.count}):'';
    const action=item.state==='error'?'重新读取':item.id==='flashcards'?empty?'生成闪卡':'开始回忆':item.id==='wrong'?empty?'去练习':'重练错题':empty?'生成讲解':'播放重点';
    return <article className="content-review-method" key={item.id}>
     <div className="content-review-method-icon"><Icon size={22}/></div>
     <div className="content-review-method-copy"><h2>{item.title}</h2>{status&&<span>{status}</span>}</div>
     <div className="content-review-method-actions">{!isPreparing&&empty&&item.id!=='wrong'&&canGenerate&&item.state!=='error'&&<Button variant="ghost" size="icon" aria-label={uiText("调整{v0}生成设置", {v0: String(item.title)})} onClick={event=>openPreparation(item.id,event.currentTarget)}><SlidersHorizontal size={17}/></Button>}<Button variant={isPreparing?'ghost':'outline'} aria-expanded={item.id!=='wrong'&&(empty||isPreparing)?isPreparing:undefined} aria-controls={isPreparing?preparationId:undefined} disabled={item.state!=='error'&&(empty&&item.id!=='wrong'&&!canGenerate||empty&&item.id==='wrong'&&!onPractice)} onClick={event=>isPreparing?closePreparation():item.id==='wrong'&&empty&&item.state!=='error'?onPractice?.():chooseMode(item.id,event.currentTarget)}>{isPreparing?uiText("收起"):uiText(action)}{isPreparing?<ChevronUp size={15}/>:<ArrowRight size={15}/>}</Button></div>
     {isPreparing&&preparation}
    </article>;
   })}</div>:<><div className="content-review-navigation"><Button variant="ghost" onClick={()=>setChoice({...current,mode:undefined})}><ArrowLeft size={16}/>{uiText("复习方式")}</Button><nav className="content-review-modes" aria-label={uiText("复习方式")}>{visibleModes.map(item=><button key={item.id} type="button" aria-current={current.mode===item.id?'page':undefined} onClick={event=>chooseMode(item.id,event.currentTarget)}>{item.title}<span>{item.count}</span></button>)}</nav></div></>}

   {current.mode&&preparing&&<section className="content-review-preparation-panel"><header><h2>{preparing==='audio'?uiText("生成讲解"):uiText("生成闪卡")}</h2><Button variant="ghost" size="icon" aria-label={uiText("收起生成设置")} onClick={closePreparation}><X/></Button></header>{preparation}</section>}
   {modes.filter(item=>item.state==='error').map(item=><div key={item.id} className="content-review-error" role="alert"><span>{item.title}{uiText("暂时无法读取")}</span><Button variant="ghost" onClick={()=>void reload()}>{uiText("重试")}</Button></div>)}
   {current.mode==='flashcards'&&<ReviewPanel key={`${query}:${reviewRound}`} workspaceId={scope.courseId} expectedLearnerId={learnerId} scope={scope} initialQueue={current.queue} queueTotals={{due:data.flashcards.dueCount,new:data.flashcards.newCount}} queueOptions={data.flashcards.dueCount&&data.flashcards.newCount?['due','new']:[current.queue]} embedded inPlace onSaved={()=>void reload()}/>}
   {current.mode==='wrong'&&data.wrong.count===0&&<div className="content-review-empty"><p>{uiText("练习中的错题会自动收集在这里。")}</p>{onPractice&&<Button onClick={onPractice}>{uiText("去练习")}</Button>}</div>}
   {current.mode==='wrong'&&data.wrong.count>0&&<WrongQuestionPanel key={query} workspaceId={scope.courseId} scope={scope} learnerId={learnerId} embedded practiceEnabled={data.practiceEnabled} variantsEnabled={data.variantsEnabled}/>}
   {current.mode==='audio'&&(data.audio.items.length?data.audio.items.filter(audio=>!audioId||audio.id===audioId).map(audio=><AudioPlayer key={audio.id} courseId={audio.workspaceId} learnerId={learnerId} audio={audio} onSource={openSource} onRetry={()=>void reload()}/>):<p className="review-empty-inline">{uiText("暂无重点讲解。")}</p>)}

  </>}
  <Dialog open={!!source} onOpenChange={open=>{if(!open)setSource(undefined);}}><DialogContent className="v2-source-dialog"><DialogHeader><DialogTitle>{uiText("查看来源")}</DialogTitle><DialogDescription className="sr-only">{uiText("查看当前内容的原始依据。")}</DialogDescription></DialogHeader>{source&&<SourceReviewPanel documentVersionId={source.documentVersionId} initialBlockId={source.id}/>}</DialogContent></Dialog>
 </section>;
}

function AudioPreparation({document,learnerId,onStarted,onSource,startRequested}:{startRequested:boolean;document:ContentReviewSummary['documents'][number];learnerId:string;onStarted:()=>void;onSource:(source:CourseSource)=>void}){
 const uiText = useUiText();

 const {course,error,reload}=useCourseRead(document.workspaceId);
 if(error)return <div role="alert"><p>{uiText.error(error)}</p><Button variant="ghost" onClick={()=>void reload()}>{uiText("重试")}</Button></div>;
 if(!course)return <LoadingState label={uiText("正在读取讲解状态…")}/>;
 if(course.learnerId!==learnerId)return <p role="alert">{uiText("学习身份已变化，请重新打开。")}</p>;
 const audios=course.artifacts.filter(item=>item.kind==='audio'&&noteSourceVersions(item).length===1&&noteSourceVersions(item)[0]===document.versionId);
 return <CourseAudio startRequested={startRequested} courseId={document.workspaceId} learnerId={learnerId} documents={[document]} documentVersionId={document.versionId} audios={audios} jobs={course.jobs} onStarted={()=>{void reload();onStarted();}} onSource={onSource}/>;
}
