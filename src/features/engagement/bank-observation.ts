export type BankObservation={learnerId:string;sessionId:string;answers:number};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function parseBankObservation(value:unknown):BankObservation {
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_bank_observation');
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(',')!=='answers,learnerId,sessionId'||typeof v.learnerId!=='string'||!uuid.test(v.learnerId)||typeof v.sessionId!=='string'||!uuid.test(v.sessionId)||!Number.isSafeInteger(v.answers)||Number(v.answers)<1||Number(v.answers)>10000)throw Error('invalid_bank_observation');
 return v as BankObservation;
}

/** Coalesce a page's answers into monotonic snapshots, with one request in flight. */
export function createBankObservationBuffer(input:{learnerId:string;sessionId:string;send:(value:BankObservation)=>Promise<void>;schedule?:typeof setTimeout;cancel?:typeof clearTimeout}){
 const schedule=input.schedule??setTimeout,cancel=input.cancel??clearTimeout;
 let answers=0,acknowledged=0,timer:ReturnType<typeof setTimeout>|undefined,running:Promise<void>|undefined,closed=false;
 function arm(){if(!closed&&!timer&&answers>acknowledged)timer=schedule(()=>{timer=undefined;void flush();},15000);}
 async function flush():Promise<void>{
  if(timer){cancel(timer);timer=undefined;}
  if(running){await running;return;}
  if(answers<=acknowledged)return;
  const sent=answers;
  running=input.send({learnerId:input.learnerId,sessionId:input.sessionId,answers:sent}).then(()=>{acknowledged=Math.max(acknowledged,sent);}).catch(()=>{}).finally(()=>{running=undefined;});
  await running;
  if(answers>sent&&closed)void flush();else arm();
 }
 return {answer(){if(closed||answers>=10000)return;answers++;arm();},flush,close(){closed=true;if(timer){cancel(timer);timer=undefined;}void flush();}};
}
