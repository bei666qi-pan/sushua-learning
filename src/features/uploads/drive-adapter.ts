import type {DriveProvider, DriveShare} from './cloud-drive-link';
import {studyFileLimit, validateStudyFile} from './file-policy';
import type {DriveEntry} from './quark-adapter';

export type ShareEntry = DriveEntry & {revision?: string; exportMime?: string; unknownSize?: boolean};
export type ShareDirectory = {title: string; entries: ShareEntry[]; hasMore: boolean; isOwner: boolean; nextCursor?: string};
export type DriveDownload = {
  url: string;
  headers?: Record<string, string>;
  credentialHosts?: string[];
  method?: 'GET' | 'POST';
  body?: string;
  resolveJsonRedirect?: boolean;
  googleFileId?: string;
};
export type DriveTransferCheckpoint = {folderId?: string; transferStarted?: boolean; transferId?: string; savedId?: string};
export type DriveTransferContext = {taskId: string; checkpoint: DriveTransferCheckpoint; isOwner: boolean; signal: AbortSignal; live: () => Promise<void>; save: () => Promise<void>};
export type ShareAdapter = {
  provider: DriveProvider;
  requiresConnection: boolean;
  shareToken(share: DriveShare, credential: string): Promise<string>;
  directory(share: DriveShare, token: string, credential: string, parentId: string, page: number, cursor?: string, parent?: ShareEntry): Promise<ShareDirectory>;
  download(share: DriveShare, token: string, credential: string, entry: ShareEntry, context?: DriveTransferContext): Promise<DriveDownload>;
};

export function shareEntry(value: Omit<ShareEntry, 'mime' | 'unavailable'> & {mime?: string; unavailable?: string}): ShareEntry {
  if (!value.id || value.id.length > 2048 || !value.name || value.name.length > 255 || /[\\/\u0000-\u001f]/.test(value.name)) throw Error('drive_unavailable');
  if (value.folder || value.unavailable) return value;
  try {
    const mime = validateStudyFile({name: value.name, size: value.exportMime || value.unknownSize ? 1 : value.size, type: ''});
    return {...value, mime};
  } catch (error) {
    return {...value, unavailable: error instanceof Error ? error.message : '不支持此文件'};
  }
}

export function shareDownloadLimit(entry: ShareEntry) {
  if (entry.exportMime) return Math.min(studyFileLimit(entry.exportMime), 10 * 1024 * 1024);
  return entry.unknownSize ? studyFileLimit(entry.mime!) : entry.size;
}

export function mergeDriveCookies(...jars: string[]) {
  const cookies = new Map<string, string>();
  for (const jar of jars) for (const pair of jar.split(/;\s*/)) {
    if (/^[\w-]+=[^\r\n;]*$/.test(pair)) cookies.set(pair.slice(0, pair.indexOf('=')), pair);
  }
  return [...cookies.values()].join('; ');
}

// Only adapter-owned, fixed API origins use this helper. File URLs use the DNS-pinned downloader.
export async function driveJson(fetcher: typeof fetch, url: string | URL, init: RequestInit = {}) {
  const response = await fetcher(url, {...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(20000)});
  const failure = response.status === 401 ? 'drive_login_expired' : response.status === 403 ? 'drive_access_denied' : response.status === 429 ? 'drive_rate_limited' : [404, 410].includes(response.status) ? 'drive_share_expired' : 'drive_unavailable';
  if (Number(response.headers.get('content-length') ?? 0) > 1500000) throw Error('drive_unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw Error(failure);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > 1500000) throw Error('drive_unavailable');
      chunks.push(next.value);
    }
  } finally { await reader.cancel(); }
  let result;
  try { result = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw Error(failure); }
  if (!response.ok) {
    const detail = JSON.stringify(result?.error ?? result?.error_summary ?? result?.code ?? '');
    if (/password_required|wrong_password|invalid_password|invalid.*sharepwd/i.test(detail)) throw Error('drive_code_invalid');
    if (/shared_link_not_found|not_found|ShareLinkNotFound/i.test(detail)) throw Error('drive_share_expired');
    throw Error(failure);
  }
  return result;
}
