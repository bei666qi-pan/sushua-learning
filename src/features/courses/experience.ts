import type {CourseSummary} from './library';
import type {StudyTask} from './model';
type Plan={courseId:string;courseTitle:string;body:{tasks:StudyTask[]}};
export function visibleCourses(items:CourseSummary[],options:{review?:boolean;archived?:boolean;keyword?:string}={}) {
 const keyword=(options.keyword??'').trim().toLocaleLowerCase();
 return items.filter(x=>x.archived===(options.review?false:!!options.archived)&&(!options.review||x.dueCount>0)&&x.title.toLocaleLowerCase().includes(keyword));
}
export function pendingStudyTasks(plans:Plan[],today:string) {
 return plans.flatMap(p=>p.body.tasks.filter(t=>!t.completed&&t.date<=today).map(t=>({...t,courseId:p.courseId,courseTitle:p.courseTitle})));
}
export function courseTab(value:string|null) {
 return value&&['notes','practice','cards','materials','plan','activities','audio'].includes(value)?value:'notes';
}
export function isCourseDirectory(params:URLSearchParams) {
 return !['session','episode','document','note','retest'].some(key=>params.get(key))&&['notes','materials'].includes(courseTab(params.get('tab')));
}
