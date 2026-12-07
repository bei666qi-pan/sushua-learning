/** Resolve model option keys by their recorded meanings, never by an assumed A/B order. */
export function normalizeTrueFalse(value:string,options?:unknown):string{
 const text=value.trim(),key=text.toUpperCase();
 const labels:Record<string,string>={'对':'对','正确':'对',TRUE:'对',T:'对','√':'对','错':'错','错误':'错',FALSE:'错',F:'错','×':'错',X:'错'};
 if(Array.isArray(options)){
  const option=options.find((option,index)=>{
   const id=typeof option==='string'?String.fromCharCode(65+index):option&&typeof option==='object'?option.id??option.key:undefined;
   return typeof id==='string'&&id.toUpperCase()===key;
  });
  const label=typeof option==='string'?option:option&&typeof option==='object'?option.text:undefined;
  if(typeof label==='string'&&labels[label.trim().toUpperCase()])return labels[label.trim().toUpperCase()];
 }
 return labels[key]??text;
}
