import {getUiText} from '@/i18n/server';
import {DataOperationsPanel} from '@/features/data-management/operations';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {notFound} from 'next/navigation';
export const dynamic='force-dynamic';
export async function generateMetadata(){const uiText=await getUiText();return {title:uiText('处理记录 · 速刷')};}
export default function Page(){if(!isFeatureEnabled('course_space_v2'))notFound();return <DataOperationsPanel/>;}
