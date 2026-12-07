/** A locator for the original pixels, never OCR text or an AI-written caption. */
export const IMAGE_EVIDENCE_LABEL='图片画面（以原图为准）';
export type ImageEvidence={objectKey:string;sha256:string;pageNumber:number};
export function imageEvidenceKey(key:string,versionId:string,workspaceId?:string){
 const parts=key.split('/');
 return parts.length===6&&parts[0]==='tenant'&&(!workspaceId||parts[1]===workspaceId)&&parts[3]===versionId&&parts[4]==='visual'&&/^[a-f0-9]{64}\.png$/.test(parts[5]);
}
export function isImageEvidence(source:{blockType?:string;sourceQuote:string;imageObjectKey?:string;documentVersionId:string}){
 return source.blockType==='image'&&source.sourceQuote===IMAGE_EVIDENCE_LABEL&&!!source.imageObjectKey&&imageEvidenceKey(source.imageObjectKey,source.documentVersionId);
}
