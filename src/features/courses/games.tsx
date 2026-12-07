'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {CourseNavigationLink as Link} from './navigation-link';
import {Check,RotateCcw,ArrowLeft} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Field,FieldLabel} from '@/components/ui/field';
import {CourseError,CourseLoading} from './common';
import {courseRequest} from './client';
import {answerMatch,pickMatchCards,restoreMatchRound,shuffle,type MatchCard,type MatchRound} from './matching';
import {reportCourseLearning} from '@/features/operations/client';
export function CourseGames({courseId,learnerId}:{courseId:string;learnerId:string}){
 const uiText = useUiText();

 const [cards,setCards]=useState<MatchCard[]>([]),[round,setRound]=useState<MatchRound|null>(null),[deck,setDeck]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saved,setSaved]=useState(false),[saving,setSaving]=useState(false);
 const savingRef=useRef(false),attempted=useRef('');const key=`sushua.match.v2:${learnerId}:${courseId}`;
 const load=useCallback(async()=>{setError('');try{const rows=await courseRequest<MatchCard[]>(courseId,'game-cards');setCards(rows);try{const restored=restoreMatchRound(localStorage.getItem(key),rows);setRound(restored);if(restored)setDeck(restored.deckId);}catch{setNotice('浏览器无法保存本轮进度，离开前请先完成。');}setLoaded(true);}catch(e){setError((e as Error).message);}},[courseId,key]);
 useEffect(()=>{void load();},[load]);
 useEffect(()=>{if(!loaded)return;try{if(round)localStorage.setItem(key,JSON.stringify(round));else localStorage.removeItem(key);}catch{setNotice('本机进度未能保存，请勿刷新。');}},[round,key,loaded]);
 const complete=!!round&&round.matched.length===round.cards.length;
 const save=useCallback(async(r:MatchRound)=>{if(savingRef.current)return;savingRef.current=true;setSaving(true);setError('');try{await courseRequest(courseId,'artifacts',{kind:'game',title:r.recall?'错项回忆':'概念配对',creationKey:'match:'+r.id,body:{type:r.recall?'recall':'match',roundId:r.id,completed:true,cardIds:r.cards.map(c=>c.id),matched:r.matched,mistakes:r.mistakes,firstCorrect:r.cards.length-r.mistakes.length}});setSaved(true);reportCourseLearning('matching_completed','completed',r.id);}catch(e){setError('结果尚未同步，本轮已保留。'+(e as Error).message);}finally{savingRef.current=false;setSaving(false);}},[courseId]);
 useEffect(()=>{if(complete&&round&&attempted.current!==round.id){attempted.current=round.id;void save(round);}},[complete,round,save]);
 function start(onlyWrong=false){const seen=round?.seen??[],pool=cards.filter(c=>!deck||c.deckId===deck);const chosen=onlyWrong?round!.cards.filter(c=>round!.mistakes.includes(c.id)):pickMatchCards(pool,seen);if(!chosen.length||!onlyWrong&&chosen.length<2)return;setRound({id:crypto.randomUUID(),cards:chosen,order:shuffle(chosen.map(c=>c.id)),matched:[],mistakes:[],seen:[...new Set([...seen,...chosen.map(c=>c.id)])],deckId:deck,recall:onlyWrong&&chosen.length===1});setSaved(false);setNotice('');setError('');}
 const current=round?.cards.find(c=>!round.matched.includes(c.id));
 function choose(answer:string){if(!round||!current||savingRef.current)return;const p=answerMatch(round,current.id,answer);setRound({...round,...p});setNotice(answer===current.id?'配对正确，继续下一个概念。':'本次没有匹配，再看看概念的关键特征。');}
 const decks=[...new Map(cards.map(c=>[c.deckId,c.deckTitle])).entries()],eligible=cards.filter(c=>!deck||c.deckId===deck);
 const backHref=`/courses/${courseId}?tab=cards&mode=flashcards`;
 return <section className="v2-matching review-matching">
  <Link className="review-back" href={backHref}><ArrowLeft aria-hidden="true"/>{uiText("返回闪卡")}</Link>
  <header className="review-feature-heading"><h2>{uiText("概念配对")}</h2><details><summary>{uiText("规则")}</summary><p>{uiText("每轮最多 5 对，使用简短、无重复的概念卡。配对不计入到期复习或掌握度。")}</p></details></header>
  <CourseError message={uiText.error(error)}/>
  {!loaded?(error?<Button variant="outline" onClick={()=>void load()}>{uiText("重新加载闪卡")}</Button>:<CourseLoading/>):!round?<div className="review-match-setup">
   {cards.length>0&&<Field><FieldLabel htmlFor="match-deck">{uiText("卡组")}</FieldLabel><Select value={deck||'all'} onValueChange={value=>setDeck(value==='all'?'':value)}><SelectTrigger id="match-deck"><SelectValue/></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">{uiText("全部卡组")}</SelectItem>{decks.map(([id,title])=><SelectItem key={id} value={id}>{title}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>}
   {eligible.length>=2?<Button onClick={()=>start()}>{uiText("开始配对 ·")}{Math.min(5,eligible.length)} {uiText("对")}</Button>:<div className="review-empty-inline"><p>{uiText("还需要至少两张适合配对的闪卡。")}</p><Button asChild variant="outline"><Link href={backHref}>{uiText("管理闪卡")}</Link></Button></div>}
  </div>:complete?<>
   <div className="v2-match-result"><Check aria-hidden="true"/><h3>{round.recall?uiText("这一项已回顾"):uiText("本轮配对完成")}</h3>{!round.recall&&<p>{uiText("首次配对正确")}{round.cards.length-round.mistakes.length} / {round.cards.length}</p>}{saving&&<p role="status">{uiText("正在保存…")}</p>}</div>
   {!saved&&!saving&&<Button variant="outline" onClick={()=>void save(round)}>{uiText("重试保存结果")}</Button>}
   <div className="v2-actions">{round.mistakes.length>0&&<Button disabled={saving||!saved} onClick={()=>start(true)}>{uiText("再练错项 ·")}{round.mistakes.length} {uiText("项")}</Button>}<Button variant={round.mistakes.length?'outline':'default'} disabled={saving||!saved||eligible.length<2} onClick={()=>start()}><RotateCcw data-icon="inline-start"/>{uiText("换一组")}</Button></div>
   <details className="review-match-results"><summary>{uiText("查看本轮配对")}</summary><div className="v2-match-pairs">{round.cards.map(card=><article key={card.id}><strong>{card.front}</strong><p>{card.back}</p>{round.mistakes.includes(card.id)&&<small>{uiText("可以再巩固")}</small>}</article>)}</div></details>
  </>:<>
   <div className="v2-match-progress"><span>{round.recall?uiText("错项回忆"):uiText("概念配对")}</span><span>{round.matched.length} / {round.cards.length}</span></div>
   <div className="v2-match-concept"><h3>{current?.front}</h3></div>
   {notice&&<p role="status" className={notice.startsWith('配对正确')?'sr-only':'v2-match-notice'}>{notice}</p>}
   {round.recall?<>{!round.revealed?<Button variant="outline" onClick={()=>setRound({...round,revealed:true})}>{uiText("查看解释")}</Button>:<div className="v2-match-concept"><p>{current?.back}</p><Button onClick={()=>setRound({...round,matched:round.cards.map(card=>card.id)})}>{uiText("已回顾这一项")}</Button></div>}</>:<div className="v2-match-options">{round.order.map(id=>round.cards.find(card=>card.id===id)!).map(card=><button key={card.id} type="button" disabled={round.matched.includes(card.id)} onClick={()=>choose(card.id)}>{round.matched.includes(card.id)&&<Check aria-hidden="true"/>}{card.back}</button>)}</div>}
   {round.matched.length>0&&<details><summary>{uiText("已配对 ·")}{round.matched.length}</summary>{round.cards.filter(card=>round.matched.includes(card.id)).map(card=><p key={card.id}><strong>{card.front}</strong>：{card.back}</p>)}</details>}
  </>}
  {notice&&!round&&<p role="status">{notice}</p>}
 </section>;
}
