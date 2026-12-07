import {energyErrorResponse} from '@/features/energy/server';
import {validateAssistantContext,assistantContextKey} from './assistant-context';
import {parsePresentation} from './note-presentation';
import {uuid} from '../annotations/model';
import {createStudyPlanStore} from './study-plan-store';
import {audioOptions} from './audio-model';
import {createLinkStore} from './link-store';
import {extractLearningUrl} from './link-contract';
import {readCourseBody} from './request-body';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {validLiveTranscript} from './live-notes';
import {courseMediaUrl} from './media-storage';
import {createCourseStore} from './store';
import {validateSourceUrl} from './model';
import {isCourseLearningResource,courseLearningRoute,courseLearningErrors} from './course-learning-api';
export const courseId=(id:unknown):id is string=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
export async function courseRoute(request:Request,workspaceId?:string,resource='course'){
 if(!isFeatureEnabled('course_space_v2'))return Response.json({error:{message:'课程空间尚未启用'}},{status:404});
 const origin=new URL(process.env.APP_URL??request.url).origin;
 if(request.method!=='GET'&&request.headers.get('origin')!==origin)return Response.json({error:{message:'请从速刷页面操作'}},{status:403});
 let cookie:string|undefined;
 try{
 if(workspaceId&&!courseId(workspaceId))throw Error('invalid_request');
 const identities=getCurrentIdentityServer();
 const identity=request.method==='POST'&&/^notes\/[^/]+\/read$/.test(resource)?await identities.resolveExisting(request):await identities.resolve(request);
 if(!identity)throw Error('learner_changed');
 if(identity.kind==='guest')cookie=identity.setCookie;
 if(request.headers.get('x-expected-learner-id')&&request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
 const store=createCourseStore(getPostgresServerRuntime()),actor={learnerId:identity.learnerId,workspaceId:workspaceId??'',...(identity.kind==='user'?{userId:identity.userId}:{})};
 let data:unknown;
 if(!workspaceId){
  if(resource==='today'){
   const today=await store.today(identity.learnerId);
   const retests=await (await import('./retests-store')).createCourseRetestStore(getPostgresServerRuntime()).listToday(identity.learnerId);
   const learning=await (await import('./today-state')).readLearningState(getPostgresServerRuntime(),identity.learnerId);
   const snapshot={...today,...learning,...(retests?{retests}:{}),learnerId:identity.learnerId};
   data={...snapshot,...await (await import('@/features/continuity/today')).projectToday(getPostgresServerRuntime(),identity.learnerId,snapshot)};
  }else data={items:await store.list(identity.learnerId),learnerId:identity.learnerId};
 }
 else if(resource.startsWith('document-organization/')){data=await (await import('./document-organization-api')).documentOrganizationRoute(request,getPostgresServerRuntime(),actor,resource);}
 else if(resource.startsWith('reading/')){data=await (await import('./reading-chapter-store')).readingChapterRoute(request,getPostgresServerRuntime(),actor,resource);}
 else if(resource.startsWith('notes/')){
  const parts=resource.split('/'),root=parts[1],chapter=parts[3],cursor=Number(new URL(request.url).searchParams.get('cursor')??-1);
  if(parts[2]==='read'){
   if(request.method!=='POST'||parts.length!==3||!uuid(root))throw Error('invalid_request');
   if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
   await getPostgresServerRuntime().withTenant(actor,tx=>tx.query('SELECT record_course_note_read_v2($1)',[root]));
   data={recorded:true};
  }else{
  if(request.method!=='GET'||!uuid(root)||parts[2]!=='chapters'||parts.length>4||chapter&&!uuid(chapter)||!Number.isSafeInteger(cursor)||cursor< -1)throw Error('invalid_request');
  const notes=await import('./chaptered-notes-store');data=chapter?await notes.readNoteChapter(getPostgresServerRuntime(),actor,root,chapter):await notes.readNoteChapters(getPostgresServerRuntime(),actor,root,cursor);
  }
 }
 else if(resource==='ai-check'){data=await (await import('./ai-check-api')).aiCheckRoute(request,getPostgresServerRuntime(),actor);}
 else if(isCourseLearningResource(resource)){data=await courseLearningRoute(request,actor,resource,{runtime:getPostgresServerRuntime()});}
 else if((resource==='note-settings'||resource==='section-context'||resource==='sessions'||resource.startsWith('sessions/')||/^jobs\/[^/]+\/events$/.test(resource))&&isFeatureEnabled('course_progressive_learning')){data=resource.startsWith('jobs/')?await (await import('./progressive-api')).courseChatStream(request,actor,resource.split('/')[1]):await (await import('./progressive-api')).progressiveRoute(request,actor,resource);if(data instanceof Response){if(cookie)data.headers.set('set-cookie',cookie);return data;}}
 else if(resource.startsWith('note-generations/')||resource.startsWith('note-visuals/')){data=await (await import('./note-generation-api')).noteGenerationRoute(request,getPostgresServerRuntime(),actor,resource);}
 else if(resource==='note-learning'){data=await (await import('./note-learning')).noteLearning(request,getPostgresServerRuntime(),actor);}
 else if(resource==='recording-chunks'){await store.detail(actor);data=await (await import('./recording-chunks-api')).recordingChunks(request,actor);}
 else if(resource==='notebooks'){
 if(!isFeatureEnabled('course_notebooks'))throw Error('not_found');
 const notebooks=(await import('./notebook-store')).createNotebookStore(getPostgresServerRuntime());
 if(request.method==='GET'){const id=new URL(request.url).searchParams.get('id');if(!uuid(id))throw Error('invalid_request');data=await notebooks.read(actor,id);}
 else{const value=JSON.parse((await readCourseBody(request,3000000)).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_request');data=await notebooks.save(actor,value);}
 }
 else if(resource==='live-transcript'){await store.detail(actor);data=await (await import('./live-transcript-api')).liveTranscript(request,actor);}
 else if(request.method==='GET'){
 const url=new URL(request.url);
 if(resource==='plan')data=await createStudyPlanStore(getPostgresServerRuntime()).view(actor);
 else if(resource==='link-imports'){const cursor=Number(url.searchParams.get('cursor')??0);if(!Number.isInteger(cursor)||cursor<0||cursor>100000)throw Error('invalid_request');data=await createLinkStore(getPostgresServerRuntime()).list(actor,cursor);}
 else if(resource==='note-optimization'){const id=url.searchParams.get('noteId');if(!courseId(id))throw Error('invalid_request');data=await (await import('./note-organization')).readNoteOptimization(getPostgresServerRuntime(),actor,id);}
 else if(resource==='history'){const id=url.searchParams.get('id');if(!courseId(id))throw Error('invalid_request');const version=url.searchParams.has('version')?Number(url.searchParams.get('version')):undefined;if(version!==undefined&&(!Number.isSafeInteger(version)||version<1))throw Error('invalid_request');data=await store.history(actor,id,version);}
 else if(resource==='native-note'){const id=url.searchParams.get('id');if(!courseId(id))throw Error('invalid_request');if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');data=await (await import('./native-note-sync')).readNativeNote(getPostgresServerRuntime(),actor,id);}
 else if(resource==='sources'){const document=url.searchParams.get('document');if(document&&!courseId(document))throw Error('invalid_request');data=await store.sources(actor,document??undefined);}
 else if(resource==='media'){const id=url.searchParams.get('id');const detail=await store.detail(actor);const artifact=detail.artifacts.find(a=>a.id===id&&a.kind==='audio');if(!artifact||typeof artifact.body.audioKey!=='string'||!artifact.body.audioKey.startsWith(`course-media/${workspaceId}/${artifact.id}/`))throw Error('not_found');data={url:await courseMediaUrl(artifact.body.audioKey)};}
 else if(resource==='game-cards')data=await store.gameCards(actor);
 else data=await store.detail(actor);
 }else{
 const raw=(await readCourseBody(request,resource==='artifacts'||resource==='native-note'?3000000:1000000)).toString('utf8');const b=JSON.parse(raw||'{}');
 if(!b||typeof b!=='object'||Array.isArray(b))throw Error('invalid_request');
 if(resource==='native-note'){
 if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
 if(!courseId(b.id)||!Number.isSafeInteger(b.version)||b.version<1||!uuid(b.mutationId))throw Error('invalid_request');
 data=await (await import('./native-note-sync')).saveNativeNote(getPostgresServerRuntime(),actor,{id:b.id,version:b.version,mutationId:b.mutationId,content:b.content});
 }else if(resource==='lesson-archive'){
 if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
 if(!courseId(b.id)||!['source','classroom'].includes(b.kind)||typeof b.archived!=='boolean')throw Error('invalid_request');
 data=await (await import('./lesson-archive')).setLessonArchived(getPostgresServerRuntime(),actor,b.id,b.kind,b.archived);
 }else if(resource==='lesson-pin'){
 if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
 if(!courseId(b.id)||!['source','classroom'].includes(b.kind)||typeof b.pinned!=='boolean')throw Error('invalid_request');
 data=await (await import('./lesson-archive')).setLessonPinned(getPostgresServerRuntime(),actor,b.id,b.kind,b.pinned);
 }else if(resource==='note-candidate'){
 if(!courseId(b.id)||!['apply','discard','undo'].includes(b.action)||b.action==='undo'&&(!Number.isSafeInteger(b.version)||b.version<1))throw Error('invalid_request');
 const organization=await import('./note-organization');
 data=b.action==='undo'?await organization.undoNoteOptimization(getPostgresServerRuntime(),actor,b.id,b.version):await organization.applyNoteCandidate(getPostgresServerRuntime(),actor,b.id,b.action);
 }
 else if(resource==='link-preview'){await store.detail(actor);const {previewLearningLink}=await import('./link-preview');const preview=await previewLearningLink(b.url,request.signal);data=preview.platform==='bilibili'||preview.platform==='youtube'?await createLinkStore(getPostgresServerRuntime()).preview(actor,preview):preview;}
 else if(resource==='link-imports'){const links=createLinkStore(getPostgresServerRuntime());if(b.action==='cancel'||b.action==='retry'||b.action==='resume'){if(b.episodeId!==undefined&&!courseId(b.episodeId))throw Error('invalid_request');data=await links.control(actor,b.action,b.episodeId);}else {if(!courseId(b.snapshotId))throw Error('invalid_request');data=await links.create(actor,b.snapshotId,b.episodeIds,request.headers.get('idempotency-key')??'');}}
 else if(resource==='course'){
 if(b.title!==undefined&&(typeof b.title!=='string'||!b.title.trim()||b.title.length>80)||b.archived!==undefined&&typeof b.archived!=='boolean')throw Error('invalid_request');
 await store.update(actor,{title:b.title?.trim(),archived:b.archived});data={saved:true};
 }else if(resource==='artifacts'){
 if(!['note','conversation','recording','game'].includes(b.kind)||typeof b.title!=='string'||!b.title.trim()||b.title.length>200||!b.body||typeof b.body!=='object'||Array.isArray(b.body)||b.id&&!courseId(b.id)||b.id&&(!Number.isInteger(b.version)||b.version<1))throw Error('invalid_request');
 if(b.kind==='recording'&&(!courseId(b.body.documentVersionId)||!Array.isArray(b.body.materialVersionIds)||b.body.materialVersionIds.length>9||b.body.materialVersionIds.some((id:unknown)=>!courseId(id))||!Array.isArray(b.body.marks)||b.body.marks.length>200||b.body.marks.some((m:{seconds:number;text:string;type:string})=>!m||!Number.isFinite(m.seconds)||m.seconds<0||m.seconds>14400||typeof m.text!=='string'||m.text.length>200||!['important','question'].includes(m.type))||!validLiveTranscript(b.body.liveTranscript)))throw Error('invalid_request');
 if(b.body.notebookId!==undefined){if(!uuid(b.body.notebookId))throw Error('invalid_request');await (await import('./notebook-store')).createNotebookStore(getPostgresServerRuntime()).read(actor,b.body.notebookId);}
 if(b.kind==='note'&&b.body.presentation!==undefined)b.body.presentation=parsePresentation(b.body.presentation);
 if(b.creationKey!==undefined&&(typeof b.creationKey!=='string'||!b.creationKey.length||b.creationKey.length>200))throw Error('invalid_request');data=await store.saveArtifact(actor,b);
 }else if(resource==='plan'){
 data=await createStudyPlanStore(getPostgresServerRuntime()).mutate(actor,b);
 }else if(resource==='jobs'){
 if(b.action==='cancel'||b.action==='retry'){if(!courseId(b.id))throw Error('invalid_request');data=b.action==='cancel'?await store.cancel(actor,b.id):await store.retry(actor,b.id);}
 else{
 const key=request.headers.get('idempotency-key');if(!key||key.length>200||!['note','chat','audio','link','recording'].includes(b.kind))throw Error('invalid_request');
 let input=b.input??{};if(typeof input!=='object'||Array.isArray(input))throw Error('invalid_request');
 if(b.kind==='audio'){input={...input,...audioOptions(input)};const sources=await store.sources(actor,input.documentVersionId);if(!sources.length)throw Error('sources_not_ready');}
 if(input.documentVersionId&&!courseId(input.documentVersionId))throw Error('invalid_request');
 if(['ai-check','short-answer-feedback','note-visual','transcript-organize','document-organize'].includes(input.mode))throw Error('invalid_request');
 if(b.kind==='chat'&&(typeof input.question!=='string'||!input.question.trim()||input.question.length>4000))throw Error('invalid_request');
 if(input.conversationId&&!courseId(input.conversationId))throw Error('invalid_request');
 if(b.kind==='chat'){const context=await getPostgresServerRuntime().withTenant(actor,tx=>validateAssistantContext(tx,actor,input.context));input={...input,context,scopeKey:assistantContextKey(context)};if(input.conversationId){const prior=await getPostgresServerRuntime().withTenant(actor,tx=>tx.query<{body:{scopeKey?:string}}>("SELECT body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='conversation'",[input.conversationId,actor.workspaceId,actor.learnerId]));if(!prior.rows[0]||(prior.rows[0].body.scopeKey??'course')!==input.scopeKey)throw Error('invalid_request');}}
 if(b.kind==='link'){if(input.episodeId)throw Error('invalid_request');input.url=extractLearningUrl(input.url);validateSourceUrl(input.url);}if(b.kind==='recording'&&!courseId(input.recordingId))throw Error('invalid_request');
 if(b.kind==='note'&&input.mode==='reorganize'){
 if(!courseId(input.noteId)||!Number.isSafeInteger(input.version))throw Error('invalid_request');
 let noteSettings;
 if(isFeatureEnabled('course_progressive_learning')){const runtime=getPostgresServerRuntime();const target=(await runtime.withTenant(actor,tx=>tx.query<{body:{sessionId?:string}}>('SELECT body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[input.noteId,actor.workspaceId,actor.learnerId]))).rows[0];if(!target)throw Error('not_found');const progressive=(await import('./progressive-store')).createProgressiveStore(runtime);noteSettings=target.body.sessionId?(await progressive.view(actor,target.body.sessionId)).session.settings:(await progressive.settings(actor)).settings;}
 const options=(await import('./note-optimization')).parseOptimizationOptions(Object.fromEntries(['instruction','range','parentCandidateId'].filter(k=>input[k]!==undefined).map(k=>[k,input[k]])));
 data=await store.scheduleNoteOrganization(actor,input.noteId,input.version,key,noteSettings,options);
 }else data=await store.schedule(actor,b.kind,input,key);
 }
 }else throw Error('invalid_request');
 }
 if(data instanceof Response){if(cookie)data.headers.set('set-cookie',cookie);return data;}
 const response=Response.json({data:data===undefined?{saved:true}:data},{status:resource==='jobs'&&request.method==='POST'?202:200});response.headers.set('cache-control','private, no-store');if(cookie)response.headers.set('set-cookie',cookie);return response;
 }catch(error){const energy=energyErrorResponse(error);if(energy)return energy;
 const code=error instanceof Error?error.message:'';
 const messages:Record<string,string>={chaptered_note_required:'请更新客户端，或在网页版按章节阅读和编辑这份笔记。',ai_check_quote_changed:'检查价格或内容已更新，请重新确认。',ai_check_target_too_large:'单段内容较长，请分成较短的段落后检查。',ai_check_invalid:'这次检查结果需要重新核对，原有内容已保留。',invalid_note_content:'笔记中有暂不支持的内容，原稿仍保留。',invalid_drive_share:'网盘分享链接或提取码有误，请检查后再试。',drive_import_unavailable:'网盘暂未开放直接导入，请先下载文件后上传。',note_generation_uncertain:'已保留内容，上次生成结果尚未确认，请稍后恢复。',invalid_note_presentation:'请选择支持的笔记排版设置。',note_optimization_running:'当前笔记正在优化，完成后可继续提出要求。',note_selection_structure:'请选中完整段落，再进行这项结构调整。',recording_already_saved:'这节录音已保存，请重新读取。',invalid_note_settings:'请选择有效的学习设置，自定义篇幅为每 10 分钟 100–2000 字。',learner_changed:'账号已变化，请回到原账号同步草稿。',invalid_audio:'请选择一份资料及有效的讲解设置。',sources_not_ready:'资料尚未准备好，请先查看资料解析状态。',task_requires_evidence:'请完成任务中的练习或复习，进度会自动保存。',task_unavailable:'这项学习内容已更新或不可用，请返回重新安排。',bilibili_collection_unsupported:'请粘贴 B 站视频或多分集视频链接，暂不支持合集和收藏夹。',source_unavailable:'暂时无法读取课程目录，请稍后重试或上传文件。',source_size_exceeded:'课程目录过大，暂时无法导入。',request_timeout:'网络传输超时，请重试。已保存在本机的录音仍可恢复。',recording_quota_exceeded:'今日录音上传额度已用完，录音仍保留在本机，请稍后重试。',not_found:'课程不存在或你没有访问权限。',invalid_request:'请检查输入后重试。',invalid_plan:'请选择今天或之后的考试日期，每天安排 15–240 分钟。',version_conflict:'这份内容已在其他页面更新。你的修改仍在本地，请先另存或重新加载。',idempotency_conflict:'请求已被使用，请刷新后重试。',course_quota_exceeded:'今日 AI 学习额度已用完，或有 3 项任务正在处理。已有学习内容仍可使用。',ai_consent_required:'请先完成 AI 使用授权。',invalid_source_url:'请输入公开网页或视频链接。',recording_size_exceeded:'录音超过单节大小限制，请保存当前录音后开始下一节。',retry_unavailable:'此任务已无法重试，请重新创建。',live_transcript_quota_exceeded:'本节或今日的实时转写额度已用完。录音仍会保存，结束后会整理。',asr_wav_invalid:'这段声音无法转写，请继续上课。',asr_config_invalid:'实时转写服务尚未配置，录音仍会保存。'};
 Object.assign(messages,courseLearningErrors,{youtube_collection_unsupported:'请粘贴单个 YouTube 视频链接。',source_type_unsupported:'暂不支持该视频链接，请上传文件或粘贴文字。',source_stale:'课堂原话已更新，请重新打开后调整。',teacher_generation_uncertain:'整理结果待确认，原始内容仍可阅读。',document_organization_running:'当前章节正在整理。',flashcard_deck_title_conflict:'闪卡组名称冲突，请稍后重试。',transcript_organization_running:'所选小节正在整理，请先查看已有进度。'});
 const status=code==='not_found'?404:code==='learner_changed'||code==='version_conflict'||code==='idempotency_conflict'||code==='tutor_answer_conflict'?409:code==='course_quota_exceeded'||code==='course_retest_daily_limit'||code==='tutor_quota_exceeded'?429:messages[code]?400:503;
 if(!messages[code])console.error('course_request_failed',error instanceof Error?error.name:'unknown');
 const response=Response.json({error:{code:messages[code]?code:'course_unavailable',message:messages[code]??'课程暂时无法读取，请稍后重试。'}},{status});if(cookie)response.headers.set('set-cookie',cookie);return response;
 }
}
