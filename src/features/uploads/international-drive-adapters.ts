import {driveShareHref, type DriveShare} from './cloud-drive-link';
import {driveJson, shareEntry, type ShareAdapter, type ShareEntry} from './drive-adapter';
import {readDriveOAuthToken} from './drive-oauth';
import {inspectDriveFile} from './drive-download';
import {publicGoogleDirectory, publicGoogleDownload} from './public-google-drive';

const googleFields = 'id,name,mimeType,size,modifiedTime,md5Checksum,resourceKey,capabilities(canDownload),shortcutDetails';
const googleExports: Record<string, {extension: string; mime: string}> = {
  'application/vnd.google-apps.document': {extension: '.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
  'application/vnd.google-apps.spreadsheet': {extension: '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},
  'application/vnd.google-apps.presentation': {extension: '.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'},
};
function authorization(credential: string): Record<string, string> {
  return credential ? {authorization: 'Bearer ' + readDriveOAuthToken(credential).accessToken} : {};
}
function googleHeaders(share: DriveShare, credential: string, resourceKey?: string) {
  const key = resourceKey ?? new URL(share.url).searchParams.get('resourcekey');
  return {...authorization(credential), ...(key ? {'X-Goog-Drive-Resource-Keys': `${share.shareId}/${key}`} : {})};
}
function googleUrl(path: string, params: Record<string, string> = {}) {
  const url = new URL('https://www.googleapis.com/drive/v3/' + path);
  url.search = new URLSearchParams({...params, ...(process.env.GOOGLE_DRIVE_API_KEY ? {key: process.env.GOOGLE_DRIVE_API_KEY} : {})}).toString();
  return url;
}
// The official Drive API supplies both public-file and user-authorized metadata.
export function createGoogleDriveAdapter(fetcher: typeof fetch = fetch): ShareAdapter {
  function entry(file: Record<string, unknown>, parentId: string): ShareEntry {
    const format = googleExports[String(file.mimeType)];
    const capabilities = file.capabilities as {canDownload?: boolean} | undefined;
    return shareEntry({id: String(file.id ?? ''), parentId, name: String(file.name ?? '') + (format?.extension ?? ''), size: Number(file.size ?? 0),
      folder: file.mimeType === 'application/vnd.google-apps.folder',
      revision: String(file.md5Checksum ?? file.modifiedTime ?? ''), token: typeof file.resourceKey === 'string' ? file.resourceKey : undefined,
      exportMime: format?.mime,
      ...(capabilities?.canDownload === false ? {unavailable: '分享者未开放下载'} : {}),
    });
  }
  return {
    provider: 'google', requiresConnection: false,
    async shareToken() { return ''; },
    async directory(share, _token, credential, parentId, _page, cursor, parent) {
      if (!credential && !process.env.GOOGLE_DRIVE_API_KEY) return publicGoogleDirectory(share, parentId, _page, fetcher, parent);
      try {
        const headers = googleHeaders(share, credential);
        const root = await driveJson(fetcher, googleUrl('files/' + encodeURIComponent(share.shareId), {fields: googleFields}), {headers});
        if (root.mimeType !== 'application/vnd.google-apps.folder') return {title: root.name, entries: [entry(root, '0')], hasMore: false, isOwner: false};
        const folderId = parentId === '0' ? share.shareId : parentId;
        if (!/^[\w-]+$/.test(folderId)) throw Error('invalid_request');
        const folderHeaders = parent?.token ? {...headers, 'X-Goog-Drive-Resource-Keys': [headers['X-Goog-Drive-Resource-Keys'], folderId + '/' + parent.token].filter(Boolean).join(',')} : headers;
        const list = await driveJson(fetcher, googleUrl('files', {q: `'${folderId}' in parents and trashed = false`, pageSize: '100', fields: `nextPageToken,files(${googleFields})`, ...(cursor ? {pageToken: cursor} : {})}), {headers: folderHeaders});
        if (!Array.isArray(list.files) || list.files.length > 100) throw Error('drive_unavailable');
        return {title: root.name, entries: list.files.map((file: Record<string, unknown>) => entry(file, parentId)), hasMore: !!list.nextPageToken, nextCursor: list.nextPageToken, isOwner: false};
      } catch (error) {
        if (credential || !(error instanceof Error) || !['drive_login_expired', 'drive_access_denied', 'drive_unavailable'].includes(error.message)) throw error;
        return publicGoogleDirectory(share, parentId, _page, fetcher, parent);
      }
    },
    async download(share, _token, credential, file) {
      if (!credential) return publicGoogleDownload(share, file);
      const url = googleUrl('files/' + encodeURIComponent(file.id) + (file.exportMime ? '/export' : ''), file.exportMime ? {mimeType: file.exportMime} : {alt: 'media'});
      const headers = {...authorization(credential), ...(file.token ? {'X-Goog-Drive-Resource-Keys': `${file.id}/${file.token}`} : googleHeaders(share, credential))};
      return {url: url.href, headers, credentialHosts: ['www.googleapis.com']};
    },
  };
}

function microsoftShare(share: DriveShare) {
  return 'u!' + Buffer.from(share.url).toString('base64url');
}
export function createOneDriveAdapter(fetcher: typeof fetch = fetch): ShareAdapter {
  return {
    provider: 'onedrive', requiresConnection: true,
    async shareToken() { return ''; },
    async directory(share, _token, credential, parentId, _page, cursor) {
      if (!credential) throw Error('drive_login_expired');
      const headers = {...authorization(credential), prefer: 'redeemSharingLinkIfNecessary'};
      const rootUrl = 'https://graph.microsoft.com/v1.0/shares/' + microsoftShare(share) + '/driveItem';
      const root = await driveJson(fetcher, rootUrl, {headers});
      const convert = (file: Record<string, unknown>) => shareEntry({id: String(file.id ?? ''), parentId, name: String(file.name ?? ''), size: Number(file.size ?? 0), folder: !!file.folder, revision: String(file.cTag ?? file.eTag ?? ''), token: JSON.stringify({driveId: (file.parentReference as {driveId?: string})?.driveId ?? root.parentReference?.driveId})});
      if (!root.folder) return {title: root.name, entries: [convert(root)], hasMore: false, isOwner: false};
      const listUrl = cursor ?? (parentId === '0' ? rootUrl + '/children?$top=100' : 'https://graph.microsoft.com/v1.0/drives/' + encodeURIComponent(root.parentReference.driveId) + '/items/' + encodeURIComponent(parentId) + '/children?$top=100');
      const safeUrl = new URL(listUrl);
      if (safeUrl.origin !== 'https://graph.microsoft.com' || !safeUrl.pathname.startsWith('/v1.0/')) throw Error('drive_unavailable');
      const list = await driveJson(fetcher, safeUrl, {headers});
      if (!Array.isArray(list.value) || list.value.length > 100) throw Error('drive_unavailable');
      return {title: root.name, entries: list.value.map(convert), hasMore: !!list['@odata.nextLink'], nextCursor: list['@odata.nextLink'], isOwner: false};
    },
    async download(_share, _token, credential, entry) {
      const {driveId} = JSON.parse(entry.token ?? '{}');
      if (typeof driveId !== 'string') throw Error('drive_selection_changed');
      const url = 'https://graph.microsoft.com/v1.0/drives/' + encodeURIComponent(driveId) + '/items/' + encodeURIComponent(entry.id) + '/content';
      return {url, headers: authorization(credential), credentialHosts: ['graph.microsoft.com']};
    },
  };
}

export function createDropboxAdapter(fetcher: typeof fetch = fetch): ShareAdapter {
  async function rpc(path: string, body: unknown, credential: string) {
    if (!credential) throw Error('drive_login_expired');
    return driveJson(fetcher, 'https://api.dropboxapi.com/2/' + path, {method: 'POST', headers: {...authorization(credential), 'content-type': 'application/json'}, body: JSON.stringify(body)});
  }
  return {
    provider: 'dropbox', requiresConnection: false,
    async shareToken() { return ''; },
    async directory(share, _token, credential, parentId, _page, cursor) {
      const sharedUrl = driveShareHref(share);
      if (!credential && /^\/(?:s\/|scl\/fi\/)/.test(new URL(share.url).pathname) && !share.code) {
        const url = new URL(share.url); url.searchParams.set('dl', '1');
        const metadata = await inspectDriveFile({url: url.href});
        if (metadata.contentType?.includes('text/html')) throw Error('drive_login_expired');
        const name = decodeURIComponent(new URL(share.url).pathname.split('/').at(-1)!);
        return {title: name, entries: [shareEntry({id: share.shareId, parentId: '0', name, size: metadata.size, folder: false, unknownSize: !metadata.size, revision: metadata.revision})], hasMore: false, isOwner: false};
      }
      const metadata = await rpc('sharing/get_shared_link_metadata', {url: sharedUrl, ...(share.code ? {link_password: share.code} : {})}, credential);
      const convert = (file: Record<string, unknown>, path: string) => shareEntry({id: path || String(file.id), parentId, name: String(file.name ?? ''), size: Number(file.size ?? 0), folder: file['.tag'] === 'folder', revision: String(file.rev ?? file.content_hash ?? '')});
      if (metadata['.tag'] === 'file') return {title: metadata.name, entries: [convert(metadata, '')], hasMore: false, isOwner: false};
      const list = cursor ? await rpc('files/list_folder/continue', {cursor}, credential) : await rpc('files/list_folder', {path: parentId === '0' ? '' : parentId, shared_link: {url: sharedUrl, ...(share.code ? {password: share.code} : {})}, limit: 100}, credential);
      if (!Array.isArray(list.entries) || list.entries.length > 100) throw Error('drive_unavailable');
      return {title: metadata.name, entries: list.entries.filter((file: Record<string, unknown>) => file['.tag'] !== 'deleted').map((file: Record<string, unknown>) => convert(file, (parentId === '0' ? '' : parentId) + '/' + file.name)), hasMore: list.has_more === true, nextCursor: list.cursor, isOwner: false};
    },
    async download(share, _token, credential, entry) {
      if (!credential && !share.code) { const url = new URL(share.url); url.searchParams.set('dl', '1'); return {url: url.href}; }
      const path = entry.id.startsWith('/') ? entry.id : undefined;
      return {url: 'https://content.dropboxapi.com/2/sharing/get_shared_link_file', method: 'POST', headers: {...authorization(credential), 'Dropbox-API-Arg': JSON.stringify({url: share.url, ...(path ? {path} : {}), ...(share.code ? {link_password: share.code} : {})})}, credentialHosts: ['content.dropboxapi.com']};
    },
  };
}
