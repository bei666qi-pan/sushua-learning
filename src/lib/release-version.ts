import {readFileSync} from 'node:fs';
import {join} from 'node:path';
export function readReleaseVersion(directory=process.cwd(),fallback=process.env.APP_VERSION||'1.0.0'):string {
 try {const value=JSON.parse(readFileSync(join(directory,'release-version.json'),'utf8')) as {sha?:unknown};if(typeof value.sha==='string'&&/^[a-f0-9]{40}$/.test(value.sha))return value.sha;}catch{}
 return fallback;
}
