import { GAMING_CRON, SOCIAL_CRON, STATS_CRON, Run, home, isDry, spaceEnv, type Env } from './env.ts';
import { safeEqual, sign } from './crypto.ts';
import { connectUrl, download, DriveError, finishConnect, folderName, preview, rootPath, saveCover, savePicture, watch, watchVideo } from './drive.ts';
import { MetaError, metaPages, verifyAccounts } from './meta.ts';
import { publishLane, youtubeLane } from './engine.ts';
import { filesLane, media } from './files.ts';
import { finishYoutube, isYoutubeState, youtubeConnectUrl } from './platforms/youtube.ts';
import { addDevice, notifyLane, pushState, removeDevice, testPush } from './notify.ts';
import { addIdea, changeIdea, deleteIdea, ideaCover, listIdeas, saveShared } from './ideas.ts';
import { readStats } from './winner.ts';
import { facebookPosts, statsLane } from './stats.ts';
import { channelLane } from './channel.ts';
import { socialCancel, socialLane, socialList, socialMove, socialSchedule, type SocialInput, xCheck } from './social.ts';
import { SocialError, xConnectUrl, xFinishConnect } from './platforms/x.ts';
import { respread } from './oneoff.ts';
import { countReads, mustRest } from './reads.ts';
import { cancelBatch, cancelPost, earlier, captionView, stats, queue, checkById, folderView, postCaption, retime, schedule, scheduleYoutube, youtubeCovers, type CoversInput, state, toYoutube, UserError, youtubeAuto, type ScheduleInput, type YoutubeInput, bankView, bankOut } from './schedule.ts';

const COOKIE = 'diez_upload';
const SESSION_DAYS = 30, APP_DAYS = 365;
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

/** The installed app stays logged in: a year, counted again from every time it is opened. Changing UPLOAD_PASSWORD logs every phone out. */
async function session(req: Request, env: Env, days: number) {
  const exp = String(Date.now() + days * 86_400_000);
  return cookie(req, `${exp}.${await sign(env.UPLOAD_PASSWORD!, exp)}`, days * 86_400);
}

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
  return json({ ok: true }, 200, { 'Set-Cookie': await session(req, run.env, SESSION_DAYS) });
}

async function api(req: Request, run: Run, path: string, url: URL): Promise<Response> {
  const { env } = run;
  // A custom header can't be sent from another site's form or script, so this blocks forged requests
  if (req.method === 'POST' && req.headers.get('X-Diez') !== '1') return json({ error: 'Bad request' }, 400);
  if (path === 'login' && req.method === 'POST') return login(req, home(run));
  if (!await loggedIn(req, env)) return json({ error: 'Log in first.' }, 401);

  const route = `${req.method} ${path}`;
  if (await mustRest(run, route, req.headers.get('X-Diez-From') === 'chat'))
    return json({ error: 'Most of today\'s free database allowance is used, and the rest is kept for the posts that are due. This is back at 01:00 Spanish time.', resting: true }, 429);
  switch (route) {
    case 'POST logout': return json({ ok: true }, 200, { 'Set-Cookie': cookie(req, '', 0) });
    case 'POST remember': return env.UPLOAD_PASSWORD ? json({ ok: true }, 200, { 'Set-Cookie': await session(req, env, APP_DAYS) }) : json({ ok: false });
    case 'GET push': return json(await pushState(home(run)));
    case 'POST push-on': { const d = await req.json<Record<string, string>>(); await addDevice(home(run), d, d.name); return json({ ok: true }); }
    case 'POST push-off': await removeDevice(home(run), (await req.json<{ endpoint: string }>()).endpoint); return json({ ok: true });
    case 'POST push-test': await testPush(home(run), (await req.json<{ endpoint: string }>()).endpoint); return json({ ok: true });
    case 'GET ideas': return json(await listIdeas(run));
    case 'GET idea-cover': return await ideaCover(run, url.searchParams.get('id') ?? '') ?? json({ error: 'No cover' }, 404);
    case 'POST idea': return json(await addIdea(run, (await req.json<{ text: string }>()).text));
    case 'POST idea-change': await changeIdea(run, await req.json()); return json({ ok: true });
    case 'POST idea-delete': await deleteIdea(run, (await req.json<{ id: string }>()).id); return json({ ok: true });
    case 'GET version': return json({ build: env.VERSION?.id ?? '' }); // Asks nothing of the database, so the app can update itself while that rests
    case 'GET state': return json(await state(run));
    case 'GET queue': { // The same for chat, which only asks for the posts it needs
      const q = url.searchParams, list = (k: string) => q.get(k)?.split(',').filter(Boolean).slice(0, 100);
      return json(await queue(run, { ids: list('ids'), batches: list('batches'), from: Number(q.get('from')) || undefined, to: Number(q.get('to')) || undefined }));
    }
    case 'GET earlier': return json(await earlier(run, Number(url.searchParams.get('before')) || undefined, Math.max(0, Math.floor(Number(url.searchParams.get('skip')) || 0))));
    case 'GET stats': return json(await stats(run, Number(url.searchParams.get('days'))));
    // What the hourly stats run has saved so far: counts only, to check it works
    case 'GET stats-saved': return json({
      stats: await run.first('SELECT COUNT(*) AS rows, COUNT(DISTINCT post_id) AS posts, COUNT(views) AS with_views, MAX(day) AS day FROM post_stats'),
      retention: await run.first('SELECT COUNT(*) AS rows, COUNT(DISTINCT post_id) AS posts FROM post_retention'),
      channel: await run.all('SELECT platform, COUNT(*) AS rows, COUNT(views) AS with_views, COUNT(day7_likes) AS day7, MAX(updated_at) AS updated FROM channel_videos GROUP BY platform'),
      settings: Object.fromEntries((await run.all<{ key: string; value: string }>("SELECT key, value FROM settings WHERE (key LIKE 'stats_%' OR key LIKE 'channel_%' OR key LIKE 'page_posts%') AND key NOT IN ('stats_ig')")).map(s => [s.key, s.value])),
    });
    case 'GET bank': return json(await bankView(run));
    case 'POST bank-out': { const b = await req.json<{ base: string; back?: boolean }>(); await bankOut(run, String(b.base).slice(0, 200), b.back === true); return json({ ok: true }); }
    case 'GET root': return json({ path: await rootPath(run) });
    case 'GET folder': {
      const id = url.searchParams.get('id') ?? '';
      const view = await folderView(run, id);
      await run.exec("DELETE FROM settings WHERE key = 'drive_error'"); // Drive evidently works
      return json({ name: await folderName(run, id), ...view });
    }
    case 'GET caption': return json(await captionView(run, url.searchParams.get('id') ?? ''));
    case 'GET post-caption': return json(await postCaption(run, url.searchParams.get('id') ?? ''));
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
    case 'GET watch': return json(await watchVideo(run, url.searchParams.get('id') ?? ''));
    case 'POST cover': return json(await saveCover(run, url.searchParams.get('id') ?? '', new Uint8Array(await req.arrayBuffer())));
    // X posts and Facebook picture sets
    case 'POST picture': return json(await savePicture(run, url.searchParams.get('name') ?? '', new Uint8Array(await req.arrayBuffer())));
    case 'GET social': return json(await socialList(run));
    case 'POST social-schedule': return json(await socialSchedule(run, await req.json<SocialInput>()));
    case 'POST x-check': return json(await xCheck(run));
    case 'POST social-cancel': return json(await socialCancel(run, (await req.json<{ ids: string[] }>()).ids));
    case 'POST social-move': { const b = await req.json<{ id: string; at: string }>(); await socialMove(run, b.id, b.at); return json({ ok: true }); }
    // Same check as check-meta, but never restarts a stopped queue
    case 'GET meta': return json({ ...await verifyAccounts(run), ...await readStats(run) });
    // Which Pages and Instagram accounts the Meta token can post to: to find the football IDs
    case 'GET meta-pages': return json(await metaPages(run));
    case 'POST check': return json(await checkById(run, (await req.json<{ fileId: string }>()).fileId));
    case 'POST schedule': return json(await schedule(run, await req.json<ScheduleInput>()));
    case 'POST cancel': await cancelPost(run, (await req.json<{ id: string }>()).id); return json({ ok: true });
    case 'POST cancel-batch': return json({ cancelled: await cancelBatch(run, (await req.json<{ id: string }>()).id) });
    case 'POST retime': { const b = await req.json<{ id: string; at: string }>(); await retime(run, b.id, b.at); return json({ ok: true }); }
    case 'POST youtube-auto': await youtubeAuto(run, (await req.json<{ on: boolean }>()).on === true); return json({ ok: true });
    case 'POST youtube-now': await toYoutube(run, String((await req.json<{ id: string }>()).id)); return json({ ok: true });
    case 'POST youtube-schedule': return json(await scheduleYoutube(run, await req.json<YoutubeInput>()));
    case 'POST youtube-covers': return json(await youtubeCovers(run, await req.json<CoversInput>()));
    // Read-only check of the Meta token and account IDs; restarts a stopped queue if all is well
    case 'POST check-meta': {
      const who = await verifyAccounts(run);
      await run.exec("DELETE FROM settings WHERE key = 'paused'");
      return json(who);
    }
  }
  return json({ error: 'Not found' }, 404);
}

const pageHeaders = (env: Env) => ({
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': `default-src 'self'; img-src 'self' blob:; media-src 'self' blob: ${env.WORKER_URL}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
});
const notice = (env: Env, text: string, status = 200) => new Response(
  `<!doctype html><meta charset=utf-8><title>Diez Studio</title><link rel=stylesheet href=/upload/app.css><main class=notice><p>${text.replace(/[<&]/g, c => `&#${c.charCodeAt(0)};`)}</p></main>`,
  { status, headers: pageHeaders(env) });

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url), path = url.pathname;
  const now = Date.now(), ball = new Run(spaceEnv(env, 'football'), now);
  // The page says which side it is on with a cookie, so pictures and sign-in links carry it too
  // Its own requests also say it in a header, which wins: the cookie is shared by every open tab, and a tab left on gaming must never act on football
  const side = req.headers.get('X-Diez-Space'), football = side ? side === 'football' : /(?:^|; )diez_space=football(?:;|$)/.test(req.headers.get('Cookie') ?? '');
  const run = football ? ball : new Run(env, now);
  if (path.startsWith('/media/')) return path.startsWith('/media/ball/') ? media(req, ball, path.replace('/ball', '')) : media(req, new Run(env, now), path);
  if (path.startsWith('/watch/')) {
    try { return path.startsWith('/watch/ball/') ? await watch(req, ball, path.replace('/ball', '')) : await watch(req, new Run(env, now), path); }
    catch (e) { console.error('watch', (e as Error).message); return new Response('Unavailable', { status: 502 }); }
  }
  if (path.startsWith('/upload/api/')) {
    try { return await api(req, run, path.slice('/upload/api/'.length), url); }
    catch (e) {
      if (e instanceof UserError) return json({ error: e.message, problems: e.problems, confirm: e.confirm }, e.confirm ? 409 : 400);
      if (e instanceof DriveError || e instanceof MetaError) return json({ error: e.message }, 502);
      if (e instanceof SyntaxError) return json({ error: 'Bad request' }, 400);
      console.error('api', path, (e as Error).message);
      // The free database allows a number of reads a day, counted until midnight UTC
      if (/D1/.test((e as Error).message) && /limit|exceeded/i.test((e as Error).message)) return json({ error: 'The database has used up today\'s free allowance. Posting Studio is back at 01:00 Spanish time.', resting: true }, 503);
      return json({ error: 'Something broke on the server. Try again.' }, 500);
    } finally { await countReads(run).catch(e => console.error('reads:', (e as Error).message)); }
  }
  if (path.startsWith('/upload/save/')) {
    try { return await saveShared(req, new Run(env, now), path.slice('/upload/save/'.length)); }
    catch (e) { console.error('save', (e as Error).message); return new Response('That did not work. Try again.', { status: 500 }); }
  }
  if (path === '/upload/oauth/google/start' || path === '/upload/oauth/youtube/start') {
    if (!await loggedIn(req, env)) return notice(env, 'Log in on the upload page first.', 401);
    try { return Response.redirect(await (path.includes('youtube') ? youtubeConnectUrl : connectUrl)(run), 302); } catch (e) { return notice(env, (e as Error).message, 400); }
  }
  if (path === '/upload/oauth/google/callback') {
    // No login cookie here (Google returns to the Worker's own address); the one-time state proves who started it
    const code = url.searchParams.get('code'), state = url.searchParams.get('state') ?? '';
    if (!code) return notice(env, 'Google sign-in was cancelled. You can close this tab.', 400);
    try { await (isYoutubeState(state) ? finishYoutube : finishConnect)(state.startsWith('ball-') ? ball : new Run(env, now), code, state); }
    catch (e) { return notice(env, e instanceof DriveError ? e.message : 'Connecting failed. Try again.', 400); }
    return Response.redirect(`${env.SITE_URL || env.WORKER_URL}/upload`, 302);
  }
  if (path === '/upload/oauth/x/start') { // X is for gaming only
    if (!await loggedIn(req, env)) return notice(env, 'Log in on the upload page first.', 401);
    try { return Response.redirect(await xConnectUrl(new Run(env, now)), 302); } catch (e) { return notice(env, (e as Error).message, 400); }
  }
  if (path === '/upload/oauth/x/callback') {
    const code = url.searchParams.get('code');
    if (!code) return notice(env, 'The X sign-in was cancelled. You can close this tab.', 400);
    try { await xFinishConnect(new Run(env, now), code, url.searchParams.get('state') ?? ''); }
    catch (e) { return notice(env, e instanceof SocialError ? e.message : 'Connecting failed. Try again.', 400); }
    return notice(env, `X is connected as @${env.X_USERNAME}. You can close this tab.`, 200);
  }
  if (path === '/upload' || path === '/upload/') {
    const page = await env.ASSETS.fetch(new URL('/upload/index.html', url));
    return new Response(page.body, { status: page.status, headers: pageHeaders(env) });
  }
  return new Response('Not found', { status: 404 });
}

export default {
  fetch: handle,
  async scheduled(event, main) {
    const now = event.scheduledTime, football = event.cron !== GAMING_CRON;
    if (event.cron === STATS_CRON) { // Its own run, so it never takes requests away from posting
      const g = new Run(main, now, 26, 30); await facebookPosts(g); await statsLane(g); await countReads(g);
      if (main.DB_FOOTBALL) {
        const ball = spaceEnv(main, 'football'), b = new Run(ball, now, 12, 14); await statsLane(b, { pages: 3, curves: 3 }); await countReads(b);
        // With what is left of the free plan's 50, a few to spare as a page takes more than one. Not enough left: next hour
        const ext = 44 - g.ext - b.ext, sql = 42 - g.sql - b.sql;
        if (ext > 3 && sql > 3) { const c = new Run(ball, now, ext, sql); await channelLane(c); await countReads(c); }
      }
      return;
    }
    if (event.cron === SOCIAL_CRON) { const s = new Run(main, now, 42, 40); try { await socialLane(s); } finally { await countReads(s); } return; } // A step can take a few more than it may start with
    if (football && !main.DB_FOOTBALL) return;
    const env = spaceEnv(main, football ? 'football' : 'gaming');
    if (!football) try { await respread(new Run(env, now)); } catch (e) { console.error('respread:', (e as Error).message); } // One night only, see oneoff.ts
    // Separate lanes: slow Drive answers never delay a post
    const publish = new Run(env, now, 20, 24), files = new Run(env, now, 18, 16), yt = new Run(env, now), tell = new Run(env, now); // Together under the free plan's 50
    const results = await Promise.allSettled([publishLane(publish), filesLane(files), youtubeLane(yt)]);
    // A YouTube upload can take minutes; the runs meanwhile tell what happened, and this one tells the rest
    results.push(...await Promise.allSettled([notifyLane(tell)]));
    const ext = publish.ext + files.ext + yt.ext + tell.ext;
    await countReads(publish, files, yt, tell).catch(e => console.error('reads:', (e as Error).message));
    if (ext) console.log(`run: ${ext} requests, ${publish.sql + files.sql + yt.sql + tell.sql} queries`);
    for (const r of results) if (r.status === 'rejected') console.error('lane failed:', (r.reason as Error)?.message);
    if (new Date(now).getUTCHours() === 4 && new Date(now).getUTCMinutes() === 0) {
      await env.DB.batch(['events', 'notices'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE at < ?`).bind(now - 30 * 86_400_000)));
    }
    if (results.some(r => r.status === 'rejected')) throw new Error(`A lane failed${isDry(env) ? ' (dry run)' : ''}`);
  },
} satisfies ExportedHandler<Env>;
