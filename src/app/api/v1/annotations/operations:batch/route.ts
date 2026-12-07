import {withRequestLanguage} from '@/i18n/generation';
import {annotationRoute} from '@/features/annotations/server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=withRequestLanguage(annotationRoute);
