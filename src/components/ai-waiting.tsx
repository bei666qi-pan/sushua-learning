import React from 'react';
import {AiActivity} from './ui/ai-activity';
/** Shows the caller's real status; animation never claims a percentage or completion. */
export function AiWaiting({label,compact=false}:{label:string;compact?:boolean}){
 return <AiActivity className="mt-3" label={label} variant={compact?'inline':'content'} skeleton={!compact}/>;
}
