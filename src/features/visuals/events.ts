import type {VisualTarget} from './model';
export type VisualOpen={target:VisualTarget;learnerId?:string};
export function openLearningVisual(detail:VisualOpen){window.dispatchEvent(new CustomEvent<VisualOpen>('sushua:learning-visual',{detail}));}
