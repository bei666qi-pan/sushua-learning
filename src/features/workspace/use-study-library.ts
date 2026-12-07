'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {createContext,createElement,useCallback,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {createWorkspaceClient,type WorkspaceListItem} from './client';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {forgetBank,loadMyBanks} from '@/features/quiz/bank-bookmarks';
import {readRecentStudy,writeRecentStudy,canRememberStudy,type RecentStudy} from './recent-study';
export const studyClient=createWorkspaceClient();
const readLibrary=(signal:AbortSignal)=>studyClient.listWithIdentity(signal);
type LibraryState={enabled:boolean;items:WorkspaceListItem[];setItems:React.Dispatch<React.SetStateAction<WorkspaceListItem[]>>;banks:ReturnType<typeof loadMyBanks>;bankError:string;retryBanks:()=>void;loading:boolean;error:string;reload:()=>void;learnerId?:string;identityKind:'guest'|'user';recent:RecentStudy|null;remember:(value:RecentStudy)=>void;removeBank:(slug:string)=>void};
const LibraryContext=createContext<LibraryState|null>(null);
const noop=()=>{};
export function StudyLibraryProvider({enabled,children}:{enabled:boolean;children:ReactNode}){
 const [items,setItems]=useState<WorkspaceListItem[]>([]),[banks,setBanks]=useState<ReturnType<typeof loadMyBanks>>([]);
 const [learnerId,setLearnerId]=useState<string>(),[identityKind,setIdentityKind]=useState<'guest'|'user'>('guest');
 const [recent,setRecent]=useState<RecentStudy|null>(null);
 const [bankError,setBankError]=useState(''),[bankRetry,setBankRetry]=useState(0);
 const verifiedBankScope=useRef<string|undefined>(undefined);
 const {loading,error,reload}=useResumableRead(enabled?readLibrary:undefined,next=>{
  setItems(next.items);setLearnerId(next.learnerId);setIdentityKind(next.identityKind);
  if(next.learnerId&&verifiedBankScope.current===next.learnerId)setBanks(loadMyBanks(next.learnerId));
  setRecent(next.learnerId?readRecentStudy(localStorage,next.learnerId):null);
 });
 useEffect(()=>{
  if(!enabled){verifiedBankScope.current='local-browser';setBankError('');setBanks(loadMyBanks('local-browser'));setRecent(readRecentStudy(localStorage,'local-browser'));return;}
  let active=true,request:AbortController|undefined;
  const invalidate=()=>{request?.abort();verifiedBankScope.current=undefined;setBanks([]);};
  const verify=()=>{
   invalidate();setBankError('');if(!learnerId||document.visibilityState==='hidden')return;
   const controller=new AbortController();request=controller;
   void fetch('/api/v1/ai-consent',{credentials:'same-origin',cache:'no-store',signal:controller.signal}).then(async response=>{
    const body=await response.json();if(!response.ok||typeof body?.data?.learnerId!=='string')throw Error('identity_unavailable');
    if(!active||controller.signal.aborted)return;
    if(body.data.learnerId!==learnerId){void reload();return;}
    verifiedBankScope.current=learnerId;setBanks(loadMyBanks(learnerId));
   }).catch(()=>{if(active&&!controller.signal.aborted)setBankError('题库列表暂时无法读取。');});
  };
  const visible=()=>{if(document.visibilityState==='hidden')invalidate();else verify();};
  verify();window.addEventListener('focus',verify);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;request?.abort();window.removeEventListener('focus',verify);document.removeEventListener('visibilitychange',visible);};
 },[enabled,learnerId,reload,bankRetry]);
 useEffect(()=>{window.addEventListener('study-library-changed',reload);return()=>window.removeEventListener('study-library-changed',reload);},[reload]);
 const hasBackgroundWork=items.some(item=>['waiting','running'].includes(item.processingState??''));
 useEffect(()=>{if(!enabled||!hasBackgroundWork)return;const timer=setInterval(()=>{if(document.visibilityState==='visible')reload();},3000);return()=>clearInterval(timer);},[enabled,hasBackgroundWork,reload]);
 const remember=useCallback((value:RecentStudy)=>{const scope=enabled?learnerId:'local-browser';if(!scope)return;writeRecentStudy(localStorage,scope,value);setRecent(value);if(verifiedBankScope.current===scope)setBanks(loadMyBanks(scope));},[enabled,learnerId]);
 const removeBank=useCallback((slug:string)=>{const scope=enabled?learnerId:'local-browser';if(!scope||verifiedBankScope.current!==scope)return;forgetBank(slug,scope);setBanks(loadMyBanks(scope));},[enabled,learnerId]);
 const retryBanks=useCallback(()=>setBankRetry(n=>n+1),[]);
 const visibleBanks=verifiedBankScope.current===(enabled?learnerId:'local-browser')?banks:[];
 return createElement(LibraryContext.Provider,{value:{enabled,items,setItems,banks:visibleBanks,bankError,retryBanks,loading,error,reload,learnerId,identityKind,recent,remember,removeBank}},children);
}
export function useStudyLibrary(enabled:boolean){
 const state=useContext(LibraryContext);
 return state??{enabled:false,items:[],setItems:noop,banks:[],bankError:'',retryBanks:noop,loading:enabled,error:'',reload:noop,identityKind:'guest' as const,recent:null,remember:noop,removeBank:noop,learnerId:undefined};
}
export function useRememberStudy(value:Omit<RecentStudy,'openedAt'>|null,sessionLearnerId?:string|null){
 const {remember,learnerId}=useStudyLibrary(false);
 const kind=value?.kind,id=value?.id,title=value?.title,attemptId=value?.attemptId,versionId=value?.versionId,classroomId=value?.classroomId;
 useEffect(()=>{if(kind&&id&&title&&canRememberStudy(kind,learnerId,sessionLearnerId))remember({kind,id,title,attemptId,versionId,classroomId,openedAt:Date.now()});},[kind,id,title,attemptId,versionId,classroomId,remember,learnerId,sessionLearnerId]);
}
