import {getQuickJS,newQuickJSWASMModule,newVariant,RELEASE_SYNC,type QuickJSHandle} from 'quickjs-emscripten';
import {validateVisualOption,visualParameters,type NoteVisualDefinition,type VisualViewport} from './note-visual-contract';
import {visualFactsOption} from './note-visual-facts';

let browserEngine:ReturnType<typeof getQuickJS>|undefined;
export function prepareNoteVisualEngine(){
 if(typeof self==='undefined'||!self.location)return getQuickJS();
 // Next can start workers from blob URLs; Emscripten must receive an absolute asset URL.
 const asset=new URL('@jitl/quickjs-wasmfile-release-sync/wasm',import.meta.url).href;
 const wasmLocation=new URL(asset,self.location.origin+'/').href;
 return browserEngine??=newQuickJSWASMModule(newVariant(RELEASE_SYNC,{wasmLocation}));
}

/** QuickJS has no host bindings. Browsers additionally run this module inside a disposable Worker. */
export async function evaluateNoteVisual(definition:NoteVisualDefinition,parameters:Record<string,number>={},viewport:VisualViewport={width:900,height:480}){
 if(definition.facts)return visualFactsOption(definition.facts,viewport.width,viewport.height);
 const engine=await prepareNoteVisualEngine(),vm=engine.newContext();let deadline=Infinity,interrupts=0,interrupted=false;
 vm.runtime.setMemoryLimit(16*1024*1024);vm.runtime.setMaxStackSize(256*1024);
 vm.runtime.setInterruptHandler(()=>{if(++interrupts===1)deadline=Date.now()+500;interrupted=interrupts>1000||Date.now()>deadline;return interrupted;});
 const handles:QuickJSHandle[]=[];
 const take=(result:ReturnType<typeof vm.evalCode>)=>{
  if(result.error){const cause=vm.dump(result.error);result.error.dispose();throw new Error(interrupted?'note_visual_timeout':'note_visual_invalid',{cause});}
  handles.push(result.value);return result.value;
 };
 try{
  const width=Number.isFinite(viewport.width)?Math.max(240,Math.min(2000,viewport.width)):900;
  const height=Number.isFinite(viewport.height)?Math.max(200,Math.min(1200,viewport.height)):480;
  const input=JSON.stringify({data:definition.data,parameters:visualParameters(definition,parameters),viewport:{width,height,compact:width<560}});
  // QuickJS evaluates and calls both script declarations and returned functions;
  // generated code never runs in the host or needs a handwritten JS parser.
  const evaluated=take(vm.evalCode(`"use strict";\n${definition.code}`));
  const renderer=vm.typeof(evaluated)==='function'?evaluated:take(vm.evalCode('typeof render === "function" ? render : undefined'));
  if(vm.typeof(renderer)!=='function')throw Error('note_visual_invalid');
  const argument=take(vm.evalCode(`(${input})`));
  const rendered=take(vm.callFunction(renderer,vm.undefined,argument));
  const stringify=take(vm.evalCode('JSON.stringify'));
  const serialized=take(vm.callFunction(stringify,vm.undefined,rendered));
  if(vm.typeof(serialized)!=='string')throw Error('note_visual_invalid');
  const output=vm.getString(serialized);
  if(output.length>300000)throw Error('note_visual_invalid');
  return validateVisualOption(JSON.parse(output));
 }finally{for(const handle of handles.reverse())handle.dispose();vm.dispose();}
}
