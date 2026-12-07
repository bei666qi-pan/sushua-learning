'use client';
import React from 'react';
import {useNotebook} from './use-notebook';
import {NotebookPersonal} from './notebook-cards';
export function RetainedNotebook({id,courseId,learnerId}:{id:string;courseId:string;learnerId:string}){
 const notebook=useNotebook(courseId,learnerId,id);
 return <NotebookPersonal notebook={notebook} workspaceId={courseId} learnerId={learnerId} quote=""/>;
}
