'use client';
import React from 'react';
import {Stage,Layer,Shape} from 'react-konva';
import type {Stroke} from '../annotations/model';
import {inkOutline,INK_HEIGHT} from './notebook-ink-model';
export default function InkCanvas({strokes,width}:{strokes:Stroke[];width:number}) {
 const scale=width/640;
 return <Stage width={width} height={INK_HEIGHT*scale} listening={false}><Layer scaleX={scale} scaleY={scale} listening={false}>
  {strokes.map(stroke=><Shape key={stroke.id} fill={stroke.color} opacity={stroke.tool==='highlighter'?.25:1} listening={false} sceneFunc={(context,shape)=>{
   const outline=inkOutline(stroke);if(!outline.length)return;context.beginPath();context.moveTo(outline[0][0],outline[0][1]);outline.slice(1).forEach(p=>context.lineTo(p[0],p[1]));context.closePath();context.fillStrokeShape(shape);
  }}/>)}
 </Layer></Stage>;
}
