import {Extension} from '@tiptap/core';
import {Plugin,PluginKey} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import {isAiProcessNote} from '@/features/ai/learning-issue';

/** Read-only decorations keep source text and editor positions intact. */
export const NoteProcessPresentation=Extension.create({
 name:'noteProcessPresentation',
 addProseMirrorPlugins(){
  const editor=this.editor;
  return [new Plugin({
   key:new PluginKey('noteProcessPresentation'),
   props:{decorations(state){
    if(editor.isEditable)return DecorationSet.empty;
    const decorations:Decoration[]=[];
    state.doc.descendants((node,position)=>{
     if(node.type.name==='codeBlock')return false;
     if((node.type.name==='paragraph'||node.type.name==='blockquote'&&node.childCount===1)&&isAiProcessNote(node.textContent)){
      decorations.push(Decoration.node(position,position+node.nodeSize,{class:'note-process-note'}));
      return false;
     }
     return true;
    });
    return DecorationSet.create(state.doc,decorations);
   }},
  })];
 },
});
