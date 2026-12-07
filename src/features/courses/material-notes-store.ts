import {currentGenerationLocale} from '@/i18n/generation';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {isEnergyUnlimited} from '@/features/energy/server';
import {DEFAULT_NOTE_SETTINGS,parseNoteSettings} from './progressive-model';
import {isFeatureEnabled} from '@/lib/feature-flags';
import type {CourseActor} from './store';

export function materialSummaryKey(id:string,locale=currentGenerationLocale()){return `material-summary:${id}${locale==='zh-CN'?'':`:${locale}`}`;}

/** One summary per document version and language; repeated clicks and import recovery reuse the same job. */
export async function ensureMaterialNote(tx:TenantTransaction,actor:CourseActor,documentVersionId:string,noteSettings?:unknown,includedInImport=false){
 const document=(await tx.query<{filename:string}>(`SELECT d.filename FROM document_versions v JOIN documents d ON d.id=v.document_id JOIN workspaces w ON w.id=v.workspace_id WHERE v.id=$1 AND v.workspace_id=$2 AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL AND d.deleted_at IS NULL AND (d.current_version_id=v.id OR d.current_version_id IS NULL)`,[documentVersionId,actor.workspaceId,actor.learnerId])).rows[0];
 if(!document)throw Error('learning_not_found');
 await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
 await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+actor.learnerId]);
 const key=materialSummaryKey(documentVersionId);
 const prior=(await tx.query<{id:string}>('SELECT id FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3',[actor.workspaceId,actor.learnerId,key])).rows[0];
 if(prior)return prior;
 const count=(await tx.query<{total:number;active:number}>(`SELECT count(*)::int AS total,count(*) FILTER(WHERE state IN ('queued','running'))::int AS active FROM course_jobs WHERE learner_id=$1 AND coalesce(input->>'mode','')<>'note-visual' AND created_at>=date_trunc('day',now())`,[actor.learnerId])).rows[0];
 if((!await isEnergyUnlimited(tx)&&count.total>=30)||count.active>=3)throw Error('course_quota_exceeded');
 const settings=noteSettings??(await tx.query<{settings:unknown}>('SELECT settings FROM course_note_settings WHERE workspace_id=$1',[actor.workspaceId])).rows[0]?.settings??DEFAULT_NOTE_SETTINGS;
 const input={mode:'material-summary',...(isFeatureEnabled('course_chaptered_notes')?{noteLayout:'chapters-v1'}:{}),...(includedInImport?{usageParentDocument:documentVersionId}:{}),documentVersionId,title:document.filename,noteSettings:parseNoteSettings(settings)};
 const hash=createHash('sha256').update(JSON.stringify({kind:'note',input,...(currentGenerationLocale()!=='zh-CN'?{outputLocale:currentGenerationLocale()}:{})})).digest('hex');
 return (await tx.query<{id:string}>(`INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,'note',$4,$5,$6) RETURNING id`,[uuidv7(),actor.workspaceId,actor.learnerId,JSON.stringify(input),hash,key])).rows[0];
}
