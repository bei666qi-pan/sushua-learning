import {fromHtml} from 'hast-util-from-html';
import type {Element, Root, RootContent} from 'hast';
import {parseDriveShare, type DriveShare} from './cloud-drive-link';
import {shareEntry, type DriveDownload, type ShareDirectory, type ShareEntry} from './drive-adapter';
import {QUARK_USER_AGENT} from './quark-adapter';

// Public embedded-folder and export URLs follow gdown's MIT-licensed approach.
// https://github.com/wkentaro/gdown/blob/main/gdown/download_folder.py
const exports = {
  document: {extension: '.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
  spreadsheets: {extension: '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},
  presentation: {extension: '.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'},
} as const;
function elements(node: Root | RootContent, tagName: string): Element[] {
  if (!('children' in node)) return [];
  return [...(node.type === 'element' && node.tagName === tagName ? [node] : []), ...node.children.flatMap(child => elements(child, tagName))];
}
function nodeText(node: Root | RootContent): string {
  if (node.type === 'text') return node.value;
  return 'children' in node ? node.children.map(nodeText).join('') : '';
}
async function publicPage(url: URL, fetcher: typeof fetch, redirects = 0): Promise<{tree: Root; url: URL}> {
  if (redirects > 3) throw Error('drive_unavailable');
  const response = await fetcher(url, {headers: {'user-agent': QUARK_USER_AGENT}, redirect: 'manual', signal: AbortSignal.timeout(20000)});
  if (response.status === 429) throw Error('drive_rate_limited');
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const next = new URL(response.headers.get('location') ?? '', url);
    await response.body?.cancel();
    if (next.protocol !== 'https:' || !['drive.google.com', 'docs.google.com'].includes(next.hostname) || next.username || next.password || next.port) throw Error('drive_access_denied');
    return publicPage(next, fetcher, redirects + 1);
  }
  if ([401, 403].includes(response.status)) throw Error('drive_access_denied');
  if (response.status === 404) throw Error('drive_share_expired');
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 1500000) throw Error('drive_unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw Error('drive_unavailable');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > 1500000) throw Error('source_size_exceeded');
      chunks.push(next.value);
    }
  } finally { await reader.cancel(); }
  return {tree: fromHtml(Buffer.concat(chunks).toString()), url};
}
function publicEntry(share: DriveShare, name: string, parentId: string): ShareEntry {
  const url = new URL(share.url), kind = url.pathname.split('/')[1] as keyof typeof exports;
  const format = exports[kind];
  return shareEntry({id: share.shareId, parentId, name: name + (format && !name.toLowerCase().endsWith(format.extension) ? format.extension : ''), size: 0,
    unknownSize: true, folder: /\/folders\//.test(url.pathname), exportMime: format?.mime, token: url.searchParams.get('resourcekey') ?? undefined});
}
export async function publicGoogleDirectory(share: DriveShare, parentId: string, page: number, fetcher: typeof fetch, parent?: ShareEntry): Promise<ShareDirectory> {
  const source = new URL(share.url), folder = /\/folders\//.test(source.pathname);
  const url = folder ? new URL('https://drive.google.com/embeddedfolderview') : source;
  if (folder) {
    url.searchParams.set('id', parentId === '0' ? share.shareId : parentId);
    const resourceKey = parent?.token ?? source.searchParams.get('resourcekey');
    if (resourceKey) url.searchParams.set('resourcekey', resourceKey);
  }
  const {tree, url: finalUrl} = await publicPage(url, fetcher);
  const title = nodeText(elements(tree, 'title')[0] ?? tree).replace(/ - Google [^-]+$/, '').trim();
  if (!title || /^(?:Google Drive|Sign in|Google Accounts)$/.test(title)) throw Error('drive_access_denied');
  if (!folder) {
    const linked = parseDriveShare(finalUrl.href) ?? share;
    if (linked.provider !== 'google' || linked.shareId !== share.shareId) throw Error('drive_selection_changed');
    const entry = publicEntry(linked, title, '0');
    entry.token ??= source.searchParams.get('resourcekey') ?? undefined;
    return {title, entries: [entry], hasMore: false, isOwner: false};
  }
  const entries = elements(tree, 'a').flatMap(link => {
    if (typeof link.properties.href !== 'string') return [];
    let linked: DriveShare | undefined;
    try { linked = parseDriveShare(link.properties.href); } catch { return []; }
    return linked?.provider === 'google' ? [publicEntry(linked, nodeText(link).trim(), parentId)] : [];
  });
  if (entries.length > 5000) throw Error('source_size_exceeded');
  const offset = (page - 1) * 100;
  return {title, entries: entries.slice(offset, offset + 100), hasMore: entries.length > offset + 100, nextCursor: entries.length > offset + 100 ? String(offset + 100) : undefined, isOwner: false};
}

export function publicGoogleDownload(share: DriveShare, entry: ShareEntry): DriveDownload {
  const format = Object.entries(exports).find(([, format]) => format.mime === entry.exportMime);
  const url = format ? new URL('https://docs.google.com/' + format[0] + '/d/' + encodeURIComponent(entry.id) + '/export') : new URL('https://drive.usercontent.google.com/download');
  if (format) url.searchParams.set('format', format[1].extension.slice(1));
  else { url.searchParams.set('id', entry.id); url.searchParams.set('export', 'download'); url.searchParams.set('confirm', 't'); }
  const resourceKey = entry.token ?? new URL(share.url).searchParams.get('resourcekey');
  if (resourceKey) url.searchParams.set('resourcekey', resourceKey);
  return {url: url.href, googleFileId: entry.id};
}

/** Only the official confirmation form for the selected file can change its download URL. */
export function googleConfirmationUrl(html: string, fileId: string) {
  const tree = fromHtml(html);
  const form = elements(tree, 'form').find(form => form.properties.id === 'download-form');
  if (!form || typeof form.properties.action !== 'string') throw Error('drive_restricted');
  const url = new URL(form.properties.action);
  if (url.protocol !== 'https:' || !['drive.google.com', 'drive.usercontent.google.com', 'docs.google.com'].includes(url.hostname) || url.username || url.password || url.port) throw Error('drive_restricted');
  for (const input of elements(form, 'input')) {
    const {name, value, type} = input.properties;
    if (type === 'hidden' && typeof name === 'string' && typeof value === 'string' && ['id', 'export', 'confirm', 'uuid', 'resourcekey'].includes(name)) url.searchParams.set(name, value);
  }
  if (url.searchParams.get('id') !== fileId) throw Error('drive_selection_changed');
  return url.href;
}
