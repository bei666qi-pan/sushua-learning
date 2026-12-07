import {request as httpsRequest} from 'node:https';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {isIP} from 'node:net';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {ProxyAgent, request as proxyRequest} from 'undici';
import {coursePublicDns, resolvePublicUrl} from '../courses/link-source';
import {QUARK_USER_AGENT} from './quark-adapter';
import type {IncomingHttpHeaders} from 'node:http';
import type {Readable} from 'node:stream';
import {driveJson, shareDownloadLimit, type DriveDownload, type ShareEntry} from './drive-adapter';
import {googleConfirmationUrl} from './public-google-drive';

/** Only an adapter-issued URL reaches here. DNS is checked and pinned at every
 * redirect; account cookies never follow redirects to a different domain. */
export function driveDownloadHeaders(plan: DriveDownload, hostname: string) {
  const trusted = plan.credentialHosts?.some(host => hostname === host || hostname.endsWith('.' + host));
  const headers: Record<string, string> = {'user-agent': QUARK_USER_AGENT, 'accept-encoding': 'identity'};
  for (const [name, value] of Object.entries(plan.headers ?? {})) {
    if (trusted || ['user-agent', 'referer', 'accept', 'accept-encoding'].includes(name.toLowerCase())) headers[name] = value;
  }
  return headers;
}

type DownloadResponse = Readable & {statusCode?: number; headers: IncomingHttpHeaders};

export function pinnedDriveProxyTarget(url: URL, address: string) {
  const target = new URL(url);
  target.hostname = address.includes(':') ? '[' + address + ']' : address;
  return {url: target, host: url.host, servername: url.hostname};
}

export async function driveDownloadDns(hostname: string, fetcher: typeof fetch = fetch) {
  if (!process.env.DRIVE_DOWNLOAD_DNS_URL) return coursePublicDns(hostname);
  const url = new URL(process.env.DRIVE_DOWNLOAD_DNS_URL);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('drive_unavailable');
  url.searchParams.set('name', hostname);
  url.searchParams.set('type', 'A');
  const result = await driveJson(fetcher, url, {headers: {accept: 'application/dns-json'}});
  if (result.Status !== 0 || !Array.isArray(result.Answer)) throw Error('drive_unavailable');
  return result.Answer.filter((answer: {type?: number}) => answer.type === 1)
    .map((answer: {data: string}) => {
      if (typeof answer.data !== 'string' || isIP(answer.data) !== 4) throw Error('drive_unavailable');
      return {address: answer.data, family: 4};
    });
}

async function requestFile(plan: DriveDownload, signal: AbortSignal, method: 'GET' | 'POST' | 'HEAD' = plan.method ?? 'GET', redirects = 0): Promise<DownloadResponse> {
  if (redirects > 4) throw Error('source_redirects_exceeded');
  const {url, address} = await resolvePublicUrl(plan.url, driveDownloadDns, 16384);
  if (url.protocol !== 'https:') throw Error('drive_unavailable');
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]);
  const proxy = process.env.DRIVE_DOWNLOAD_PROXY_URL;
  let response: DownloadResponse;
  if (proxy) {
    const target = pinnedDriveProxyTarget(url, address.address);
    const agent = new ProxyAgent({uri: proxy, requestTls: {servername: target.servername}});
    try {
      const result = await proxyRequest(target.url, {dispatcher: agent, method,
        headers: {...driveDownloadHeaders(plan, url.hostname), host: target.host},
        body: method === 'POST' ? plan.body : undefined, signal: requestSignal,
        headersTimeout: 20000, bodyTimeout: 30000});
      response = Object.assign(result.body, {statusCode: result.statusCode, headers: result.headers});
      response.once('close', () => { void agent.destroy(); });
    } catch (error) { await agent.destroy(); throw error; }
  } else response = await new Promise<DownloadResponse>((accept, reject) => {
    const req = httpsRequest(url, {
      method, headers: driveDownloadHeaders(plan, url.hostname),
      lookup: (_host, options, callback) => { if (options.all) callback(null, [address] as never); else callback(null, address.address, address.family); },
      signal: requestSignal,
    }, response => {
      clearTimeout(timer);
      accept(response);
    });
    const timer = setTimeout(() => req.destroy(Error('source_response_timeout')), 20000);
    timer.unref();
    req.setTimeout(30000, () => req.destroy(Error('source_response_timeout')));
    req.on('error', error => { clearTimeout(timer); reject(error); });
    req.end(method === 'POST' ? plan.body : undefined);
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
    response.resume();
    const nextUrl = new URL(response.headers.location, url);
    const nextMethod = method === 'HEAD' ? 'HEAD' : 'GET';
    return requestFile({...plan, url: nextUrl.href, body: undefined}, signal, nextMethod, redirects + 1);
  }
  if (response.statusCode !== 200) { response.resume(); throw Error(response.statusCode === 401 ? 'drive_login_expired' : 'drive_restricted'); }
  if (method !== 'HEAD' && plan.resolveJsonRedirect && response.headers['content-type']?.includes('application/json')) {
    return requestFile({...plan, url: await readJsonRedirect(response), body: undefined}, signal, 'GET', redirects + 1);
  }
  if (method !== 'HEAD' && response.headers['content-type']?.includes('text/html')) {
    if (!plan.googleFileId) { response.resume(); throw Error('drive_restricted'); }
    const nextUrl = googleConfirmationUrl(await readSmallResponse(response), plan.googleFileId);
    return requestFile({...plan, url: nextUrl, body: undefined}, signal, 'GET', redirects + 1);
  }
  return response;
}

async function readSmallResponse(response: DownloadResponse) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 65536) { response.destroy(); throw Error('drive_unavailable'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

async function readJsonRedirect(response: DownloadResponse) {
  try {
    const value = JSON.parse(await readSmallResponse(response));
    if (typeof value.data?.redirect_url === 'string') return value.data.redirect_url as string;
  } catch { /* Provider error bodies never become imported files. */ }
  throw Error('drive_restricted');
}

export async function inspectDriveFile(plan: DriveDownload, signal = AbortSignal.timeout(20000)) {
  const response = await requestFile(plan, signal, 'HEAD');
  response.resume();
  const size = Number(response.headers['content-length'] ?? 0);
  return {size: Number.isSafeInteger(size) && size > 0 ? size : 0, contentType: response.headers['content-type'], revision: response.headers.etag};
}

export async function downloadSharedFile(plan: DriveDownload, entry: ShareEntry, signal: AbortSignal) {
  const directory = await mkdtemp(join(tmpdir(), 'sushua-drive-'));
  const path = join(directory, 'original'), limit = shareDownloadLimit(entry);
  const cleanup = () => rm(directory, {recursive: true, force: true});
  try {
    const response = await requestFile(plan, signal);
    if (Number(response.headers['content-length'] ?? 0) > limit) { response.destroy(); throw Error('source_size_exceeded'); }
    let size = 0;
    const hash = createHash('sha256');
    const meter = new Transform({transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > limit) { done(Error('source_size_exceeded')); return; }
      hash.update(chunk);
      done(null, chunk);
    }});
    await pipeline(response, meter, createWriteStream(path, {mode: 0o600}), {signal});
    if (!size || !entry.unknownSize && !entry.exportMime && size !== entry.size) throw Error('drive_selection_changed');
    return {path, size, sha256: hash.digest('hex'), cleanup};
  } catch (error) { await cleanup(); throw error; }
}

export function downloadDriveFile(url: string, cookie: string, expectedSize: number, signal: AbortSignal) {
  return downloadSharedFile({url, headers: {cookie, referer: 'https://pan.quark.cn/'}, credentialHosts: ['quark.cn']}, {id: '', parentId: '0', name: '', size: expectedSize, folder: false}, signal);
}
