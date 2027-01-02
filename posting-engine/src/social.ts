// X posts and Facebook picture sets: what the connector calls, and the lane that sends them. Its own cron line, so it has its own
// allowance of requests and can't hold up a Reel. Files come straight from Drive; an upload that doesn't fit in one run goes on in the next.
import { DAY, getSetting, isDry, isFootball, Lock, MIN, putSetting, RATE_WAIT, type Run } from './env.ts';
import { assertId, download, DriveError, fileMeta } from './drive.ts';
import { graphPost, MetaError, pageToken } from './meta.ts';
import { facebookCaption } from './platforms/facebook.ts';
import { SocialError, xPicture, xPost, xReady, xToken, xVerify, xVideo, type Media, type Prepared } from './platforms/x.ts';
import { checkVideo, UserError } from './schedule.ts';
import { parseSpain, toSpain } from './time.ts';

type Where = 'x' | 'facebook';
interface Row {
  id: string; platform: Where; text: string; media: string; due_at: number; status: string; prepared: string | null; prepared_at: number | null; tries: number;
}
const LABEL = { x: 'X', facebook: 'Facebook' };
/** Start handing files over this long before the slot. */
const LEAD = 40 * MIN;
/** Too late to go out. */
const LATE = 30 * MIN;
/** Both keep unused uploads for about 24 hours. */
const KEEP = 22 * 60 * MIN;
/** Our own ceiling per Spanish day, against a mistake that costs money or the account. */
const PER_DAY = { x: 60, facebook: 15 };
const MAX_FILES = { x: 20, facebook: 10 };
const MAX_PICTURE = 5_000_000;
const ALIVE = "(attempted_at IS NOT NULL OR status NOT IN ('failed', 'cancelled'))";
/** X bills a post with a link more than ten times as much, and turns "diez.gg" into one by itself. */
export const hasLink = (text: string) => /https?:\/\/|www\.|(^|[^\p{L}\p{N}@_.-])[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|gg|net|org|io|tv|co|me|app|dev|be|ly|uk|es|ai|xyz|info|link|shop|store)(?![\p{L}\p{N}_])/iu.test(text);

// ---- Scheduling ----
export interface SocialInput { items: { platform: Where; at: string; text?: string; files?: string[]; again?: boolean }[] }

export async function socialSchedule(run: Run, input: SocialInput) {
  if (isFootball(run.env)) throw new UserError('X and Facebook picture sets are for gaming only.');
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length || items.length > 60) throw new UserError('Send 1 to 60 posts.');
  const ids = [...new Set(items.flatMap(i => i.files ?? []).map(assertId))];
  if (ids.length > 35) throw new UserError('That is more than 35 files. Send the posts in smaller parts.'); // Each file is a question to Drive
  const problems: string[] = [], files = new Map<string, Media>();
  let videos = 0;
  for (let i = 0; i < ids.length; i += 6) await Promise.all(ids.slice(i, i + 6).map(async id => {
    let f: Awaited<ReturnType<typeof fileMeta>>;
    try { f = await fileMeta(run, id); } catch (e) { if (e instanceof DriveError && e.auth) throw e; problems.push(`File ${id}: ${(e as Error).message}`); return; }
    const size = Number(f.size ?? 0), isVideo = f.mimeType.startsWith('video/');
    if (f.trashed || !size || !f.md5Checksum) problems.push(`${f.name}: it is in the bin, empty or still uploading.`);
    else if (!isVideo && !['image/jpeg', 'image/png'].includes(f.mimeType)) problems.push(`${f.name}: not a JPG, PNG or video.`);
    else if (!isVideo && size > MAX_PICTURE) problems.push(`${f.name}: over 5 MB.`);
    else if (isVideo) {
      if (++videos > 4) { problems.push('At most 4 videos in one go.'); return; }
      const { info } = await checkVideo(run, f);
      if (!info) problems.push(`${f.name}: can't be read as a video.`);
      else if (size > 512_000_000 || info.duration > 1200) problems.push(`${f.name}: X takes videos up to 512 MB and 20 minutes.`);
    }
    files.set(id, { id, name: f.name, mime: f.mimeType, size, md5: f.md5Checksum ?? '' });
  }));

  const dry = isDry(run.env) ? 1 : 0;
  const rows = items.map((it, n) => {
    const at = `Post ${n + 1}`, text = String(it.text ?? '').trim(), media = (it.files ?? []).map(id => files.get(id)!).filter(Boolean);
    const clip = media.some(m => m.mime.startsWith('video/'));
    let due = 0;
    try { due = parseSpain(String(it.at).replace(' ', 'T')); } catch (e) { problems.push(`${at}: ${(e as Error).message}`); }
    if (due && due < run.now + (clip ? 20 : 5) * MIN) problems.push(`${at}: that time is ${clip ? 'less than 20' : 'less than 5'} minutes away or in the past.`);
    if (!LABEL[it.platform]) { problems.push(`${at}: platform is x or facebook.`); return null; }
    if (!text && !media.length) problems.push(`${at}: it is empty.`);
    if (it.platform === 'facebook' && (clip || !media.length)) problems.push(`${at}: only pictures go to Facebook this way. Videos go as Reels.`);
    if (clip && media.length > 1) problems.push(`${at}: a video goes alone.`);
    if (media.length > MAX_FILES[it.platform]) problems.push(`${at}: at most ${MAX_FILES[it.platform]} pictures on ${LABEL[it.platform]}.`);
    if (it.platform === 'x' && hasLink(text)) problems.push(`${at}: there is a link or web address in the text. X charges $0.20 instead of $0.015 for that, so leave it out.`);
    if (text.length > 4000) problems.push(`${at}: the text is over 4,000 characters.`);
    const same = media.length ? media.map(m => m.md5).sort().join('+') : `text:${text.toLowerCase()}`;
    return { id: crypto.randomUUID(), platform: it.platform, text, media: JSON.stringify(media), key: `${dry ? 'dry:' : ''}${it.platform}:${same}${it.again ? `:${due}` : ''}`, due, n };
  }).filter(r => r !== null);

  const seen = new Map<string, number>();
  for (const r of rows) { if (seen.has(r.key)) problems.push(`Post ${r.n + 1}: the same as post ${seen.get(r.key)! + 1}.`); seen.set(r.key, r.n); }
  for (const u of await run.all<{ unique_key: string; due_at: number; status: string }>(
    `SELECT unique_key, due_at, status FROM social_posts WHERE ${ALIVE} AND unique_key IN (SELECT value FROM json_each(?))`, JSON.stringify(rows.map(r => r.key))))
    problems.push(`Post ${seen.get(u.unique_key)! + 1}: these files are already ${u.status === 'posted' ? 'posted' : 'in the queue'} (${toSpain(u.due_at).replace('T', ' ')}).`);
  if (!problems.length) problems.push(...await tooMany(run, dry, rows));
  if (problems.length) throw new UserError([...new Set(problems)]);

  try {
    await run.batch(rows.map(r => run.stmt(`INSERT INTO social_posts (id, platform, text, media, unique_key, due_at, status, dry_run, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`, r.id, r.platform, r.text, r.media, r.key, r.due, dry, run.now)));
  } catch (e) { if (/UNIQUE/.test((e as Error).message)) throw new UserError('One of these was just scheduled by someone else. Look at the list first.'); throw e; }
  return { scheduled: rows.map(r => ({ id: r.id, platform: r.platform, at: toSpain(r.due) })) };
}

async function tooMany(run: Run, dry: number, rows: { platform: Where; due: number }[], not = '') {
  const from = Math.min(...rows.map(r => r.due)) - DAY, to = Math.max(...rows.map(r => r.due)) + DAY, count = new Map<string, number>();
  const there = await run.all<{ platform: Where; due_at: number }>(`SELECT platform, due_at FROM social_posts WHERE due_at BETWEEN ? AND ? AND dry_run = ? AND id <> ? AND ${ALIVE}`, from, to, dry, not);
  for (const r of [...there.map(p => ({ platform: p.platform, due: p.due_at })), ...rows]) { const k = `${r.platform} ${toSpain(r.due).slice(0, 10)}`; count.set(k, (count.get(k) ?? 0) + 1); }
  const mine = new Set(rows.map(r => `${r.platform} ${toSpain(r.due).slice(0, 10)}`));
  return [...mine].filter(k => count.get(k)! > PER_DAY[k.split(' ')[0] as Where]).map(k => { const [p, day] = k.split(' ') as [Where, string]; return `${day} would get ${count.get(k)} posts on ${LABEL[p]}. Our own ceiling is ${PER_DAY[p]} a day.`; });
}

export async function socialList(run: Run) {
  const posts = await run.all<Row & { permalink: string | null; published_at: number | null; error: string | null }>(
    `SELECT id, platform, text, media, due_at, status, permalink, published_at, error FROM social_posts WHERE due_at > ? AND status <> 'cancelled' ORDER BY due_at LIMIT 1000`, run.now - 3 * DAY);
  return {
    now: run.now, dry: isDry(run.env), x: { ready: await xReady(run), error: await getSetting(run, 'x_error') }, paused: await getSetting(run, 'paused'),
    posts: posts.map(p => ({ ...p, media: (JSON.parse(p.media) as Media[]).map(m => m.name) })),
  };
}

/** Does the sign-in work, and is it the right account? Posts nothing. */
export async function xCheck(run: Run) {
  if (!await xReady(run)) throw new UserError(run.env.X_CLIENT_ID && run.env.X_CLIENT_SECRET ? `X is not connected yet. Open ${run.env.SITE_URL}/upload/oauth/x/start` : 'The X keys are not in Diez Studio yet.');
  try { await xVerify(run); } catch (e) { throw new UserError((e as Error).message); }
  await run.exec("DELETE FROM settings WHERE key = 'x_error'");
  return { account: run.env.X_USERNAME };
}

export async function socialCancel(run: Run, ids: unknown) {
  const list = JSON.stringify(Array.isArray(ids) ? ids.map(String) : []);
  return { cancelled: (await run.all<{ id: string }>("UPDATE social_posts SET status = 'cancelled' WHERE status = 'scheduled' AND id IN (SELECT value FROM json_each(?)) RETURNING id", list)).map(r => r.id) };
}

/** Another time, or another go for one that certainly did not go out. */
export async function socialMove(run: Run, id: unknown, at: unknown) {
  let due: number;
  try { due = parseSpain(String(at).replace(' ', 'T')); } catch (e) { throw new UserError((e as Error).message); }
  if (due < run.now + 5 * MIN) throw new UserError('Pick a time at least 5 minutes from now.');
  const p = await run.first<Row>('SELECT * FROM social_posts WHERE id = ?', String(id));
  if (!p) throw new UserError('That post is not in the list.');
  const full = await tooMany(run, isDry(run.env) ? 1 : 0, [{ platform: p.platform, due }], p.id);
  if (full.length) throw new UserError(full);
  let moved = 0;
  try {
    moved = await run.exec(`UPDATE social_posts SET due_at = ?, status = 'scheduled', error = NULL, next_at = NULL, tries = 0
      WHERE id = ? AND attempted_at IS NULL AND status IN ('scheduled', 'failed')`, due, p.id);
  } catch (e) { if (!/UNIQUE/.test((e as Error).message)) throw e; }
  if (moved !== 1) throw new UserError('That post is already out, or may be. Check the account first.');
}

// ---- The lane ----
export async function socialLane(run: Run) {
  const dry = isDry(run.env), args = [dry ? 1 : 0, run.now + LEAD, run.now];
  const WORK = `SELECT * FROM social_posts WHERE status IN ('scheduled', 'publishing') AND dry_run = ? AND due_at <= ? AND (next_at IS NULL OR next_at <= ?) ORDER BY due_at LIMIT 12`;
  if (!(await run.all<Row>(WORK, ...args)).length) return;
  const lock = new Lock(run, 'social', 12 * MIN); // Longer than a run can take
  if (!await lock.acquire()) return;
  try {
    const stopped = new Set<Where>();
    if (await getSetting(run, 'paused')) stopped.add('facebook'); // Meta is unhappy: leave it alone until Diez presses Resume
    for (const p of await run.all<Row>(WORK, ...args)) {
      if (run.full) break;
      if (p.status === 'publishing') { await unclear(run, p, 'the run stopped halfway'); continue; }
      if (run.now > p.due_at + LATE) { await fail(run, p, await whyLate(run, p)); continue; }
      if (stopped.has(p.platform)) continue;
      try { await step(run, p, dry); }
      catch (e) { if (await handle(run, p, e as Error)) stopped.add(p.platform); }
    }
  } finally { await lock.release(); }
}

const whyLate = async (run: Run, p: Row) => `Missed its slot. ${(p.platform === 'x' ? await getSetting(run, 'x_error') : await getSetting(run, 'paused')) ?? 'The files were not ready in time.'}`;

async function step(run: Run, p: Row, dry: boolean) {
  const media: Media[] = JSON.parse(p.media);
  if (dry) {
    if (p.due_at > run.now) return;
    return done(run, p, { id: `dry_${p.id}`, permalink: null }, `DRY RUN, not sent: ${p.platform} "${p.text}" with ${media.length} files`);
  }
  if (p.platform === 'x') await xToken(run, 20 * MIN); // Longer than a run, so nothing below has to renew it
  let state: Prepared[] = p.prepared && run.now - p.prepared_at! < KEEP ? JSON.parse(p.prepared) : [];
  const started = state.length ? p.prepared_at! : run.now;
  const save = async (i: number, s: Prepared) => { state[i] = s; await run.exec('UPDATE social_posts SET prepared = ?, prepared_at = ? WHERE id = ?', JSON.stringify(state), started, p.id); };
  for (let i = 0; i < media.length; i++) {
    if (state[i]?.done) continue;
    if (run.full) return;
    const m = media[i];
    if (m.mime.startsWith('video/')) {
      if (!state[i]?.id) { // Never send something other than what was scheduled
        const f = await fileMeta(run, m.id);
        if (f.trashed || f.md5Checksum !== m.md5) throw new SocialError(`${m.name} changed in Drive after it was scheduled. Schedule it again.`, 'post');
      }
      state[i] = await xVideo(run, m, state[i] ?? {}, s => save(i, s));
      continue;
    }
    if (state[i]?.id) { state[i] = await xVideo(run, m, { ...state[i], sent: true }, s => save(i, s)); continue; } // X is still working on a picture: ask
    const bytes = await (await download(run, m.id)).arrayBuffer();
    if ([...new Uint8Array(await crypto.subtle.digest('MD5', bytes))].map(x => x.toString(16).padStart(2, '0')).join('') !== m.md5) throw new SocialError(`${m.name} changed in Drive after it was scheduled. Schedule it again.`, 'post');
    await save(i, p.platform === 'x' ? await xPicture(run, m, bytes) : await pagePicture(run, m, bytes));
  }
  if (p.due_at > run.now || run.full || media.some((_, i) => !state[i]?.done)) return;

  // attempted_at is saved BEFORE the call: after it, "did it go out?" is never assumed
  if (await run.exec("UPDATE social_posts SET status = 'publishing', attempted_at = ? WHERE id = ? AND status = 'scheduled' AND due_at <= ?", run.now, p.id, run.now) !== 1) return;
  const ids = media.map((_, i) => state[i].id!);
  let out: { id: string; permalink: string | null };
  try { out = p.platform === 'x' ? await xPost(run, p.text, ids) : await pagePost(run, p.text, ids); }
  catch (e) {
    const err = e as Error;
    if ((err instanceof SocialError && err.kind === 'unclear') || (err instanceof MetaError && err.kind === 'network')) return unclear(run, p, err.message);
    await run.exec("UPDATE social_posts SET status = 'scheduled', attempted_at = NULL WHERE id = ?", p.id); // A clear no: it did not go out
    throw e;
  }
  await done(run, p, out, `${LABEL[p.platform]}: posted "${p.text.slice(0, 80)}"`);
}

async function pagePicture(run: Run, m: Media, bytes: ArrayBuffer): Promise<Prepared> {
  const form = new FormData();
  form.set('source', new File([bytes], m.name, { type: m.mime }));
  form.set('published', 'false');
  return { id: (await graphPost<{ id: string }>(run, await pageToken(run), `${run.env.FB_PAGE_ID}/photos`, form)).id, done: true };
}
async function pagePost(run: Run, text: string, ids: string[]) {
  const { id } = await graphPost<{ id: string }>(run, await pageToken(run), `${run.env.FB_PAGE_ID}/feed`,
    { message: facebookCaption(text), ...Object.fromEntries(ids.map((x, i) => [`attached_media[${i}]`, JSON.stringify({ media_fbid: x })])) });
  return { id, permalink: `https://www.facebook.com/${id}` };
}

/** True: nothing more for this platform in this run. */
async function handle(run: Run, p: Row, e: Error): Promise<boolean> {
  const later = (at: number) => run.exec('UPDATE social_posts SET next_at = ?, error = ? WHERE id = ?', at, e.message.slice(0, 500), p.id);
  if (e instanceof MetaError && e.stopsQueue) {
    await run.batch([putSetting(run, 'paused', `Meta: ${e.message}`), run.event('error', `Queue stopped. ${e.message}`)]);
    return true;
  }
  if (e instanceof SocialError && e.kind === 'stop') {
    if (await getSetting(run, 'x_error') !== e.message) await run.batch([putSetting(run, 'x_error', e.message), run.event('error', e.message), notice(run, 'X needs you', e.message)]);
    return true;
  }
  if ((e instanceof MetaError && e.kind === 'rate') || (e instanceof SocialError && e.kind === 'wait')) { await later(run.now + RATE_WAIT); return true; }
  if (e instanceof DriveError && e.auth) { await run.batch([putSetting(run, 'drive_error', e.message)]); return true; }
  const refused = e instanceof SocialError ? e.kind === 'post' : e instanceof MetaError && e.kind !== 'network';
  if (!refused) { await later(run.now + MIN); return false; } // Nothing was published: again next time, until it is too late
  if (p.tries >= 1) { await fail(run, p, e.message); return false; }
  await run.batch([
    run.stmt('UPDATE social_posts SET tries = tries + 1, prepared = NULL, prepared_at = NULL, next_at = ?, error = ? WHERE id = ?', run.now + MIN, e.message.slice(0, 500), p.id),
    run.event('warn', `${LABEL[p.platform]} "${p.text.slice(0, 60)}": ${e.message}. Trying once more.`),
  ]);
  return false;
}

const notice = (run: Run, title: string, body: string) => run.stmt("INSERT INTO notices (at, kind, title, body) VALUES (?, 'bad', ?, ?)", run.now, title, body.slice(0, 600));
const done = (run: Run, p: Row, out: { id: string; permalink: string | null }, log: string) => run.batch([
  run.stmt("UPDATE social_posts SET status = 'posted', remote_id = ?, permalink = ?, published_at = ?, error = NULL WHERE id = ?", out.id, out.permalink, run.now, p.id),
  run.event('info', log), ...(p.platform === 'x' ? [run.stmt("DELETE FROM settings WHERE key = 'x_error'")] : []),
]);
const fail = (run: Run, p: Row, why: string) => run.batch([
  run.stmt("UPDATE social_posts SET status = 'failed', error = ? WHERE id = ? AND status <> 'cancelled'", why.slice(0, 500), p.id),
  run.event('error', `${LABEL[p.platform]} "${p.text.slice(0, 60)}": ${why}`), notice(run, `Failed on ${LABEL[p.platform]}`, `${p.text.slice(0, 80)}: ${why}`),
]);
/** Never sent again by itself: it may be live. attempted_at stays, so it can't be queued twice either. */
const unclear = (run: Run, p: Row, why: string) => fail(run, p, `It may or may not be live (${why}). Look at the account before posting it again.`);
