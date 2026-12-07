export type StarterHomeState={
 enabled:boolean;learnerId?:string;eligible?:boolean;active:boolean;
 hasCourses:boolean;hasActions:boolean;libraryLearnerId?:string;libraryReady:boolean;
 libraryHasContent:boolean;hasRecent:boolean;localLearnerId?:string;localReady:boolean;
 hasLocalHistory:boolean;failed:boolean;
};

/** Unknown, failed or mismatched reads must never replace a returning learner's home. */
export function canShowStarterHome(state:StarterHomeState){
 return state.enabled&&!!state.learnerId&&state.eligible===true&&!state.active
  &&!state.hasCourses&&!state.hasActions&&state.libraryReady&&!state.libraryHasContent&&!state.hasRecent
  &&state.libraryLearnerId===state.learnerId&&state.localReady&&state.localLearnerId===state.learnerId
  &&!state.hasLocalHistory&&!state.failed;
}
