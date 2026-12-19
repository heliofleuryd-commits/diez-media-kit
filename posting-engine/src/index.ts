import { Run, isDry, type Env } from './env.ts';
import { safeEqual, sign } from './crypto.ts';
import { connectUrl, download, DriveError, finishConnect, folderName, rootPath } from './drive.ts';
import { MetaError, verifyAccounts } from './meta.ts';
import { publishLane } from './engine.ts';
import { copyLane } from './copy.ts';
import { cancelBatch, cancelPost, checkById, folderView, retime, schedule, state, UserError, type ScheduleInput } from './schedule.ts';

const COOKIE = 'diez_upload';
const SESSION_DAYS = 30;
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

async function loggedIn(req: Request, env: Env) {
  const [exp, sig] = (req.headers.get('Cookie')?.match(new RegExp(`(?:^|; )${COOKIE}=([\\w.]+)`))?.[1] ?? '').split('.');
  return Boolean(env.UPLOAD_PASSWORD && sig && Number(exp) > Date.now() && await safeEqual(sig, await sign(env.UPLOAD_PASSWORD, exp)));
}
const cookie = (req: Request, value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/upload; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(req.url).hostname === 'localhost' ? '' : '; Secure'}`;

async function login(req: Request, run: Run) {
  const password = run.env.UPLOAD_PASSWORD ?? '';
  if (password.length < 12) throw new UserError('Set the UPLOAD_PASSWORD secret first (12 characters or more).');
  const fails = await run.first<{ n: number }>('SELECT COUNT(*) AS n FROM login_fails WHERE at > ?', run.now - 10 * 60_000);
  if (fails!.n >= 10) throw new UserError('Too many wrong passwords. Wait 10 minutes.');
  const body = await req.json<{ password?: string }>();
  if (!await safeEqual(String(body.password ?? ''), password)) {
    await run.batch([run.stmt('DELETE FROM login_fails WHERE at < ?', run.now - 86_400_000), run.stmt('INSERT INTO login_fails (at) VALUES (?)', run.now)]);
    throw new UserError('Wrong password.');
  }
  const exp = String(Date.now() + SESSION_DAYS * 86_400_000);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie(req, `${exp}.${await sign(password, exp)}`, SESSION_DAYS * 86_400) });
}

async function api(req: Request, run: Run, path: string, url: URL): Promise<Response> {
  const { env } = run;
  // A custom header can't be sent from another site's form or script, so this blocks forged requests
  if (req.method === 'POST' && req.headers.get('X-Diez') !== '1') return json({ error: 'Bad request' }, 400);
  if (path === 'login' && req.method === 'POST') return login(req, run);
  if (!await loggedIn(req, env)) return json({ error: 'Log in first.' }, 401);

  const route = `${req.method} ${path}`;
  switch (route) {
    case 'POST logout': return json({ ok: true }, 200, { 'Set-Cookie': cookie(req, '', 0) });
    case 'GET state': return json(await state(run));
    case 'GET root': return json({ path: await rootPath(run) });
    case 'GET folder': {
      const id = url.searchParams.get('id') ?? '';
      const view = await folderView(run, id);
      await run.exec("DELETE FROM settings WHERE key = 'drive_error'"); // Drive evidently works
      return json({ name: await folderName(run, id), ...view });
    }
    case 'GET thumb': {
      const res = await download(run, url.searchParams.get('id') ?? '');
      if (res.headers.get('Content-Type') !== 'image/jpeg') return json({ error: 'Not a JPEG' }, 400);
      return new Response(res.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
    }
    case 'POST check': return json(await checkById(run, (await req.json<{ fileId: string }>()).fileId));
    case 'POST schedule': return json(await schedule(run, await req.json<ScheduleInput>()));
    case 'POST cancel': await cancelPost(run, (await req.json<{ id: string }>()).id); return json({ ok: true });
    case 'POST cancel-batch': return json({ cancelled: await cancelBatch(run, (await req.json<{ id: string }>()).id) });
    case 'POST retime': { const b = await req.json<{ id: string; at: string }>(); await retime(run, b.id, b.at); return json({ ok: true }); }
    // Read-only check of the Meta token and account IDs; restarts a stopped queue if all is well
    case 'POST check-meta': {
      const who = await verifyAccounts(run);
      await run.exec("DELETE FROM settings WHERE key = 'paused'");
      return json(who);
    }
  }
  return json({ error: 'Not found' }, 404);
}

/** Where Meta fetches videos and covers. The long random name is the key; it stops working once the post is done. */
async function media(req: Request, env: Env, path: string): Promise<Response> {
  const token = path.match(/^\/media\/([0-9a-f]{48})\.(?:mp4|jpg)$/)?.[1];
  if (!token || !['GET', 'HEAD'].includes(req.method)) return new Response('Not found', { status: 404 });
  const head = await env.BUCKET.head(token);
  if (!head) return new Response('Not found', { status: 404 });
  const headers = new Headers({ 'Accept-Ranges': 'bytes', ETag: head.httpEtag, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  head.writeHttpMetadata(headers);
  const m = req.headers.get('Range')?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = head.size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = Math.max(0, head.size - Number(m[2]));
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
    headers.set('Content-Range', `bytes ${start}-${end}/${head.size}`);
  }
  headers.set('Content-Length', String(end - start + 1));
  const status = headers.has('Content-Range') ? 206 : 200;
  if (req.method === 'HEAD') return new Response(null, { status, headers });
  const obj = await env.BUCKET.get(token, { range: { offset: start, length: end - start + 1 } });
  return obj ? new Response(obj.body, { status, headers }) : new Response('Not found', { status: 404 });
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const notice = (text: string, status = 200) => new Response(
  `<!doctype html><meta charset=utf-8><title>Google Drive</title><link rel=stylesheet href=/upload/app.css><main class=notice><p>${text.replace(/[<&]/g, c => `&#${c.charCodeAt(0)};`)}</p></main>`,
  { status, headers: PAGE_HEADERS });

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url), path = url.pathname;
  const run = new Run(env, Date.now());
  if (path.startsWith('/media/')) return media(req, env, path);
  if (path.startsWith('/upload/api/')) {
    try { return await api(req, run, path.slice('/upload/api/'.length), url); }
    catch (e) {
      if (e instanceof UserError) return json({ error: e.message, problems: e.problems, confirm: e.confirm }, e.confirm ? 409 : 400);
      if (e instanceof DriveError || e instanceof MetaError) return json({ error: e.message }, 502);
      if (e instanceof SyntaxError) return json({ error: 'Bad request' }, 400);
      console.error('api', path, (e as Error).message);
      return json({ error: 'Something broke on the server. Try again.' }, 500);
    }
  }
  if (path === '/upload/oauth/google/start') {
    if (!await loggedIn(req, env)) return notice('Log in on the upload page first.', 401);
    try { return Response.redirect(await connectUrl(run), 302); } catch (e) { return notice((e as Error).message, 400); }
  }
  if (path === '/upload/oauth/google/callback') {
    // No login cookie here (Google returns to the Worker's own address); the one-time state proves who started it
    const code = url.searchParams.get('code');
    if (!code) return notice('Google sign-in was cancelled. You can close this tab.', 400);
    try { await finishConnect(run, code, url.searchParams.get('state') ?? ''); }
    catch (e) { return notice(e instanceof DriveError ? e.message : 'Connecting failed. Try again.', 400); }
    return notice('Google Drive is connected. Close this tab and reload the upload page.');
  }
  if (path === '/upload' || path === '/upload/') {
    const page = await env.ASSETS.fetch(new URL('/upload/index.html', url));
    return new Response(page.body, { status: page.status, headers: PAGE_HEADERS });
  }
  return new Response('Not found', { status: 404 });
}

export default {
  fetch: handle,
  async scheduled(event, env) {
    const now = event.scheduledTime;
    // Separate lanes: a long copy never delays a post
    const publish = new Run(env, now, 20, 24), copy = new Run(env, now, 18, 16); // Together under the free plan's 50
    const results = await Promise.allSettled([publishLane(publish), copyLane(copy)]);
    if (publish.ext + copy.ext) console.log(`run: ${publish.ext + copy.ext} requests, ${publish.sql + copy.sql} queries`);
    for (const r of results) if (r.status === 'rejected') console.error('lane failed:', (r.reason as Error)?.message);
    if (new Date(now).getUTCHours() === 4 && new Date(now).getUTCMinutes() === 0) {
      await env.DB.prepare('DELETE FROM events WHERE at < ?').bind(now - 30 * 86_400_000).run();
    }
    if (results.some(r => r.status === 'rejected')) throw new Error(`A lane failed${isDry(env) ? ' (dry run)' : ''}`);
  },
} satisfies ExportedHandler<Env>;
