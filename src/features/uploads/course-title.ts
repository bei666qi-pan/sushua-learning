import type {ImportMethod} from './import-session';

export function suggestImportCourseTitle(input:{method:ImportMethod;fileName?:string;title?:string;text?:string;linkTitle?:string;linkUrl?:string}):string{
 let title='';
 if(input.method==='file')title=input.fileName?.trim().replace(/\.[^.]+$/,'')??'';
 if(input.method==='text')title=input.title?.trim()||input.text?.split(/\r?\n/).find(line=>line.trim())?.trim()||'';
 if(input.method==='link'){
  title=input.linkTitle?.trim()??'';
  if(!title&&input.linkUrl)try{title=new URL(input.linkUrl).hostname.replace(/^www\./,'');}catch{/* wait for a valid link */}
 }
 return title.trim().slice(0,80);
}
