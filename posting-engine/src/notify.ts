// What Diez hears about on the phone: one message when every version of a new video is out, and what goes wrong. Reposts, trials and the rest only go in the Updates list.
import { DAY, FB_DELAY, HOUR, Lock, MIN, home, isDry, putSetting, type PostRow, type Run } from './env.ts';
import { UserError, videoTitle } from './schedule.ts';
import { goodDevice, push, pushKeys, type Device } from './push.ts';
import { isRemake, stem } from './rules.ts';
import { toSpain } from './time.ts';

/** The report goes out as soon as every post is done, or this long after the last one was due. */
export const REPORT_AFTER = 10 * MIN;
/** Facebook and YouTube only start when the best version is picked, and an upload takes minutes: wait up to this long for them. */
const REPORT_PATIENCE = 20 * MIN;
/** Posts this close together belong together: a video queued in parts is one message. */
const NEXT_SOON = 45 * MIN;
const MAX_DEVICES = 3;
/** Push requests in one run, so everything together stays under the free plan's 50. */
const MAX_PUSHES = 6;

const LABEL = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' };
type Platform = PostRow['platform'];
type Named = { version: number | null; file_name: string };
const list = (a: string[]) => a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`;
const called = (p: Named) => p.version ? `Version ${p.version}` : stem(p.file_name);
const versions = (ps: Named[]) => ps.length === 1 || ps.some(p => !p.version) ? list(ps.map(called)) : `Versions ${list(ps.map(p => String(p.version)))}`;
/** A repost or a trial reel: nobody needs to hear that it went out. "BAGGIO RE", "MARCINIAK REMAKE", or queued with "post again" (its key ends in the time). */
const isAgain = (p: { file_name: string; trial: number; unique_key: string }) => p.trial === 1 || isRemake(p.file_name) || /\sremake$/i.test(stem(p.file_name).trim()) || /(^|:)ig:[^:]+:\d+$/.test(p.unique_key);
const groupBy = <T>(all: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of all) m.set(key(x), [...m.get(key(x)) ?? [], x]); return [...m.values()]; };

interface Notice { kind: 'live' | 'bad' | 'report'; title: string; body: string; batch: string | null; quiet?: boolean }
interface Fresh extends Named { id: string; trial: number; unique_key: string; batch_id: string; platform: Platform; status: string; error: string | null; video_name: string; live: number; total: number; left: number; reported: number; warned: number }

const BUSY = "('scheduled', 'preparing', 'ready', 'publishing')";
const FRESH = `
  SELECT p.id, p.batch_id, p.platform, p.version, p.file_name, p.trial, p.unique_key, p.status, p.error, b.video_name, b.reported,
    p.status <> 'posted' AND EXISTS (SELECT 1 FROM notices n WHERE n.batch_id = p.batch_id AND n.kind = 'bad')
      AND (SELECT COUNT(*) FROM posts x WHERE x.batch_id = p.batch_id AND +x.platform = p.platform AND x.status IN ('failed', 'blocked')) > 1 AS warned,
    (SELECT COUNT(*) FROM posts x WHERE x.batch_id = p.batch_id AND +x.platform = p.platform AND x.status = 'posted') AS live,
    (SELECT COUNT(*) FROM posts x WHERE x.batch_id = p.batch_id AND +x.platform = p.platform AND x.status NOT IN ('cancelled', 'skipped')) AS total,
    (SELECT COUNT(*) FROM posts x WHERE x.batch_id = p.batch_id AND (+x.platform = 'instagram') = (p.platform = 'instagram') AND x.status IN ${BUSY}) AS left
  FROM posts p JOIN batches b ON b.id = p.batch_id
  WHERE p.told IS NOT p.status AND p.status IN ('posted', 'failed', 'blocked') AND p.dry_run = ? ORDER BY p.due_at LIMIT 60`;

/**
 * Quiet: a live post, unless it is the last one of a new video on Instagram that came too late for its report. Also another failure in a batch that already warned
 * (its report tells those together). nameOf: what a batch is called. ahead: more versions of this video are still to come.
 */
function news(fresh: Fresh[], nameOf: (p: Fresh) => string, ahead: (p: Fresh) => boolean): Notice[] {
  return groupBy(fresh, p => `${p.batch_id} ${p.platform} ${p.status === 'posted'} ${p.status === 'posted' ? '' : p.error}`).map(g => {
    const [p] = g, covered = p.reported < (p.platform === 'instagram' ? 1 : 2), on = LABEL[p.platform], last = !covered && !p.left;
    const count = p.total > 1 ? ` ${p.live} of ${p.total} are out.` : '';
    if (p.status !== 'posted') return { kind: 'bad', title: `Failed on ${on}: ${p.video_name}`, body: `${versions(g)}: ${p.error ?? 'It did not go out.'}${last ? count : ''}`, batch: p.batch_id, quiet: covered && p.platform === 'instagram' && Boolean(p.warned) };
    if (!last) return { kind: 'live', title: `Live on ${on}: ${p.video_name}`, body: `${versions(g)} just went live.${count}`, batch: p.batch_id, quiet: true };
    const all = p.live === p.total;
    return {
      kind: 'report', title: `${nameOf(p)}: ${p.total === 1 ? 'it is' : all ? `all ${p.total} are` : `${p.live} of ${p.total} are`} live on ${on} ${all ? '✅' : '⚠️'}`,
      body: all ? `Everything went out on ${on}.` : 'The rest did not go out.', batch: p.batch_id, quiet: p.platform !== 'instagram' || g.every(isAgain) || ahead(p),
    };
  });
}

interface Open { id: string; video_name: string; reported: number; ig: number; ig_due: number | null; ig_busy: number; waiting: number; other: number; other_due: number | null; other_busy: number }
const open = (from: string) => `
  SELECT b.id, b.video_name, b.reported,
    SUM(p.platform = 'instagram' AND p.status <> 'cancelled') AS ig,
    MAX(CASE WHEN p.platform = 'instagram' AND p.status <> 'cancelled' THEN p.due_at END) AS ig_due,
    SUM(p.platform = 'instagram' AND p.status IN ${BUSY}) AS ig_busy,
    SUM(p.platform <> 'instagram' AND p.status = 'waiting') AS waiting,
    SUM(p.platform <> 'instagram' AND p.status NOT IN ('waiting', 'cancelled', 'skipped')) AS other,
    MAX(CASE WHEN p.platform <> 'instagram' AND p.status NOT IN ('cancelled', 'skipped') THEN p.due_at END) AS other_due,
    SUM(p.platform <> 'instagram' AND p.status IN ${BUSY}) AS other_busy
  FROM ${from} CROSS JOIN posts p ON p.batch_id = b.id WHERE b.reported < 2 AND b.dry_run = ?1 GROUP BY b.id`;
/** Every batch without a full report: also what is queued for the coming weeks, so this one runs once an hour. */
const OPEN = open('batches b INDEXED BY batches_open');
/** Every minute: only the batches with a post around now, looked up by due time. Reading the whole queue each minute used up half the free database's day (29 December 2026). */
const OPEN_NOW = open(`(SELECT DISTINCT batch_id FROM posts WHERE status IN ('posted', 'failed', 'blocked', 'cancelled', 'scheduled', 'preparing', 'ready', 'publishing') AND due_at BETWEEN ?2 AND ?3) n
    CROSS JOIN batches b ON b.id = n.batch_id`);

type Row = Named & { trial: number; unique_key: string; platform: Platform; status: string; error: string | null; published_at: number | null };

interface Near extends Row { batch_id: string; video_name: string; due_at: number }
/** Instagram's posts around now, to see what belongs together. */
const NEAR = `
  SELECT p.batch_id, b.video_name, p.platform, p.version, p.file_name, p.trial, p.unique_key, p.status, p.error, p.published_at, p.due_at FROM posts p JOIN batches b ON b.id = p.batch_id
  WHERE p.status IN ('posted', 'failed', 'blocked', 'scheduled', 'preparing', 'ready', 'publishing') AND p.due_at BETWEEN ? AND ? AND +p.platform = 'instagram' AND p.dry_run = ?`;

/** Every version still to go out on Instagram, however far ahead, of these videos. Reads the queue, so only when a new video might be complete. */
const AHEAD = `
  SELECT p.batch_id, b.video_name, p.file_name, p.trial, p.unique_key FROM posts p JOIN batches b ON b.id = p.batch_id
  WHERE p.status IN ${BUSY} AND +p.platform = 'instagram' AND p.dry_run = ? AND b.video_name IN (SELECT value FROM json_each(?))`;

/** When every Instagram post is done. */
export function instagramReport(name: string, all: Row[]): Omit<Notice, 'batch'> {
  const ig = all.filter(p => p.platform === 'instagram' && p.status !== 'cancelled'), next = all.filter(p => p.platform !== 'instagram' && p.status === 'waiting');
  const live = ig.filter(p => p.status === 'posted'), bad = ig.filter(p => ['failed', 'blocked'].includes(p.status)), open = ig.filter(p => !live.includes(p) && !bad.includes(p));
  const last = Math.max(...live.map(p => p.published_at ?? 0));
  return {
    kind: 'report',
    title: live.length === ig.length ? `${name}: ${ig.length > 1 ? `all ${ig.length} are` : 'it is'} live ✅` : bad.length ? `${name}: ${bad.length} of ${ig.length} failed ⚠️` : `${name}: ${live.length} of ${ig.length} live so far`,
    body: [
      live.length < ig.length ? `${live.length} of ${ig.length} are live on Instagram.` : 'Everything went out on Instagram.',
      ...groupBy(bad, p => p.error ?? '').map(g => `${versions(g)} failed: ${g[0].error ?? 'no reason given'}`),
      open.length > 0 && `${versions(open)} ${open.length > 1 ? 'are' : 'is'} still on the way.`,
      next.length > 0 && live.length > 0 && !open.length && `The best one goes to ${list(next.map(p => LABEL[p.platform]))} at ${toSpain(last + FB_DELAY).slice(11)}.`,
    ].filter(Boolean).join(' '),
  };
}

/** When Facebook and YouTube should be done too. */
export function finalReport(name: string, all: Row[]): Omit<Notice, 'batch'> {
  const other = all.filter(p => p.platform !== 'instagram' && !['cancelled', 'skipped'].includes(p.status));
  const live = other.filter(p => p.status === 'posted'), bad = other.filter(p => ['failed', 'blocked'].includes(p.status)), open = other.filter(p => !live.includes(p) && !bad.includes(p));
  return {
    kind: 'report',
    title: bad.length ? `${name}: ${list([...new Set(bad.map(p => LABEL[p.platform]))])} failed ⚠️` : open.length ? `${name}: ${list([...new Set(open.map(p => LABEL[p.platform]))])} is taking longer` : `${name}: all done ✅`,
    body: [
      // One version everywhere reads as one line; else each platform says how many it got (YouTube gets every version)
      ...(new Set(live.map(p => p.file_name)).size > 1
        ? groupBy(live, p => p.platform).map(g => `${g.length > 1 ? `${g.length} versions are` : `${called(g[0])} is`} live on ${LABEL[g[0].platform]}.`)
        : live.length > 0 ? [`${called(live[0])} is live on ${list(live.map(p => LABEL[p.platform]))}.`] : []),
      ...bad.map(p => `${LABEL[p.platform]} failed: ${p.error ?? 'no reason given'}`),
      open.length > 0 && `${list([...new Set(open.map(p => LABEL[p.platform]))])} is still working on it. You hear when it is live.`,
    ].filter(Boolean).join(' '),
  };
}

const PROBLEMS: Record<string, string> = { paused: 'Posting has stopped', drive_error: 'Google Drive needs you', youtube_error: 'YouTube needs you' };

/** Runs every minute after the posts. First everything is written down, then sent, so nothing gets lost or told twice. */
export async function notifyLane(run: Run) {
  const dry = isDry(run.env) ? 1 : 0, { now } = run;
  const [fresh, open, settings] = [
    await run.all<Fresh>(FRESH, dry), now % HOUR < MIN ? await run.all<Open>(OPEN, dry) : await run.all<Open>(OPEN_NOW, dry, now - 2 * HOUR, now + 30 * MIN),
    new Map((await run.all<{ key: string; value: string }>(`SELECT key, value FROM settings WHERE value <> '' AND key IN ('told_problems', ${Object.keys(PROBLEMS).map(k => `'${k}'`).join()})`)).map(s => [s.key, s.value])),
  ];
  const first = open.filter(b => b.reported === 0 && (!b.ig || !b.ig_busy || b.ig_due! + REPORT_AFTER <= now));
  const final = open.filter(b => b.reported === 1 && !b.waiting && (!b.other || !b.other_busy || b.other_due! + REPORT_PATIENCE <= now));
  const told = (settings.get('told_problems') ?? '').split(',').filter(Boolean), wrong = Object.keys(PROBLEMS).filter(k => settings.has(k));

  const done = fresh.filter(p => p.status === 'posted' && !p.left && p.reported === 2);

  if (fresh.length || first.length || final.length || wrong.join() !== told.join()) {
    const lock = new Lock(run, 'notify', 2 * MIN);
    if (!await lock.acquire()) return;
    try {
      const rows = first.length || final.length || done.length ? await run.all<Row & { batch_id: string }>(
        'SELECT batch_id, platform, version, file_name, trial, unique_key, status, error, published_at FROM posts WHERE batch_id IN (SELECT value FROM json_each(?)) ORDER BY version, due_at', JSON.stringify([...new Set([...first.map(b => b.id), ...final.map(b => b.id), ...done.map(p => p.batch_id)])])) : [];
      const of = (b: Open) => rows.filter(r => r.batch_id === b.id);
      // A YouTube batch is called after its Drive folder, which can hold many videos: the files say which one it is
      const nameOf = (p: Fresh) => {
        const mine = rows.filter(r => r.batch_id === p.batch_id && r.status !== 'cancelled'), names = new Set(mine.map(r => videoTitle(run.env, r.file_name)));
        return names.size === 1 && mine.every(r => r.platform === 'youtube') ? [...names][0] : p.video_name;
      };
      const near = fresh.length || first.length ? await run.all<Near>(NEAR, now - 3 * HOUR, now + NEXT_SOON, dry) : [];
      const coming = near.filter(p => !['posted', 'failed', 'blocked'].includes(p.status) && p.due_at >= now - REPORT_AFTER);
      const isNew = (b: Open) => of(b).some(p => p.platform === 'instagram' && p.status !== 'cancelled' && !isAgain(p));
      const maybe = [...first.filter(isNew), ...fresh.filter(p => p.status === 'posted' && p.platform === 'instagram' && !p.left && p.reported > 0 && !isAgain(p))].map(x => x.video_name);
      const toCome = maybe.length ? (await run.all<Near>(AHEAD, dry, JSON.stringify([...new Set(maybe)]))).filter(p => !isAgain(p)) : [];
      const ahead = (id: string, name: string) => toCome.some(p => p.batch_id !== id && p.video_name === name);
      const igReport = (b: Open, i: number): Notice => {
        const mine = near.filter(p => p.batch_id === b.id), start = Math.min(...mine.map(p => p.due_at)) - NEXT_SOON;
        const isFresh = isNew(b), same = (id: string, name: string, again: boolean) => id !== b.id && name === b.video_name && again !== isFresh; // A repost of it is not a part of it
        const parts = near.filter(p => same(p.batch_id, p.video_name, isAgain(p)) && p.due_at >= start && !coming.includes(p));
        const more = coming.some(p => same(p.batch_id, p.video_name, isAgain(p))) || first.slice(i + 1).some(o => o.ig && same(o.id, o.video_name, !isNew(o)));
        const failed = [...mine, ...parts].filter(p => ['failed', 'blocked'].includes(p.status)).length;
        return { ...instagramReport(b.video_name, [...of(b), ...parts].sort((x, y) => (x.version ?? 0) - (y.version ?? 0))), batch: b.id, quiet: more || (failed < 2 && (!isFresh || b.ig_busy > 0 || ahead(b.id, b.video_name))) };
        // Two or more failures are always told. One was told when it happened. Still busy: its last post tells it
      };
      const notices: Notice[] = [
        ...wrong.filter(k => !told.includes(k)).map(k => ({ kind: 'bad' as const, title: PROBLEMS[k], body: settings.get(k)!, batch: null })),
        ...news(fresh, nameOf, p => ahead(p.batch_id, p.video_name)),
        ...first.flatMap((b, i) => b.ig ? [igReport(b, i)] : []),
        ...final.filter(b => b.other).map(b => ({ ...finalReport(b.video_name, of(b)), batch: b.id, quiet: true })), // Failures were told when they happened, and what is still uploading is told when it is all live
      ];
      await run.batch([
        ...notices.map(n => run.stmt('INSERT INTO notices (at, kind, title, body, batch_id, sent_at) VALUES (?, ?, ?, ?, ?, ?)', now, n.kind, n.title, n.body.slice(0, 600), n.batch, n.quiet ? now : null)),
        run.stmt("UPDATE posts SET told = j.value ->> 's' FROM json_each(?) j WHERE posts.id = j.value ->> 'id'", JSON.stringify(fresh.map(p => ({ id: p.id, s: p.status })))),
        run.stmt('UPDATE batches SET reported = j.value ->> 1 FROM json_each(?) j WHERE batches.id = j.value ->> 0', JSON.stringify([...first.map(b => [b.id, b.ig ? 1 : 2]), ...final.map(b => [b.id, 2])])),
        putSetting(run, 'told_problems', wrong.join()),
      ]);
    } finally { await lock.release(); }
  }
  await deliver(run);
}

async function deliver(run: Run) {
  if (!await run.first('SELECT 1 FROM notices WHERE sent_at IS NULL AND at > ?', run.now - 2 * HOUR)) return;
  const phones = home(run); // Football tells the same phones
  const devices = await phones.all<Device>('SELECT endpoint, p256dh, auth FROM devices ORDER BY created_at DESC LIMIT ?', MAX_DEVICES);
  // Claimed before sending: two runs at once never send the same one. Problems go first.
  const todo = await run.all<{ id: number; kind: string; title: string; body: string; batch_id: string | null; tries: number }>(
    `UPDATE notices SET sent_at = ?1 WHERE id IN (SELECT id FROM notices WHERE sent_at IS NULL AND at > ?2 ORDER BY kind <> 'bad', id LIMIT ?3)
     RETURNING id, kind, title, body, batch_id, tries`, run.now, run.now - 2 * HOUR, devices.length ? Math.floor(MAX_PUSHES / devices.length) : 50);
  if (!devices.length || !todo.length) return;
  const keys = await pushKeys(phones), after: D1PreparedStatement[] = [], seen: D1PreparedStatement[] = [];
  const ball = run.env.SPACE === 'football';
  for (const n of todo.sort((a, b) => a.id - b.id)) {
    const message = { kind: n.kind, title: ball ? `⚽ ${n.title}` : n.title, body: n.body, url: n.batch_id && !ball ? `/upload#video=${n.batch_id}` : '/upload#home', tag: n.kind === 'live' ? `live-${n.batch_id}` : `n${n.id}` };
    const sent = await Promise.all(devices.map(d => push(run, keys, d, message)));
    sent.forEach((r, i) => seen.push(r.state === 'gone' ? phones.stmt('DELETE FROM devices WHERE endpoint = ?', devices[i].endpoint)
      : r.state === 'ok' ? phones.stmt('UPDATE devices SET last_ok = ?, error = NULL WHERE endpoint = ?', run.now, devices[i].endpoint)
      : phones.stmt('UPDATE devices SET error = ? WHERE endpoint = ?', r.error!.slice(0, 300), devices[i].endpoint)));
    if (sent.some(r => r.state === 'failed')) console.error('push:', sent.find(r => r.error)!.error);
    if (sent.every(r => r.state === 'failed') && n.tries < 4) after.push(run.stmt('UPDATE notices SET sent_at = NULL, tries = tries + 1 WHERE id = ?', n.id));
  }
  if (after.length) await run.batch(after);
  await phones.batch(seen);
}

/** Something small, said once and not kept in the list. */
export async function tellPhones(run: Run, message: object) {
  const devices = await run.all<Device>('SELECT endpoint, p256dh, auth FROM devices ORDER BY created_at DESC LIMIT ?', MAX_DEVICES);
  if (!devices.length) return;
  const keys = await pushKeys(run);
  await Promise.all(devices.map(d => push(run, keys, d, message)));
}

// ---- The app's side ----
export async function pushState(run: Run) {
  return {
    key: (await pushKeys(run)).pub,
    devices: await run.all('SELECT endpoint, name, last_ok, error FROM devices ORDER BY created_at DESC'),
  };
}
export async function addDevice(run: Run, d: Partial<Device>, name: unknown) {
  if (!goodDevice(run, d)) throw new UserError('This phone\'s push address is not one we know. Update iOS and try again.');
  await run.batch([
    run.stmt(`INSERT INTO devices (endpoint, p256dh, auth, name, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, error = NULL`, d.endpoint, d.p256dh, d.auth, String(name ?? 'Phone').slice(0, 40), run.now),
    run.stmt('DELETE FROM devices WHERE endpoint NOT IN (SELECT endpoint FROM devices ORDER BY created_at DESC LIMIT ?)', MAX_DEVICES),
  ]);
}
export const removeDevice = (run: Run, endpoint: unknown) => run.exec('DELETE FROM devices WHERE endpoint = ?', String(endpoint));
export async function testPush(run: Run, endpoint: unknown) {
  const d = await run.first<Device>('SELECT endpoint, p256dh, auth FROM devices WHERE endpoint = ?', String(endpoint));
  if (!d) throw new UserError('Turn notifications on first.');
  const r = await push(run, await pushKeys(run), d, { kind: 'test', title: 'Notifications work ✅', body: 'You hear from me once when every version of a new video is out, and when something goes wrong.', url: '/upload#home', tag: 'test' });
  if (r.state === 'gone') await removeDevice(run, d.endpoint);
  if (r.state !== 'ok') throw new UserError(`It could not be sent: ${r.error ?? 'this phone turned notifications off'}`);
}
export const recentNotices = (run: Run) => run.all('SELECT id, at, kind, title, body, batch_id FROM notices WHERE at > ? ORDER BY id DESC LIMIT 60', run.now - 7 * DAY);
