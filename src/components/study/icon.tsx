import React from 'react';
export type IconName='home'|'book'|'search'|'upload'|'arrow'|'back'|'more'|'cards'|'repeat'|'plus'|'chevron'|'check'|'close'|'file';
const paths:Record<IconName,React.ReactNode>={
 home:<><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/></>,
 book:<><path d="M12 5v16M3 4c4-1 7 0 9 2 2-2 5-3 9-2v15c-4-1-7 0-9 2-2-2-5-3-9-2Z"/></>,
 search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
 upload:<><path d="M12 16V3m-5 5 5-5 5 5M4 15v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5"/></>,
 arrow:<path d="M4 12h16m-6-6 6 6-6 6"/>,back:<path d="m14 5-7 7 7 7"/>,
 more:<><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></>,
 cards:<><rect x="4" y="7" width="16" height="14" rx="2"/><path d="M6 3h12"/></>,
 repeat:<><path d="M3 10a9 9 0 0 1 15-6l3 3M21 3v4h-4M21 14A9 9 0 0 1 6 20l-3-3m0 4v-4h4"/></>,
 plus:<path d="M12 4v16M4 12h16"/>,chevron:<path d="m9 5 7 7-7 7"/>,check:<path d="m5 12 4 4L19 6"/>,close:<path d="m6 6 12 12M6 18 18 6"/>,file:<><path d="M14 3H5v18h14V8Zm0 0v5h5"/></>,
};
export function Icon({name,className=''}:{name:IconName;className?:string}){return <svg className={`ui-icon ${className}`} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;}
