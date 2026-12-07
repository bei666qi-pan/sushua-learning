import type {CourseArtifact,CourseDocument} from './model';
import type {LearningContent,ReviewScope} from './review-scope';
export type ContentReviewSummary={scope:ReviewScope;learnerId:string;contents:LearningContent[];activeContentCount:number;practiceEnabled?:boolean;variantsEnabled?:boolean;
 flashcards:{state:'ready'|'error'|'disabled';count:number;dueCount:number;newCount:number};
 wrong:{state:'ready'|'error'|'disabled';count:number};
 audio:{state:'ready'|'error';items:Array<CourseArtifact&{workspaceId:string}>};
 documents:Array<CourseDocument&{workspaceId:string}>};
