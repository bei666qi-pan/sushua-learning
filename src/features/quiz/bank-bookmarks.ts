export type BankBookmark={slug:string;title:string;count:number};

export const bankBookmarksKey=(identity:string)=>`sushua:mybanks:v2:${encodeURIComponent(identity)}`;

export function loadMyBanks(identity?:string):BankBookmark[]{
 if(!identity)return [];
 try{
  const value=JSON.parse(localStorage.getItem(bankBookmarksKey(identity))??'[]');
  return Array.isArray(value)?value.filter((item):item is BankBookmark=>item&&typeof item.slug==='string'&&typeof item.title==='string'&&typeof item.count==='number'):[];
 }catch{return [];}
}

export function rememberBank(bank:BankBookmark,identity?:string){
 if(!identity)return;
 const list=loadMyBanks(identity).filter(item=>item.slug!==bank.slug);
 localStorage.setItem(bankBookmarksKey(identity),JSON.stringify([bank,...list].slice(0,50)));
}

export function forgetBank(slug:string,identity?:string){
 if(!identity)return;
 localStorage.setItem(bankBookmarksKey(identity),JSON.stringify(loadMyBanks(identity).filter(item=>item.slug!==slug)));
}
