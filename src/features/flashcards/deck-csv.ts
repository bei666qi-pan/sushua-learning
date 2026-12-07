/** 卡组 CSV 导入解析：两列（正面,背面），支持 RFC4180 引号/换行/转义，容忍 BOM 与 \r\n。 */
export type CsvParseResult={rows:Array<{front:string;back:string}>;errors:Array<{line:number;reason:string}>};

export function parseDeckCsv(text:string,limit=500):CsvParseResult{
  const source=text.replace(/^\uFEFF/,'');
  const records=readRecords(source);
  const result:CsvParseResult={rows:[],errors:[]};
  records.forEach((cells,index)=>{
    const line=index+1;
    if(index===0&&cells.length===2&&cells[0].trim().toLowerCase()==='front'&&cells[1].trim().toLowerCase()==='back')return;
    if(cells.length===1&&cells[0].trim()==='')return;
    if(cells.length!==2){result.errors.push({line,reason:`需要正好两列（正面,背面），实际 ${cells.length} 列`});return;}
    const front=cells[0].trim(),back=cells[1].trim();
    if(!front||!back){result.errors.push({line,reason:'正面或背面为空'});return;}
    if([...front].length>20000||[...back].length>20000){result.errors.push({line,reason:'内容超过20000字'});return;}
    result.rows.push({front,back});
  });
  if(result.rows.length>limit){
    result.errors.push({line:0,reason:`一次最多导入 ${limit} 条，超出 ${result.rows.length-limit} 条已被忽略`});
    result.rows=result.rows.slice(0,limit);
  }
  return result;
}

function readRecords(source:string):string[][]{
  const records:string[][]=[];let cells:string[]=[],cell='',quoted=false,i=0;
  const push=()=>{cells.push(cell);cell='';};
  const end=()=>{push();records.push(cells);cells=[];};
  while(i<source.length){
    const ch=source[i];
    if(quoted){
      if(ch==='"'){if(source[i+1]==='"'){cell+='"';i+=2;continue;}quoted=false;i++;continue;}
      cell+=ch;i++;continue;
    }
    if(ch==='"'&&cell===''){quoted=true;i++;continue;}
    if(ch===','){push();i++;continue;}
    if(ch==='\n'){end();i++;continue;}
    if(ch==='\r'){if(source[i+1]==='\n'){end();i+=2;continue;}end();i++;continue;}
    cell+=ch;i++;
  }
  if(cell!==''||cells.length)end();
  return records;
}
