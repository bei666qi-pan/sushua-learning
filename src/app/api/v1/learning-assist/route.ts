import {withRequestLanguage} from '@/i18n/generation';
import {tutorRoute} from '@/features/tutoring/server';
export const runtime='nodejs';
export const GET=withRequestLanguage(tutorRoute);
export const POST=withRequestLanguage(tutorRoute);
export const PATCH=withRequestLanguage(tutorRoute);
