'use client';
import React,{memo} from 'react';
import {Stage,Layer,Line} from 'react-konva';
import type {Stroke} from './model';
import '@fontsource/noto-sans-sc/400.css';
export default memo(function AnnotationCanvas({strokes,draft,height,offset,width=640}:{strokes:Stroke[];draft:Stroke|null;height:number;offset:number;width?:number}){
 const all=draft?[...strokes,draft]:strokes;
 return <div aria-hidden="true" style={{position:'absolute',top:offset,left:0,pointerEvents:'none'}}><Stage width={width} height={Math.min(2048,Math.max(1,height-offset))} listening={false}><Layer y={-offset} listening={false}>
  {(['highlighter','pen'] as const).flatMap(tool=>all.filter(s=>s.tool===tool).map(s=><Line key={s.id} points={s.points.length===2?[...s.points,s.points[0]+.01,s.points[1]]:s.points} stroke={s.color} strokeWidth={s.width} opacity={tool==='highlighter'?.25:1} lineCap="round" lineJoin="round" perfectDrawEnabled={false} listening={false}/>))}
 </Layer></Stage></div>;
});
