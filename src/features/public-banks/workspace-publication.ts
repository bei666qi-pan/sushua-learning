import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {CurrentIdentity} from '@/features/auth/current-identity';
import type {ReadQuestion} from '@/features/questions/question-read-module';
import type {DraftQuestion} from '@/lib/types';
import {syncCatalogBank} from './catalog-store';

type Actor={learnerId:string;userId?:string};
type Source={getOwnedWorkspace(actor:Actor&{workspaceId:string}):Promise<{id:string;title:string}|undefined>;listWorkspaceQuestions(actor:Actor,input:{workspaceId:string;limit:number;cursor?:string}):Promise<{items:ReadQuestion[];nextCursor?:string}>};
export function publicQuestion(q:ReadQuestion):DraftQuestion {
 if(!Array.isArray(q.answer)||!q.answer.length||q.answer.some(a=>typeof a!=='string'||!a.trim()))throw Error('invalid_public_question');
 const answers=q.answer as string[];
 if(!q.stem.trim()||q.stem.length>20_000)throw Error('invalid_public_question');
 let type:DraftQuestion['type']='short',options:string[]=[],answer=answers.join('\n');
 if(q.type==='single_choice'||q.type==='multiple_choice'){
  if(!Array.isArray(q.options)||q.options.length<2||q.options.length>8)throw Error('invalid_public_question');
  const values=q.options as {id:string;text:string}[];
  if(values.some(v=>!v||typeof v.id!=='string'||typeof v.text!=='string'||!v.text.trim())||new Set(values.map(v=>v.id)).size!==values.length)throw Error('invalid_public_question');
  options=values.map(v=>v.text);type=q.type==='single_choice'?'single':'multiple';
  if(type==='single'&&answers.length!==1)throw Error('invalid_public_question');
  answer=answers.map(id=>{const index=values.findIndex(v=>v.id===id);if(index<0)throw Error('invalid_public_question');return String.fromCharCode(65+index);}).sort().join('');
 }else if(q.type==='true_false'){
  type='judge';answer=({'true':'对','false':'错','正确':'对','错误':'错','对':'对','错':'错'} as Record<string,string>)[answers[0].toLowerCase()];
  if(answers.length!==1||!answer)throw Error('invalid_public_question');
 }else if(q.type==='fill_blank')type='fill';
 return {type,stem:q.stem,options,answer,...(q.explanation?{explanation:q.explanation}:{}),...(q.chapter?{chapter:q.chapter}:{})};
}
export function publicationForWorkspace(db:DatabaseSync,id:string):{slug:string;questionCount:number;visibility:'public'|'unlisted'}|undefined {
 const row=db.prepare("SELECT b.slug,b.visibility,(SELECT count(*) FROM questions WHERE bank_id=b.id) questionCount FROM workspace_publications p JOIN banks b ON b.id=p.bank_id WHERE p.workspace_id=? AND b.visibility IN ('public','unlisted')").get(id) as {slug:string;questionCount:number;visibility:'public'|'unlisted'}|undefined;
 return row?{...row}:undefined;
}
function publish(db:DatabaseSync,workspace:{id:string;title:string},questions:DraftQuestion[],visibility:'public'|'unlisted'){
 const fingerprint=createHash('sha256').update(JSON.stringify({title:workspace.title,questions})).digest('hex');
 db.exec('BEGIN IMMEDIATE');
 try{
  const existing=db.prepare('SELECT bank_id,fingerprint FROM workspace_publications WHERE workspace_id=?').get(workspace.id) as {bank_id:number;fingerprint:string}|undefined;
  let id=existing?.bank_id;
  if(!id){const inserted=db.prepare("INSERT INTO banks(slug,title,visibility,owner_key_hash) VALUES(?,?,?,?)").run(`s-${randomUUID().replaceAll('-','')}`,workspace.title,visibility,createHash('sha256').update(randomUUID()).digest('hex'));id=Number(inserted.lastInsertRowid);}
  db.prepare('UPDATE banks SET visibility=? WHERE id=?').run(visibility,id);
  if(!existing||existing.fingerprint!==fingerprint){
   db.prepare("UPDATE banks SET title=? WHERE id=?").run(workspace.title,id);
   db.prepare('DELETE FROM questions WHERE bank_id=?').run(id);
   const insert=db.prepare('INSERT INTO questions(bank_id,type,stem,options_json,answer,explanation,sort,chapter) VALUES(?,?,?,?,?,?,?,?)');
   questions.forEach((q,index)=>insert.run(id!,q.type,q.stem,JSON.stringify(q.options),q.answer,q.explanation??'',index,q.chapter??''));
   db.prepare('INSERT INTO workspace_publications(workspace_id,bank_id,fingerprint) VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET bank_id=excluded.bank_id,fingerprint=excluded.fingerprint').run(workspace.id,id,fingerprint);

  }
  if(visibility==='public')syncCatalogBank(db,id);else db.prepare('DELETE FROM bank_catalog WHERE bank_id=?').run(id);
  db.exec('COMMIT');return publicationForWorkspace(db,workspace.id)!;
 }catch(error){db.exec('ROLLBACK');throw error;}
}
function withdraw(db:DatabaseSync,id:string){
 db.exec('BEGIN IMMEDIATE');try{
  const p=db.prepare('SELECT bank_id FROM workspace_publications WHERE workspace_id=?').get(id) as {bank_id:number}|undefined;
  if(p){db.prepare('DELETE FROM bank_catalog WHERE bank_id=?').run(p.bank_id);db.prepare('DELETE FROM questions WHERE bank_id=?').run(p.bank_id);db.prepare('DELETE FROM banks WHERE id=?').run(p.bank_id);db.prepare('DELETE FROM workspace_publications WHERE workspace_id=?').run(id);}
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}
export function createWorkspacePublicationHandlers(deps:{enabled:boolean;publicOrigin?:string;identity:{resolve(request:Request):Promise<CurrentIdentity>};source:Source;database:()=>DatabaseSync}){
 const handle=async(request:Request,id:string,method:'GET'|'POST'|'DELETE')=>{
  const error=(status:number,message:string)=>Response.json({error:{message}},{status});
  if(!deps.enabled)return error(404,'服务暂未开放');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))return error(400,'学习内容地址无效');
  const origin=new URL(deps.publicOrigin??request.url).origin;
  if(method!=='GET'&&(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site'))return error(403,'请求来源无效');
  try{
   const actor=await deps.identity.resolve(request);const workspace=await deps.source.getOwnedWorkspace({...actor,workspaceId:id});
   if(!workspace)return error(403,'只有这份学习内容的创建者可以管理公开题目');
   let data:unknown;
   if(method==='DELETE'){withdraw(deps.database(),id);data={published:false};}
   else if(method==='GET')data=publicationForWorkspace(deps.database(),id)??{published:false};
   else{
    let visibility:'public'|'unlisted'='public';
    if(request.body){let body:unknown;try{body=await request.json();}catch{return error(400,'分享设置无效');}if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).join(',')!=='visibility'||!['public','unlisted'].includes(String((body as {visibility:unknown}).visibility)))return error(400,'分享设置无效');visibility=(body as {visibility:'public'|'unlisted'}).visibility;}
    const questions:DraftQuestion[]=[];let cursor:string|undefined;const visited=new Set<string>();
    do {const result=await deps.source.listWorkspaceQuestions(actor,{workspaceId:id,limit:100,cursor});
     for(const q of result.items){
      if(q.status!=='ready')continue;
      try{questions.push(publicQuestion(q));}
      catch(error){if(!(error instanceof Error&&error.message==='invalid_public_question'))throw error;}
     }
     if(questions.length>2000)return error(409,'可公开题目超过 2000 道，请先拆分学习内容');
     cursor=result.nextCursor;if(cursor&&visited.has(cursor))throw Error('invalid_question_cursor');if(cursor)visited.add(cursor);
    }while(cursor);
    if(!questions.length)return error(409,'还没有已确认的题目，请先生成并确认题目后再公开');
    data=publish(deps.database(),workspace,questions,visibility);
   }
   const response=Response.json({data});if(actor.kind==='guest')response.headers.set('set-cookie',actor.setCookie);return response;
  }catch(e){return error(e instanceof Error&&e.message==='invalid_public_question'?409:503,e instanceof Error&&e.message==='invalid_public_question'?'有题目的答案格式暂不支持公开，请检查后重试':'暂时无法处理公开题库，请稍后重试');}
 };
 return {GET:(r:Request,id:string)=>handle(r,id,'GET'),POST:(r:Request,id:string)=>handle(r,id,'POST'),DELETE:(r:Request,id:string)=>handle(r,id,'DELETE')};
}
