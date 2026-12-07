export type ErrorDraft = {version:1;errorType:string;note:string;pending?:{id:string;errorType:string;note:string}};
const uuid=(value:unknown):value is string=>typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const record=(value:unknown):value is Record<string,unknown>=>value!==null && typeof value==='object' && !Array.isArray(value);
function validate(value:unknown):ErrorDraft {
  if(!record(value) || value.version!==1 || typeof value.errorType!=='string' || !value.errorType.trim() || value.errorType.length>100
    || typeof value.note!=='string' || value.note.length>2000) throw new Error('invalid_error_draft');
  if(value.pending!==undefined && (!record(value.pending) || !uuid(value.pending.id)
    || value.pending.errorType!==value.errorType || value.pending.note!==value.note)) throw new Error('invalid_error_draft');
  return {version:1,errorType:value.errorType,note:value.note,...(record(value.pending)?{pending:{id:value.pending.id as string,errorType:value.errorType,note:value.note}}:{})};
}

export function createErrorDraftStore(storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>,scope:{learnerId:string;workspaceId:string;responseId:string}) {
  if(![scope.learnerId,scope.workspaceId,scope.responseId].every(uuid)) throw new Error('invalid_error_draft_scope');
  const key=`sushua:error-draft:v1:${scope.learnerId}:${scope.workspaceId}:${scope.responseId}`;
  return {
    read():ErrorDraft|null {
      const raw=storage.getItem(key);
      if(raw===null) return null;
      if(raw.length>16000) throw new Error('invalid_error_draft');
      let value:unknown;
      try {value=JSON.parse(raw);} catch {throw new Error('invalid_error_draft');}
      return validate(value);
    },
    write(value:unknown) {storage.setItem(key,JSON.stringify(validate(value)));},
    clear() {storage.removeItem(key);},
  };
}
