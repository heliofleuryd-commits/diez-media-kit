import { FB_LIMIT, IG_LIMIT, DAY, MIN, getSetting, isDry, type PostRow, type Run } from './env.ts';
import { assertId, fileMeta, folderContents, folderName, inspect, readCaption, type DriveFile } from './drive.ts';
import { randomToken } from './crypto.ts';
import type { VideoInfo } from './mp4.ts';
import { checkCaption, checkFacebook, checkInstagram, checkThumb, parseVersion, peak24h, stem } from './rules.ts';
import { parseLondon, peakTimes } from './time.ts';

/** A message for Diez, not a crash. */
export class UserError extends Error {
  readonly problems: string[];
  readonly confirm: boolean;
  constructor(problems: string | string[], confirm = false) {
    const list = [problems].flat();
    super(list.join(' ')); this.problems = list; this.confirm = confirm;
  }
}

const LEAD = 15 * MIN;
const ACTIVE = "(attempted_at IS NOT NULL OR status NOT IN ('failed', 'blocked', 'cancelled', 'skipped'))";
const OPEN = "('waiting', 'scheduled', 'preparing', 'ready')";

// ---- Checking videos ----
export interface Check { info: VideoInfo | null; errors: string[]; warnings: string[]; facebook: string[] }

/** Reads a video's header from Drive and compares it with the platforms' rules. Cached until the file changes. */
export async function checkVideo(run: Run, f: DriveFile): Promise<Check> {
  const old = await run.first<{ md5: string; result: string }>('SELECT md5, result FROM checks WHERE file_id = ?', f.id);
  if (old && old.md5 === f.md5Checksum) return JSON.parse(old.result);
  let info: VideoInfo;
  try { info = await inspect(run, f); }
  catch (e) { return { info: null, errors: [`Can't read this video: ${(e as Error).message}.`], warnings: [], facebook: [] }; }
  const result: Check = { info, ...checkInstagram(Number(f.size), info), facebook: checkFacebook(info) };
  await run.exec('INSERT OR REPLACE INTO checks (file_id, md5, result) VALUES (?, ?, ?)', f.id, f.md5Checksum, JSON.stringify(result));
  return result;
}
export const checkById = async (run: Run, id: unknown) => checkVideo(run, await fileMeta(run, assertId(id)));

type Folder = Awaited<ReturnType<typeof folderContents>>;
/** "FOCUS MODE.jpg" and "FOCUS MODE.txt" belong to every FOCUS MODE version; thumb.jpg and caption.txt to the whole folder. */
const named = (files: DriveFile[], base: string) => base ? files.find(f => stem(f.name).trim().toLowerCase() === base) ?? null : null;
const coverOf = (c: Folder, base: string) => named(c.images, base) ?? c.thumb;
const captionOf = (c: Folder, base: string) => named(c.texts, base) ?? c.caption;

const thumbFor = (video: DriveFile, images: DriveFile[], shared: DriveFile | null) =>
  images.find(i => stem(i.name).toLowerCase() === stem(video.name).toLowerCase() || i.name.toLowerCase() === `${video.name.toLowerCase()}.jpg`) ?? shared;

/** A single unnumbered video counts as v1. */
function withVersions(videos: DriveFile[]) {
  return videos.map(f => {
    const { base, version } = parseVersion(f.name);
    return { f, base, version: version ?? (videos.length === 1 ? 1 : null) };
  }).sort((a, b) => (a.version ?? 999) - (b.version ?? 999));
}

// ---- One folder, for the page: newest uploads first ----
const uploaded = (f: DriveFile) => Date.parse(f.createdTime ?? '') || 0;
export async function folderView(run: Run, id: string) {
  const c = await folderContents(run, id);
  const videos = withVersions(c.videos);
  const prefix = isDry(run.env) ? 'dry:' : '';
  const used = videos.length ? await run.all<{ video_md5: string; status: string; due_at: number; published_at: number | null }>(
    `SELECT video_md5, status, due_at, published_at FROM posts WHERE platform = 'instagram' AND dry_run = ? AND ${ACTIVE}
       AND video_md5 IN (SELECT value FROM json_each(?))`, isDry(run.env) ? 1 : 0, JSON.stringify(videos.map(v => v.f.md5Checksum ?? ''))) : [];
  const onFacebook = new Set((await run.all<{ unique_key: string }>(`SELECT unique_key FROM posts WHERE platform = 'facebook' AND ${ACTIVE} AND substr(unique_key, 1, ?1) = ?2`,
    `${prefix}fb:${id}:`.length, `${prefix}fb:${id}:`)).map(p => p.unique_key.slice(`${prefix}fb:${id}:`.length)));
  const kit = (base: string) => {
    const t = coverOf(c, base);
    return {
      thumb: t && { id: t.id, ...checkThumb({ size: Number(t.size ?? 0), ...t.imageMediaMetadata }) },
      captionId: captionOf(c, base)?.id ?? null, onFacebook: onFacebook.has(base),
    };
  };
  return {
    folders: c.folders.sort((a, b) => uploaded(b) - uploaded(a)).map(f => ({ id: f.id, name: f.name })),
    videos: videos.sort((a, b) => uploaded(b.f) - uploaded(a.f)).map(({ f, base, version }) => ({
      id: f.id, name: f.name, base, version, uploaded: uploaded(f), size: Number(f.size ?? 0),
      ownThumb: thumbFor(f, c.images, null)?.id ?? null,
      used: used.find(u => u.video_md5 === f.md5Checksum) ?? null,
    })),
    kits: Object.fromEntries([...new Set(videos.map(v => v.base))].map(b => [b, kit(b)])),
  };
}

export async function captionView(run: Run, id: string) {
  const caption = await readCaption(run, await fileMeta(run, assertId(id)));
  return { caption, errors: checkCaption(caption) };
}

// ---- Scheduling ----
export interface ScheduleInput {
  folderId: string; items: { fileId: string; trial?: boolean }[];
  startAt: string; gapMinutes?: number;
  /** Use the default peak times from startAt on, instead of a fixed gap. */
  peak?: boolean;
  /** Written on the page. Empty or missing: use the caption file in Drive. */
  caption?: string; autoShift?: boolean; confirm?: boolean;
}

export async function schedule(run: Run, input: ScheduleInput) {
  const { env } = run;
  const dry = isDry(env), prefix = dry ? 'dry:' : '';
  const folderId = assertId(input.folderId);
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) throw new UserError('Tick at least one version.');
  if (items.length > 50) throw new UserError('At most 50 versions at once.');
  const gap = Number(input.gapMinutes);
  if (!input.peak && (!Number.isInteger(gap) || gap < 1 || gap > 1440)) throw new UserError('The gap must be 1 to 1440 minutes.');
  let start: number;
  try { start = parseLondon(String(input.startAt)); } catch (e) { throw new UserError((e as Error).message); }
  if (start < run.now + LEAD) throw new UserError('The first post must be at least 15 minutes from now, so the videos can be prepared.');
  if (start > run.now + 180 * DAY) throw new UserError('The first post is more than 6 months away.');

  const c = await folderContents(run, folderId);
  const name = await folderName(run, folderId);
  const all = withVersions(c.videos);
  const picked = all.filter(v => items.some(i => i.fileId === v.f.id));
  if (picked.length !== new Set(items.map(i => i.fileId)).size) throw new UserError('Some ticked files are no longer in this folder. Reload it.');

  const problems: string[] = [];
  const base = picked[0].base, words = captionOf(c, base), cover = coverOf(c, base);
  const written = typeof input.caption === 'string' ? input.caption.replace(/\r\n?/g, '\n').trim() : '';
  if (!words && !written) problems.push(`No caption: ${base.toUpperCase() || 'caption'}.txt or caption.txt is missing from this folder.`);
  const caption = written || (words ? await readCaption(run, words) : '');
  if (caption || words) problems.push(...checkCaption(caption));

  const thumbs = new Map<string, DriveFile>();
  const noThumb: string[] = [];
  for (const v of picked) {
    const t = thumbFor(v.f, c.images, cover);
    if (t && !checkThumb({ size: Number(t.size ?? 0) }).errors.length) thumbs.set(v.f.id, t); else noThumb.push(v.f.name);
  }

  // One caption and one thumbnail per video, so a second video in here would get the wrong ones
  if (new Set(picked.map(v => v.base)).size > 1) problems.push('The ticked files are versions of different videos. Schedule one video at a time.');
  if (new Set(picked.map(v => v.f.md5Checksum)).size < picked.length) problems.push('Two of the ticked files are identical.');

  for (const v of picked) problems.push(...(await checkVideo(run, v.f)).errors.map(e => `${v.f.name}: ${e}`));

  const dupes = await run.all<{ file_name: string; status: string }>(
    `SELECT file_name, status FROM posts WHERE ${ACTIVE} AND unique_key IN (SELECT value FROM json_each(?))`,
    JSON.stringify(picked.map(v => `${prefix}ig:${v.f.md5Checksum}`)));
  for (const d of dupes) problems.push(`${d.file_name} is already ${d.status === 'posted' ? 'posted' : 'in the queue'}.`);
  if (problems.length) throw new UserError(problems);

  // ---- Facebook: v1 only, once per video ----
  const ones = all.filter(v => v.version === 1 && v.base === base);
  let fb: typeof all[number] | null = null, fbNote = '';
  if (!ones.length) fbNote = 'no v1 in this folder';
  else if (ones.length > 1) fbNote = 'more than one file is called v1';
  else {
    const one = ones[0];
    const taken = await run.first(`SELECT 1 FROM posts WHERE platform = 'facebook' AND dry_run = ? AND ${ACTIVE} AND (unique_key = ? OR video_md5 = ?)`,
      dry ? 1 : 0, `${prefix}fb:${folderId}:${base}`, one.f.md5Checksum);
    const check = await checkVideo(run, one.f);
    const thumb = thumbFor(one.f, c.images, cover);
    if (taken) fbNote = 'already posted or queued there';
    else if (check.facebook.length || !check.info) fbNote = check.facebook.join('; ') || check.errors.join(' ');
    else if (!thumb || checkThumb({ size: Number(thumb.size ?? 0) }).errors.length) fbNote = 'v1 has no usable thumbnail';
    else { fb = one; thumbs.set(one.f.id, thumb); }
  }

  // ---- 24-hour limits ----
  const busy = await run.all<{ platform: string; t: number }>(
    `SELECT platform, COALESCE(published_at, due_at) AS t FROM posts WHERE dry_run = ? AND (status IN ('scheduled', 'preparing', 'ready', 'publishing')
       OR (status = 'posted' AND published_at > ?))`, dry ? 1 : 0, run.now - DAY);
  const on = (platform: string) => busy.filter(b => b.platform === platform).map(b => b.t);
  const times = input.peak ? peakTimes(start, picked.length, on('instagram')) : picked.map((_, i) => start + i * gap * MIN);
  const over: string[] = [];
  const igPeak = peak24h(on('instagram'), times);
  if (igPeak > IG_LIMIT) over.push(`This puts ${igPeak} Instagram posts in one 24-hour stretch. The limit is ${IG_LIMIT}, so ${igPeak - IG_LIMIT} will ${input.autoShift ? 'move to the next free slot' : 'be blocked'}.`);
  if (fb && peak24h(on('facebook'), [times[0] + 60 * MIN]) > FB_LIMIT) over.push(`Facebook's limit of ${FB_LIMIT} Reels in 24 hours would be passed too.`);
  if (over.length && !input.confirm) throw new UserError(over, true);

  // ---- Save, all or nothing ----
  const batchId = crypto.randomUUID();
  const assets = new Map<string, string>();
  const stmts = [run.stmt('INSERT INTO batches (id, folder_id, video_name, caption, auto_shift, dry_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    batchId, folderId, new Set(all.map(v => v.base)).size > 1 ? base.toUpperCase() : name, caption, input.autoShift ? 1 : 0, dry ? 1 : 0, run.now)];
  const asset = (f: DriveFile, kind: 'video' | 'thumb') => {
    let id = assets.get(f.id);
    if (!id) {
      assets.set(f.id, id = crypto.randomUUID());
      stmts.push(run.stmt('INSERT INTO assets (id, batch_id, kind, drive_file_id, name, mime, md5, size, token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, batchId, kind, f.id, f.name, kind === 'thumb' ? 'image/jpeg' : /\.mov$/i.test(f.name) ? 'video/quicktime' : 'video/mp4', f.md5Checksum, Number(f.size), randomToken()));
    }
    return id;
  };
  const post = (platform: string, v: typeof all[number], key: string, trial: boolean, due: number | null, status: string) => {
    const video = asset(v.f, 'video'), t = thumbs.get(v.f.id), thumb = t ? asset(t, 'thumb') : video; // See hasThumb()
    stmts.push(run.stmt(`INSERT INTO posts (id, batch_id, platform, version, file_name, unique_key, video_md5, video_asset_id, thumb_asset_id, trial, due_at, status, dry_run, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(), batchId, platform, v.version, v.f.name, prefix + key, v.f.md5Checksum, video, thumb, trial ? 1 : 0, due, status, dry ? 1 : 0, run.now));
  };
  picked.forEach((v, i) => post('instagram', v, `ig:${v.f.md5Checksum}`, items.find(x => x.fileId === v.f.id)?.trial === true, times[i], 'scheduled'));
  if (fb) post('facebook', fb, `fb:${folderId}:${base}`, false, null, 'waiting');
  try { await run.batch(stmts); }
  catch (e) {
    if (/UNIQUE/.test((e as Error).message)) throw new UserError('One of these was just scheduled already. Reload the page.');
    throw e;
  }
  return {
    count: picked.length, first: times[0], last: times.at(-1)!,
    cover: noThumb.length ? `Instagram picks the cover itself for ${noThumb.length === 1 ? noThumb[0] : `${noThumb.length} versions`}: no usable thumbnail.` : null,
    facebook: fb ? null : `Not going to Facebook: ${fbNote}.`,
  };
}

// ---- Changing the queue ----
export async function cancelPost(run: Run, id: string) {
  if (!await run.exec(`UPDATE posts SET status = 'cancelled' WHERE id = ? AND status IN ${OPEN}`, id))
    throw new UserError('Too late to cancel: it is already being posted, or done.');
}
export const cancelBatch = (run: Run, batchId: string) =>
  run.exec(`UPDATE posts SET status = 'cancelled' WHERE batch_id = ? AND status IN ${OPEN}`, batchId);

/** Moves a post, or gives a failed or blocked one another go. */
export async function retime(run: Run, id: string, at: string) {
  let due: number;
  try { due = parseLondon(String(at)); } catch (e) { throw new UserError((e as Error).message); }
  const p = await run.first<PostRow & { dry_run: number; video_asset_id: string; thumb_asset_id: string }>('SELECT * FROM posts WHERE id = ?', id);
  if (!p) throw new UserError('Post not found.');
  if (Boolean(p.dry_run) !== isDry(run.env)) throw new UserError('This post is from the other mode (dry run or live).');
  if (p.status === 'waiting') throw new UserError('Facebook gets its time once the first Instagram post is out.');
  const again = p.status === 'failed' || p.status === 'blocked';
  if (!again && !['scheduled', 'preparing', 'ready'].includes(p.status)) throw new UserError('This post can\'t be moved any more.');
  if (due < run.now + (p.status === 'ready' ? 2 * MIN : LEAD)) throw new UserError(`Pick a time at least ${p.status === 'ready' ? 2 : 15} minutes from now.`);
  // Keep the platform's ID when a publish was attempted: the engine then first checks whether it went out after all
  const keep = !again || p.attempted_at !== null;
  let moved: D1Result[];
  try {
    moved = await run.batch([
      run.stmt(`UPDATE posts SET due_at = ?, status = ?, remote_id = ?, create_tries = 0, publish_tries = 0, accepted = 0, next_check_at = NULL, error = NULL, note = NULL
        WHERE id = ? AND status = ?`, due, keep && p.remote_id ? 'preparing' : 'scheduled', keep ? p.remote_id : null, id, p.status),
      run.stmt("UPDATE assets SET status = 'pending', attempts = 0, error = NULL WHERE id IN (?, ?) AND status IN ('failed', 'deleted')", p.video_asset_id, p.thumb_asset_id),
    ]);
  } catch (e) {
    if (/UNIQUE/.test((e as Error).message)) throw new UserError('This video is already in the queue or posted.');
    throw e;
  }
  if (!moved[0].meta.changes) throw new UserError('It changed a moment ago. Reload and try again.');
}

// ---- Everything the page shows ----
export async function state(run: Run) {
  const { env } = run, dry = isDry(env) ? 1 : 0;
  const [posts, events, counts, paused, driveError, google] = [
    await run.all(`SELECT p.id, p.batch_id, p.platform, p.version, p.file_name, p.trial, p.due_at, p.status, p.permalink, p.published_at, p.error, p.note,
        b.video_name, b.folder_id FROM posts p JOIN batches b ON b.id = p.batch_id
      WHERE p.dry_run = ?1 AND (p.status IN ('waiting', 'scheduled', 'preparing', 'ready', 'publishing') OR COALESCE(p.published_at, p.due_at, p.created_at) > ?2)
      ORDER BY COALESCE(p.published_at, p.due_at, 9e15) LIMIT 600`, dry, run.now - 3 * DAY),
    await run.all('SELECT at, level, message FROM events ORDER BY id DESC LIMIT 60'),
    await run.all<{ platform: string; n: number }>('SELECT platform, COUNT(*) AS n FROM posts WHERE dry_run = ? AND published_at > ? GROUP BY platform', dry, run.now - DAY),
    await getSetting(run, 'paused'),
    await getSetting(run, 'drive_error'),
    env.GOOGLE_REFRESH_TOKEN ? 'secret' : await getSetting(run, 'google_refresh'),
  ];
  const n = (p: string) => counts.find(c => c.platform === p)?.n ?? 0;
  return {
    now: run.now, dry: Boolean(dry), paused, driveError, posts, events,
    drive: Boolean(google), meta: Boolean(env.META_TOKEN),
    usage: { instagram: [n('instagram'), IG_LIMIT], facebook: [n('facebook'), FB_LIMIT] },
  };
}
