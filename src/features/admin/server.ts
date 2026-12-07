import type {createAdminRuntime} from './runtime';
let runtime:ReturnType<typeof createAdminRuntime>|undefined;
let pending:Promise<ReturnType<typeof createAdminRuntime>>|undefined;

/** One runtime per process; credential changes require process restart.
 * Check the flag on every request, including after initialization. */
export async function dispatchAdminRequest(action:'login'|'logout'|'retention',request:Request){
  if(process.env.FEATURE_ADMIN_CONSOLE!=='true')return unavailable(404);
  try{
    if(!runtime){
      pending??=import('./runtime').then(({createAdminRuntime})=>createAdminRuntime(process.env));
      try{runtime=await pending;}finally{pending=undefined;}
    }
    if(!runtime)return unavailable(404);
    return await runtime[action](request);
  }catch{return unavailable(503);}
}
function unavailable(status:number){return Response.json({status:status===404?'not_found':'unavailable'},
  {status,headers:{'cache-control':'no-store'}});}

export async function verifyAdminConsoleSession(token:string){
 if(process.env.FEATURE_ADMIN_CONSOLE!=='true')return false;
 if(!runtime){pending??=import('./runtime').then(({createAdminRuntime})=>createAdminRuntime(process.env));try{runtime=await pending;}finally{pending=undefined;}}
 return runtime?runtime.verify(token):false;
}
