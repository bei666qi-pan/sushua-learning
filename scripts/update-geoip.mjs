import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {validate, Reader} from 'maxmind';

const target = process.env.GEOIP_COUNTRY_DB;
if (!target) throw Error('GEOIP_COUNTRY_DB is required');
const month = new Date().toISOString().slice(0, 7);
try { if ((await readFile(target + '.month', 'utf8')).trim() === month && (await stat(target)).size > 0) process.exit(0); } catch { /* First download. */ }
const response = await fetch(`https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`, {signal: AbortSignal.timeout(60000), redirect: 'error'});
if (!response.ok || !response.body) throw Error('geoip_download_failed');
const chunks = []; let length = 0;
for await (const chunk of response.body) { length += chunk.length; if (length > 16 * 1024 * 1024) throw Error('geoip_download_too_large'); chunks.push(chunk); }
const bytes = gunzipSync(Buffer.concat(chunks), {maxOutputLength: 32 * 1024 * 1024});
const reader = new Reader(bytes);
for (const ip of ['8.8.8.8', '223.5.5.5', '2606:4700:4700::1111']) {
  if (!validate(ip) || !/^[A-Z]{2}$/.test(reader.get(ip)?.country?.iso_code ?? '')) throw Error('geoip_database_invalid');
}
await mkdir(dirname(target), {recursive: true});
const temporary = `${target}.${process.pid}.tmp`;
try { await writeFile(temporary, bytes); await rename(temporary, target); await writeFile(target + '.month', month + '\n'); }
finally { await rm(temporary, {force: true}); }
console.log(`Country database updated: ${month}`);
