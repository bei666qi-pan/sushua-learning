import React from 'react';
import {redirect} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {StudyWorkbench} from '@/features/workspace/study-workbench';
import {getStudyCapabilities} from '@/features/workspace/study-capabilities';
export const dynamic='force-dynamic';
export default function HomePage(){if(isFeatureEnabled('course_space_v2'))redirect('/home');return <StudyWorkbench capabilities={getStudyCapabilities()}/>;}
