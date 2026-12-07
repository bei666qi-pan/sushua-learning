/** Internal SQL convention, not an authorization boundary. Take admission's
 * transaction lock before entity locks; plain reads never join this lock queue.
 * Account-access assertions are STABLE reads, unlike job assertions with row locks.
 * Stored write functions use the same prologue for callers outside this runtime. */
export function locksCapacity(sql:string){
 return /\b(?:INSERT\s+INTO\b|UPDATE\s+(?:ONLY\s+)?[a-z_"]|DELETE\s+FROM\b|FOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|KEY\s+SHARE|SHARE)\b)/i.test(sql)
  || /\b(?:assert_(?!(?:learner|user)_access_v1\s*\()[a-z0-9_]+_v\d+|(?:heartbeat|submit|schedule|claim|transition|request|complete|cancel|start|record|publish|stage|finish|ensure|retry|create|update|set|append|release|reserve|settle|mark|delete|purge|acquire|lock|save|commit|confirm|apply|import|remove|restore|upsert|reparse|expire|index)_[a-z0-9_]+_v\d+)\s*\(/i.test(sql)
  // Entity advisory locks precede writes too, so they must follow admission.
  || /\bpg_(?:try_)?advisory_xact_lock(?:_shared)?\s*\(/i.test(sql)
  // Legacy and current energy entrypoints can initialize account/request rows.
  // Only the explicitly read-only helpers bypass admission.
  || /\benergy_(?!(?:(?:pending|unlimited|inviter|snapshot_for)|usage_(?:cost|history))_v\d+\s*\()[a-z0-9_]+_v\d+\s*\(/i.test(sql);
}
