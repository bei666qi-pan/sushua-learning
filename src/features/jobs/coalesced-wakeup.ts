/** Collapse concurrent notifications, but never discard the last notification. */
export function createCoalescedWakeup(run:()=>Promise<void>,onError:(error:unknown)=>void){
 let pending=false,closed=false,running:Promise<void>|undefined;
 function kick(){
  if(closed)return;
  pending=true;
  if(running)return;
  running=(async()=>{while(pending&&!closed){pending=false;try{await run();}catch(error){onError(error);}}})().finally(()=>{running=undefined;if(pending&&!closed)kick();});
 }
 return {kick,async drain(){while(running)await running;},async close(){closed=true;pending=false;if(running)await running;}};
}
