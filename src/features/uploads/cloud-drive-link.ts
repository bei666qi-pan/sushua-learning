export const DRIVE_PROVIDERS = ['baidu', 'quark', 'aliyun', 'pan123', 'google', 'onedrive', 'dropbox'] as const;
export type DriveProvider = typeof DRIVE_PROVIDERS[number];
export type DriveShare = {platform: 'drive'; provider: DriveProvider; shareId: string; url: string; code?: string};
export const DRIVE_NAMES: Record<DriveProvider, string> = {
  baidu: '百度网盘', quark: '夸克网盘', aliyun: '阿里云盘', pan123: '123 云盘',
  google: 'Google Drive', onedrive: 'OneDrive', dropbox: 'Dropbox',
};

export function isDriveProvider(value: unknown): value is DriveProvider {
  return typeof value === 'string' && DRIVE_PROVIDERS.includes(value as DriveProvider);
}

function providerForHost(host: string): DriveProvider | undefined {
  if (['pan.baidu.com', 'yun.baidu.com'].includes(host)) return 'baidu';
  if (host === 'pan.quark.cn') return 'quark';
  if (['alipan.com', 'www.alipan.com', 'aliyundrive.com', 'www.aliyundrive.com'].includes(host)) return 'aliyun';
  if (/^(?:(?:www|yun)\.)?(?:123pan\.(?:com|cn)|123865\.com|123684\.com|123912\.com)$/.test(host) || /^\d+\.(?:mshare|share)\.123pan\.cn$/.test(host)) return 'pan123';
  if (['drive.google.com', 'docs.google.com'].includes(host)) return 'google';
  if (['1drv.ms', 'onedrive.live.com'].includes(host) || /^[a-z0-9-]+\.sharepoint\.com$/.test(host)) return 'onedrive';
  if (['dropbox.com', 'www.dropbox.com'].includes(host)) return 'dropbox';
}

export function driveCodeValid(provider: DriveProvider, code: string) {
  return ['baidu', 'quark', 'aliyun', 'pan123'].includes(provider)
    ? /^[a-zA-Z0-9]{4}$/.test(code)
    : code.length > 0 && code.length <= 128 && !/[\u0000-\u001f\u007f]/.test(code);
}

/** Identification stays local. Preserve access keys while removing tracking parameters. */
export function parseDriveShare(value: unknown): DriveShare | undefined {
  if (typeof value !== 'string' || value.length > 8000) return;
  const matches = value.match(/https?:\/\/[^\s<>"，。；！）】]+/g) ?? [];
  const links = matches.flatMap(raw => {
    try { return [new URL(raw.replace(/[),.;!]+$/g, ''))]; } catch { return []; }
  });
  const url = links.find(link => providerForHost(link.hostname.replace(/\.$/, '')));
  if (!url) return;
  if (matches.length !== 1 || url.protocol !== 'https:' || url.username || url.password || url.port) throw Error('invalid_drive_share');
  const provider = providerForHost(url.hostname.replace(/\.$/, ''))!;
  let shareId: string | undefined;
  let canonical: URL;
  const parameters: string[] = [];
  switch (provider) {
    case 'baidu': {
      shareId = url.pathname.match(/^\/s\/(1[\w-]+)\/?$/)?.[1];
      const surl = url.pathname === '/share/init' ? url.searchParams.get('surl') : null;
      if (!shareId && surl && /^[\w-]+$/.test(surl)) shareId = '1' + surl;
      canonical = new URL(`https://pan.baidu.com/s/${shareId}`);
      break;
    }
    case 'quark':
      shareId = url.pathname.match(/^\/s\/([a-zA-Z0-9]+)\/?$/)?.[1];
      canonical = new URL(`https://pan.quark.cn/s/${shareId}`);
      break;
    case 'aliyun':
      shareId = url.pathname.match(/^\/s\/([a-zA-Z0-9_-]+)(?:\/folder\/[\w-]+)?\/?$/)?.[1];
      canonical = new URL(`https://www.alipan.com/s/${shareId}`);
      break;
    case 'pan123':
      shareId = url.pathname.match(/^\/(?:s|123pan)\/([a-zA-Z0-9_-]+)(?:\.html)?\/?$/)?.[1];
      canonical = new URL(`https://www.123pan.com/s/${shareId}`);
      break;
    case 'google':
      shareId = url.pathname.match(/^\/(?:file|document|spreadsheets|presentation)\/d\/([\w-]+)(?:\/|$)/)?.[1]
        ?? url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)(?:\/view)?\/?$/)?.[1]
        ?? (['/open', '/uc'].includes(url.pathname) ? url.searchParams.get('id') ?? undefined : undefined);
      if (shareId && !/^[\w-]+$/.test(shareId)) throw Error('invalid_drive_share');
      canonical = new URL(url.origin + url.pathname);
      if (['/open', '/uc'].includes(url.pathname)) canonical.searchParams.set('id', shareId ?? '');
      parameters.push('resourcekey');
      break;
    case 'onedrive':
      if (url.hostname === '1drv.ms' && url.pathname !== '/' || url.hostname.endsWith('.sharepoint.com') && /^\/:[a-z]:\//.test(url.pathname)) shareId = url.pathname.slice(1);
      if (url.hostname === 'onedrive.live.com') shareId = url.searchParams.get('resid') ?? url.searchParams.get('id') ?? undefined;
      canonical = new URL(url.origin + url.pathname);
      parameters.push('resid', 'id', 'authkey', 'cid', 'e', 'd', 'csf', 'web');
      break;
    case 'dropbox':
      shareId = url.pathname.match(/^\/(?:s|sh)\/([\w-]+)(?:\/|$)/)?.[1]
        ?? url.pathname.match(/^\/scl\/(?:fi|fo)\/([\w.-]+)(?:\/|$)/)?.[1];
      canonical = new URL('https://www.dropbox.com' + url.pathname);
      parameters.push('rlkey');
      break;
  }
  if (!shareId || shareId.length > 2048) throw Error('invalid_drive_share');
  for (const key of parameters) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1 || values.some(v => v.length > 2048 || /[\u0000-\u001f]/.test(v))) throw Error('invalid_drive_share');
    if (values[0]) canonical.searchParams.set(key, values[0]);
  }
  const codes = [
    ...url.searchParams.getAll('pwd'), ...url.searchParams.getAll('passcode'),
    ...[...value.matchAll(/(?:提取码|提取碼|访问码|訪問碼|密码|密碼|password|passcode)\s*[:：]\s*([^\s，。；！）（【】,;()]+)/gi)].map(match => match[1]),
  ];
  if (codes.some(code => !driveCodeValid(provider, code)) || new Set(codes).size > 1) throw Error('invalid_drive_share');
  return {platform: 'drive', provider, shareId, url: canonical.href, ...(codes[0] ? {code: codes[0]} : {})};
}

export function driveShareHref(share: DriveShare) {
  const url = new URL(share.url);
  if (share.code) url.searchParams.set('pwd', share.code);
  return url.href;
}
