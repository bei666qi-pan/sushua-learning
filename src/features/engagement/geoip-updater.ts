import {execFile} from 'node:child_process';
import {join} from 'node:path';
/** One maintenance loop in the existing worker; failed updates leave the old database intact. */
export function startCountryDatabaseUpdates() {
  if (!process.env.GEOIP_COUNTRY_DB) return {close() {}};
  let stopped = false, running = false;
  const update = () => {
    if (stopped || running) return;
    running = true;
    execFile(process.execPath, [join(process.cwd(), 'scripts/update-geoip.mjs')], {timeout: 90000, maxBuffer: 4096}, error => {
      running = false;
      if (error && !stopped) console.error('geoip_update_failed_previous_database_retained');
    });
  };
  update();
  const timer = setInterval(update, 24 * 60 * 60 * 1000); timer.unref();
  return {close() {stopped = true; clearInterval(timer);}};
}
