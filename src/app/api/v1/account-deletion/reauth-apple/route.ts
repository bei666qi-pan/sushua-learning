import {withRequestLanguage} from '@/i18n/generation';
import {accountDeletionAppleRoute} from '@/features/auth/account-deletion-apple-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=withRequestLanguage((request:Request)=>accountDeletionAppleRoute(request,false));
