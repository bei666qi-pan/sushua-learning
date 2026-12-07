export type CourseLoopCounts={recordedLearners:number;threeQuestionLearners:number;retestObservedLearners:number;retestCompletedWithin72hLearners:number;repeatSessionLearners:number};
/** Learning evidence is counted server-side; this gate never asserts quality or learning efficacy. */
export function courseLoopIndicators(counts:CourseLoopCounts){
 // The server passes the full persisted report, including metadata and costs.
 // Validate the required count fields without treating those extra fields as counts.
 for(const key of ['recordedLearners','threeQuestionLearners','retestObservedLearners','retestCompletedWithin72hLearners','repeatSessionLearners'] as const){const value=counts[key];if(!Number.isSafeInteger(value)||value<0)throw Error('invalid_course_loop_counts');}
 if(counts.retestCompletedWithin72hLearners>counts.retestObservedLearners)throw Error('invalid_course_loop_counts');
 const rate=counts.retestObservedLearners?counts.retestCompletedWithin72hLearners/counts.retestObservedLearners:null;
 return {retestCompletionRate:rate,smallSample:counts.retestObservedLearners<20,
  repeatUsageGateMet:counts.recordedLearners>=10&&counts.threeQuestionLearners>=6&&counts.retestObservedLearners>=10&&rate!==null&&rate>=.4&&counts.repeatSessionLearners>=3,
  qualityGate:'requires_manual_review' as const};
}
export function parsePilotExclusions(value?:string){
 if(!value?.trim())return [];
 const ids=value.split(',').map(id=>id.trim());
 if(ids.length>100||ids.some(id=>!/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)))throw Error('invalid_pilot_exclusions');
 return [...new Set(ids)];
}
