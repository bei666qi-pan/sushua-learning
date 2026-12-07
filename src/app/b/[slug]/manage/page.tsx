import React from 'react';
import {BankManagement} from '@/features/quiz/bank-management';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {getBank} from '@/lib/db';
import {resolveBankRouteSlug} from '@/features/quiz/bank-route-slug';
export const dynamic='force-dynamic';
export default async function Page({params,searchParams}:{params:Promise<{slug:string}>;searchParams:Promise<{claim?:string}>}){const [route,query]=await Promise.all([params,searchParams]);const slug=resolveBankRouteSlug(route.slug,candidate=>!!getBank(candidate));return <BankManagement slug={slug} claimEnabled={isFeatureEnabled('guest_claim')&&isFeatureEnabled('workspace_library')} pendingClaim={query.claim==='1'}/>;}
