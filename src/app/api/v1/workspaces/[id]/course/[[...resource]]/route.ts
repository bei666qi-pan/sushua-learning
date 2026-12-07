import {withRequestLanguage} from '@/i18n/generation';
import {courseRoute} from '@/features/courses/api';
export const runtime='nodejs';export const dynamic='force-dynamic';
async function handle(request:Request,context:{params:Promise<{id:string;resource?:string[]}>}){const {id,resource}=await context.params;return courseRoute(request,id,resource?.join('/')??'course');}
const localized=withRequestLanguage(handle);
export {localized as GET,localized as POST,localized as PATCH};
