import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {JobEnvelope} from '@sushua/job-contracts';
import type {CourseActor} from './store';
import type {ClassCheckRound,ClassCheckProgress} from './class-checks-model';
import type {CourseRetestList,CourseRetestView} from './retests-model';
import {readCourseBody} from './request-body';
import {isFeatureEnabled} from '@/lib/feature-flags';

const idPattern='[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const checksPath=new RegExp(`^sessions/(${idPattern})/checks$`,'i');
const retestPath=new RegExp(`^retests/(${idPattern})(?:/(start|answer))?$`,'i');
export const courseLearningErrors:Record<string,string>={
 class_checks_disabled:'本节检查暂时停止准备，已有题目和作答仍保留。',
 session_cancelled:'这节录课已取消，已有笔记和练习仍保留。',
 session_not_finished:'请先结束本节录课，笔记整理完成后会准备检查。',
 course_retests_disabled:'次日新题暂时停止准备，已生成的题目仍可作答。',
 course_retest_not_due:'还未满 24 小时，请按显示的时间回来再测。',
 course_retest_daily_limit:'今天已安排 3 道新题，其余到期任务会继续保留。',
 course_retest_sources_unavailable:'原题或资料已更新，请先查看原笔记；这次再测记录仍保留。',
 course_retest_not_ready:'新题尚未准备好，请稍后从这里继续。',
 course_retest_archived:'这门课已归档，请恢复课程后再开始新题。',
 tutor_answer_conflict:'这次答案已经保存，请重新读取结果。',
 tutor_answer_invalid:'请选择题目中的一个有效选项。',
 tutor_quota_exceeded:'当前学习任务较多，请稍后继续，已有记录仍保留。',
 tutor_context_changed:'题目依据已变化，请先查看原资料，已有作答仍保留。',
 tutor_sources_unavailable:'原文暂不可用，请先检查资料状态。',
 tutor_budget_unavailable:'学习服务暂未准备好，请稍后再试。',
};
export function isCourseLearningResource(resource:string){return resource==='check-progress'||resource==='retests'||checksPath.test(resource)||retestPath.test(resource);}
type ChecksPort={ensure(a:CourseActor,id:string,input:{requestKey:string;automatic?:boolean}):Promise<ClassCheckRound>;read(a:CourseActor,id:string):Promise<ClassCheckRound|null>;progress(a:CourseActor):Promise<ClassCheckProgress>};
type RetestsPort={list(a:CourseActor):Promise<CourseRetestList>;start(a:CourseActor,id:string):Promise<CourseRetestView>;read(a:CourseActor,id:string):Promise<CourseRetestView>;answer(a:CourseActor,id:string,answer:string):Promise<CourseRetestView>};
export type CourseLearningApiDependencies={runtime?:PostgresRuntime;checks?:ChecksPort;retests?:RetestsPort;dispatcher?:{dispatch(job:JobEnvelope):Promise<unknown>}};

/** Called only after the course route has resolved identity and checked origin. */
export async function courseLearningRoute(request:Request,a:CourseActor,resource:string,deps:CourseLearningApiDependencies={}){
 const checks=async()=>{
  if(deps.checks)return deps.checks;
  if(!deps.runtime)throw Error('course_unavailable');
  const {createClassChecksStore}=await import('./class-checks');
  return createClassChecksStore(deps.runtime,{enabled:isFeatureEnabled('course_learning_checks')});
 };
 const retests=async()=>{
  if(deps.retests)return deps.retests;
  if(!deps.runtime)throw Error('course_unavailable');
  const {createCourseRetestStore}=await import('./retests-store');
  return createCourseRetestStore(deps.runtime,{enabled:()=>isFeatureEnabled('course_retests')});
 };
 const body=async()=>{
  let value:unknown;try{value=JSON.parse((await readCourseBody(request,1000)).toString('utf8')||'{}');}catch{throw Error('invalid_request');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_request');
  return value as Record<string,unknown>;
 };
 const publicRetest=async(value:CourseRetestView)=>{
  const {jobs,...visible}=value;
  if(jobs.length){
   const dispatcher=deps.dispatcher??(await import('@/features/jobs/dispatcher-server')).getJobDispatcherServer();
   for(const job of jobs)await dispatcher.dispatch(job);
  }
  return visible;
 };
 const match=resource.match(checksPath);
 if(match){
  if(request.method==='GET')return (await checks()).read(a,match[1]);
  if(request.method!=='POST')throw Error('invalid_request');
  const value=await body(),key=request.headers.get('idempotency-key');
  if(Object.keys(value).length||!key||key.trim()!==key||key.length>200)throw Error('invalid_request');
  return (await checks()).ensure(a,match[1],{requestKey:key});
 }
 if(resource==='check-progress'){if(request.method!=='GET')throw Error('invalid_request');return (await checks()).progress(a);}
 if(resource==='retests'){if(request.method!=='GET')throw Error('invalid_request');return (await retests()).list(a);}
 const retest=resource.match(retestPath);
 if(!retest)throw Error('not_found');
 if(!retest[2]){if(request.method!=='GET')throw Error('invalid_request');return publicRetest(await (await retests()).read(a,retest[1]));}
 if(request.method!=='POST')throw Error('invalid_request');
 const value=await body();
 if(retest[2]==='start'){
  if(Object.keys(value).length)throw Error('invalid_request');
  return publicRetest(await (await retests()).start(a,retest[1]));
 }
 if(Object.keys(value).some(key=>key!=='answer')||typeof value.answer!=='string'||!/^[A-D]$/.test(value.answer))throw Error('invalid_request');
 return publicRetest(await (await retests()).answer(a,retest[1],value.answer));
}
