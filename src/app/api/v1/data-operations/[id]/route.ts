import {withRequestLanguage} from '@/i18n/generation';
import {dataManagementRoute} from '@/features/data-management/api';
export const runtime='nodejs';
 async function getInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){return dataManagementRoute(request,(await params).id);}

export const GET = withRequestLanguage(getInLanguage);
