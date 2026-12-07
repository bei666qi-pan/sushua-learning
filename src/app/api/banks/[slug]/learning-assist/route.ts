import {withRequestLanguage} from '@/i18n/generation';
import {bankTutorRoute} from '@/features/tutoring/bank-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=240;
async function route(request:Request,{params}:{params:Promise<{slug:string}>}){return bankTutorRoute(request,(await params).slug);}
export const GET=withRequestLanguage(route);
export const POST=withRequestLanguage(route);
export const PATCH=withRequestLanguage(route);
