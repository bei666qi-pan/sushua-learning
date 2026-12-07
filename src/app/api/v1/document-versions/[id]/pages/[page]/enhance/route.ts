import {withRequestLanguage} from '@/i18n/generation';
import {ocrReviewResponse} from '@/features/documents/enhanced-ocr/review-api';
export const runtime='nodejs';
export const dynamic='force-dynamic';
type Context={params:Promise<{id:string;page:string}>};
async function handle(request:Request,context:Context){const {id,page}=await context.params;return ocrReviewResponse(request,id,page);}
export const GET=withRequestLanguage(handle);
export const POST=withRequestLanguage(handle);
