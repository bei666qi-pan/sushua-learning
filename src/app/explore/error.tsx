'use client';
import {useUiText} from '@/i18n/text';

export default function ExploreError({reset}:{reset:()=>void}){
 const uiText = useUiText();

 return <main className="study-shell"><h1>{uiText("题库暂时无法加载")}</h1><p role="alert">{uiText("请稍后重试，你的题库不会受到影响。")}</p><button onClick={reset} className="study-button">{uiText("重新加载")}</button></main>;
}
