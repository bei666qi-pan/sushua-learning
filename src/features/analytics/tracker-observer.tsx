'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useEffect} from 'react';import {usePathname} from 'next/navigation';import {setAnalyticsEnabled,observeAnalyticsPage} from './tracker';
export function AnalyticsObserver(){const path=usePathname();useEffect(()=>{const controller=new AbortController();fetch('/api/analytics/config',{signal:controller.signal}).then(r=>r.ok?r.json():{enabled:false}).then(c=>{if(!controller.signal.aborted){void observeAnalyticsPage(c.enabled===true,controller.signal);}}).catch(()=>{if(!controller.signal.aborted)setAnalyticsEnabled(false);});return()=>controller.abort();},[path]);return null;}
