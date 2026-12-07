import {isFeatureEnabled} from '@/lib/feature-flags';

export const dynamic='force-dynamic';
export function GET(){
 return Response.json({data:{progressiveMedia:isFeatureEnabled('course_progressive_learning')}},{headers:{'cache-control':'no-store'}});
}
