export function submitsOnSelection(type:string){return type==='single_choice'||type==='true_false';}
export function createAnswerSubmission(){
 let active=false;
 return {async run(answers:readonly string[],submit:(answers:string[])=>Promise<void>){
  if(active)return;active=true;
  try{await submit([...answers]);}finally{active=false;}
 }};
}

export function studyNextAction({multiple,answered,hasNext,hasMore,active}:{multiple:boolean;answered:boolean;hasNext:boolean;hasMore:boolean;active:boolean}){
 if(active&&multiple&&!answered)return 'confirm';
 if(hasNext)return 'next';
 if(hasMore)return 'load';
 return active?'complete':'return';
}
