import {withRequestLanguage} from '@/i18n/generation';
import {accountDeletionEmailRoute} from '@/features/auth/account-deletion-email-server';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = withRequestLanguage((request: Request) => accountDeletionEmailRoute(request, 'verify'));
