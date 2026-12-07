import {createHash} from 'node:crypto';
import {getBank,getQuestions} from '@/lib/db';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {bankQuestion} from '@/features/quiz/study-model';
import {createAnnotationHandler,type AnnotationIdentity} from './api';
import {questionFingerprintInput,type AnnotationScope} from './model';
import {annotationBankAccess} from './bank-access';
import {createAnnotationStore} from './store';
import {authorizeNotebookCard} from '../courses/notebook-store';
export async function authorizeAnnotation(request:Request,actor:AnnotationIdentity,scope:AnnotationScope){
 if(scope.kind!=='notebook'&&!isFeatureEnabled('question_annotations'))throw Error('annotation_not_found');
 if(scope.kind==='notebook'){
  if(!isFeatureEnabled('course_notebooks'))throw Error('annotation_not_found');
  await authorizeNotebookCard(getPostgresServerRuntime(),{...actor,workspaceId:scope.workspaceId},scope);
 }else if(scope.kind==='bank'){
  const bank=getBank(scope.bankSlug);
  if(!bank||bank.visibility==='private'&&!await annotationBankAccess(bank,actor,request.headers.get('x-owner-key')))throw Error('annotation_not_found');
  const question=getQuestions(bank.id).find(q=>q.id===scope.questionId);
  if(!question)throw Error('annotation_not_found');
  if(createHash('sha256').update(questionFingerprintInput(bankQuestion(question))).digest('hex')!==scope.contentHash)throw Error('annotation_context_conflict');
 }else{
  const found=await getPostgresServerRuntime().withTenant({...actor,workspaceId:scope.workspaceId},tx=>tx.query(`SELECT v.id FROM question_versions v JOIN questions q ON q.id=v.question_id JOIN workspaces w ON w.id=v.workspace_id JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$3 WHERE v.id=$1 AND v.workspace_id=$2 AND w.deleted_at IS NULL AND q.status<>'archived'`,[scope.versionId,scope.workspaceId,actor.learnerId]));
  if(!found.rows.length)throw Error('annotation_not_found');
 }
}
export function annotationRoute(request:Request){
 if(!isFeatureEnabled('question_annotations')&&!isFeatureEnabled('course_notebooks'))return Promise.resolve(Response.json({error:{code:'not_found'}},{status:404}));
 return createAnnotationHandler({enabled:true,origin:process.env.APP_URL?new URL(process.env.APP_URL).origin:undefined,resolve:r=>getCurrentIdentityServer().resolve(r),authorize:authorizeAnnotation,store:createAnnotationStore(getPostgresServerRuntime())})(request);
}
