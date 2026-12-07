import {browserLocale,cookieValue,isLocale,localeCookie,type LanguagePreferences,type Locale} from '@/i18n/locale';

/** Discovery follows an explicit account choice, then the browser's choice. */
export function publicBankLanguage(headers:Headers,saved?:LanguagePreferences|null):Locale|null {
 if(saved)return saved.uiLocale;
 const selected=cookieValue(headers.get('cookie'),localeCookie);
 if(isLocale(selected))return selected;
 const languages=(headers.get('accept-language')??'').split(',').map((part,index)=>{
  const [tag,...params]=part.trim().split(';');
  const quality=params.find(value=>/^q=/i.test(value.trim()));
  return {tag,index,q:quality?Number(quality.trim().slice(2)):1};
 }).filter(item=>/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(item.tag)&&item.q>0&&item.q<=1)
  .sort((a,b)=>b.q-a.q||a.index-b.index);
 if(!languages.length)return 'zh-CN';
 try{
  const language=new Intl.Locale(languages[0].tag).language;
  return ['zh','en','ja','ko','es'].includes(language)?browserLocale(languages[0].tag):null;
 }catch{return null;}
}
