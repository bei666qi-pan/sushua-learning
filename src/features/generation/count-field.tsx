import React,{useId} from 'react';
import {useUiText} from '@/i18n/text';

import {Minus,Plus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Field,FieldLabel} from '@/components/ui/field';

export function GenerationCountField({label,value,onChange,disabled=false,max=50}:{label:string;value:number;onChange:(value:number)=>void;disabled?:boolean;max?:number}){
 const uiText=useUiText();

 const id=useId();
 return <Field className="generation-count-field" orientation="horizontal">
  <FieldLabel htmlFor={id}>{label}</FieldLabel>
  <div className="generation-count-stepper">
   <Button type="button" variant="outline" size="icon" aria-label={uiText("减少{v0}", {v0: String(label)})} disabled={disabled||value<=1} onClick={()=>onChange(Math.max(1,Math.min(max,value-1)))}><Minus/></Button>
   <Input id={id} type="number" min={1} max={max} disabled={disabled} value={value} onChange={event=>onChange(Number(event.target.value))}/>
   <Button type="button" variant="outline" size="icon" aria-label={uiText("增加{v0}", {v0: String(label)})} disabled={disabled||value>=max} onClick={()=>onChange(Math.min(max,Math.max(1,value+1)))}><Plus/></Button>
  </div>
 </Field>;
}
