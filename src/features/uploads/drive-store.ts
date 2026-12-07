import {v7 as uuidv7} from 'uuid';
import {createHash, timingSafeEqual} from 'node:crypto';
import type {PostgresRuntime, TenantContext, TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '../ai/site-consent';
import {createQuarkAdapter} from './quark-adapter';
import {openDriveSecret, sealDriveSecret} from './drive-secret';
import {parseDriveShare, type DriveProvider, type DriveShare} from './cloud-drive-link';
import {driveMessages, driveSettings, driveSubmissionContent, type DriveDirectoryView, type DriveImportView} from './drive-contract';
import {createLearningPreparation} from '../learning/preparation';
import {createShareAdapter} from './drive-adapters';
import type {ShareAdapter, ShareEntry} from './drive-adapter';
import {completeDriveOAuth, isOAuthProvider, readDriveOAuthToken, refreshDriveOAuth, startDriveOAuth, type OAuthChallenge} from './drive-oauth';
import {pollDriveWebLogin, refreshAliyunCredential, startDriveWebLogin, type DriveLoginResult, type WebLoginChallenge} from './drive-web-login';

export type DriveSnapshot = {share: DriveShare; token: string; title: string; entries: Record<string, ShareEntry>; isOwner: boolean; cursors?: Record<string, string>};
type Actor = TenantContext;
const id = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function createDriveStore(runtime: PostgresRuntime, quark = createQuarkAdapter(), resolveAdapter: (provider: DriveProvider) => ShareAdapter = provider => createShareAdapter(provider, quark)) {
  async function connection(actor: Actor, provider: DriveProvider = 'quark') {
    return runtime.withTenant(actor, async tx => {
      const row = (await tx.query<{id: string; secret: string | null; label: string}>('SELECT id,secret,label FROM drive_connections WHERE learner_id=$1 AND provider=$2 FOR UPDATE', [actor.learnerId, provider])).rows[0];
      if (!row?.secret) throw Error('drive_login_expired');
      let credential = openDriveSecret<string>(row.secret, actor.learnerId, provider);
      if (isOAuthProvider(provider) || provider === 'aliyun') {
        const token = readDriveOAuthToken(credential);
        if (token.expiresAt <= Date.now() + 60000) {
          const next = provider === 'aliyun' ? await refreshAliyunCredential(token) : await refreshDriveOAuth(provider, token);
          credential = JSON.stringify(next);
          await tx.query('UPDATE drive_connections SET secret=$3,updated_at=now() WHERE learner_id=$1 AND provider=$2 AND id=$4', [actor.learnerId, provider, sealDriveSecret(credential, actor.learnerId, provider), row.id]);
        }
      }
      return {...row, credential};
    });
  }
  async function optionalConnection(actor: Actor, provider: DriveProvider) {
    try { return await connection(actor, provider); }
    catch (error) { if (!(error instanceof Error) || error.message !== 'drive_login_expired') throw error; }
  }
  async function snapshot(actor: Actor, snapshotId: string, fresh = false) {
    if (!id(snapshotId)) throw Error('invalid_request');
    return runtime.withTenant(actor, async tx => {
      const row = (await tx.query<{secret: string; provider: DriveProvider}>('SELECT secret,provider FROM drive_share_snapshots WHERE id=$1 AND learner_id=$2 AND (NOT $3::boolean OR expires_at>now())', [snapshotId, actor.learnerId, fresh])).rows[0];
      if (!row) throw Error('drive_snapshot_expired');
      const saved = openDriveSecret<DriveSnapshot>(row.secret, actor.learnerId, row.provider);
      if (saved.share.provider !== row.provider) throw Error('drive_snapshot_expired');
      return saved;
    });
  }
  async function beginLogin(actor: Actor, secret: unknown, provider: DriveProvider = 'quark', loginId = uuidv7()) {
    await runtime.withTenant(actor, async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['drive-login:' + actor.learnerId + ':' + provider]);
      await tx.query('DELETE FROM drive_login_sessions WHERE learner_id=$1 AND provider=$2', [actor.learnerId, provider]);
      await tx.query("INSERT INTO drive_login_sessions(id,learner_id,provider,secret,expires_at) VALUES($1,$2,$3,$4,now()+interval '5 minutes')", [loginId, actor.learnerId, provider, sealDriveSecret(secret, actor.learnerId, provider)]);
    });
    return loginId;
  }
  async function saveLogin(tx: TenantTransaction, actor: Actor, loginId: string, provider: DriveProvider, result: DriveLoginResult) {
    await tx.query('INSERT INTO drive_connections(learner_id,provider,id,label,secret,account_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(learner_id,provider) DO UPDATE SET id=CASE WHEN drive_connections.account_id=excluded.account_id THEN drive_connections.id ELSE excluded.id END,label=excluded.label,secret=excluded.secret,account_id=excluded.account_id,updated_at=now()', [actor.learnerId, provider, uuidv7(), result.label, sealDriveSecret(result.credential, actor.learnerId, provider), result.accountId]);
    await tx.query('UPDATE drive_login_sessions SET connected=true,secret=NULL WHERE id=$1 AND learner_id=$2 AND provider=$3', [loginId, actor.learnerId, provider]);
    return {connected: true, label: result.label};
  }
  return {
    connection, snapshot,
    async receipt(actor: Actor, requestKey: string, provider: DriveProvider = 'quark') {
      if (!requestKey.trim() || requestKey.length > 160) throw Error('invalid_request');
      return runtime.withTenant(actor, async tx => {
        const result = await tx.query<{id: string; input_hash: string}>('SELECT id,input_hash FROM drive_import_files WHERE learner_id=$1 AND provider=$2 AND request_key=$3 ORDER BY id', [actor.learnerId, provider, requestKey]);
        if (result.rows.some(row => row.input_hash !== result.rows[0].input_hash)) throw Error('idempotency_conflict');
        return {ids: result.rows.map(row => row.id), ...(result.rows[0] ? {inputHash: result.rows[0].input_hash} : {})};
      });
    },
    async providerFor(actor: Actor, kind: 'snapshot' | 'file' | 'login', recordId: unknown): Promise<DriveProvider> {
      if (!id(recordId)) throw Error('invalid_request');
      const tables = {snapshot: 'drive_share_snapshots', file: 'drive_import_files', login: 'drive_login_sessions'};
      return runtime.withTenant(actor, async tx => {
        const row = (await tx.query<{provider: DriveProvider}>('SELECT provider FROM ' + tables[kind] + ' WHERE id=$1 AND learner_id=$2', [recordId, actor.learnerId])).rows[0];
        if (!row) throw Error(kind === 'snapshot' ? 'drive_snapshot_expired' : 'not_found');
        return row.provider;
      });
    },
    async status(actor: Actor, provider: DriveProvider = 'quark') {
      return runtime.withTenant(actor, async tx => {
        const row = (await tx.query<{label: string}>('SELECT label FROM drive_connections WHERE learner_id=$1 AND provider=$2 AND secret IS NOT NULL', [actor.learnerId, provider])).rows[0];
        return {connected: !!row, label: row?.label};
      });
    },
    async startLogin(actor: Actor, provider: DriveProvider = 'quark') {
      if (provider === 'quark') {
        const qr = await quark.startLogin();
        return {id: await beginLogin(actor, qr.token), url: qr.url, mode: 'qr' as const};
      }
      if (isOAuthProvider(provider)) {
        const loginId = uuidv7(), oauth = startDriveOAuth(provider, loginId);
        await beginLogin(actor, oauth.challenge, provider, loginId);
        return {id: loginId, url: oauth.url, mode: 'oauth' as const};
      }
      const qr = await startDriveWebLogin(provider);
      return {id: await beginLogin(actor, qr.challenge, provider), url: qr.url, image: 'image' in qr ? qr.image : undefined, mode: 'qr' as const};
    },
    async startMobileLogin(actor: Actor) { return {id: await beginLogin(actor, {method: 'mobile'})}; },
    async completeMobileLogin(actor: Actor, loginId: unknown, ticket: unknown) {
      if (!id(loginId) || typeof ticket !== 'string' || !ticket.trim() || ticket.length > 4096 || /[\r\n]/.test(ticket)) throw Error('invalid_request');
      return runtime.withTenant(actor, async tx => {
        const row = (await tx.query<{secret: string | null; connected: boolean; expired: boolean}>('SELECT secret,connected,expires_at<now() AS expired FROM drive_login_sessions WHERE id=$1 AND learner_id=$2 AND provider=$3 FOR UPDATE', [loginId, actor.learnerId, 'quark'])).rows[0];
        if (!row || row.expired) throw Error('drive_login_session_expired');
        if (row.connected) return {connected: true};
        if (!row.secret || openDriveSecret<{method?: string}>(row.secret, actor.learnerId)?.method !== 'mobile') throw Error('invalid_request');
        const result = await quark.exchangeTicket(ticket);
        return saveLogin(tx, actor, loginId, 'quark', {...result, credential: result.cookie});
      });
    },
    async completeOAuth(actor: Actor, state: string, code: string) {
      const loginId = state.split('.')[0];
      if (!id(loginId) || state.length > 256 || !code || code.length > 4096) throw Error('invalid_request');
      return runtime.withTenant(actor, async tx => {
        const row = (await tx.query<{secret: string | null; provider: DriveProvider; connected: boolean; expired: boolean}>('SELECT secret,provider,connected,expires_at<now() AS expired FROM drive_login_sessions WHERE id=$1 AND learner_id=$2 FOR UPDATE', [loginId, actor.learnerId])).rows[0];
        if (!row || row.expired || !row.secret || row.connected || !isOAuthProvider(row.provider)) throw Error('drive_login_session_expired');
        const challenge = openDriveSecret<OAuthChallenge>(row.secret, actor.learnerId, row.provider);
        if (challenge.method !== 'oauth' || challenge.state.length !== state.length || !timingSafeEqual(Buffer.from(challenge.state), Buffer.from(state))) throw Error('invalid_request');
        const result = await completeDriveOAuth(row.provider, challenge, code);
        await saveLogin(tx, actor, loginId, row.provider, {...result, credential: JSON.stringify(result)});
        return row.provider;
      });
    },
    async pollLogin(actor: Actor, loginId: string, provider: DriveProvider = 'quark') {
      if (!id(loginId)) throw Error('invalid_request');
      return runtime.withTenant(actor, async tx => {
        const row = (await tx.query<{secret: string; connected: boolean; expired: boolean; tooSoon: boolean}>('SELECT secret,connected,expires_at<now() AS expired,last_poll_at>now()-interval \'2 seconds\' AS "tooSoon" FROM drive_login_sessions WHERE id=$1 AND learner_id=$2 AND provider=$3 FOR UPDATE', [loginId, actor.learnerId, provider])).rows[0];
        if (!row || row.expired) throw Error('drive_qr_expired');
        if (row.connected) return {connected: true};
        if (row.tooSoon) return {connected: false};
        const challenge = openDriveSecret<string | WebLoginChallenge | OAuthChallenge>(row.secret, actor.learnerId, provider);
        await tx.query('UPDATE drive_login_sessions SET last_poll_at=now() WHERE id=$1', [loginId]);
        if (isOAuthProvider(provider)) {
          if (typeof challenge !== 'object' || challenge.method !== 'oauth') throw Error('invalid_request');
          return {connected: false};
        }
        let result: DriveLoginResult | undefined;
        if (provider === 'quark') {
          if (typeof challenge !== 'string') throw Error('invalid_request');
          const completed = await quark.pollLogin(challenge);
          if (completed) result = {...completed, credential: completed.cookie};
        } else {
          if (typeof challenge !== 'object' || challenge.method !== 'web') throw Error('invalid_request');
          result = await pollDriveWebLogin(provider, challenge);
        }
        return result ? saveLogin(tx, actor, loginId, provider, result) : {connected: false};
      });
    },
    async disconnect(actor: Actor, provider: DriveProvider = 'quark') {
      await runtime.withTenant(actor, async tx => {
        await tx.query("UPDATE course_jobs SET state='failed',error=$2,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE learner_id=$1 AND state IN('queued','running') AND id IN(SELECT job_id FROM drive_import_files WHERE learner_id=$1 AND provider=$3 AND connection_id IS NOT NULL AND document_version_id IS NULL)", [actor.learnerId, driveMessages.drive_login_expired, provider]);
        await tx.query('UPDATE drive_connections SET secret=NULL,updated_at=now() WHERE learner_id=$1 AND provider=$2', [actor.learnerId, provider]);
        await tx.query('DELETE FROM drive_login_sessions WHERE learner_id=$1 AND provider=$2', [actor.learnerId, provider]);
      });
      return {connected: false};
    },
    async browse(actor: Actor, input: {url?: unknown; snapshotId?: unknown; parentId?: unknown; page?: unknown}): Promise<DriveDirectoryView> {
      let snapshotId: string, saved: DriveSnapshot;
      if (input.snapshotId) {
        if (!id(input.snapshotId)) throw Error('invalid_request');
        snapshotId = input.snapshotId;
        saved = await snapshot(actor, snapshotId, true);
      } else {
        const share = parseDriveShare(input.url);
        if (!share) throw Error('invalid_drive_share');
        snapshotId = uuidv7();
        saved = {share, token: '', title: '', entries: {}, isOwner: false};
      }
      const adapter = resolveAdapter(saved.share.provider);
      const connected = await optionalConnection(actor, saved.share.provider), credential = connected?.credential ?? '';
      const parentId = input.parentId ?? '0', page = input.page ?? 1;
      if (typeof parentId !== 'string' || parentId !== '0' && !saved.entries[parentId]?.folder || !Number.isSafeInteger(page) || Number(page) < 1 || Number(page) > 1000) throw Error('invalid_request');
      const cursor = saved.cursors?.[JSON.stringify([parentId, page])];
      if (Number(page) > 1 && ['aliyun', 'google', 'onedrive', 'dropbox'].includes(saved.share.provider) && !cursor) throw Error('drive_snapshot_expired');
      let directory;
      try {
        saved.token = await adapter.shareToken(saved.share, credential);
        directory = await adapter.directory(saved.share, saved.token, credential, parentId, Number(page), cursor, saved.entries[parentId]);
      } catch (error) {
        if (!saved.share.code && error instanceof Error && error.message === 'drive_code_invalid') throw Error('drive_code_required');
        throw error;
      }
      saved.title = directory.title;
      saved.isOwner = directory.isOwner;
      for (const entry of directory.entries) saved.entries[entry.id] = entry;
      if (directory.nextCursor) saved.cursors = {...saved.cursors, [JSON.stringify([parentId, Number(page) + 1])]: directory.nextCursor};
      await runtime.withTenant(actor, async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['drive-snapshot:' + snapshotId]);
        const existing = (await tx.query<{secret: string}>('SELECT secret FROM drive_share_snapshots WHERE id=$1 AND learner_id=$2 FOR UPDATE', [snapshotId, actor.learnerId])).rows[0];
        if (existing) {
          const previous = openDriveSecret<DriveSnapshot>(existing.secret, actor.learnerId, saved.share.provider);
          saved.entries = {...previous.entries, ...saved.entries};
          saved.cursors = {...previous.cursors, ...saved.cursors};
        }
        if (Object.keys(saved.entries).length > 5000) throw Error('source_size_exceeded');
        await tx.query("INSERT INTO drive_share_snapshots(id,learner_id,provider,secret,expires_at) VALUES($1,$2,$3,$4,now()+interval '24 hours') ON CONFLICT(id) DO UPDATE SET secret=excluded.secret", [snapshotId, actor.learnerId, saved.share.provider, sealDriveSecret(saved, actor.learnerId, saved.share.provider)]);
      });
      return {snapshotId, title: saved.title, entries: directory.entries.map(({id, name, size, folder, unavailable, unknownSize}) => ({id, name, size, folder, ...(unavailable ? {unavailable} : {}), ...(unknownSize ? {unknownSize} : {})})), hasMore: directory.hasMore};
    },
    async submit(actor: Actor, input: {snapshotId: unknown; fileIds: unknown; workspaceId: unknown; settings: unknown; enhancedRecognition?: unknown}, key: string) {
      if (!id(input.snapshotId) || !id(input.workspaceId) || !Array.isArray(input.fileIds) || !input.fileIds.length || input.fileIds.length > 1000 || input.fileIds.some(value => typeof value !== 'string') || typeof key !== 'string' || !key.trim() || key.length > 160 || input.enhancedRecognition !== undefined && typeof input.enhancedRecognition !== 'boolean') throw Error('invalid_request');
      const settings = driveSettings(input.settings), saved = await snapshot(actor, input.snapshotId, true), ids = [...new Set(input.fileIds as string[])].sort();
      if (ids.some(id => !saved.entries[id] || saved.entries[id].folder || saved.entries[id].unavailable)) throw Error('invalid_request');
      const connected = await optionalConnection(actor, saved.share.provider);
      if (!connected && resolveAdapter(saved.share.provider).requiresConnection) throw Error('drive_login_expired');
      const hash = createHash('sha256').update(driveSubmissionContent({workspaceId: input.workspaceId, snapshotId: input.snapshotId, fileIds: ids, settings, enhancedRecognition: input.enhancedRecognition === true})).digest('hex');
      return runtime.withTenant({...actor, workspaceId: input.workspaceId}, async tx => {
        if (!(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL', [input.workspaceId, actor.learnerId])).rows.length) throw Error('not_found');
        await requireSiteOrTaskConsent(tx, actor.learnerId, undefined);
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['drive:' + actor.learnerId + ':' + key]);
        const prior = (await tx.query<{id: string; input_hash: string}>('SELECT id,input_hash FROM drive_import_files WHERE learner_id=$1 AND request_key=$2', [actor.learnerId, key])).rows;
        if (prior.length) {
          if (prior.length !== ids.length || prior.some(row => row.input_hash !== hash)) throw Error('idempotency_conflict');
          return {ids: prior.map(row => row.id)};
        }
        const rows = ids.map(sourceId => {
          const entry = saved.entries[sourceId], parent = saved.entries[entry.parentId];
          const entries = {...(parent ? {[parent.id]: parent} : {}), [sourceId]: entry};
          return {id: uuidv7(), sourceId, name: entry.name, secret: sealDriveSecret({...saved, entries, cursors: undefined}, actor.learnerId, saved.share.provider)};
        });
        await tx.query('INSERT INTO drive_import_files(id,workspace_id,learner_id,snapshot_id,connection_id,source_id,name,settings,enhanced_recognition,request_key,input_hash,source_secret,provider) SELECT x.id,$2,$3,$4,$5,x."sourceId",x.name,$6,$7,$8,$9,x.secret,$10 FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"sourceId" text,name text,secret text)', [JSON.stringify(rows), input.workspaceId, actor.learnerId, input.snapshotId, connected?.id ?? null, JSON.stringify(settings), input.enhancedRecognition === true, key, hash, saved.share.provider]);
        return {ids: rows.map(row => row.id)};
      });
    },
  async list(a:Actor,workspaceId?:string):Promise<DriveImportView[]>{
   if(workspaceId&&!id(workspaceId))throw Error('invalid_request');
   const files=(await runtime.withTenant(a,tx=>tx.query<DriveImportView>(`SELECT f.id,f.workspace_id AS "workspaceId",f.name,CASE WHEN j.state IN('failed','cancelled') THEN j.state ELSE f.state END AS state,j.error,f.document_version_id AS "documentVersionId",v.status AS "parseStatus",(SELECT a.id FROM source_assets a WHERE a.document_version_id=v.id AND a.kind='original' LIMIT 1) AS "assetId" FROM drive_import_files f JOIN workspaces w ON w.id=f.workspace_id LEFT JOIN course_jobs j ON j.id=f.job_id LEFT JOIN document_versions v ON v.id=f.document_version_id WHERE f.learner_id=$1 AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR f.workspace_id=$2) ORDER BY f.created_at DESC LIMIT 100`,[a.learnerId,workspaceId??null]))).rows;
   const prep=createLearningPreparation(runtime);
   // Only read existing preparations: refreshing never creates a generation.
   for(const f of files)if(f.documentVersionId){const actor={...a,workspaceId:f.workspaceId};
    const session=await runtime.withTenant(actor,tx=>tx.query<{state:string;ready:number}>("SELECT s.state,(SELECT count(*)::int FROM course_note_sections n WHERE n.session_id=s.id AND n.note_id IS NOT NULL AND n.state='ready') AS ready FROM course_sessions s WHERE s.id=$1 AND s.workspace_id=$2",[f.documentVersionId,f.workspaceId]));
    if(session.rows.length){f.sessionId=f.documentVersionId;f.sessionState=session.rows[0].state;f.readySections=session.rows[0].ready;}
    else try{f.preparation=await prep.read(actor,f.documentVersionId);}catch(e){if(!(e instanceof Error)||e.message!=='learning_not_found')throw e;}
   }
   return files;
  },
  async retry(a:Actor,fileId:string){if(!id(fileId))throw Error('invalid_request');await runtime.withTenant(a,async tx=>{await requireSiteOrTaskConsent(tx,a.learnerId,undefined);const f=(await tx.query<{workspace_id:string;job_id:string}>('SELECT workspace_id,job_id FROM drive_import_files WHERE id=$1 AND learner_id=$2',[fileId,a.learnerId])).rows[0];if(!f)throw Error('not_found');await tx.query("UPDATE course_jobs SET state='queued',error=NULL,lease_token=NULL,lease_until=NULL,run_after=now() WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND state IN('failed','cancelled')",[f.job_id,f.workspace_id,a.learnerId]);});return {saved:true};},
 };
}
