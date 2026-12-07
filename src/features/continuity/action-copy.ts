import type {LearningAction} from './model';

type Translate=(source:string,values?:Record<string,string|number>)=>string;

/** Priorities 3 and 4 can contain learner-authored course titles or notes. */
export function learningActionReason(action:LearningAction,translate:Translate){
 const reason=action.reason;
 if(action.priority===3||action.priority===4)return reason;
 const question=/^上次做到第 (\d+) 题$/.exec(reason);
 if(question)return translate('上次做到第 {v0} 题',{v0:question[1]});
 const audio=/^上次听到 (\d+:\d{2})$/.exec(reason);
 if(audio)return translate('上次听到 {v0}',{v0:audio[1]});
 const cards=/^(\d+) 张到期闪卡$/.exec(reason);
 if(cards)return translate('{v0} 张到期闪卡',{v0:cards[1]});
 return translate(reason);
}
