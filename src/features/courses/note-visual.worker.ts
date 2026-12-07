import {evaluateNoteVisual,prepareNoteVisualEngine} from './note-visual-runtime';
import type {NoteVisualDefinition,VisualViewport} from './note-visual-contract';
const ready=prepareNoteVisualEngine();
void ready.then(()=>self.postMessage({type:'ready'})).catch(()=>self.postMessage({type:'unavailable',error:'这张图暂时无法加载。'}));
self.onmessage=async(event:MessageEvent<{sequence:number;definition:NoteVisualDefinition;parameters:Record<string,number>;viewport:VisualViewport}>)=>{
 try{await ready;self.postMessage({sequence:event.data.sequence,option:await evaluateNoteVisual(event.data.definition,event.data.parameters,event.data.viewport)});}
 catch{self.postMessage({sequence:event.data.sequence,error:'这张图暂时无法运行。'});}
};
