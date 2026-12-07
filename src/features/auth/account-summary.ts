export type AccountSummary = {kind:'user';displayName:string}|{kind:'guest'}|{kind:'error'};

/** A failed identity read must never present an authenticated learner as a guest. */
export async function readAccountSummary(readSession:()=>Promise<{user:{name?:string|null;email?:string|null}}|null>):Promise<AccountSummary>{
 try{
  const session=await readSession();
  return session?{kind:'user',displayName:session.user.name?.trim()||session.user.email?.trim()||'已登录'}:{kind:'guest'};
 }catch{return {kind:'error'};}
}
