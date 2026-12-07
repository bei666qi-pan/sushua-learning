import React from 'react';
import {QuizApp} from '@/components/quiz-app';
import {getBank} from '@/lib/db';
import {resolveBankRouteSlug} from '@/features/quiz/bank-route-slug';
import {redirect} from 'next/navigation';
export const dynamic='force-dynamic';
export default async function BankPage({params,searchParams}:{params:Promise<{slug:string}>;searchParams:Promise<{claim?:string;manage?:string}>}){const [route,query]=await Promise.all([params,searchParams]);const slug=resolveBankRouteSlug(route.slug,candidate=>!!getBank(candidate));if(slug==='demo')redirect('/explore');if(query.manage==='1'||query.claim==='1')redirect(`/b/${encodeURIComponent(slug)}/manage${query.claim==='1'?'?claim=1':''}`);return <QuizApp key={slug} slug={slug}/>;}
