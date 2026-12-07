import {TUTOR_MODES,type TutorMode} from './contracts';
import type {TutorRequest} from './store';
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x);
export function parseTutorRequest(body:unknown):TutorRequest{
 if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('tutor_invalid_request');
 const b=body as Record<string,unknown>;
 if(Object.keys(b).some(k=>!['questionVersionId','attemptId','mode','parentId','stepId','causeCode'].includes(k))||!uuid(b.questionVersionId)||!uuid(b.attemptId)||!TUTOR_MODES.includes(b.mode as TutorMode)||(b.parentId!==undefined&&!uuid(b.parentId))||(b.stepId!==undefined&&(typeof b.stepId!=='string'||!/^s[1-4]$/.test(b.stepId)))||(b.causeCode!==undefined&&!['concept','condition','calculation','memory','method'].includes(String(b.causeCode))))throw new Error('tutor_invalid_request');
 return {questionVersionId:b.questionVersionId,attemptId:b.attemptId,mode:b.mode as TutorMode,...(b.parentId?{parentId:b.parentId as string}:{}),...(b.stepId?{stepId:b.stepId as string}:{}),...(b.causeCode?{causeCode:b.causeCode as string}:{})};
}
export {uuid as tutorUuid};
