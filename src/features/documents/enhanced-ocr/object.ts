import type {SourceObjectReader} from '@/features/security/file-scan-handler';
import {DocumentParseError} from '../document-parser';
export async function readOcrObject(reader:SourceObjectReader,key:string,signal:AbortSignal,maxBytes=128*1024*1024){
 const chunks:Buffer[]=[];let size=0;for await(const chunk of await reader.read({key},signal)){size+=chunk.byteLength;if(size>maxBytes)throw new DocumentParseError('document_content_limit',false);chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);
}
