import {createHash} from 'node:crypto';
export function publicationRevision(preparationId:string,ids:readonly string[]){return createHash('sha256').update(JSON.stringify([preparationId,ids])).digest('hex');}
