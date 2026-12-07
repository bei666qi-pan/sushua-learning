import {withRequestLanguage} from '@/i18n/generation';
import {visualRoute} from '@/features/visuals/api';
export const runtime='nodejs';
 async function getInLanguage(request:Request,context:{params:Promise<{path?:string[]}>}){return visualRoute(request,(await context.params).path);}
 async function postInLanguage(request:Request,context:{params:Promise<{path?:string[]}>}){return visualRoute(request,(await context.params).path);}

export const GET = withRequestLanguage(getInLanguage);
export const POST = withRequestLanguage(postInLanguage);
