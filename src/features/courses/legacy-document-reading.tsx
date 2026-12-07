'use client';
import React,{useState} from 'react';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {CourseReadRecovery} from './common';
import {readSiteAiStatus} from '../ai/site-consent-browser';
import {DocumentChapterScope,DocumentReadingNavigation} from './document-chapter-scope';
import {ReadingControls,SourceReadingAnchorsProvider} from './reading-navigation';
import {ChapterSourceReader} from './chapter-source-reader';
export function LegacyDocumentReading({workspaceId,documentVersionId,active=true,learnerId}:{workspaceId:string;documentVersionId:string;active?:boolean;learnerId?:string}){
 const [resolvedLearner,setLearner]=useState<string>();
 const identity=useResumableRead(learnerId?undefined:readSiteAiStatus,value=>setLearner(value.learnerId));
 const learner=learnerId??resolvedLearner;
 if(!learner)return <><CourseReadRecovery message={identity.error} onRetry={identity.reload}/><ChapterSourceReader courseId={workspaceId} learnerId="" documentVersionId={documentVersionId}/></>;
 return <SourceReadingAnchorsProvider><DocumentChapterScope key={`${learner}:${documentVersionId}`} courseId={workspaceId} learnerId={learner} version={documentVersionId} active={active} onAligned={()=>{}}><ReadingControls><DocumentReadingNavigation original/></ReadingControls><ChapterSourceReader courseId={workspaceId} learnerId={learner} documentVersionId={documentVersionId}/></DocumentChapterScope></SourceReadingAnchorsProvider>;
}
