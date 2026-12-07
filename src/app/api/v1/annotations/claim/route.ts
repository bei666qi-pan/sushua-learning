import {withRequestLanguage} from '@/i18n/generation';
import {annotationClaimRoute} from '@/features/annotations/claim-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const GET=withRequestLanguage(annotationClaimRoute);
export const POST=withRequestLanguage(annotationClaimRoute);
