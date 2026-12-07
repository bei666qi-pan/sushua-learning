import {withRequestLanguage} from '@/i18n/generation';
import {engagementHandler} from '@/features/engagement/server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 function postInLanguage(request:Request){return engagementHandler('bank-activity')(request);}

export const POST = withRequestLanguage(postInLanguage);
