import {withRequestLanguage} from '@/i18n/generation';
import {signalsHandler} from '@/features/engagement/signals-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 function postInLanguage(request:Request){return signalsHandler()(request);}

export const POST = withRequestLanguage(postInLanguage);
