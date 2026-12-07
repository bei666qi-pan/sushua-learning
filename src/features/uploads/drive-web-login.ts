import {createHash, randomUUID} from 'node:crypto';
import {driveJson, mergeDriveCookies} from './drive-adapter';
import {QUARK_USER_AGENT} from './quark-adapter';
import {checkedDriveResponse} from './chinese-drive-adapters';
import type {DriveOAuthToken} from './drive-oauth';

export type WebLoginProvider = 'baidu' | 'aliyun' | 'pan123';
export type WebLoginChallenge = {method: 'web'; token: string};
export type DriveLoginResult = {credential: string; accountId: string; label: string};
const identityHash = (id: string) => createHash('sha256').update(id).digest('hex');
const webHeaders = {'user-agent': QUARK_USER_AGENT};
function cookies(response: Response) {
  return response.headers.getSetCookie().map(value => value.split(';')[0]).filter(value => /^[\w-]+=[^\r\n;]*$/.test(value)).join('; ');
}
async function webRequest(fetcher: typeof fetch, url: string | URL, init: RequestInit = {}) {
  const response = await fetcher(url, {...init, headers: {...webHeaders, ...init.headers}, redirect: 'manual', signal: AbortSignal.timeout(20000)});
  const text = await response.text();
  if (text.length > 1500000 || response.status >= 400) throw Error('drive_login_unavailable');
  let value;
  try { value = JSON.parse(text.replace(/^\s*\(/, '').replace(/\)\s*;?\s*$/, '')); } catch { throw Error('drive_login_unavailable'); }
  return {value, cookie: cookies(response)};
}

export async function startDriveWebLogin(provider: WebLoginProvider, fetcher: typeof fetch = fetch) {
  if (provider === 'baidu') {
    const result = await webRequest(fetcher, 'https://passport.baidu.com/v2/api/getqrcode?lp=pc&tpl=netdisk');
    if (result.value.errno !== 0 || typeof result.value.sign !== 'string' || typeof result.value.imgurl !== 'string') throw Error('drive_login_unavailable');
    const url = new URL(result.value.imgurl.startsWith('http') ? result.value.imgurl : 'https://' + result.value.imgurl);
    if (url.protocol !== 'https:' || url.hostname !== 'passport.baidu.com') throw Error('drive_login_unavailable');
    const imageResponse = await fetcher(url, {headers: webHeaders, redirect: 'error', signal: AbortSignal.timeout(15000)});
    if (!imageResponse.ok || Number(imageResponse.headers.get('content-length') ?? 0) > 150000) throw Error('drive_login_unavailable');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    if (bytes.length > 150000 || !imageResponse.headers.get('content-type')?.startsWith('image/')) throw Error('drive_login_unavailable');
    return {url: 'https://pan.baidu.com/', image: 'data:image/png;base64,' + bytes.toString('base64'), challenge: {method: 'web', token: JSON.stringify({sign: result.value.sign, cookie: result.cookie})} satisfies WebLoginChallenge};
  }
  if (provider === 'aliyun') {
    const url = new URL('https://passport.aliyundrive.com/newlogin/qrcode/generate.do');
    url.search = new URLSearchParams({appName: 'aliyun_drive', fromSite: '52', _bx_v: '2.0.31'}).toString();
    const result = await webRequest(fetcher, url);
    const data = result.value.content?.data ?? result.value.data?.content?.data;
    if (typeof data?.codeContent !== 'string' || !data.ck || !data.t) throw Error('drive_login_unavailable');
    const loginUrl = new URL(data.codeContent);
    if (loginUrl.protocol !== 'https:' || !['aliyundrive.com', 'alipan.com'].some(host => loginUrl.hostname === host || loginUrl.hostname.endsWith('.' + host))) throw Error('drive_login_unavailable');
    return {url: loginUrl.href, challenge: {method: 'web', token: JSON.stringify({ck: data.ck, t: data.t})} satisfies WebLoginChallenge};
  }
  const loginuuid = randomUUID();
  const result = await driveJson(fetcher, 'https://login.123pan.com/api/user/qr-code/generate', {headers: {loginuuid, platform: 'web', 'app-version': '3'}});
  checkedDriveResponse(result);
  if (typeof result.data?.uniID !== 'string' || typeof result.data.url !== 'string') throw Error('drive_login_unavailable');
  const loginUrl = new URL(result.data.url);
  if (loginUrl.protocol !== 'https:' || !['login.123pan.com', 'yun.123pan.cn', 'yun.123pan.com', 'www.123pan.com', 'www.123pan.cn'].includes(loginUrl.hostname) || loginUrl.username || loginUrl.password || loginUrl.port) throw Error('drive_login_unavailable');
  for (const [key, value] of Object.entries({env: 'production', uniID: result.data.uniID, source: '123pan', type: 'login'})) loginUrl.searchParams.set(key, value);
  return {url: loginUrl.href, challenge: {method: 'web', token: JSON.stringify({uniID: result.data.uniID, loginuuid})} satisfies WebLoginChallenge};
}

export async function pollDriveWebLogin(provider: WebLoginProvider, challenge: WebLoginChallenge, fetcher: typeof fetch = fetch): Promise<DriveLoginResult | undefined> {
  const token = JSON.parse(challenge.token);
  if (provider === 'baidu') {
    const url = new URL('https://passport.baidu.com/channel/unicast');
    url.search = new URLSearchParams({channel_id: token.sign, callback: '', tpl: 'netdisk'}).toString();
    const result = await webRequest(fetcher, url, {headers: {cookie: token.cookie}});
    if (result.value.errno !== 0 || !result.value.channel_v) return;
    const confirmed = JSON.parse(result.value.channel_v);
    if (confirmed.status !== 0 || typeof confirmed.v !== 'string' || !confirmed.v) return;
    const exchange = new URL('https://passport.baidu.com/v3/login/main/qrbdusslogin');
    exchange.searchParams.set('bduss', confirmed.v);
    const response = await fetcher(exchange, {headers: {...webHeaders, cookie: token.cookie}, redirect: 'manual', signal: AbortSignal.timeout(20000)});
    const credential = mergeDriveCookies(token.cookie, cookies(response));
    await response.body?.cancel();
    if (!/(?:^|; )BDUSS=/.test(credential)) throw Error('drive_login_unavailable');
    const profile = await driveJson(fetcher, 'https://pan.baidu.com/api/gettemplatevariable?fields=%5B%22uk%22,%22username%22%5D&clienttype=0&web=1', {headers: {...webHeaders, cookie: credential}});
    const uk = profile.result?.uk;
    if (!uk) throw Error('drive_login_unavailable');
    return {credential, accountId: identityHash(String(uk)), label: String(profile.result.username ?? '百度网盘').slice(0, 80)};
  }
  if (provider === 'aliyun') {
    const body = new URLSearchParams({appName: 'aliyun_drive', fromSite: '52', ck: String(token.ck), t: String(token.t)});
    const result = await webRequest(fetcher, 'https://passport.aliyundrive.com/newlogin/qrcode/query.do', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: body.toString()});
    const data = result.value.content?.data ?? result.value.data?.content?.data;
    if (['EXPIRED', 'CANCELED'].includes(data?.qrCodeStatus)) throw Error('drive_qr_expired');
    if (data?.qrCodeStatus !== 'CONFIRMED') return;
    let login = data;
    if (typeof data.bizExt === 'string') login = JSON.parse(Buffer.from(data.bizExt, 'base64').toString());
    if (login.pds_login_result) login = typeof login.pds_login_result === 'string' ? JSON.parse(login.pds_login_result) : login.pds_login_result;
    if (typeof login.refreshToken !== 'string' && typeof login.refresh_token !== 'string') throw Error('drive_login_unavailable');
    const refreshed = await refreshAliyunCredential({accessToken: '', refreshToken: login.refreshToken ?? login.refresh_token, expiresAt: 0, accountId: '', label: ''}, fetcher);
    return {credential: JSON.stringify(refreshed), accountId: refreshed.accountId, label: refreshed.label};
  }
  const url = new URL('https://login.123pan.com/api/user/qr-code/result'); url.searchParams.set('uniID', token.uniID);
  const result = await driveJson(fetcher, url, {headers: {loginuuid: token.loginuuid, platform: 'web', 'app-version': '3'}});
  if ([2, 4].includes(result.data?.loginStatus)) throw Error('drive_qr_expired');
  if (result.code !== 200) { checkedDriveResponse(result); return; }
  if (typeof result.data?.token !== 'string') throw Error('drive_login_unavailable');
  const profile = await driveJson(fetcher, 'https://api.123pan.cn/b/api/user/info', {headers: {authorization: 'Bearer ' + result.data.token, platform: 'web', 'app-version': '3', loginuuid: token.loginuuid}});
  checkedDriveResponse(profile);
  if (!profile.data?.UID) throw Error('drive_login_unavailable');
  const accountId = identityHash(String(profile.data.UID)), label = String(profile.data.Nickname ?? '123 云盘').slice(0, 80);
  const credential = JSON.stringify({accessToken: result.data.token, expiresAt: Date.now() + 24 * 60 * 60 * 1000, accountId, label, deviceId: token.loginuuid} satisfies DriveOAuthToken);
  return {credential, accountId, label};
}

export async function refreshAliyunCredential(token: DriveOAuthToken, fetcher: typeof fetch = fetch): Promise<DriveOAuthToken> {
  if (token.expiresAt > Date.now() + 60000) return token;
  const result = await driveJson(fetcher, 'https://auth.alipan.com/v2/account/token', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({grant_type: 'refresh_token', refresh_token: token.refreshToken})});
  if (typeof result.access_token !== 'string' || !result.user_id) throw Error('drive_login_expired');
  const accountId = identityHash(String(result.user_id));
  if (token.accountId && token.accountId !== accountId) throw Error('drive_account_changed');
  return {accessToken: result.access_token, refreshToken: result.refresh_token ?? token.refreshToken, expiresAt: Date.now() + Math.max(60, Number(result.expires_in) || 3600) * 1000, accountId, label: String(result.nick_name ?? token.label ?? '阿里云盘').slice(0, 80)};
}
