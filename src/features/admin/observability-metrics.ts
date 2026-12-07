/** Server-side shapes for Umami / Netdata / Grafana. No secrets, no learner ids. */
export function umamiCount(value:unknown):number|null{
 if(typeof value==='number'&&Number.isFinite(value))return value;
 if(value&&typeof value==='object'&&'value' in value){
  const inner=(value as {value:unknown}).value;
  if(typeof inner==='number'&&Number.isFinite(inner))return inner;
 }
 return null;
}
export function umamiAverageSeconds(totaltime:unknown,visits:unknown):number|null{
 const time=umamiCount(totaltime),count=umamiCount(visits);
 if(time===null||count===null||count<=0)return null;
 return time/count;
}
export function umamiBounceRate(bounces:unknown,visits:unknown):number|null{
 const bounce=umamiCount(bounces),count=umamiCount(visits);
 if(bounce===null||count===null||count<=0)return null;
 return bounce/count;
}
type NetdataRow=[number,...Array<number|null>];
function netdataRows(data:unknown):{labels:string[];rows:NetdataRow[]}{
 if(!data||typeof data!=='object')return {labels:[],rows:[]};
 const {labels, data:raw}=data as {labels?:unknown;data?:unknown};
 if(!Array.isArray(labels)||!labels.every((label):label is string=>typeof label==='string'))return {labels:[],rows:[]};
 const rows=Array.isArray(raw)?raw.filter((row):row is NetdataRow=>Array.isArray(row)&&typeof row[0]==='number'&&Number.isFinite(row[0])&&row.slice(1).every(value=>value===null||typeof value==='number')):[];
 return {labels,rows:rows.sort((a,b)=>a[0]-b[0])};
}
function netdataValue(labels:string[],row:NetdataRow):number|null{
 const idle=labels.indexOf('idle'),value=row[idle>0?idle:1];
 if(typeof value!=='number'||!Number.isFinite(value))return null;
 return idle>0?100-value:value;
}
export function netdataPoints(data:unknown):{t:number;v:number}[]{
 const {labels,rows}=netdataRows(data);
 return rows.flatMap(row=>{
  const value=netdataValue(labels,row);
  return value===null?[]:[{t:row[0],v:value}];
 });
}
export function netdataLatest(data:unknown):{value:number;unit:string}|null{
 const {labels,rows}=netdataRows(data),last=rows.at(-1);
 if(!last)return null;
 const value=netdataValue(labels,last);
 return value===null?null:{value,unit:labels.includes('idle')?'percent':'number'};
}
export function grafanaEmbedPath(path:string):string|null{
 if(!path)return null;
 return path.includes('?')?`${path}&kiosk&theme=light`:`${path}?kiosk&theme=light`;
}
