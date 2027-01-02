// Runs the real Worker with wrangler dev on a throwaway database, pointed at the fakes.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Fakes } from './fakes.ts';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js');
const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
export const PASSWORD = 'local-test-password';

const freePort = () => new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)); }); });

export async function startWorker(fakes: Fakes, vars: Record<string, string> = {}, fixedPort?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'diez-engine-'));
  const mig = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'diez-posting', '--local', '--persist-to', dir], { cwd: root, env, encoding: 'utf8' });
  if (mig.status !== 0) throw new Error(`migration failed: ${mig.stdout}${mig.stderr}`);
  const mig2 = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'diez-posting-football', '--local', '--persist-to', dir], { cwd: root, env, encoding: 'utf8' });
  if (mig2.status !== 0) throw new Error(`football migration failed: ${mig2.stdout}${mig2.stderr}`);
  const port = fixedPort ?? await freePort(), url = `http://localhost:${port}`;
  const all = {
    DRY_RUN: 'false', WORKER_URL: url, SITE_URL: fakes.url, FB_PAGE_ID: 'PAGE', IG_USER_ID: 'IGUSER', YT_CHANNEL_ID: 'YTGAMING', YT_CHANNEL_NAME: 'DIEZ', UPLOAD_PASSWORD: PASSWORD, META_TOKEN: 'system-token',
    GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', GOOGLE_REFRESH_TOKEN: 'r',
    FOOTBALL_FB_PAGE_ID: 'PAGE', FOOTBALL_IG_USER_ID: 'IGUSER', FOOTBALL_GOOGLE_REFRESH_TOKEN: 'r', FOOTBALL_DRIVE_ROOT_PATH: 'DiezBall', FOOTBALL_YT_CHANNEL_ID: 'YTBALL', FOOTBALL_YT_CHANNEL_NAME: 'Diez Ball',
    GRAPH_BASE: fakes.url, RUPLOAD_BASE: fakes.url, GOOGLE_API_BASE: fakes.url, GOOGLE_TOKEN_URL: `${fakes.url}/token`, OEMBED_BASE: `${fakes.url}/oembed`, X_API_BASE: fakes.url, X_USERNAME: 'diezDOTgg', X_API_KEY: 'x-key', X_API_SECRET: 'x-secret', X_ACCESS_TOKEN: '42-access', X_ACCESS_SECRET: 'x-access-secret', PUSH_BASE: `${fakes.url}/push/`, ...vars,
  };
  let log = '';
  const child = spawn(process.execPath, [wrangler, 'dev', '--port', String(port), '--persist-to', dir, '--inspector-port', String(await freePort()),
    ...Object.entries(all).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) s.on('data', d => { log += d; });
  const until = Date.now() + 90_000;
  for (;;) {
    if (await fetch(`${url}/upload`).then(r => r.ok, () => false)) break;
    if (Date.now() > until || child.exitCode !== null) throw new Error(`wrangler dev did not start:\n${log}`);
    await new Promise(r => setTimeout(r, 300));
  }
  let cookie = '';
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${url}/upload/api/${path}`, body === undefined ? { headers: { cookie, ...headers } }
      : { method: 'POST', headers: { cookie, 'X-Diez': '1', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && res.ok) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json() as any };
  };
  return {
    url, call, log: () => log,
    /** The raw answer, for pictures. */
    fetch: (path: string) => fetch(`${url}/upload/api/${path}`, { headers: { cookie } }),
    /** Runs the cron as if it were this moment. */
    async tick(at: number, football: boolean | 'stats' | 'social' = false) {
      fakes.now = at;
      const r = await fetch(`${url}/cdn-cgi/local/scheduled?time=${at}&cron=${football === 'stats' ? encodeURIComponent('13 * * * *') : football === 'social' ? encodeURIComponent('2-59/3 * * * *') : football ? encodeURIComponent('*/2 * * * *') : '*+*+*+*+*'}`);
      const text = await r.text();
      if (!r.ok || !/ok/i.test(text)) throw new Error(`cron failed: ${r.status} ${text}\n${log.slice(-3000)}`);
    },
    async stop() {
      const gone = new Promise(r => child.once('exit', r));
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']); else child.kill();
      await gone;
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Windows can hold files a moment longer; it is a temp folder */ }
    },
  };
}
export type Worker = Awaited<ReturnType<typeof startWorker>>;
