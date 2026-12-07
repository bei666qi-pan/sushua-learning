import type {NoteNode} from './model';
export type DocumentOrganizationView={learnerId:string;chapterId:string;applied?:{id:string;content:NoteNode};task?:{id:string;state:string;error?:string;uncertain:boolean}};
