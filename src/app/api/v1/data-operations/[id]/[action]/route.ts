import {withRequestLanguage} from '@/i18n/generation';
import {dataManagementRoute} from '@/features/data-management/api';
export const runtime='nodejs';
async function handle(request:Request,{params}:{params:Promise<{id:string;action:string}>}){const p=await params;return dataManagementRoute(request,p.id,p.action);}
export const GET=withRequestLanguage(handle);export const POST=withRequestLanguage(handle);
