import {createHash,randomUUID} from 'node:crypto';
import type {DriveShare} from './cloud-drive-link';
import {validateStudyFile} from './file-policy';

// Web protocol, isolated from the import pipeline. References: OpenList's quark
// driver and QuarkPanTool (Apache-2.0). No mobile/TV/Agent application identity.
const PAN='https://pan.quark.cn',DRIVE='https://drive-pc.quark.cn/1/clouddrive';
export const QUARK_USER_AGENT='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
export type DriveEntry={id:string;parentId:string;name:string;size:number;folder:boolean;mime?:string;unavailable?:string;token?:string};
export type QuarkDirectory={title:string;entries:DriveEntry[];hasMore:boolean;isOwner:boolean};
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Untrusted web payload; validate before returning domain types.
type Json=Record<string,any>;
export class DriveError extends Error {constructor(public code:string){super(code);}}
export function createQuarkAdapter(fetcher:typeof fetch=fetch){
 async function json(url:URL|string,cookie='',body?:unknown){
  const response=await fetcher(url,{method:body===undefined?'GET':'POST',headers:{'user-agent':QUARK_USER_AGENT,origin:PAN,referer:PAN+'/',accept:'application/json',...(cookie?{cookie}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
  if(response.status===401||response.status===403)throw new DriveError('drive_login_expired');
  if(response.status===429)throw new DriveError('drive_rate_limited');
  const text=await response.text();if(text.length>1500000)throw new DriveError('drive_unavailable');
  let value:Json;try{value=JSON.parse(text);}catch{throw new DriveError('drive_unavailable');}
  if(!response.ok){checked(value);throw new DriveError('drive_unavailable');}
  return {value,cookies:response.headers.getSetCookie().map(c=>c.split(';')[0]).filter(c=>/^[\w-]+=[^\r\n;]*$/.test(c))};
 }
 function endpoint(path:string,params:Record<string,string>={}){const u=new URL(DRIVE+path);u.search=new URLSearchParams({pr:'ucpro',fr:'pc',uc_param_str:'',...params}).toString();return u;}
 function checked(v:Json){
  if(v.status===200&&(!v.code||v.code===0))return v;
  if([31001,41001,41013,32003].includes(v.code)||/登录|login/i.test(v.message??''))throw new DriveError('drive_login_expired');
  if(/提取码|密码|passcode/i.test(v.message??''))throw new DriveError('drive_code_invalid');
  if(/取消|失效|不存在|违规|expired/i.test(v.message??''))throw new DriveError('drive_share_expired');
  if(/空间|容量/.test(v.message??''))throw new DriveError('drive_capacity_exceeded');
  if(/会员|限制|频繁|limit/i.test(v.message??''))throw new DriveError('drive_restricted');
  throw new DriveError('drive_unavailable');
 }
 async function exchangeTicket(ticket:string,method:'scan'|'mobile'='mobile'){
  if(typeof ticket!=='string'||!ticket.trim()||ticket.length>4096||/[\r\n]/.test(ticket))throw new DriveError('invalid_request');
   const info=new URL(PAN+'/account/info');info.search=new URLSearchParams({st:ticket,lw:method}).toString();
   const result=await json(info);let cookie=result.cookies.join('; ');
   if(!cookie||!result.value.data)throw new DriveError('drive_login_unavailable');
   // The web file API can rotate/add its session cookie after account sign-in.
   const warm=await json(endpoint('/config'),cookie);
   const jar=new Map(cookie.split('; ').map(c=>[c.split('=')[0],c]));for(const c of warm.cookies)jar.set(c.split('=')[0],c);cookie=[...jar.values()].join('; ');
   const uid=cookie.match(/(?:^|; )__uid=([^;]+)/)?.[1]??result.value.data.uid;
   if(!uid)throw new DriveError('drive_login_unavailable');
   return {cookie,accountId:createHash('sha256').update(String(uid)).digest('hex'),label:String(result.value.data.nickname??'夸克账号').slice(0,80)};
 }
 return {
  exchangeTicket,
  async startLogin(){
   const u=new URL('https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin');u.search=new URLSearchParams({client_id:'532',v:'1.2',request_id:randomUUID()}).toString();
   const {value}=await json(u);const token=value.data?.members?.token;
   if(value.status!==2000000||typeof token!=='string'||token.length>2048)throw new DriveError('drive_login_unavailable');
   const qr=new URL('https://su.quark.cn/4_eMHBJ');qr.search=new URLSearchParams({token,client_id:'532',ssb:'weblogin',uc_param_str:'',uc_biz_str:'S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0'}).toString();
   return {token,url:qr.href};
  },
  async pollLogin(token:string){
   const u=new URL('https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken');u.search=new URLSearchParams({client_id:'532',v:'1.2',token,request_id:randomUUID()}).toString();
   const {value}=await json(u);const ticket=value.data?.members?.service_ticket;
   if(value.status===50004001)return null;
   if(value.status!==2000000||typeof ticket!=='string')throw new DriveError('drive_qr_expired');
   return exchangeTicket(ticket,'scan');
  },
  async shareToken(share:DriveShare,cookie:string){const v=checked((await json(endpoint('/share/sharepage/token'),cookie,{pwd_id:share.shareId,passcode:share.code??''})).value);if(typeof v.data?.stoken!=='string')throw new DriveError('drive_share_expired');return v.data.stoken as string;},
  async directory(share:DriveShare,token:string,cookie:string,parentId='0',page=1):Promise<QuarkDirectory>{
   const v=checked((await json(endpoint('/share/sharepage/detail',{pwd_id:share.shareId,stoken:token,pdir_fid:parentId,_page:String(page),_size:'100',_sort:'file_type:asc,file_name:asc',force:'0'}),cookie)).value);
   if(!Array.isArray(v.data?.list)||v.data.list.length>100)throw new DriveError('drive_unavailable');
   const entries=v.data.list.map((f:Json):DriveEntry=>{
    if(typeof f.fid!=='string'||!f.fid||f.fid.length>200||typeof f.file_name!=='string'||f.file_name.length>255||/[\\/\u0000-\u001f]/.test(f.file_name))throw new DriveError('drive_unavailable');
    const row:DriveEntry={id:f.fid,parentId,name:f.file_name,size:Number(f.size??0),folder:f.dir===true,token:typeof f.share_fid_token==='string'?f.share_fid_token:undefined};
    if(!row.folder)try{row.mime=validateStudyFile({name:row.name,size:row.size,type:''});}catch(e){row.unavailable=e instanceof Error&&e.message.startsWith('不支持此格式')?'暂不支持此格式':row.size<1?'文件为空':'文件超出大小限制';}
    return row;
   });
   return {title:String(v.data.share?.title??v.data.title??(parentId==='0'&&entries.length===1?entries[0].name:'夸克分享')).slice(0,200),entries,hasMore:Number(v.metadata?._total??0)>page*100||entries.length===100&&v.metadata?._total===undefined,isOwner:v.data.is_owner===true};
  },
  async findFolder(cookie:string,name:string,parentId='0'){const v=checked((await json(endpoint('/file/search',{q:name,_page:'1',_size:'100'}),cookie)).value);return (v.data?.list as Json[]|undefined)?.find(f=>f.dir===true&&f.file_name===name&&f.pdir_fid===parentId)?.fid as string|undefined;},
  async createFolder(cookie:string,name:string,parentId='0'){const v=checked((await json(endpoint('/file'),cookie,{pdir_fid:parentId,file_name:name,dir_path:'',dir_init_lock:false})).value);if(typeof v.data?.fid!=='string')throw new DriveError('drive_unavailable');return v.data.fid as string;},
  async ownFiles(cookie:string,parentId:string){return checked((await json(endpoint('/file/sort',{pdir_fid:parentId,_page:'1',_size:'100',_sort:'file_name:asc'}),cookie)).value).data?.list as Json[];},
  async save(share:DriveShare,token:string,entry:DriveEntry,cookie:string,folderId:string){const v=checked((await json(endpoint('/share/sharepage/save'),cookie,{fid_list:[entry.id],fid_token_list:[entry.token],to_pdir_fid:folderId,pwd_id:share.shareId,stoken:token,pdir_fid:entry.parentId,scene:'link'})).value);if(typeof v.data?.task_id!=='string')throw new DriveError('drive_unavailable');return v.data.task_id as string;},
  async task(cookie:string,taskId:string){const v=checked((await json(endpoint('/task',{task_id:taskId,retry_index:'0'}),cookie)).value);return v.data as {status:number;save_as?:{save_as_top_fids?:string[]}};},
  async downloadUrl(cookie:string,id:string){const v=checked((await json(endpoint('/file/download'),cookie,{fids:[id]})).value);const row=v.data?.find((f:Json)=>f.fid===id);const url=row?.download_url;if(typeof url!=='string')throw new DriveError('drive_restricted');const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.port)throw new DriveError('drive_unavailable');return u.href;},
 };
}
