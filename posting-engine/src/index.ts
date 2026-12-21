import { Run, isDry, type Env } from './env.ts';
import { safeEqual, sign } from './crypto.ts';
import { connectUrl, download, DriveError, finishConnect, folderName, preview, rootPath } from './drive.ts';
import { MetaError, verifyAccounts } from './meta.ts';
import { publishLane } from './engine.ts';
import { filesLane, media } from './files.ts';
import { cancelBatch, cancelPost, captionView, checkById, folderView, retime, schedule, state, UserError, type ScheduleInput } from './schedule.ts';

const COOKIE = 'diez_upload';
const SESSION_DAYS = 30;
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/** The diez.gg admin login works here too. Only the site can check it, so ask the site and remember a yes for a minute. */
let admin: { token: string; until: number } | null = null;
async function isAdmin(req: Request, env: Env) {
  const token = req.headers.get('Cookie')?.match(/(?:^|; )admin_token=([\w.-]+)/)?.[1];
  if (!token || !env.SITE_URL) return false;
  if (admin?.token === token && admin.until > Date.now()) return true;
  try {
    const res = await fetch(`${env.SITE_URL}/api/admin/session`, {
      headers: { Cookie: `admin_token=${token}` }, redirect: 'manual', signal: AbortSignal.timeout(10_000),
    });
    if (res.status !== 200 || (await res.json<{ ok?: boolean }>()).ok !== true) return false;
  } catch { return false; }
  admin = { token, until: Date.now() + 60_000 };
  return true;
}

async function loggedIn(req: Request, env: Env) {
  const [exp, sig] = (req.headers.get('Cookie')?.match(new RegExp(`(?:^|; )${COOKIE}=([\\w.]+)`))?.[1] ?? '').split('.');
  return Boolean(env.UPLOAD_PASSWORD && sig && Number(exp) > Date.now() && await safeEqual(sig, await sign(env.UPLOAD_PASSWORD, exp))) || isAdmin(req, env);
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
    case 'GET caption': return json(await captionView(run, url.searchParams.get('id') ?? ''));
    case 'GET thumb': {
      const res = await download(run, url.searchParams.get('id') ?? '');
      if (res.headers.get('Content-Type') !== 'image/jpeg') return json({ error: 'Not a JPEG' }, 400);
      return new Response(res.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
    }
    case 'GET preview': {
      const res = await preview(run, url.searchParams.get('id') ?? '');
      if (!res) return json({ error: 'No preview yet' }, 404);
      return new Response(res.body, { headers: { 'Content-Type': res.headers.get('Content-Type')!, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" } });
    }
    // Same check as check-meta, but never restarts a stopped queue
    case 'GET meta': return json(await verifyAccounts(run));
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
  if (path.startsWith('/media/')) return media(req, run, path);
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
    return Response.redirect(`${env.SITE_URL || env.WORKER_URL}/upload`, 302);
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
    // Separate lanes: slow Drive answers never delay a post
    const publish = new Run(env, now, 20, 24), files = new Run(env, now, 18, 16); // Together under the free plan's 50
    const results = await Promise.allSettled([publishLane(publish), filesLane(files)]);
    if (publish.ext + files.ext) console.log(`run: ${publish.ext + files.ext} requests, ${publish.sql + files.sql} queries`);
    for (const r of results) if (r.status === 'rejected') console.error('lane failed:', (r.reason as Error)?.message);
    if (new Date(now).getUTCHours() === 4 && new Date(now).getUTCMinutes() === 0) {
      await env.DB.prepare('DELETE FROM events WHERE at < ?').bind(now - 30 * 86_400_000).run();
    }
    if (results.some(r => r.status === 'rejected')) throw new Error(`A lane failed${isDry(env) ? ' (dry run)' : ''}`);
  },
} satisfies ExportedHandler<Env>;
