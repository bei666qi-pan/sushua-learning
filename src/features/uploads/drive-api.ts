import QRCode from 'qrcode';
import {randomBytes} from 'node:crypto';
import {getCurrentIdentityServer} from '../auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {readCourseBody} from '../courses/request-body';
import {createDriveStore} from './drive-store';
import {driveMessages} from './drive-contract';
import {getStorageServer} from '../storage/server';
import {isDriveProvider, parseDriveShare, type DriveProvider} from './cloud-drive-link';
import {driveImportConfigured, driveImportEnabled, driveLoginMethod} from './drive-config';
import {createShareAdapter} from './drive-adapters';
import {getUiText} from '@/i18n/server';
import {getLocale} from 'next-intl/server';
import {brandName} from '@/i18n/brand';
import {iosDriveAuthorizationEnabled} from '@/features/auth/qq-apple-association';

export const quarkImportEnabled = () => driveImportEnabled('quark');

async function oauthPage(success: boolean) {
  const nonce = randomBytes(16).toString('base64');
  const [text, locale] = await Promise.all([getUiText(), getLocale()]);
  const script = success ? 'window.close();' : '';
  return new Response('<!doctype html><html lang="' + locale + '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + brandName(locale) + '</title><body><p>' + text(success ? '已连接，可以返回导入。' : '连接未完成，请返回导入页重试。') + '</p><a href="/upload">' + text('返回导入') + '</a><script nonce="' + nonce + '">' + script + '</script></body></html>', {headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff'}});
}

export async function driveRoute(request: Request, resource: string) {
  let guestCookie: string | undefined;
  const reply = (data: unknown, status = 200) => Response.json(data, {status, headers: {'cache-control': 'private, no-store', ...(guestCookie ? {'set-cookie': guestCookie} : {})}});
  try {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.headers.get('origin') !== new URL(process.env.APP_URL ?? request.url).origin) return reply({error: {code: 'forbidden', message: '请从速刷页面操作。'}}, 403);
    const identity = await getCurrentIdentityServer().resolve(request);
    if (identity.kind === 'guest') guestCookie = identity.setCookie;
    const store = createDriveStore(getPostgresServerRuntime());
    if (resource === 'oauth-callback' && request.method === 'GET') {
      if (url.searchParams.has('error')) return oauthPage(false);
      const state = url.searchParams.get('state') ?? '', code = url.searchParams.get('code') ?? '';
      const provider = await store.providerFor(identity, 'login', state.split('.')[0]);
      if (!driveImportEnabled(provider) || !driveImportConfigured(provider)) throw Error('drive_disabled');
      await store.completeOAuth(identity, state, code);
      return oauthPage(true);
    }
    const requestedProvider = url.searchParams.get('provider') ?? 'quark';
    if (!isDriveProvider(requestedProvider)) throw Error('invalid_request');
    if (resource === 'status' && request.method === 'GET') {
      const enabled = driveImportEnabled(requestedProvider) && driveImportConfigured(requestedProvider);
      return reply({data: {enabled, provider: requestedProvider, learnerId: identity.learnerId, loginMethod: driveLoginMethod(requestedProvider), nativeOAuthEnabled: iosDriveAuthorizationEnabled(process.env), requiresConnection: createShareAdapter(requestedProvider).requiresConnection, ...(enabled ? await store.status(identity, requestedProvider) : {connected: false})}});
    }
    if ((request.headers.get('x-expected-learner-id') ?? (resource === 'original' ? url.searchParams.get('learner') : null)) !== identity.learnerId) throw Error('learner_changed');
    if (resource === 'original' && request.method === 'GET') {
      const fileId = url.searchParams.get('id');
      if (!fileId || !/^[0-9a-f-]{36}$/.test(fileId)) throw Error('invalid_request');
      const row = await getPostgresServerRuntime().withTenant(identity, async tx => (await tx.query<{object_key: string}>("SELECT a.object_key FROM drive_import_files f JOIN source_assets a ON a.document_version_id=f.document_version_id AND a.kind='original' AND a.upload_state='uploaded' AND a.scan_status='clean' JOIN document_versions v ON v.id=a.document_version_id JOIN documents d ON d.id=v.document_id JOIN workspaces w ON w.id=f.workspace_id WHERE f.id=$1 AND f.learner_id=$2 AND w.created_by_learner_id=$2 AND w.deleted_at IS NULL AND d.deleted_at IS NULL", [fileId, identity.learnerId])).rows[0]);
      if (!row) throw Error('not_found');
      return new Response(null, {status: 302, headers: {location: await getStorageServer().createReadUrl({key: row.object_key}, 120), 'cache-control': 'private, no-store', ...(guestCookie ? {'set-cookie': guestCookie} : {})}});
    }
    if (resource === 'imports' && request.method === 'GET') return reply({data: url.searchParams.has('request') ? await store.receipt(identity, url.searchParams.get('request')!, requestedProvider) : await store.list(identity, url.searchParams.get('workspace') ?? undefined)});
    if (request.method !== 'POST') return reply({error: {code: 'not_found', message: '未找到此入口。'}}, 404);
    const body = JSON.parse((await readCourseBody(request, 100000)).toString() || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('invalid_request');
    let provider: DriveProvider = requestedProvider;
    if (body.provider !== undefined) {
      if (!isDriveProvider(body.provider)) throw Error('invalid_request');
      provider = body.provider;
    }
    if (resource === 'browse') {
      if (body.snapshotId) provider = await store.providerFor(identity, 'snapshot', body.snapshotId);
      else {
        const share = parseDriveShare(body.url);
        if (!share) throw Error('invalid_drive_share');
        provider = share.provider;
      }
    } else if (resource === 'imports') provider = await store.providerFor(identity, 'snapshot', body.snapshotId);
    else if (resource === 'retry') provider = await store.providerFor(identity, 'file', body.id);
    else if (resource === 'login-status' || resource === 'login-complete' || resource === 'oauth-complete') provider = await store.providerFor(identity, 'login', body.id);
    if (url.searchParams.has('provider') && provider !== requestedProvider) throw Error('invalid_request');
    if (!driveImportEnabled(provider)) throw Error('drive_disabled');
    if (!driveImportConfigured(provider)) throw Error('drive_not_configured');
    let data: unknown;
    if (resource === 'login') {
      const challenge = await store.startLogin(identity, provider);
      data = {...challenge, image: 'image' in challenge && challenge.image ? challenge.image : challenge.mode === 'qr' ? await QRCode.toDataURL(challenge.url, {width: 232, margin: 2, errorCorrectionLevel: 'M'}) : undefined};
    } else if (resource === 'login-mobile' && provider === 'quark') data = await store.startMobileLogin(identity);
    else if (resource === 'login-complete' && provider === 'quark') data = await store.completeMobileLogin(identity, body.id, body.ticket);
    else if (resource === 'oauth-complete') {
      if (typeof body.state !== 'string' || body.state.split('.')[0] !== body.id || typeof body.code !== 'string') throw Error('invalid_request');
      await store.completeOAuth(identity, body.state, body.code);
      data = {connected: true};
    }
    else if (resource === 'login-status') data = await store.pollLogin(identity, body.id, provider);
    else if (resource === 'disconnect') data = await store.disconnect(identity, provider);
    else if (resource === 'browse') data = await store.browse(identity, body);
    else if (resource === 'imports') data = await store.submit(identity, body, request.headers.get('idempotency-key') ?? '');
    else if (resource === 'retry') data = await store.retry(identity, body.id);
    else throw Error('not_found');
    return reply({data});
  } catch (error) {
    if (resource === 'oauth-callback' && process.env.APP_URL) return oauthPage(false);
    const code = error instanceof SyntaxError ? 'invalid_request' : error instanceof Error && driveMessages[error.message] ? error.message : 'drive_unavailable';
    return reply({error: {code, message: driveMessages[code]}}, code === 'login_required' || code === 'drive_login_expired' ? 401 : code === 'idempotency_conflict' ? 409 : code === 'not_found' || code === 'drive_disabled' ? 404 : code === 'drive_rate_limited' ? 429 : code.startsWith('invalid_') || code === 'drive_code_required' || code === 'drive_code_invalid' ? 400 : 503);
  }
}
