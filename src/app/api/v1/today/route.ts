import {withRequestLanguage} from '@/i18n/generation';
import {courseRoute} from '@/features/courses/api';
export const runtime='nodejs';export const dynamic='force-dynamic';
export const GET=withRequestLanguage((request:Request)=>courseRoute(request,undefined,'today'));
