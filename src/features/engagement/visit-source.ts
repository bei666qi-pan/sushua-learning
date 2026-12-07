const channels=['zhihu','tieba','baidu','wechat','weibo','xiaohongshu','bilibili','douyin','google','bing','campus_wall','other'] as const;
type Channel=typeof channels[number];
type Method='utm'|'source'|'referrer';
export type VisitSource={channel:Channel;method:Method};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const known:Record<string,Channel>={zhihu:'zhihu','知乎':'zhihu',tieba:'tieba','贴吧':'tieba',baidu:'baidu','百度':'baidu',wechat:'wechat',weixin:'wechat','微信':'wechat',weibo:'weibo','微博':'weibo',xiaohongshu:'xiaohongshu','小红书':'xiaohongshu',bilibili:'bilibili','哔哩哔哩':'bilibili',douyin:'douyin','抖音':'douyin',google:'google',bing:'bing',campus_wall:'campus_wall'};
function referrerChannel(host:string):Channel {
 const is=(domain:string)=>host===domain||host.endsWith('.'+domain);
 if(is('tieba.baidu.com'))return 'tieba';
 if(is('zhihu.com'))return 'zhihu';
 if(is('baidu.com'))return 'baidu';
 if(is('weixin.qq.com'))return 'wechat';
 if(is('weibo.com')||is('weibo.cn'))return 'weibo';
 if(is('xiaohongshu.com'))return 'xiaohongshu';
 if(is('bilibili.com')||is('b23.tv'))return 'bilibili';
 if(is('douyin.com'))return 'douyin';
 if(is('google.com'))return 'google';
 if(is('bing.com'))return 'bing';
 return 'other';
}
/** Only coarse categories leave the browser; paths, queries and IPs are never included. */
export function classifyVisitSource(search:string,referrer:string,origin:string):VisitSource|null {
 const params=new URLSearchParams(search);
 for(const [key,method] of [['utm_source','utm'],['source','source']] as const){
  const value=params.get(key)?.trim().toLowerCase();
  if(value&&value!=='direct'&&value!=='direct_unknown'){
   if(known[value])return {channel:known[value],method};
   if(key==='utm_source')return {channel:'other',method};
  }
 }
 try{const url=new URL(referrer);if(!['http:','https:'].includes(url.protocol)||url.origin===origin)return null;return {channel:referrerChannel(url.hostname.toLowerCase()),method:'referrer'};}catch{return null;}
}
type StoredVisit=VisitSource&{visitId:string;at:number};
const storageKey='sushua:visit-source:v1',ttl=30*60*1000;
export function visitSourceHeader(input:{search:string;referrer:string;origin:string;storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>;now:number;randomUUID:()=>string}):string|null {
 const found=classifyVisitSource(input.search,input.referrer,input.origin);let saved:StoredVisit|null=null;
 try{
  const raw=JSON.parse(input.storage.getItem(storageKey)??'null') as StoredVisit|null;
  if(raw&&uuid.test(raw.visitId)&&channels.includes(raw.channel)&&['utm','source','referrer'].includes(raw.method)&&Number.isFinite(raw.at)&&input.now>=raw.at&&input.now-raw.at<ttl)saved=raw;
  if(found&&(!saved||saved.channel!==found.channel||saved.method!==found.method)){
   saved={...found,visitId:input.randomUUID(),at:input.now};input.storage.setItem(storageKey,JSON.stringify(saved));
  }else if(!saved)input.storage.removeItem(storageKey);
 }catch{
  if(found)saved={...found,visitId:input.randomUUID(),at:input.now};
 }
 return saved?`${saved.visitId}:${saved.channel}:${saved.method}`:null;
}
/** Share the same coarse, privacy-respecting visit across startup and heartbeats. */
export function browserVisitSource():string|null {
 if(typeof window==='undefined'||typeof navigator==='undefined'||navigator.doNotTrack==='1'||(navigator as Navigator&{globalPrivacyControl?:boolean}).globalPrivacyControl===true)return null;
 try{return visitSourceHeader({search:window.location.search,referrer:document.referrer,origin:window.location.origin,storage:sessionStorage,now:Date.now(),randomUUID:()=>crypto.randomUUID()});}catch{return null;}
}
export function parseVisitSourceHeader(value:string|null):({visitId:string}&VisitSource)|null {
 const [visitId,channel,method,...extra]=(value??'').split(':');
 if(extra.length||!uuid.test(visitId??'')||!channels.includes(channel as Channel)||!['utm','source','referrer'].includes(method))return null;
 return {visitId,channel:channel as Channel,method:method as Method};
}
