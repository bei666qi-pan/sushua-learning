import {createHash, randomBytes} from 'node:crypto';
import type {DriveProvider} from './cloud-drive-link';
import {driveJson} from './drive-adapter';

export type OAuthProvider = 'google' | 'onedrive' | 'dropbox';
export type DriveOAuthToken = {accessToken: string; refreshToken?: string; expiresAt: number; accountId: string; label: string; deviceId?: string};
export type OAuthChallenge = {method: 'oauth'; state: string; verifier: string; redirectUri: string};
const endpoints = {
  google: {authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/drive.readonly', prefix: 'GOOGLE_DRIVE'},
  onedrive: {authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', scope: 'offline_access Files.ReadWrite', prefix: 'ONEDRIVE'},
  dropbox: {authorize: 'https://www.dropbox.com/oauth2/authorize', token: 'https://api.dropboxapi.com/oauth2/token', scope: 'account_info.read files.metadata.read files.content.read sharing.read', prefix: 'DROPBOX'},
} as const;

export function isOAuthProvider(provider: DriveProvider): provider is OAuthProvider {
  return provider === 'google' || provider === 'onedrive' || provider === 'dropbox';
}
function configuration(provider: OAuthProvider) {
  const definition = endpoints[provider];
  return {...definition, clientId: process.env[definition.prefix + '_CLIENT_ID'], clientSecret: process.env[definition.prefix + '_CLIENT_SECRET']};
}
export function driveOAuthConfigured(provider: OAuthProvider) {
  const config = configuration(provider);
  return !!(config.clientId && config.clientSecret && process.env.APP_URL);
}
export function startDriveOAuth(provider: OAuthProvider, loginId: string) {
  const config = configuration(provider);
  if (!driveOAuthConfigured(provider)) throw Error('drive_not_configured');
  const verifier = randomBytes(32).toString('base64url');
  const state = loginId + '.' + randomBytes(32).toString('base64url');
  const redirectUri = new URL('/api/v1/drive/oauth-callback', process.env.APP_URL).href;
  const url = new URL(config.authorize);
  url.search = new URLSearchParams({
    client_id: config.clientId!, response_type: 'code', redirect_uri: redirectUri, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', scope: config.scope,
    ...(provider === 'google' ? {access_type: 'offline', prompt: 'consent'} : {}),
    ...(provider === 'dropbox' ? {token_access_type: 'offline'} : {}),
  }).toString();
  return {url: url.href, challenge: {method: 'oauth', state, verifier, redirectUri} satisfies OAuthChallenge};
}
export function readDriveOAuthToken(credential: string): DriveOAuthToken {
  try {
    const token = JSON.parse(credential) as DriveOAuthToken;
    if (typeof token.accessToken === 'string' && token.accessToken.length > 0 && typeof token.accountId === 'string') return token;
  } catch { /* An expired or old credential must reconnect through its provider. */ }
  throw Error('drive_login_expired');
}
async function tokenRequest(provider: OAuthProvider, values: Record<string, string>, fetcher: typeof fetch) {
  const config = configuration(provider);
  if (!driveOAuthConfigured(provider)) throw Error('drive_not_configured');
  const result = await driveJson(fetcher, config.token, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({...values, client_id: config.clientId!, client_secret: config.clientSecret!}).toString()});
  if (typeof result.access_token !== 'string' || result.access_token.length > 16000) throw Error('drive_login_expired');
  return result;
}
export async function completeDriveOAuth(provider: OAuthProvider, challenge: OAuthChallenge, code: string, fetcher: typeof fetch = fetch): Promise<DriveOAuthToken> {
  const result = await tokenRequest(provider, {grant_type: 'authorization_code', code, code_verifier: challenge.verifier, redirect_uri: challenge.redirectUri}, fetcher);
  const headers = {authorization: 'Bearer ' + result.access_token};
  let accountId: string, label: string;
  if (provider === 'google') {
    const profile = await driveJson(fetcher, 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,displayName)', {headers});
    accountId = profile.user?.permissionId;
    label = profile.user?.displayName;
  } else if (provider === 'onedrive') {
    const drive = await driveJson(fetcher, 'https://graph.microsoft.com/v1.0/me/drive?$select=id,owner', {headers});
    accountId = drive.id;
    label = drive.owner?.user?.displayName;
  } else {
    const profile = await driveJson(fetcher, 'https://api.dropboxapi.com/2/users/get_current_account', {method: 'POST', headers});
    accountId = profile.account_id;
    label = profile.name?.display_name;
  }
  if (typeof accountId !== 'string' || !accountId) throw Error('drive_login_expired');
  return {accessToken: result.access_token, refreshToken: typeof result.refresh_token === 'string' ? result.refresh_token : undefined, expiresAt: Date.now() + Math.max(60, Number(result.expires_in) || 3600) * 1000, accountId: createHash('sha256').update(accountId).digest('hex'), label: typeof label === 'string' ? label.slice(0, 80) : provider};
}
export async function refreshDriveOAuth(provider: OAuthProvider, token: DriveOAuthToken, fetcher: typeof fetch = fetch): Promise<DriveOAuthToken> {
  if (token.expiresAt > Date.now() + 60000) return token;
  if (!token.refreshToken) throw Error('drive_login_expired');
  const result = await tokenRequest(provider, {grant_type: 'refresh_token', refresh_token: token.refreshToken}, fetcher);
  return {...token, accessToken: result.access_token, refreshToken: result.refresh_token ?? token.refreshToken, expiresAt: Date.now() + Math.max(60, Number(result.expires_in) || 3600) * 1000};
}
