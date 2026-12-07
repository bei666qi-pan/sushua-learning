import {withRequestLanguage} from '@/i18n/generation';
import {dataManagementRoute} from '@/features/data-management/api';
export const runtime='nodejs';
export const GET=withRequestLanguage((request:Request)=>dataManagementRoute(request));
export const POST=withRequestLanguage((request:Request)=>dataManagementRoute(request));
