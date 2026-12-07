import {withRequestLanguage} from '@/i18n/generation';
import {classroomRoute} from '@/features/courses/classroom-api';
export const runtime='nodejs';
export const dynamic='force-dynamic';
async function handle(request:Request,context:{params:Promise<{resource?:string[]}>}){return classroomRoute(request,(await context.params).resource??[]);}
const localized=withRequestLanguage(handle);
export {localized as GET,localized as POST};
