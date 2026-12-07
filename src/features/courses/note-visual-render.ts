import {validateVisualDefinition,type NoteVisualRequest} from './note-visual-contract';
import {evaluateNoteVisual} from './note-visual-runtime';
import {mixedUnitFacts,visualFactsOption} from './note-visual-facts';
import {presentNoteVisual} from './note-visual-presentation';

/** Validate the saved model response and render exactly the snapshot used for publication. */
export async function renderNoteVisual(reply:string,request:NoteVisualRequest){
 const definition=validateVisualDefinition(JSON.parse(reply),request);
 let option=await evaluateNoteVisual(definition);
 let width=900,height=480;
 const facts=mixedUnitFacts(option);
 if(facts){const view=presentNoteVisual(option,definition.title,900,480);option=visualFactsOption({...facts,notes:[...view.notes,...view.sections.filter(s=>!s.supplemental).flatMap(s=>[s.heading,...s.lines])].filter(Boolean)});}
 else{
  const view=presentNoteVisual(option,definition.title,width,height);
  if(view.canvas){
   option=view.option;({width,height}=view.canvas);
   const notes=[...view.subtitles,...view.notes,...view.sections.flatMap(section=>[section.heading,...section.lines])];
   if(notes.length){
    const {graphic}=await import('echarts');
    const style={text:notes.join('\n'),fontSize:14,fontFamily:'sans-serif',lineHeight:22,width:width-32,overflow:'break' as const,fill:'#64748b'};
    option.graphic=[...option.graphic as unknown[],{type:'text',left:16,top:height+12,style}];
    height+=new graphic.Text({style}).getBoundingRect().height+28;
   }
  }
 }
 const echarts=await import('echarts');
 const chart=echarts.init(null,undefined,{renderer:'svg',ssr:true,width,height});
 try{chart.setOption({...option,animation:false,backgroundColor:'#ffffff'});return {definition,svg:chart.renderToSVGString()};}
 finally{chart.dispose();}
}
