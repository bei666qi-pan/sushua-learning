'use client';
import {useUiText} from '@/i18n/text';

import {RetainedNotebook} from './retained-notebook';
import {ChapteredNoteEditor,type NoteExportCollection} from './chaptered-note-editor';
import {AICheckButton} from './ai-check-panel';
import {NoteReadingProgress} from '@/features/continuity/note-progress';
import type {LearningTarget} from '@/features/continuity/model';
import {NoteSelectionActions} from './note-selection-actions';
import {visualIds} from '@/features/visuals/model';
import {verifiedSelectionRange} from './selection-range';
import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {EditorContent} from '@tiptap/react';
import {NoteOptimizationPanel} from './note-optimization-panel';
import type {NoteOptimizationTarget} from './note-optimization-contract';
import {VisualPanel} from '@/features/visuals/panel';
import type {VisualTarget} from '@/features/visuals/model';
import {useNoteEditing} from './use-note-editing';
import {useNoteReadObservation} from './use-note-read-observation';
import {NoteChapterEditor} from './note-chapter-editor';
import {NoteEditToolbar} from './note-edit-toolbar';
import {NoteBackupPanel} from './note-backup-panel';
import {recoveredNoteBody} from './note-edit-backups';
import {NoteDocument} from './note-document';
import {NoteCoverageNotice} from './note-coverage-notice';
import {NoteOutline} from './note-outline';
import type {NotePageNavigation} from './use-note-pages';
import {notePresentationAttributes,parsePresentation,DEFAULT_NOTE_PRESENTATION} from './note-presentation';
import {Button} from '@/components/ui/button';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {PencilLine,Download,History,Sparkles,Check,Link2,MoreHorizontal,ShieldCheck,ImagePlus} from 'lucide-react';
import {courseRequest} from './client';
import {CourseError} from './common';
import {type CourseArtifact,type CourseSource,type NoteNode,type CourseJob} from './model';
import {noteEditorContent} from './note-content';
import {useNotebook} from './use-notebook';
import {NotebookPersonal} from './notebook-cards';
import {downloadFile} from './notebook-ink';
import {notebookMarkdown,buildNotebookArchive} from './notebook-export';
import {readNotebookInk,notebookInkImages,waitForNotebookPrint} from './notebook-export-client';
import type {Notebook} from './notebook-model';

function SingleCourseEditor({sectionReading=false,chapteredLeaf=false,beforeLeaveRef,exportCollection,trackReading=true,continuityTarget,onPractice,practiceHref,courseId,note,onSaved,onSource,notebookEnabled=false,learnerId='',candidates=[],readingView=true,exportTarget,menuTarget,personalTitle,menuItems,exportInMenu=false,menuTriggerRef,hasSourceView=false}:{sectionReading?:boolean;chapteredLeaf?:boolean;beforeLeaveRef?:React.RefObject<(()=>Promise<boolean>)|null>;exportCollection?:()=>Promise<NoteExportCollection>;hasSourceView?:boolean;sourceNeedsReview?:boolean;menuItems?:React.ReactNode;exportInMenu?:boolean;menuTriggerRef?:React.RefObject<HTMLButtonElement|null>;trackReading?:boolean;continuityTarget?:LearningTarget;onPractice?:()=>void;practiceHref?:string;personalTitle?:string;menuTarget?:HTMLElement|null;exportTarget?:HTMLElement|null;readingView?:boolean;courseId:string;note:CourseArtifact;onSaved:()=>void;onSource?:(source:CourseSource)=>void;notebookEnabled?:boolean;learnerId?:string;candidates?:CourseArtifact[];jobs?:CourseJob[]}) {
 const uiText = useUiText();

 const [sourcesOpen,setSourcesOpen]=useState(false),[sourcesVisible,setSourcesVisible]=useState(false),[historyVersion,setHistoryVersion]=useState<number>(),[historyOpen,setHistoryOpen]=useState(false),[historyBusy,setHistoryBusy]=useState(false),[actionNotice,setActionNotice]=useState('');
 const [exportOpen,setExportOpen]=useState(false),[exportFormat,setExportFormat]=useState<'word'|'pdf'|'markdown'>('word'),[includeSources,setIncludeSources]=useState(false);
 const readerNavigation=useRef<NotePageNavigation|null>(null),[readerPage,setReaderPage]=useState(0);
 const exporting=useRef(false),printFrame=useRef<HTMLIFrameElement>(null);
 const exportTrigger=useRef<HTMLButtonElement>(null),moreTrigger=useRef<HTMLButtonElement>(null),historyReturnFocus=useRef<HTMLElement|null>(null);
 const [printHtml,setPrintHtml]=useState(''),[printReady,setPrintReady]=useState(false);
 const [versions,setVersions]=useState<Array<{version:number;body:Record<string,unknown>;createdAt:string}>>([]),[notebookId,setNotebookId]=useState(typeof note.body.notebookId==='string'?note.body.notebookId:''),[busy,setBusy]=useState(false);
 const [backupsOpen,setBackupsOpen]=useState(false),[legacyOpen,setLegacyOpen]=useState(false);
 const historyRestored=useRef(false);
 const [optimization,setOptimization]=useState<NoteOptimizationTarget>(),[visualTarget,setVisualTarget]=useState<VisualTarget>();
 const editingState=useNoteEditing({courseId,learnerId,note,onSaved,onSource,readingView,navigation:readerNavigation,wholeChapter:chapteredLeaf||sectionReading});
 const {editor,reader,editing,current,dirty,presentation,saveState,notice,error,setError,conflict,selection,selectionRange,save,enter,finish,getContent,updateMetadata,applyRemoteNote}=editingState;
 const observationRoot=useRef<HTMLElement>(null);
 useNoteReadObservation({courseId,learnerId,noteId:note.id,enabled:trackReading&&readingView&&!editing&&!!reader&&!reader.isEmpty&&note.body.noteRole!=='organization-preview',root:observationRoot});
 const notebook=useNotebook(courseId,learnerId,notebookEnabled?notebookId:'');
 const saveRef=useRef(save);saveRef.current=save;
 const notebookRef=useRef(notebook);notebookRef.current=notebook;
 useEffect(()=>{if(historyOpen||!historyRestored.current||!editor)return;historyRestored.current=false;const frame=requestAnimationFrame(()=>{if(!editor.isDestroyed)editor.commands.focus(undefined,{scrollIntoView:false});});return()=>cancelAnimationFrame(frame);},[editor,historyOpen]);
 useEffect(()=>{if(typeof note.body.notebookId==='string')setNotebookId(note.body.notebookId);},[note.body.notebookId]);
 useEffect(()=>{
  if(!notebookEnabled||!learnerId||notebookId||!reader)return;
  let alive=true;
  void (async()=>{
   const sessionKey=`sushua.notebook:${learnerId}:${courseId}:note:${note.id}`;
   const prior=localStorage.getItem(sessionKey),id=prior??crypto.randomUUID();localStorage.setItem(sessionKey,id);
   if(prior){try{await courseRequest<Notebook>(courseId,`notebooks?id=${id}`,undefined,undefined,learnerId);}catch(cause){if((cause as {code?:string}).code!=='not_found')throw cause;await courseRequest(courseId,'notebooks',{id,version:0,cards:[]},undefined,learnerId);}}
   else await courseRequest(courseId,'notebooks',{id,version:0,cards:[]},undefined,learnerId);
   if(!alive)return;setNotebookId(id);updateMetadata({notebookId:id});await saveRef.current();
  })().catch(cause=>{if(alive)setError((cause as Error).message);});return()=>{alive=false;};
 },[notebookEnabled,learnerId,notebookId,courseId,note.id,reader,updateMetadata,setError]);
 useEffect(()=>{if(!beforeLeaveRef)return;beforeLeaveRef.current=async()=>{const saved=await saveRef.current();if(!saved||dirty.current||conflict)return false;try{await notebookRef.current.flush();return !notebookRef.current.conflict;}catch(e){setError((e as Error).message);return false;}};return()=>{beforeLeaveRef.current=null;};},[beforeLeaveRef,conflict,dirty,setError]);
 async function openOptimization(selected=false){
  setBusy(true);setError('');const range=selected?selectionRange.current:undefined;
  try{const saved=await save();if(!saved||dirty.current||conflict)throw Error('请先保存笔记，再进行优化。');await notebook.flush();setVisualTarget(undefined);setOptimization({noteId:saved.id,version:saved.version,...(range?{range}:{})});}
  catch(cause){setError((cause as Error).message);}finally{setBusy(false);}
 }
 async function openVisual(selected=false){
  const range=selected?selectionRange.current:undefined;
  setBusy(true);setError('');
  try{const saved=await save();if(!saved||dirty.current||conflict)throw Error('请先保存笔记，再生成配图。');if(selected&&!verifiedSelectionRange(saved.body.content,selection,range))throw Error('所选内容已变化，请重新选择后生成配图。');setOptimization(undefined);setVisualTarget({workspaceId:courseId,noteId:saved.id,version:saved.version,...(range?{range}:{})});}
  catch(cause){setError((cause as Error).message);}finally{setBusy(false);}
 }
 function restorePresentation(value:unknown){updateMetadata({presentation:parsePresentation(value)});}
 useEffect(()=>{
  const before=(event:Event)=>{const e=event as CustomEvent<{workspaceId:string;noteId:string}>;if(e.detail.workspaceId===courseId&&e.detail.noteId===note.id&&(dirty.current||conflict))e.preventDefault();};
  const updated=(event:Event)=>{const e=event as CustomEvent<{workspaceId:string;note:CourseArtifact}>;if(e.detail.workspaceId===courseId&&e.detail.note.id===note.id)void applyRemoteNote(e.detail.note);};
  window.addEventListener('sushua:note-before-apply',before);window.addEventListener('sushua:note-updated',updated);return()=>{window.removeEventListener('sushua:note-before-apply',before);window.removeEventListener('sushua:note-updated',updated);};
 },[courseId,note.id,dirty,conflict,applyRemoteNote]);
 async function download() {
  if(!editor||exporting.current)return;
  exporting.current=true;setBusy(true);setError('');setActionNotice('');
  const saved=await save();if(!saved||dirty.current||conflict){exporting.current=false;setBusy(false);return;}
  try{
   const collection=exportCollection?await exportCollection():undefined;
   const content=collection?.content??getContent(),exportTitle=collection?.title??note.title,cards=collection?.cards??(notebookEnabled?notebook.value.cards:[]);
   const input={locale:uiText.locale,title:exportTitle,content,cards,presentation,includeSources,sources:collection?.sources??(note.body.sources??[]) as CourseSource[]};
   const ink=collection?.ink??(cards.some(card=>card.kind==='ink')?await readNotebookInk(courseId,learnerId,{...notebook.value,cards}):{});
   const imageIds=visualIds(content),staticImages=imageIds.length?await (await import('@/features/visuals/browser')).visualExportImages(imageIds):{};
   const interactiveIds=(await import('./note-visual-export')).interactiveVisualIds(content);
   const interactive=interactiveIds.length?await (await import('./note-visual-export-client')).noteVisualExportAssets(courseId,content):{images:{},definitions:{},missing:[]};
   const visualImages={...staticImages,...interactive.images};
   if(exportFormat==='markdown'){
    if(cards.some(card=>card.kind==='ink')||imageIds.length||interactiveIds.length)downloadFile(exportTitle+'.zip',new Uint8Array(buildNotebookArchive(exportTitle,content,cards,ink,presentation,{locale:uiText.locale,includeSources,sources:input.sources},visualImages,interactive.definitions)).buffer,'application/zip');
    else downloadFile(exportTitle+'.md',notebookMarkdown(exportTitle,content,{locale:uiText.locale,includeSources,sources:input.sources},cards),'text/markdown;charset=utf-8');
   }else{
    const images={...await notebookInkImages(ink),...visualImages};
    if(exportFormat==='word'){
     const {buildNotebookWord}=await import('./notebook-word');
     const bytes=await buildNotebookWord({...input,images});
     downloadFile(exportTitle+'.docx',new Uint8Array(bytes).buffer,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    }else{
     const {notebookPrintHtml}=await import('./notebook-document');
     setPrintReady(false);setPrintHtml(notebookPrintHtml({...input,images}));
    }
   }
   setExportOpen(false);setActionNotice((exportFormat==='pdf'?'PDF 预览已打开，可在打印窗口另存为 PDF。':'文件已准备好，请查看下载。')+(interactive.missing.length?' 部分图解尚未生成，已保留文字说明。':''));
  }catch(cause){setError((cause as Error).message);}finally{exporting.current=false;setBusy(false);}
 }
 async function openHistory(){
  if(!await finish())return;
  historyReturnFocus.current=moreTrigger.current;setHistoryOpen(true);setHistoryBusy(true);setError('');
  try{setVersions(await courseRequest<typeof versions>(courseId,`history?id=${note.id}`));}catch(cause){setError((cause as Error).message);}finally{setHistoryBusy(false);}
 }
 async function copyLegacy(){
  const draft=editingState.legacyDraft;if(!draft||busy)return;setBusy(true);setError('');
  try{
   const body=recoveredNoteBody({...draft,content:noteEditorContent({...note.body,content:draft.content})},current.current.body);
   const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(body)));
   const creationKey=`legacy-note:${note.id}:`+Array.from(new Uint8Array(hash),value=>value.toString(16).padStart(2,'0')).join('');
   await courseRequest(courseId,'artifacts',{kind:'note',title:note.title+'（旧草稿副本）',body,creationKey},undefined,learnerId||undefined);
   setLegacyOpen(false);setActionNotice('草稿副本已保存，可从笔记目录打开。');onSaved();
  }catch(cause){setError((cause as Error).message);}finally{setBusy(false);}
 }
 const hasContent=!!editor&&!editor.isEmpty;
 const canRestorePresentation=Object.entries(DEFAULT_NOTE_PRESENTATION).some(([key,value])=>presentation[key as keyof typeof presentation]!==value);
 const relatedSources=[...new Map(((note.body.sources??[]) as CourseSource[]).map(source=>[source.documentVersionId,source])).values()].slice(0,6);
 const exportAction=<Button ref={exportTrigger} className="course-note-export" variant="ghost" aria-label={uiText("导出笔记")} disabled={busy||!editor||notebookEnabled&&!notebook.ready} title={uiText("导出当前笔记和批注")} onClick={()=>{setError('');setExportOpen(true);}}><Download data-icon="inline-start"/><span>{uiText("导出笔记")}</span></Button>;
 const aiCheckAction=(renderTrigger?: (open:()=>void)=>React.ReactNode)=>hasContent&&<AICheckButton renderTrigger={renderTrigger} returnFocusRef={renderTrigger?moreTrigger:undefined} key="ai-check" workspaceId={courseId} target={{kind:'note',id:note.id,version:String(note.version)}} learnerId={learnerId} disabled={busy||conflict} beforeOpen={async()=>{const saved=await save();if(!saved||dirty.current||conflict)throw Error('请先保存笔记，再进行检查。');return String(saved.version);}} onApplied={()=>{onSaved();}}/>;
 const noteActions=[
  editingState.backups.length>0&&<Button key="backups" variant="ghost" onClick={()=>setBackupsOpen(true)}>{uiText("找回本机稿")}</Button>,
  exportInMenu&&React.cloneElement(exportAction,{key:'export'}),
  candidates.some(c=>c.body.previewState==='pending')&&<Button key="preview" variant="ghost" disabled={busy||conflict} onClick={()=>void openOptimization()}><Check aria-hidden="true"/>{uiText("继续优化")}</Button>,
  canRestorePresentation&&<Button key="presentation" variant="ghost" disabled={busy||conflict} onClick={()=>restorePresentation(DEFAULT_NOTE_PRESENTATION)}>{uiText("恢复默认排版")}</Button>,
  note.version>1&&<Button key="history" variant="ghost" onClick={()=>void openHistory()}><History aria-hidden="true"/>{uiText("版本历史")}</Button>,
  relatedSources.length>0&&<Button key="related" variant="ghost" onClick={()=>setSourcesOpen(true)}><Link2 aria-hidden="true"/>{uiText("引用来源")}</Button>,
 ].filter(React.isValidElement);
 const renderNoteMenu=(openCheck?:()=>void)=>{
  const actions=[
   openCheck&&<Button key="check" variant="ghost" disabled={busy||conflict} onClick={openCheck}><ShieldCheck data-icon="inline-start"/>{uiText("AI 检查")}</Button>,
   ...noteActions,
  ].filter(React.isValidElement);
  if(menuTarget)return createPortal(<>{actions}</>,menuTarget);
  return <ActionMenu trigger={<Button ref={element=>{moreTrigger.current=element;if(menuTriggerRef)menuTriggerRef.current=element;}} variant="ghost" size="icon" aria-label={uiText("更多笔记操作")}><MoreHorizontal/></Button>}>{menuItems}{actions.map(item=><ActionMenuItem key={item.key} asChild>{item}</ActionMenuItem>)}</ActionMenu>;
 };
 const historyPreview=versions.find(v=>v.version===historyVersion);
 const original=(note.body.originalTranscript??[]) as Array<{sequence:number;startSeconds:number;text:string}>;
 return <article ref={observationRoot} className={`v2-note note-document-frame ${notebookEnabled?'nb-note':''} ${readingView?'course-note-reader':''} ${editing?'is-editing':''}`} data-note-sources={sourcesVisible?'visible':'hidden'} {...notePresentationAttributes(presentation)}>
  {readingView&&!editing&&<div className="course-note-controls">
   <Button aria-label={uiText("编辑笔记")} variant="ghost" disabled={busy||conflict||!!optimization||!!visualTarget} onClick={()=>enter()}><PencilLine data-icon="inline-start"/><span>{uiText("编辑")}<span className="course-note-action-suffix">{uiText("笔记")}</span></span></Button>
   {hasContent&&<><Button className="course-note-ai-action" variant="ghost" disabled={busy||conflict} aria-pressed={!!optimization} onClick={()=>optimization?setOptimization(undefined):void openOptimization()}><Sparkles data-icon="inline-start"/>{uiText("AI 优化")}</Button><Button className="course-note-ai-action" variant="ghost" disabled={busy||conflict} aria-pressed={!!visualTarget} onClick={()=>visualTarget?setVisualTarget(undefined):void openVisual()}><ImagePlus data-icon="inline-start"/>{uiText("生成配图")}</Button></>}
   {!exportInMenu&&(exportTarget?createPortal(exportAction,exportTarget):exportAction)}
   {hasContent?aiCheckAction(renderNoteMenu):renderNoteMenu()}
  </div>}


  {readingView&&actionNotice&&<p role="status" className="nb-save-status">{actionNotice}</p>}
  {editing&&<NoteEditToolbar editor={editor} title={editingState.session!.value.title} saveState={saveState} busy={busy||editingState.finishing||editingState.syncing} onDone={()=>void finish()} retryLabel={conflict?'重试更新':'重试保存'} onRetry={()=>void (conflict?editingState.retrySync():save())}/>}
  {notice&&<div className="note-edit-notice" role="status">{notice}</div>}
  <Dialog open={exportOpen} onOpenChange={open=>{if(!exporting.current)setExportOpen(open);}}><DialogContent className="sm:max-w-sm" onCloseAutoFocus={event=>{event.preventDefault();const target=exportTarget?.closest('details')?.querySelector('summary')??(exportInMenu?moreTrigger.current:exportTrigger.current);if(target?.isConnected)target.focus();}}><DialogHeader><DialogTitle>{uiText("导出笔记")}</DialogTitle><DialogDescription>{exportCollection?uiText("整份笔记及批注。"):uiText("当前小节及批注。")}</DialogDescription></DialogHeader><div className="grid gap-4"><label htmlFor="note-export-format" className="text-sm font-medium">{uiText("文件格式")}</label><Select value={exportFormat} onValueChange={value=>setExportFormat(value as typeof exportFormat)} disabled={busy}><SelectTrigger id="note-export-format"><SelectValue/></SelectTrigger><SelectContent><SelectGroup><SelectItem value="word">{uiText("Word · 可编辑")}</SelectItem><SelectItem value="pdf">{uiText("PDF · 阅读与打印")}</SelectItem><SelectItem value="markdown">{uiText("Markdown · 备份")}</SelectItem></SelectGroup></SelectContent></Select>{relatedSources.length>0&&<label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={includeSources} disabled={busy} onChange={event=>setIncludeSources(event.target.checked)}/>{uiText("附带来源")}</label>}{exportFormat==='pdf'&&<p className="text-sm text-muted-foreground">{uiText("打开预览后，在打印窗口选择“另存为 PDF”。")}</p>}<CourseError message={uiText.error(error)}/><Button disabled={busy} onClick={()=>void download()}>{busy?uiText("正在准备…"):exportFormat==='pdf'?uiText("预览 PDF"):uiText("导出")}</Button></div></DialogContent></Dialog>
  <Dialog open={!!printHtml} onOpenChange={open=>{if(!open)setPrintHtml('');}}><DialogContent className="flex h-[88dvh] max-w-[calc(100vw-1rem)] flex-col sm:max-w-4xl"><DialogHeader><DialogTitle>{uiText("PDF 预览")}</DialogTitle><DialogDescription>{uiText("在打印窗口选择“另存为 PDF”。")}</DialogDescription></DialogHeader><Button className="self-start" disabled={!printReady} onClick={()=>{const target=printFrame.current?.contentWindow;if(target){target.focus();target.print();}}}>{uiText("保存 PDF / 打印")}</Button><CourseError message={uiText.error(error)}/><iframe ref={printFrame} title={uiText("笔记打印预览")} className="min-h-0 w-full flex-1 rounded-lg border" sandbox="allow-same-origin allow-modals" srcDoc={printHtml} onLoad={()=>{const target=printFrame.current?.contentWindow;if(target)void waitForNotebookPrint(target).then(()=>{if(printFrame.current?.contentWindow===target)setPrintReady(true);}).catch(()=>setError('预览中的图片未能加载，请重新导出。'));}}/></DialogContent></Dialog>
  <CourseError message={uiText.error(error)}/>
  {conflict&&(!editing||editingState.syncing)&&<div className="note-edit-notice" role="status">{editingState.syncing?uiText("正在更新在线版本…"):<Button variant="ghost" disabled={busy} onClick={()=>void editingState.retrySync()}>{uiText("重试更新")}</Button>}</div>}
  {editingState.legacyDraft&&<Button variant="ghost" onClick={()=>setLegacyOpen(true)}>{uiText("查看旧版草稿")}</Button>}
  <NoteBackupPanel open={backupsOpen} onOpenChange={setBackupsOpen} backups={editingState.backups} note={note} courseId={courseId} learnerId={learnerId} onSaved={onSaved}/>
  <Dialog open={legacyOpen} onOpenChange={setLegacyOpen}><DialogContent className="nb-preview-dialog"><DialogHeader><DialogTitle>{uiText("旧版本机草稿")}</DialogTitle><DialogDescription>{uiText("旧草稿可另存为副本，原笔记继续保留。")}</DialogDescription></DialogHeader>{editingState.legacyDraft&&<NoteDocument content={noteEditorContent({...note.body,content:editingState.legacyDraft.content})} presentation={editingState.legacyDraft.presentation} sources={(note.body.sources??[]) as CourseSource[]}/>}<CourseError message={uiText.error(error)}/><Button disabled={busy} onClick={()=>void copyLegacy()}>{uiText("另存为笔记副本")}</Button></DialogContent></Dialog>
  {!readingView&&<h2>{note.title}</h2>}
  {!chapteredLeaf&&<NoteOutline editor={reader} onNavigate={editingState.cancelPositionRestore} paginated={readingView&&!sectionReading} navigationRef={readerNavigation} onPageChange={setReaderPage} beforeNavigate={editing?async position=>{const target=position===undefined?undefined:editingState.mapReadPosition(position);return await finish()?target??true:false;}:undefined}/>}
  {visualTarget&&<VisualPanel embedded key={JSON.stringify(visualTarget)} target={visualTarget} learnerId={learnerId} onClose={()=>setVisualTarget(undefined)}/>}
  {optimization&&<NoteOptimizationPanel inline scopeLabel={uiText(chapteredLeaf?'当前章节':sectionReading?'当前小节':'当前笔记')} workspaceId={courseId} learnerId={learnerId} target={optimization} onSource={source=>onSource?.(source)} onClose={()=>setOptimization(undefined)}/>}
  <div className="course-note-reading-content" hidden={!!optimization}>
  <NoteSelectionActions workspaceId={courseId} learnerId={learnerId} selection={selection} save={save} getSelectionRange={()=>selectionRange.current} onOptimize={()=>void openOptimization(true)} onVisualize={()=>void openVisual(true)}/>
  {!editing&&(chapteredLeaf||sectionReading)&&!((current.current.body.content as NoteNode)?.content??[]).some(node=>node.type==='heading')&&<h2 className="course-note-section-title">{note.title}</h2>}
  {editingState.session?<NoteChapterEditor session={editingState.session.value} selection={editingState.session.selection} onReady={editingState.onReady} onChange={editingState.onChange} onSelection={editingState.onSelection} onComposition={editingState.onComposition} onSave={()=>void save()}/>:<EditorContent editor={reader}/>}
  </div>
  <Dialog open={sourcesOpen} onOpenChange={setSourcesOpen}><DialogContent><DialogHeader><DialogTitle>{uiText("引用来源")}</DialogTitle><DialogDescription>{uiText("当前笔记引用的原始资料。")}</DialogDescription></DialogHeader><Button variant="ghost" aria-pressed={sourcesVisible} onClick={()=>setSourcesVisible(v=>!v)}>{sourcesVisible?uiText("隐藏笔记内的来源标注"):uiText("显示笔记内的来源标注")}</Button><div className="course-note-sources">{relatedSources.map(source=><Button key={source.documentVersionId} variant="ghost" onClick={()=>{setSourcesOpen(false);if(onSource)onSource(source);else window.location.assign(`/source-review/${source.documentVersionId}?block=${source.id}`);}}>{source.title}{source.startMs!=null?` · ${Math.floor(source.startMs/60000)}:${String(Math.floor(source.startMs/1000)%60).padStart(2,'0')}`:source.page?uiText(" · 第 {v0} 页", {v0: String(source.page)}):null}</Button>)}</div></DialogContent></Dialog>
  {notebookEnabled&&Array.isArray(note.body.retainedHighlights)&&note.body.retainedHighlights.length>0&&<div className="nb-retained-highlights"><span>{uiText("我的重点")}</span>{(note.body.retainedHighlights as string[]).map((quote,i)=><mark key={i}>{quote}</mark>)}</div>}
  {notebookEnabled&&!hasSourceView&&original.length>0&&<details className="nb-original-transcript"><summary>{uiText("查看课堂原始转写 ·")}{original.length} {uiText("段")}</summary>{original.map(line=><p key={line.sequence}><time>{Math.floor(line.startSeconds/60)}:{Math.floor(line.startSeconds%60).toString().padStart(2,'0')}</time>{line.text}</p>)}</details>}
  {notebookEnabled&&Array.isArray(note.body.readingAdditionalNotebookIds)&&(note.body.readingAdditionalNotebookIds as string[]).filter(id=>id!==notebookId).map(id=><RetainedNotebook key={id} id={id} courseId={courseId} learnerId={learnerId}/>)}
  {notebookEnabled&&<NotebookPersonal title={personalTitle} notebook={notebook} workspaceId={courseId} learnerId={learnerId} quote={selection}/>}
  <Dialog open={historyOpen} onOpenChange={setHistoryOpen}><DialogContent className="nb-preview-dialog" onCloseAutoFocus={event=>{event.preventDefault();if(editing&&editor&&!editor.isDestroyed)editor.commands.focus(undefined,{scrollIntoView:false});else if(historyReturnFocus.current?.isConnected)historyReturnFocus.current.focus();}}><DialogHeader><DialogTitle>{uiText("版本历史")}</DialogTitle><DialogDescription>{uiText("恢复后会作为新版本保存。")}</DialogDescription></DialogHeader><CourseError message={uiText.error(error)}/>{historyBusy?<p role="status">{uiText("正在读取历史…")}</p>:versions.length?<div className="v2-versions">{versions.map(v=><Button key={v.version} variant="outline" onClick={()=>setHistoryVersion(v.version)}>{uiText("查看版本")}{v.version} · {new Date(v.createdAt).toLocaleString(uiText.locale)}</Button>)}</div>:!error&&<p>{uiText("还没有历史版本。")}</p>}{historyPreview&&<><NoteDocument content={noteEditorContent(historyPreview.body)} presentation={historyPreview.body.presentation} sources={(historyPreview.body.sources??[]) as CourseSource[]} onSource={onSource}/><Button onClick={()=>void (async()=>{if(!await editingState.stageContent(noteEditorContent(historyPreview.body),historyPreview.body.presentation))return;historyRestored.current=true;setHistoryOpen(false);setActionNotice('已恢复到正文，保存后会记录新版本。');})()}>{uiText("恢复此版本")}</Button></>}<Button variant="ghost" onClick={()=>setHistoryOpen(false)}>{uiText("关闭历史")}</Button></DialogContent></Dialog>

 {trackReading&&readingView&&learnerId&&<NoteReadingProgress enabled={!editing} learnerId={learnerId} target={continuityTarget??{kind:'note',workspaceId:courseId,noteId:note.id}} version={note.version} onPractice={onPractice} practiceHref={practiceHref} onRestoreBlock={block=>readerNavigation.current?.revealBlock(block)} positionKey={readerPage}/>}
 </article>;
}

export function CourseEditor(props:Parameters<typeof SingleCourseEditor>[0]){
 const notice=<NoteCoverageNotice coverage={props.note.body.coverage} imageSource={props.sourceNeedsReview}/>;
 if(props.note.body.noteLayout==='chapters-v1')return <>{notice}<ChapteredNoteEditor courseId={props.courseId} learnerId={props.learnerId??''} root={props.note} notebookEnabled={props.notebookEnabled}>{(chapter,exportCollection,beforeLeaveRef,legacyAction)=><SingleCourseEditor {...props} key={`${props.learnerId??''}:${chapter.id}`} note={chapter} chapteredLeaf menuItems={<>{props.menuItems}{legacyAction}</>} continuityTarget={{...props.continuityTarget,kind:'note',workspaceId:props.courseId,noteId:chapter.id,rootNoteId:props.note.id}} exportCollection={exportCollection} beforeLeaveRef={beforeLeaveRef} candidates={props.candidates?.filter(c=>c.body.targetNoteId===chapter.id)}/>}</ChapteredNoteEditor></>;
 return <>{notice}<SingleCourseEditor key={`${props.learnerId??''}:${props.courseId}:${props.note.id}`} {...props}/></>;
}
