/** Guest-only installations never initialize the email authentication service. */
export function createOptionalUserReader(enabled:boolean,read:(request:Request)=>Promise<{id:string}|null>){
 return async(request:Request)=>enabled?read(request):null;
}
