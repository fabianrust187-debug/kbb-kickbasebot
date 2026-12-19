import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export const APP_ID = '1522263294826774610';
const BASE = `https://api.discloud.app/v2/app/${APP_ID}`;
const MAX_POLLS = 24;

// Only the target app is reachable through this API helper. No response body,
// token, logs, or raw provider error is written into public Actions logs.
export async function deployDiscloud({ token, zip, version, commit, fetchImpl = fetch, wait = sleep, polls = MAX_POLLS, log = console.log }) {
  if (!token || !token.trim()) throw new Error('Missing GitHub Actions secret DISCLOUD_TOKEN (or DISCLOUD_API_TOKEN).');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('Invalid release metadata.');
  if (!zip || zip.length < 4 || zip[0] !== 0x50 || zip[1] !== 0x4b) throw new Error('Missing valid deployment ZIP.');
  async function api(suffix, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetchImpl(BASE + suffix, {
        method, body, redirect: 'error', signal: AbortSignal.timeout(method === 'PUT' ? 120_000 : 20_000),
        headers: { 'api-token': token, Accept: 'application/json' },
      });
    } catch { throw new Error(`Discloud ${method} ${suffix || 'app'} failed (network/timeout); no automatic commit retry.`); }
    if (!response.ok) throw new Error(`Discloud ${method} ${suffix || 'app'} returned HTTP ${response.status}.`);
    let value;
    try { value = await response.json(); } catch { throw new Error('Discloud returned invalid JSON.'); }
    if (value?.status !== 'ok') throw new Error(`Discloud rejected ${method} ${suffix || 'app'}.`);
    return value;
  }
  const app = await api('');
  if (String(app.apps?.id) !== APP_ID) throw new Error('Discloud app identity mismatch; no update sent.');
  const before = await api('/status');
  if (String(before.apps?.id) !== APP_ID) throw new Error('Discloud status identity mismatch; no update sent.');
  // Only commit an allowlisted code archive; never upload or overwrite data,
  // credentials, or environment variables or create/delete an app.
  const form = new FormData();
  form.append('kbb-deploy.zip', new Blob([zip], { type: 'application/zip' }), 'kbb-deploy.zip');
  const accepted = await api('/commit', { method: 'PUT', body: form });
  if (accepted.statusCode !== undefined && ![200, 201, 202, 204].includes(Number(accepted.statusCode))) {
    throw new Error('Discloud commit did not report success.');
  }
  log(`Discloud accepted KBB ${version} (${commit}). Waiting for runtime verification.`);
  const expected = `KBB_DEPLOY_READY version=${version} commit=${commit}`;
  let consecutive = 0;
  let verifiedStart = null;
  for (let attempt = 0; attempt < polls; attempt++) {
    await wait(10_000);
    try {
      const current = await api('/status');
      const fresh = current.apps?.startedAt && current.apps.startedAt !== before.apps?.startedAt;
      if (String(current.apps?.id) === APP_ID && /^online$/i.test(String(current.apps?.container)) && fresh) {
        const logs = await api('/logs');
        if (String(logs.apps?.id) === APP_ID && [logs.apps.terminal?.small, logs.apps.terminal?.big].some(value => typeof value === 'string' && value.split(/\r?\n/).some(line => line.includes(expected)))) {
          consecutive = verifiedStart === current.apps.startedAt ? consecutive + 1 : 1;
          verifiedStart = current.apps.startedAt;
          if (consecutive >= 2) { log(`Verified online: ${expected}`); return { ok: true, version, commit }; }
          continue;
        }
      }
    } catch { /* transient read failure: bounded, read-only verification retry */ }
    consecutive = 0;
  }
  throw new Error('Commit accepted, but new Discord-ready process could not be verified. Inspect Discloud; do not blindly redeploy.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [zipFile, commit] = process.argv.slice(2);
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const token = process.env.DISCLOUD_TOKEN || process.env.DISCLOUD_API_TOKEN;
    await deployDiscloud({ token, zip: await readFile(zipFile), version, commit });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Deployment failed.');
    process.exitCode = 1;
  }
}
