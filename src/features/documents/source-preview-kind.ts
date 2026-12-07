export function sourcePreviewKind(input:{sourceMimeType?:string;sourceTimeRangeMs?:[number,number]}):'pdf'|'text'|'image'|'audio'{
 if(input.sourceMimeType?.startsWith('text/'))return 'text';
 if(input.sourceTimeRangeMs)return 'audio';
 if(!input.sourceMimeType||input.sourceMimeType==='application/pdf')return 'pdf';
 if(input.sourceMimeType.startsWith('image/'))return 'image';
 return 'text';
}
