type Guard=()=>Promise<boolean>;
const guards=new Map<symbol,Guard>();
let pending:Promise<boolean>|undefined;

/** Reading navigation shares a save barrier, without importing the editor into navigation. */
export function registerNoteEditGuard(guard:Guard){
 const key=Symbol();guards.set(key,guard);return()=>{guards.delete(key);};
}
export function hasNoteEditGuard(){return guards.size>0;}
export async function runNoteNavigation(action:()=>void):Promise<boolean>{
 if(pending)return false;
 if(!guards.size){action();return true;}
 const operation=(async()=>{for(const guard of [...guards.values()])if(!await guard())return false;action();return true;})();
 pending=operation;
 try{return await operation;}finally{if(pending===operation)pending=undefined;}
}
