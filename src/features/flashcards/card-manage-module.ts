import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {isUuid,isValidCardContent} from './validation';

export type ManagedFlashcard={id:string;workspaceId:string;deckId:string;versionId:string;version:number;
  type:string;origin:string;status:string;front:string;back:string;createdAt:string};
export type FlashcardImportItem={front:string;back:string};

export function createFlashcardManager(runtime:PostgresRuntime){
  /** 批量操作公共校验 + 租户事务；run 返回 SQL 函数给出的 affected。 */
  async function batch(actor:{learnerId:string},workspaceId:string,cardIds:string[],
    run:(query:TenantTransaction['query'],ids:string[])=>Promise<number|undefined>):Promise<{affected:number}>{
    if(!isUuid(actor?.learnerId)||!isUuid(workspaceId)||!Array.isArray(cardIds)||cardIds.length<1||cardIds.length>100
      ||!cardIds.every(isUuid)||new Set(cardIds).size!==cardIds.length)throw new Error('invalid_flashcard_request');
    return runtime.withTenant({learnerId:actor.learnerId,workspaceId},async({query})=>{
      const affected=await run(query,cardIds);
      if(!Number.isSafeInteger(affected)||(affected as number)<0||(affected as number)>cardIds.length)throw new Error('invalid_flashcard_result');
      return {affected:affected as number};
    });
  }
  return {
    /** 编辑卡片：追加新版本并切换当前版本；类型收敛为 basic（手工文本不再保证 cloze/formula 结构）。 */
    async update(actor:{learnerId:string},input:{workspaceId:string;cardId:string;front:string;back:string;baseVersionId?:string}):Promise<ManagedFlashcard>{
      if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.cardId)
        ||!isValidCardContent(input?.front)||!isValidCardContent(input?.back))throw new Error('invalid_flashcard_request');
      if(input.baseVersionId!==undefined&&!isUuid(input.baseVersionId))throw Error('invalid_flashcard_request');
      const front=input.front.trim(),back=input.back.trim();
      return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
        if(input.baseVersionId&&!(await query('SELECT id FROM flashcards WHERE id=$1 AND workspace_id=$2 AND current_version_id=$3 AND deleted_at IS NULL FOR UPDATE',[input.cardId,input.workspaceId,input.baseVersionId])).rows.length)throw Error('flashcard_version_conflict');
        const result=(await query<{result:{card:ManagedFlashcard&{createdAt:string}}}>
          ('SELECT update_flashcard_v1($1,$2,$3,$4) AS result',[input.cardId,uuidv7(),front,back])).rows[0]?.result?.card;
        if(!result||result.id!==input.cardId||result.workspaceId!==input.workspaceId||result.front!==front||result.back!==back
          ||!isUuid(result.versionId)||!Number.isSafeInteger(result.version)||result.version<2
          ||typeof result.createdAt!=='string'||!Number.isFinite(Date.parse(result.createdAt)))throw new Error('invalid_flashcard_result');
        if(input.baseVersionId)await query('INSERT INTO flashcard_sources(workspace_id,flashcard_version_id,document_version_id,block_id,source_quote,source_hash) SELECT workspace_id,$1,document_version_id,block_id,source_quote,source_hash FROM flashcard_sources WHERE workspace_id=$2 AND flashcard_version_id=$3',[result.versionId,input.workspaceId,input.baseVersionId]);
        const published=(await query<{status:string;origin:string}>("UPDATE flashcards SET status=CASE WHEN status='draft' THEN 'ready' ELSE status END WHERE id=$1 AND workspace_id=$2 AND current_version_id=$3 RETURNING status,origin",[result.id,input.workspaceId,result.versionId])).rows[0];
        if(!published)throw Error('flashcard_version_conflict');
        return {...result,...published,createdAt:new Date(result.createdAt).toISOString()};
      });
    },
    /** 批量软删（1-100 张），返回实际删除数。 */
    async remove(actor:{learnerId:string},input:{workspaceId:string;cardIds:string[]}):Promise<{affected:number}>{
      return batch(actor,input?.workspaceId,input?.cardIds,async(query,ids)=>{
        const result=(await query<{result:{affected:number}}>('SELECT delete_flashcards_v1($1) AS result',[ids])).rows[0]?.result;
        return result?.affected;
      });
    },
    /** 批量移动到同空间另一个卡组（1-100 张），返回实际移动数。 */
    async move(actor:{learnerId:string},input:{workspaceId:string;cardIds:string[];targetDeckId:string}):Promise<{affected:number}>{
      if(!isUuid(input?.targetDeckId))throw new Error('invalid_flashcard_request');
      const target=input.targetDeckId;
      return batch(actor,input.workspaceId,input.cardIds,async(query,ids)=>{
        const result=(await query<{result:{affected:number}}>('SELECT move_flashcards_v1($1,$2) AS result',[ids,target])).rows[0]?.result;
        return result?.affected;
      });
    },
    /** 批量导入（1-500 条，同卡组 front+back 去重跳过），返回新建/跳过数。 */
    async importCards(actor:{learnerId:string},input:{workspaceId:string;deckId:string;items:FlashcardImportItem[]}):Promise<{created:number;skipped:number}>{
      if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.deckId)||!Array.isArray(input?.items)
        ||input.items.length<1||input.items.length>500)throw new Error('invalid_flashcard_import');
      const items=input.items.map(item=>{
        if(!item||!isValidCardContent(item.front)||!isValidCardContent(item.back))throw new Error('invalid_flashcard_import');
        return {id:uuidv7(),versionId:uuidv7(),front:item.front.trim(),back:item.back.trim()};
      });
      return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
        const result=(await query<{result:{created:number;skipped:number}}>
          ('SELECT import_flashcards_v1($1,$2) AS result',[input.deckId,JSON.stringify(items)])).rows[0]?.result;
        if(!result||!Number.isSafeInteger(result.created)||!Number.isSafeInteger(result.skipped)
          ||result.created<0||result.skipped<0||result.created+result.skipped>items.length)throw new Error('invalid_flashcard_result');
        return result;
      });
    },
  };
}
