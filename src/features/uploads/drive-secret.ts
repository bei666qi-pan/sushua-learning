import {createCipheriv, createDecipheriv, hkdfSync, randomBytes} from 'node:crypto';
import type {DriveProvider} from './cloud-drive-link';

function key() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw Error('drive_not_configured');
  return Buffer.from(hkdfSync('sha256', secret, 'sushua', 'cloud-drive-web-session-v1', 32));
}

export function sealDriveSecret(value: unknown, learnerId: string, provider: DriveProvider = 'quark') {
  // Quark retains its wire format so an older running worker can finish its saved jobs.
  const modern = provider !== 'quark', iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(modern ? JSON.stringify([learnerId, provider]) : learnerId));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return (modern ? 'v2.' : '') + [iv, cipher.getAuthTag(), body].map(value => value.toString('base64url')).join('.');
}

export function openDriveSecret<T>(value: string, learnerId: string, provider: DriveProvider = 'quark'): T {
  try {
    const modern = value.startsWith('v2.');
    if (!modern && provider !== 'quark') throw Error('invalid_legacy_provider');
    const parts = (modern ? value.slice(3) : value).split('.');
    if (parts.length !== 3) throw Error('invalid_envelope');
    const [iv, tag, body] = parts.map(value => Buffer.from(value, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAAD(Buffer.from(modern ? JSON.stringify([learnerId, provider]) : learnerId));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString());
  } catch { throw Error('drive_login_expired'); }
}
