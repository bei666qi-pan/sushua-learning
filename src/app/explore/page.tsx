import React from 'react';
import {getDb} from '@/lib/db';
import {queryCatalog} from '@/features/public-banks/catalog-store';
import {catalogFilters} from '@/features/public-banks/catalog';
import {PublicLibrary} from '@/features/workspace/public-library';
import {getRequestPreferences} from '@/i18n/request-preferences';
import {publicBankLanguage} from '@/features/public-banks/language';
import {headers} from 'next/headers';
export const dynamic='force-dynamic';
export default async function ExplorePage({searchParams}:{searchParams?:Promise<Record<string,string|string[]|undefined>>}){
 const params=new URLSearchParams();
 for(const [key,value] of Object.entries(await searchParams??{})){if(typeof value==='string')params.set(key,value);}
 const filters=catalogFilters(params);
 const result=await getRequestPreferences();
 const locale=publicBankLanguage(new Headers(await headers()),'hasSaved' in result&&result.hasSaved?result.preferences:null);
 return <PublicLibrary {...queryCatalog(getDb(),filters,locale)} filters={filters} contentLocale={locale??result.preferences.uiLocale} renderedLocale={result.preferences.uiLocale}/>;
}
