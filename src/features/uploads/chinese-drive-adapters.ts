import {crc32} from 'node:zlib';
import {randomInt} from 'node:crypto';
import {driveJson, mergeDriveCookies, shareEntry, type ShareAdapter} from './drive-adapter';
import {QUARK_USER_AGENT} from './quark-adapter';

// Ordinary web share protocols. Driver boundaries follow OpenList, independent of upload/AI work.
export function checkedDriveResponse(value: Record<string, unknown>) {
  const code = value.code ?? value.errno ?? 0;
  if (code === 0 || code === '0') return value;
  const message = String(value.message ?? value.errmsg ?? value.msg ?? code);
  if (/password|passcode|SharePwd|提取|密码|密碼/i.test(message) || [-9, -12].includes(Number(code))) throw Error('drive_code_invalid');
  if (/login|token.*(?:invalid|expired)|登录/i.test(message) || [-6, 401, 40101].includes(Number(code))) throw Error('drive_login_expired');
  if (/expired|cancel|not.?found|失效|不存在|取消/i.test(message) || [-7, -8].includes(Number(code))) throw Error('drive_share_expired');
  if (/capacity|space|空间|容量/i.test(message)) throw Error('drive_capacity_exceeded');
  if (/rate|frequen|频繁/i.test(message) || Number(code) === 429) throw Error('drive_rate_limited');
  if (/会员|流量|traffic|limit|forbidden|restricted|risk|验证码|验证/i.test(message)) throw Error('drive_restricted');
  throw Error('drive_unavailable');
}

export function createAliyunDriveAdapter(fetcher: typeof fetch = fetch): ShareAdapter {
  async function request(path: string, body: unknown, token = '', credential = '') {
    const access = credential ? JSON.parse(credential).accessToken : undefined;
    const result = await driveJson(fetcher, 'https://api.alipan.com' + path, {method: 'POST', headers: {
      'content-type': 'application/json', referer: 'https://www.alipan.com/',
      ...(token ? {'x-share-token': token} : {}), ...(access ? {authorization: 'Bearer ' + access} : {}),
    }, body: JSON.stringify(body)});
    if (result.code) checkedDriveResponse(result);
    return result;
  }
  return {
    provider: 'aliyun', requiresConnection: true,
    async shareToken(share) {
      const result = await request('/v2/share_link/get_share_token', {share_id: share.shareId, share_pwd: share.code ?? ''});
      if (typeof result.share_token !== 'string') throw Error('drive_share_expired');
      return result.share_token;
    },
    async directory(share, token, _credential, parentId, _page, cursor) {
      const result = await request('/adrive/v3/file/list', {share_id: share.shareId, parent_file_id: parentId === '0' ? 'root' : parentId, limit: 100, marker: cursor ?? '', order_by: 'name', order_direction: 'ASC'}, token);
      if (!Array.isArray(result.items) || result.items.length > 100) throw Error('drive_unavailable');
      return {title: '阿里云盘分享', isOwner: false, hasMore: !!result.next_marker, nextCursor: result.next_marker,
        entries: result.items.map((file: Record<string, unknown>) => shareEntry({id: String(file.file_id ?? ''), parentId, name: String(file.name ?? ''), size: Number(file.size ?? 0), folder: file.type === 'folder', token: String(file.drive_id ?? ''), revision: String(file.content_hash ?? file.updated_at ?? '')})),
      };
    },
    async download(share, token, credential, entry) {
      if (!credential) throw Error('drive_login_expired');
      const result = await request('/v2/file/get_share_link_download_url', {share_id: share.shareId, file_id: entry.id, drive_id: entry.token, expire_sec: 600}, token, credential);
      if (typeof result.download_url !== 'string') throw Error('drive_restricted');
      return {url: result.download_url, headers: {referer: 'https://www.alipan.com/'}};
    },
  };
}

/** The current website signs its own public share requests using CRC32 and CST time. */
export function signedPan123Url(path: string, params: Record<string, string> = {}, now = new Date()) {
  const url = new URL('https://yun.123pan.com' + path);
  const alphabet = 'adefghlmyijnopkqrstubcvwsz';
  const stamp = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(now).replace(/\D/g, '');
  const timeSign = String(crc32(new TextEncoder().encode([...stamp].map(n => alphabet[Number(n)]).join(''))) >>> 0);
  const seconds = String(Math.floor(now.getTime() / 1000)), nonce = String(randomInt(10000001));
  const signature = String(crc32(new TextEncoder().encode([seconds, nonce, path, 'web', '3', timeSign].join('|'))) >>> 0);
  url.search = new URLSearchParams({...params, [timeSign]: `${seconds}-${nonce}-${signature}`}).toString();
  return url;
}
export function createPan123Adapter(fetcher: typeof fetch = fetch): ShareAdapter {
  async function request(path: string, params: Record<string, string>, credential: string, body?: unknown) {
    const access = credential ? JSON.parse(credential).accessToken : undefined;
    const result = await driveJson(fetcher, signedPan123Url(path, params), {method: body === undefined ? 'GET' : 'POST', headers: {
      'content-type': 'application/json', 'user-agent': QUARK_USER_AGENT, origin: 'https://yun.123pan.com', referer: 'https://yun.123pan.com/', platform: 'web', 'app-version': '3', ...(access ? {authorization: 'Bearer ' + access, loginuuid: JSON.parse(credential).deviceId ?? ''} : {}),
    }, body: body === undefined ? undefined : JSON.stringify(body)});
    checkedDriveResponse(result);
    return result.data;
  }
  return {
    provider: 'pan123', requiresConnection: true,
    async shareToken() { return ''; },
    async directory(share, _token, credential, parentId, page) {
      const result = await request('/b/api/share/get', {shareKey: share.shareId, SharePwd: share.code ?? '', parentFileId: parentId, Page: String(page), limit: '100', next: '0', orderBy: 'file_id', orderDirection: 'desc'}, credential);
      if (!Array.isArray(result?.InfoList) || result.InfoList.length > 100) throw Error('drive_unavailable');
      return {title: String(result.ShareName ?? '123 云盘分享'), hasMore: String(result.Next) !== '-1' && result.InfoList.length === 100, isOwner: false,
        entries: result.InfoList.map((file: Record<string, unknown>) => shareEntry({id: String(file.FileId ?? ''), parentId, name: String(file.FileName ?? ''), size: Number(file.Size ?? 0), folder: Number(file.Type) === 1, revision: String(file.Etag ?? ''), token: JSON.stringify({etag: file.Etag, s3keyFlag: file.S3KeyFlag})})),
      };
    },
    async download(share, _token, credential, entry) {
      if (!credential) throw Error('drive_login_expired');
      const metadata = JSON.parse(entry.token ?? '{}');
      const result = await request('/b/api/share/download/info', {}, credential, {shareKey: share.shareId, SharePwd: share.code ?? '', fileId: Number(entry.id), size: entry.size, ...metadata});
      if (typeof result?.DownloadURL !== 'string') throw Error('drive_restricted');
      const url = new URL(result.DownloadURL);
      const encoded = url.searchParams.get('params');
      return {url: encoded ? Buffer.from(encoded, 'base64').toString() : url.href, headers: {referer: 'https://yun.123pan.com/'}, resolveJsonRedirect: true};
    },
  };
}

type BaiduShareToken = {shareId: string; uk: string; sign?: string; timestamp?: string; cookie: string; sekey: string};
export function createBaiduDriveAdapter(fetcher: typeof fetch = fetch): ShareAdapter {
  async function request(path: string, params: Record<string, string>, cookie: string, body?: URLSearchParams) {
    const url = new URL('https://pan.baidu.com' + path);
    url.search = new URLSearchParams({clienttype: '0', web: '1', ...params}).toString();
    let receivedCookie = '';
    const value = await driveJson(async (input, init) => {
      const response = await fetcher(input, init);
      receivedCookie = response.headers.getSetCookie().map(value => value.split(';')[0]).filter(value => /^(?:BAIDUID|BAIDUID_BFESS|BDCLND|PANPSC)=/.test(value)).join('; ');
      return response;
    }, url, {method: body ? 'POST' : 'GET', headers: {cookie, referer: 'https://pan.baidu.com/', 'user-agent': QUARK_USER_AGENT, ...(body ? {'content-type': 'application/x-www-form-urlencoded'} : {})}, body: body?.toString()});
    checkedDriveResponse(value);
    return {value, cookie: receivedCookie};
  }
  return {
    provider: 'baidu', requiresConnection: true,
    async shareToken(share, credential) {
      let shareCookie = '', sekey = '';
      if (share.code) {
        const initial = await fetcher('https://pan.baidu.com/share/init?surl=' + encodeURIComponent(share.shareId.slice(1)), {headers: {cookie: credential, 'user-agent': QUARK_USER_AGENT}, redirect: 'manual', signal: AbortSignal.timeout(20000)});
        shareCookie = initial.headers.getSetCookie().map(value => value.split(';')[0]).filter(value => /^(?:BAIDUID|BAIDUID_BFESS|BDCLND)=/.test(value)).join('; ');
        await initial.body?.cancel();
        const verified = await request('/share/verify', {surl: share.shareId.slice(1)}, mergeDriveCookies(credential, shareCookie), new URLSearchParams({pwd: share.code, vcode: '', vcode_str: ''}));
        if (typeof verified.value.randsk !== 'string') throw Error('drive_code_invalid');
        try { sekey = decodeURIComponent(verified.value.randsk); } catch { throw Error('drive_unavailable'); }
        shareCookie = mergeDriveCookies(shareCookie, 'BDCLND=' + encodeURIComponent(sekey), verified.cookie);
      }
      const shareUrl = new URL(share.url);
      shareUrl.searchParams.delete('pwd');
      const response = await fetcher(shareUrl, {headers: {cookie: mergeDriveCookies(credential, shareCookie), referer: 'https://pan.baidu.com/share/init?surl=' + encodeURIComponent(share.shareId.slice(1)), 'user-agent': QUARK_USER_AGENT}, redirect: 'manual', signal: AbortSignal.timeout(20000)});
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = new URL(response.headers.get('location') ?? '/', shareUrl);
        await response.body?.cancel();
        if (location.origin === 'https://pan.baidu.com' && location.pathname === '/share/init') throw Error(share.code ? 'drive_code_invalid' : 'drive_code_required');
        throw Error('drive_access_denied');
      }
      const html = await response.text();
      if (!response.ok || html.length > 2500000) throw Error('drive_unavailable');
      const field = (names: string) => {
        for (const name of names.split('|')) {
          const found = html.match(new RegExp('["\\\']' + name + '["\\\']\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|\\d+)'))?.[1];
          if (found) {
            try { return String(JSON.parse(found)); } catch { /* Try the next known web field. */ }
          }
        }
      };
      const shareId = field('shareid|share_id|SHARE_ID'), uk = field('share_uk|SHARE_UK|uk');
      if (!shareId || !uk) throw Error(/提取码|请输入密码/.test(html) ? 'drive_code_required' : /分享已取消|分享的文件已经被取消|分享链接已失效|来晚了/.test(html) ? 'drive_share_expired' : 'drive_access_denied');
      return JSON.stringify({shareId, uk, sign: field('sign|SIGN'), timestamp: field('timestamp|TIMESTAMP'), cookie: shareCookie, sekey} satisfies BaiduShareToken);
    },
    async directory(_share, token, credential, parentId, page) {
      const info = JSON.parse(token) as BaiduShareToken;
      const {value: result} = await request('/share/list', {uk: info.uk, shareid: info.shareId, root: parentId === '0' ? '1' : '0', ...(parentId === '0' ? {} : {dir: parentId}), page: String(page), num: '100', order: 'name', desc: '0'}, mergeDriveCookies(credential, info.cookie));
      if (!Array.isArray(result.list) || result.list.length > 100) throw Error('drive_unavailable');
      return {title: '百度网盘分享', hasMore: result.list.length === 100, isOwner: false, entries: result.list.map((file: Record<string, unknown>) => shareEntry({id: Number(file.isdir) === 1 ? String(file.path) : String(file.fs_id), parentId, name: String(file.server_filename ?? ''), size: Number(file.size ?? 0), folder: Number(file.isdir) === 1, revision: String(file.md5 ?? file.server_mtime ?? '')}))};
    },
    async download(_share, token, credential, entry) {
      if (!credential) throw Error('drive_login_expired');
      const info = JSON.parse(token) as BaiduShareToken;
      if (!info.sign || !info.timestamp) {
        const {value} = await request('/share/tplconfig', {shareid: info.shareId, uk: info.uk, fields: 'sign,timestamp', app_id: '250528', channel: 'chunlei'}, mergeDriveCookies(credential, info.cookie));
        info.sign = value.data?.sign;
        info.timestamp = value.data?.timestamp == null ? undefined : String(value.data.timestamp);
      }
      if (!info.sign || !info.timestamp) throw Error('drive_restricted');
      const {value: result} = await request('/api/sharedownload', {sign: info.sign, timestamp: info.timestamp}, mergeDriveCookies(credential, info.cookie), new URLSearchParams({encrypt: '0', extra: JSON.stringify({sekey: info.sekey}), fid_list: JSON.stringify([Number(entry.id)]), primaryid: info.shareId, uk: info.uk, product: 'share', type: 'nolimit'}));
      const file = result.list?.find((value: {fs_id: number}) => String(value.fs_id) === entry.id);
      if (typeof file?.dlink !== 'string') throw Error('drive_restricted');
      return {url: file.dlink, headers: {cookie: credential, referer: 'https://pan.baidu.com/'}, credentialHosts: ['baidu.com', 'baidupcs.com']};
    },
  };
}
