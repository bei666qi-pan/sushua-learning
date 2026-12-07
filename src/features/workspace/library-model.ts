import type {WorkspaceListItem} from './client';
export type LibraryItem = {key:string;kind:'workspace'|'bank';id:string;title:string;visibility?:WorkspaceListItem['visibility'];count?:number;readyCount?:number;cardCount?:number;processingState?:string|null;processingError?:string|null;documentVersionId?:string|null};
export function combineLibrary(workspaces:readonly WorkspaceListItem[], banks:readonly {slug:string;title:string;count:number}[]):LibraryItem[]{
 return [...workspaces.map(item=>({key:`workspace:${item.id}`,kind:'workspace' as const,id:item.id,title:item.title,visibility:item.visibility,readyCount:item.readyCount,cardCount:item.cardCount,processingState:item.processingState,processingError:item.processingError,documentVersionId:item.documentVersionId})),...banks.map(item=>({key:`bank:${item.slug}`,kind:'bank' as const,id:item.slug,title:item.title,count:item.count}))];
}
export function filterLibrary(items:readonly LibraryItem[],query:string,kind:'all'|'workspace'|'bank'){
 const search=query.trim().toLocaleLowerCase();
 return items.filter(item=>(kind==='all'||kind===item.kind)&&item.title.toLocaleLowerCase().includes(search));
}
