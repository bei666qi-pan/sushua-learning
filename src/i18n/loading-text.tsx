'use client';
import {useUiText} from './text';

export function LocalizedLoading({text,className}:{text:string;className?:string}){
 const translate=useUiText();
 return <p role="status" className={className}>{translate(text)}</p>;
}
