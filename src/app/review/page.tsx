import {ReviewWorkbench} from '@/features/courses/review-workbench';
import {isFeatureEnabled} from '@/lib/feature-flags';import {notFound} from 'next/navigation';
export const dynamic='force-dynamic';
export default function Page(){if(!isFeatureEnabled('course_space_v2'))notFound();return <ReviewWorkbench/>;}
