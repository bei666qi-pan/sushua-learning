/** A scheduled job is not proof of a capacity queue; accept both job wire formats. */
export function isJobWaitingForCapacity(state:unknown,progress:unknown):boolean{
 if(state!=='running'||!progress||typeof progress!=='object')return false;
 const value=progress as {messageCode?:unknown;message_code?:unknown};
 return (value.message_code??value.messageCode)==='capacity_waiting';
}
