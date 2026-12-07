import type {PostgresRuntime} from '@/db/postgres/runtime';
import {readAiControl} from '@/features/ai/ai-control';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {fetchDeepSeekPage,DeepSeekFetchError,WEB_FETCH_COST,type WebPage,type WebFetchUsage} from './deepseek-web-fetch';
import type {CourseActor} from './store';
import {parseDriveShare} from '../uploads/cloud-drive-link';

type Snapshot={state:'pending'|'ready'|'failed';url:string;page?:WebPage;usage?:WebFetchUsage};
export type WebSourceStore={reserve(url:string):Promise<WebPage|undefined>;save(snapshot:Snapshot):Promise<void>};

/** A job may spend at most one successful Fetch request. Unknown requests remain
 * held; a worker restart must not silently send the same paid request again. */
export async function readCourseWebSource(url:string,store:WebSourceStore,signal?:AbortSignal,fetchPage=fetchDeepSeekPage){
 signal?.throwIfAborted();
 if(parseDriveShare(url))throw Error('drive_import_unavailable');
 const cached=await store.reserve(url);if(cached)return cached;
 let page:WebPage;
 try{page=await fetchPage(url,signal);}
 catch(error){
  if(error instanceof DeepSeekFetchError)await store.save({state:'failed',url,usage:error.usage});
  else await store.save({state:'failed',url,usage:{provider:'deepseek',model:'web-fetch',basis:'published_request_rate',currency:'CNY',requests:0,cost:'0.000000',reservedCost:WEB_FETCH_COST,status:'failed'}});
  throw error;
 }
 await store.save({state:'ready',url,page,usage:page.usage});return page;
}

export function courseWebSourceStore(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;lease_token:string}):WebSourceStore{
 return {
  async reserve(url){return runtime.withTenant(actor,async tx=>{
   const row=(await tx.query<{source_snapshot:Snapshot|null}>("SELECT source_snapshot FROM course_jobs WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND lease_token=$4 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,actor.workspaceId,actor.learnerId,job.lease_token])).rows[0];
   if(!row)throw Error('job_cancelled');await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   const snapshot=row.source_snapshot;if(snapshot&&snapshot.url!==url)throw Error('invalid_source_url');
   if(snapshot?.state==='ready'&&snapshot.page)return snapshot.page;
   if(snapshot&&(snapshot.state==='pending'||snapshot.usage?.cost===null))throw Error('web_fetch_pending_receipt');
   if(snapshot?.usage?.cost&&Number(snapshot.usage.cost)>0)throw Error('web_fetch_budget_exceeded');
   readAiControl('document.parse',128,60000);
   await tx.query('UPDATE course_jobs SET source_snapshot=$2::jsonb,updated_at=now() WHERE id=$1',[job.id,JSON.stringify({state:'pending',url,usage:{provider:'deepseek',model:'web-fetch',basis:'published_request_rate',currency:'CNY',requests:0,cost:null,reservedCost:WEB_FETCH_COST,status:'unknown'}})]);return undefined;
  });},
  async save(snapshot){await runtime.withTenant(actor,async tx=>{
   // Persist receipts even if the lease was cancelled in flight. A newer worker
   // cannot send another request while this job's checkpoint is pending.
   const result=await tx.query("UPDATE course_jobs SET source_snapshot=$4::jsonb,usage=coalesce(usage,'[]'::jsonb)||$5::jsonb,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND source_snapshot->>'state'='pending' AND source_snapshot->>'url'=$6 RETURNING id",[job.id,actor.workspaceId,actor.learnerId,JSON.stringify(snapshot),JSON.stringify([snapshot.usage]),snapshot.url]);
   if(!result.rows.length)throw Error('web_fetch_checkpoint_unavailable');
  });},
 };
}
