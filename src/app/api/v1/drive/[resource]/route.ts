import {withRequestLanguage} from '@/i18n/generation';
import {driveRoute} from '@/features/uploads/drive-api';
export const runtime='nodejs';
 async function getInLanguage(request:Request,{params}:{params:Promise<{resource:string}>}){return driveRoute(request,(await params).resource);}
 async function postInLanguage(request:Request,{params}:{params:Promise<{resource:string}>}){return driveRoute(request,(await params).resource);}

export const GET = withRequestLanguage(getInLanguage);
export const POST = withRequestLanguage(postInLanguage);
