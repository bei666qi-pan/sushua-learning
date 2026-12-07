'use client';
import React from 'react';
import {LegacyDocumentReading} from './legacy-document-reading';
export function CourseReading({courseId,learnerId,documentVersionId}:{courseId:string;learnerId:string;documentVersionId:string}){
 return <LegacyDocumentReading workspaceId={courseId} learnerId={learnerId} documentVersionId={documentVersionId}/>;
}
