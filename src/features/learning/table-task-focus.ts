/** Program-selected evidence only; no semantic expansion or model scoring. */
export type TaskFocus={topic:string;dimension:string;facts:string[];form?:'scenario'};
export function tableTaskFocus(text:string,angle:string):TaskFocus|undefined{
 const lines=text.split('\n');
 const cells=(line:string)=>line.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
 const start=lines.findIndex((line,i)=>line.trim().startsWith('|')&&!line.includes('\\|')&&i+1<lines.length&&cells(lines[i+1]).every(c=>/^:?-{3,}:?$/.test(c)));
 if(start<0)return;const headers=cells(lines[start]);if(headers.length<2)return;
 const rows:string[][]=[];
 for(const line of lines.slice(start+2)){if(!line.trim().startsWith('|')||line.includes('\\|'))break;const row=cells(line);if(row.length!==headers.length)break;if(row.every(Boolean))rows.push(row);}
 if(!rows.length)return;
 const label=headers.findIndex(h=>/核心概念|协议|名称|术语/.test(h));const labelIndex=label>=0?label:0;
 const columns=headers.map((h,i)=>({h,i})).filter(x=>x.i!==labelIndex&&!/章节/.test(x.h));
 const compareColumn=columns.find(x=>/方式|特点|特征|要点/.test(x.h))??columns.find(x=>/定义/.test(x.h));
 const understandColumn=columns.find(x=>/定义|含义|层次|类别/.test(x.h)&&x.i!==compareColumn?.i)??columns.find(x=>x.i!==compareColumn?.i)??columns[0];
 let selected:string[][]=[],column:number|undefined;
 if(angle==='compare'&&rows.length>=2&&compareColumn){
  const chapter=headers.findIndex(h=>/章节/.test(h));
  const first=rows.find((r,i)=>rows.slice(i+1).some(other=>chapter<0||r[chapter]===other[chapter]));
  const second=first&&rows.find(r=>r!==first&&(chapter<0||r[chapter]===first[chapter]));
  if(first&&second){selected=[first,second];column=compareColumn.i;}
 }else if(angle==='understand'&&understandColumn){selected=[rows[rows.length>2?2:0]];column=understandColumn.i;
 }else if(angle==='apply'){
  const application=columns.find(x=>/用途|应用|条件|适用|场景/.test(x.h));
  if(application){selected=[rows[rows.length>2?2:0]];column=application.i;}
  else{for(const row of rows){const c=columns.find(x=>/当|如果|若|用于|适用|避免|防止/.test(row[x.i]));if(c){selected=[row];column=c.i;break;}}}
 }
 if(column===undefined||!selected.length)return;
 const facts=[...new Set(selected.flatMap(row=>[row[labelIndex],row[column!]]))];
 if(facts.some(f=>!f||f.length>160)||facts.join('').length>400)return;
 return {...(angle==='apply'?{form:'scenario' as const}:{}),topic:selected.map(r=>r[labelIndex]).join(' / '),dimension:headers[column],facts};
}
