import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {FlashcardDeckSummary} from './deck-read-module';
import {isUuid,isValidDeckTitle} from './validation';

export type FlashcardDeckDetail=FlashcardDeckSummary&{cardCount:number;dueCount:number;newCount:number};
type DeleteResult={id:string;workspaceId:string;deletedCards:number};

export function createFlashcardDeckManager(runtime:PostgresRuntime){
  return {
    /** 卡组详情 + 卡片数 / 到期数 / 新卡数（按当前学习者）。 */
    async detail(actor:{learnerId:string},input:{workspaceId:string;deckId:string}):Promise<FlashcardDeckDetail>{
      if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.deckId))throw new Error('invalid_deck_query');
      return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
        const active=(await query<{active:boolean}>('SELECT app_learning_workspace_active($1) AS active',[input.workspaceId])).rows[0]?.active;
        if(!active)throw new Error('flashcard_deck_not_found');
        const row=(await query<{id:string;title:string;created_at:Date;card_count:number;due_count:number;new_count:number}>(`
          SELECT d.id,d.title,d.created_at,
            (SELECT count(*)::int FROM flashcards c WHERE c.workspace_id=d.workspace_id AND c.deck_id=d.id AND c.deleted_at IS NULL) AS card_count,
            (SELECT count(*)::int FROM flashcards c JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$3
              WHERE c.workspace_id=d.workspace_id AND c.deck_id=d.id AND c.deleted_at IS NULL AND c.status='ready' AND s.reps>0 AND s.due<=now()) AS due_count,
            (SELECT count(*)::int FROM flashcards c LEFT JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$3
              WHERE c.workspace_id=d.workspace_id AND c.deck_id=d.id AND c.deleted_at IS NULL AND c.status='ready' AND (s.flashcard_id IS NULL OR s.reps=0)) AS new_count
          FROM flashcard_decks d WHERE d.workspace_id=$1 AND d.id=$2 AND d.deleted_at IS NULL`,
          [input.workspaceId,input.deckId,actor.learnerId])).rows[0];
        if(!row)throw new Error('flashcard_deck_not_found');
        return {id:row.id,workspaceId:input.workspaceId,title:row.title,createdAt:row.created_at.toISOString(),
          cardCount:row.card_count,dueCount:row.due_count,newCount:row.new_count};
      });
    },
    /** 重命名卡组（owner/editor；同空间活跃卡组重名报 flashcard_deck_title_conflict）。 */
    async rename(actor:{learnerId:string},input:{workspaceId:string;deckId:string;title:string}):Promise<FlashcardDeckSummary>{
      if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.deckId)||!isValidDeckTitle(input?.title))throw new Error('invalid_flashcard_deck_request');
      return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
        const result=(await query<{result:FlashcardDeckSummary&{createdAt:string}}>('SELECT rename_flashcard_deck_v1($1,$2) AS result',[input.deckId,input.title])).rows[0]?.result;
        if(!result||!isUuid(result.id)||result.workspaceId!==input.workspaceId||result.title!==input.title
          ||typeof result.createdAt!=='string'||!Number.isFinite(Date.parse(result.createdAt)))throw new Error('invalid_flashcard_deck_result');
        return {id:result.id,workspaceId:input.workspaceId,title:result.title,createdAt:new Date(result.createdAt).toISOString()};
      });
    },
    /** 软删卡组（连同卡组内全部闪卡）。返回被删除的卡片数供前端提示。 */
    async remove(actor:{learnerId:string},input:{workspaceId:string;deckId:string}):Promise<DeleteResult>{
      if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.deckId))throw new Error('invalid_flashcard_deck_request');
      return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
        const result=(await query<{result:DeleteResult}>('SELECT delete_flashcard_deck_v1($1) AS result',[input.deckId])).rows[0]?.result;
        if(!result||result.id!==input.deckId||result.workspaceId!==input.workspaceId
          ||!Number.isSafeInteger(result.deletedCards)||result.deletedCards<0)throw new Error('invalid_flashcard_deck_result');
        return result;
      });
    },
  };
}
