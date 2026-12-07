import type {ModelInvocationReference} from './model-provider';
export type RoutedModelIdentity={provider:string;model:string;fallback?:{provider:string;model:string};fallbacks?:Array<{provider:string;model:string}>};
/** A backup cannot masquerade as the primary, and unbound legacy receipts
 * cannot authorize fallback publication. The database rechecks the reservation. */
export function acceptsModelReceipt(expected:RoutedModelIdentity,actual:{provider?:string;model?:string;invocation?:ModelInvocationReference}):boolean{
 if(actual.provider===expected.provider&&actual.model===expected.model)return true;
 return actual.invocation!==undefined&&[...(expected.fallback?[expected.fallback]:[]),...(expected.fallbacks??[])]
  .some(target=>actual.provider===target.provider&&actual.model===target.model);
}
