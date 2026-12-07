import type {CourseRecommendation} from './recommendations';
import type {CourseRetestList} from './retests-model';
import type {StudyTask} from './model';
import type {CourseSummary} from './library';
import type {LearningAction,ContinuityEntry} from '@/features/continuity/model';

export type TodayAction={id:string;title:string;reason:string;context?:string;href:string;kind:'recover'|'resume'|'retest'|'practice'|'review'|'learn'};
export type TodaySnapshot={learnerId?:string;learningState?:'empty'|'active';starterEligible?:boolean;items:CourseSummary[];plans:Array<{id?:string;courseId:string;courseTitle:string;body:{tasks:StudyTask[];examDate?:string}}>;recentSection?:CourseRecommendation;needsConsolidation?:CourseRecommendation[];retests?:CourseRetestList;recommendedTasks?:TodayAction[];learningActions?:LearningAction[];primaryAction?:LearningAction|null;otherActions?:LearningAction[];recoveryItems?:TodayAction[];continuity?:ContinuityEntry[]};
