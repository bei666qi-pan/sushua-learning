export function titleFromFile(name:string){return name.trim().replace(/\.[^.]+$/,'').trim().slice(0,80)||'学习资料';}
export async function resolveUploadTarget(
 requestedWorkspace:string|undefined,
 filename:string,
 idempotencyKey:string,
 create:(input:{title:string;visibility:'private'},key:string)=>Promise<{id:string}>,
){
 if(requestedWorkspace)return requestedWorkspace;
 return (await create({title:titleFromFile(filename),visibility:'private'},idempotencyKey)).id;
}
export function initialDestination(items:readonly {id:string}[],requested?:string){
 if(requested)return items.some(item=>item.id===requested)?requested:'';
 return items.length===0?'new':items.length===1?items[0].id:'';
}
export function createUploadDestination(create:(input:{title:string;visibility:'private'},key:string)=>Promise<{id:string}>){
 let cached:{title:string;id:string}|undefined;let operation:Promise<string>|undefined;let key='';let lastTitle='';
 return {async resolve(selected:string,title:string):Promise<string>{
  if(!selected)throw new Error('请选择保存位置');
  if(selected!=='new')return selected;
  const trimmed=title.trim();if(!trimmed||trimmed.length>80)throw new Error('请填写 80 字以内的学习内容名称');
  if(cached?.title===trimmed)return cached.id;
  if(operation)return operation;
  if(lastTitle!==trimmed){key=crypto.randomUUID();lastTitle=trimmed;}
  operation=create({title:trimmed,visibility:'private'},key).then(item=>{cached={title:trimmed,id:item.id};return item.id;}).finally(()=>{operation=undefined;});
  return operation;
 }};
}
