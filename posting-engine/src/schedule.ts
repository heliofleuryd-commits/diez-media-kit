import { FB_LIMIT, IG_LIMIT, YT_LIMIT, DAY, MIN, getSetting, isDry, isFootball, putSetting, type PostRow, type Run } from './env.ts';
import { assertId, driveSetting, fileMeta, folderContents, folderName, inspect, readCaption, type DriveFile, videosBelow, rootPath } from './drive.ts';
import { randomToken } from './crypto.ts';
import { recentNotices } from './notify.ts';
import { setCover } from './platforms/youtube.ts';
import type { VideoInfo } from './mp4.ts';
import { checkCaption, checkFacebook, checkInstagram, checkThumb, checkYoutube, isRemake, original, parseVersion, peak24h, stem, titleOf } from './rules.ts';
import { parseSpain, peakTimes } from './time.ts';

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
const OPEN = "('waiting', 'scheduled', 'preparing', 'ready')", BUSY = "('scheduled', 'preparing', 'ready', 'publishing')", PLATFORMS = "('instagram', 'youtube', 'facebook')";
// A + before a column keeps SQLite from using its index, so a video is looked up by checksum instead of going through every post of a platform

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
/** "FOCUS MODE 7.jpg" and "FOCUS MODE 7.txt" belong to that version, "FOCUS MODE.jpg" and "FOCUS MODE.txt" to every version
 *  without its own; thumb.jpg and caption.txt to the whole folder. */
const named = (files: DriveFile[], base: string) => base ? files.find(f => stem(f.name).trim().toLowerCase() === base) ?? null : null;
const coverOf = (c: Folder, base: string) => named(c.images, base) ?? c.thumb;
const captionOf = (c: Folder, base: string) => named(c.texts, base) ?? c.caption;

const thumbFor = (video: DriveFile, images: DriveFile[], shared: DriveFile | null) =>
  images.find(i => stem(i.name).toLowerCase() === stem(video.name).toLowerCase() || i.name.toLowerCase() === `${video.name.toLowerCase()}.jpg`) ?? shared;

const ownCaption = (video: DriveFile, c: Folder) => named(c.texts, stem(video.name).trim().toLowerCase());

/** A single unnumbered video counts as v1. */
/** Football has one version of each video, so the whole file name is the video ("RONALDO DEC 2026" is not version 26). */
const versionOf = (env: Run['env'], name: string) => isFootball(env) ? { base: stem(name).trim().toLowerCase(), version: 1 } : parseVersion(name);
/** "BOAT 3.mp4" -> "BOAT" */
export const videoTitle = (env: Run['env'], name: string) => stem(name).trim().slice(0, versionOf(env, name).base.length);
function withVersions(videos: DriveFile[], env: Run['env']) {
  return videos.map(f => {
    const { base, version } = versionOf(env, f.name);
    return { f, base, version: version ?? (videos.length === 1 ? 1 : null) };
  }).sort((a, b) => (a.version ?? 999) - (b.version ?? 999));
}

// ---- Facebook takes a video once: a new one, or a remake Diez marks as more than 30% different (Helio, 2026-12-30) ----
interface OnFacebook { key: string; name: string; remake: boolean }
const onFacebookNow = async (run: Run): Promise<OnFacebook[]> => (await run.all<{ unique_key: string; dry_run: number }>(
  `SELECT unique_key, dry_run FROM posts WHERE platform = 'facebook' AND ${ACTIVE}`)).filter(p => Boolean(p.dry_run) === isDry(run.env)).map(p => {
  const base = p.unique_key.replace(/^(dry:)?fb:[^:]*:/, '');
  return { key: p.unique_key, name: original(base), remake: isRemake(base) };
});
const REMAKE = 'remakes stay off it, unless more than 30% of the video is different', THERE = 'already posted or queued there';
/** Why this video would be a repeat there. final: marking it as different doesn't change that. */
function facebookRepeat(there: OnFacebook[], key: string, base: string, folder: string): { why: string; final: boolean } | null {
  const remake = isRemake(base) || /\bremakes?\b/i.test(folder), name = original(base);
  if (there.some(p => p.key === key)) return { why: THERE, final: true };
  if (remake && there.some(p => p.remake && p.name === name)) return { why: 'a remake of this video is already posted or queued there', final: true };
  if (remake) return { why: REMAKE, final: false };
  return there.some(p => p.name === name) ? { why: THERE, final: false } : null;
}
/** Titles live on the Page, also of what was posted there by hand: the newest 50, read every hour (stats.ts). */
export async function pageTitles(run: Run, after = 0): Promise<Set<string>> {
  const { posts = [] } = JSON.parse(await getSetting(run, 'page_posts') ?? '{}') as { posts?: [number, string, string | null][] };
  return new Set(posts.filter(p => p[0] > after).map(p => titleOf(p[1])).filter(Boolean));
}

// ---- One folder, for the page: newest uploads first ----
const uploaded = (f: DriveFile) => Date.parse(f.createdTime ?? '') || 0;
export async function folderView(run: Run, id: string) {
  const c = await folderContents(run, id);
  const videos = withVersions(c.videos, run.env);
  const prefix = isDry(run.env) ? 'dry:' : '';
  const used = videos.length ? await run.all<{ video_md5: string; status: string; due_at: number; published_at: number | null }>(
    `SELECT video_md5, status, due_at, published_at FROM posts WHERE +platform = 'instagram' AND dry_run = ? AND ${ACTIVE}
       AND video_md5 IN (SELECT value FROM json_each(?))`, isDry(run.env) ? 1 : 0, JSON.stringify(videos.map(v => v.f.md5Checksum ?? ''))) : [];
  const tube = new Set(videos.length ? (await run.all<{ video_md5: string }>(`SELECT video_md5 FROM posts WHERE +platform = 'youtube' AND +status <> 'waiting' AND dry_run = ? AND ${ACTIVE}
       AND video_md5 IN (SELECT value FROM json_each(?))`, isDry(run.env) ? 1 : 0, JSON.stringify(videos.map(v => v.f.md5Checksum ?? '')))).map(p => p.video_md5) : []);
  const there = videos.length && !isFootball(run.env) ? await onFacebookNow(run) : [], folder = videos.length ? await folderName(run, id) : '';
  const kit = (base: string) => {
    const t = coverOf(c, base);
    return {
      thumb: t && { id: t.id, ...checkThumb({ size: Number(t.size ?? 0), ...t.imageMediaMetadata }) },
      captionId: captionOf(c, base)?.id ?? null, facebook: isFootball(run.env) ? null : facebookRepeat(there, `${prefix}fb:${id}:${base}`, base, folder),
    };
  };
  return {
    folders: c.folders.sort((a, b) => uploaded(b) - uploaded(a)).map(f => ({ id: f.id, name: f.name })),
    videos: videos.sort((a, b) => uploaded(b.f) - uploaded(a.f)).map(({ f, base, version }) => ({
      id: f.id, name: f.name, base, version, uploaded: uploaded(f), size: Number(f.size ?? 0),
      ownThumb: thumbFor(f, c.images, null)?.id ?? null, ownCaption: ownCaption(f, c)?.id ?? null,
      md5: f.md5Checksum ?? null, onYoutube: tube.has(f.md5Checksum ?? ''), used: used.find(u => u.video_md5 === f.md5Checksum) ?? null,
    })),
    kits: Object.fromEntries([...new Set(videos.map(v => v.base))].map(b => [b, kit(b)])),
  };
}

/** The Bank: every video under the Drive folder with versions that are not live on Instagram. Newest first.
 *  left: versions still to schedule. queued: the Drive IDs of the versions waiting in the queue. */
export async function bankView(run: Run) {
  const root = await rootPath(run), below = await videosBelow(run, root);
  // Football keeps project files in subfolders: only what is in the folder itself is a video to post
  const all = isFootball(run.env) ? below.filter(v => v.path.at(-1)!.id === root.at(-1)!.id) : below;
  const on = new Map<string, boolean>(); // Checksum -> already live. A live video queued again is a repost, not something new
  for (const p of await run.all<{ video_md5: string; status: string }>(`SELECT video_md5, status FROM posts WHERE +platform = 'instagram' AND dry_run = ? AND ${ACTIVE} AND video_md5 IN (SELECT value FROM json_each(?))`, isDry(run.env) ? 1 : 0, JSON.stringify(all.map(v => v.f.md5Checksum ?? ''))))
    on.set(p.video_md5, on.get(p.video_md5) || p.status === 'posted');
  const kit = isFootball(run.env) ? await folderContents(run, root.at(-1)!.id) : null; // One folder and one version each, so the caption is one tap away
  const groups = new Map<string, { base: string; path: { id: string; name: string }[]; face: string; total: number; left: number; queued: string[]; captionId: string | null; uploaded: number }>();
  for (const folder of new Set(all.map(v => v.path.at(-1)!.id))) {
    const here = all.filter(v => v.path.at(-1)!.id === folder);
    for (const { f, base, version } of withVersions(here.map(v => v.f), run.env)) {
      const g = groups.get(`${folder}/${base}`) ?? { base, path: here[0].path, face: '', total: 0, left: 0, queued: [], captionId: kit && captionOf(kit, base)?.id || null, uploaded: 0 };
      const live = on.get(f.md5Checksum ?? ''), free = live === undefined;
      g.total++; g.uploaded = Math.max(g.uploaded, uploaded(f));
      if (free) { g.left++; if (!g.face || version === 1) g.face = f.id; }
      if (live === false && !/\s\d+\s+re$/i.test(stem(f.name))) g.queued.push(f.id); // "NAME 3 RE.mp4" is a repost: Home shows those
      groups.set(`${folder}/${base}`, g);
    }
  }
  const out = JSON.parse(await getSetting(run, 'bank_out') ?? '{}') as Record<string, number>; // Taken out by hand: already on Instagram from before Posting Studio
  return { videos: [...groups.values()].filter(g => (g.left > 0 || g.queued.length > 0) && g.uploaded > Math.max(out[g.base] ?? 0, out['*'] ?? 0)).sort((a, b) => b.uploaded - a.uploaded) };
}
/** Takes a video out of the Bank, or puts it back. A later upload under the same name shows again. */
export async function bankOut(run: Run, base: string, back = false) {
  const out = JSON.parse(await getSetting(run, 'bank_out') ?? '{}') as Record<string, number>;
  if (back) delete out[base]; else out[base] = run.now;
  await run.batch([putSetting(run, 'bank_out', JSON.stringify(out))]);
}

export async function captionView(run: Run, id: string) {
  const caption = await readCaption(run, await fileMeta(run, assertId(id)));
  return { caption, errors: checkCaption(caption) };
}

/** The caption a post went out with, or will. */
export async function postCaption(run: Run, id: string) {
  const p = await run.first<{ caption: string }>('SELECT COALESCE(p.own_caption, b.caption) AS caption FROM posts p JOIN batches b ON b.id = p.batch_id WHERE p.id = ?', id);
  if (!p) throw new UserError('This post is gone.');
  return p;
}

// ---- Scheduling ----
export interface ScheduleInput {
  folderId: string; items: { fileId: string; trial?: boolean; caption?: string }[];
  startAt: string; gapMinutes?: number;
  /** Use the default peak times from startAt on, instead of a fixed gap. */
  peak?: boolean;
  /** For every version whose item has no caption. Both empty: use the caption files in Drive. */
  caption?: string; autoShift?: boolean; confirm?: boolean;
  /** Post versions again that are already on Instagram, with "NAME 3 REPOST.jpg" and "NAME 3 REPOST.txt". Instagram only. */
  repost?: boolean;
  /** A remake, or a video Facebook had before: more than 30% of it is different, so it may go there. */
  facebookDifferent?: boolean;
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
  try { start = parseSpain(String(input.startAt)); } catch (e) { throw new UserError((e as Error).message); }
  if (start < run.now + LEAD) throw new UserError('The first post must be at least 15 minutes from now, so the videos can be prepared.');
  if (start > run.now + 180 * DAY) throw new UserError('The first post is more than 6 months away.');

  const c = await folderContents(run, folderId);
  const name = await folderName(run, folderId);
  const all = withVersions(c.videos, run.env);
  const picked = all.filter(v => items.some(i => i.fileId === v.f.id));
  if (picked.length !== new Set(items.map(i => i.fileId)).size) throw new UserError('Some ticked files are no longer in this folder. Reload it.');

  const problems: string[] = [];
  const base = picked[0].base, cover = coverOf(c, base);
  const again = input.repost === true, second = (files: DriveFile[], v: DriveFile) => again ? named(files, `${stem(v.name).trim().toLowerCase()} repost`) : null;
  const typed = (s: unknown) => typeof s === 'string' ? s.replace(/\r\n?/g, '\n').trim() : '';
  const files = new Map<string, string>(); // One read per caption file
  const captionFor = async (f: DriveFile) => {
    const written = typed(items.find(i => i.fileId === f.id)?.caption) || typed(input.caption);
    if (written) return written;
    const file = second(c.texts, f) ?? ownCaption(f, c) ?? captionOf(c, base);
    if (!file) return null;
    if (!files.has(file.id)) files.set(file.id, await readCaption(run, file));
    return files.get(file.id)!;
  };
  const captions = new Map<string, string>();
  const wrong = new Map<string, string[]>(); // problem -> files, so a shared caption is reported once
  for (const v of picked) {
    const text = await captionFor(v.f);
    captions.set(v.f.id, text ?? '');
    for (const e of text === null ? [`No caption: ${base.toUpperCase() || 'caption'}.txt or caption.txt is missing from this folder.`] : checkCaption(text)) {
      wrong.set(e, [...wrong.get(e) ?? [], v.f.name]);
    }
  }
  for (const [e, names] of wrong) problems.push(names.length === picked.length ? e : `${names.join(', ')}: ${e}`);

  const thumbs = new Map<string, DriveFile>();
  const noThumb: string[] = [];
  for (const v of picked) {
    const t = second(c.images, v.f) ?? thumbFor(v.f, c.images, cover);
    if (t && !checkThumb({ size: Number(t.size ?? 0) }).errors.length) thumbs.set(v.f.id, t); else noThumb.push(v.f.name);
  }
  if (noThumb.length) problems.push(`No usable thumbnail for ${noThumb.join(', ')}. Make ${noThumb.length > 1 ? 'them' : 'one'} first.`);

  // The shared caption and cover belong to one video, so a second video in here would get the wrong ones
  if (new Set(picked.map(v => v.base)).size > 1) problems.push('The ticked files are versions of different videos. Schedule one video at a time.');
  if (new Set(picked.map(v => v.f.md5Checksum)).size < picked.length) problems.push('Two of the ticked files are identical.');

  for (const v of picked) problems.push(...(await checkVideo(run, v.f)).errors.map(e => `${v.f.name}: ${e}`));

  // A repost may follow a posted one, never one that is still in the queue
  const dupes = await run.all<{ file_name: string; status: string }>(
    `SELECT file_name, status FROM posts WHERE ${ACTIVE} AND +platform = 'instagram' AND dry_run = ? AND (? = 0 OR status <> 'posted') AND video_md5 IN (SELECT value FROM json_each(?))`,
    dry ? 1 : 0, again ? 1 : 0, JSON.stringify(picked.map(v => v.f.md5Checksum)));
  for (const d of dupes) problems.push(`${d.file_name} is already ${d.status === 'posted' ? 'posted' : 'in the queue'}.`);
  if (problems.length) throw new UserError(problems);

  // ---- Facebook: once per video, the version that does best on Instagram (winner.ts). Until then the row holds the first that fits. ----
  // Trial reels are only a try-out on Instagram: they never go on to Facebook or YouTube
  const isTrial = (v: typeof all[number]) => items.find(x => x.fileId === v.f.id)?.trial === true, real = again ? [] : picked.filter(v => !isTrial(v));
  let fb: typeof all[number] | null = null, fbNote = '';
  const repeat = isFootball(env) || !real.length ? null : facebookRepeat(await onFacebookNow(run), `${prefix}fb:${folderId}:${base}`, base, name);
  if (isFootball(env)) fbNote = 'football goes to Instagram and YouTube';
  else if (!real.length) fbNote = `${again ? 'reposts' : 'trial reels'} stay on Instagram`;
  else if (repeat && (repeat.final || input.facebookDifferent !== true)) fbNote = repeat.why;
  else if (input.facebookDifferent !== true && await onPage(run, real.map(v => captions.get(v.f.id)!))) fbNote = 'the Page already has a post with this title';
  else for (const v of real) {
    const bad = (await checkVideo(run, v.f)).facebook;
    if (!bad.length && thumbs.has(v.f.id)) { fb = v; break; }
    fbNote ||= bad.join('; ') || 'it needs a thumbnail';
  }

  // ---- YouTube: every version, each at the time of its Instagram post (Helio, 2026-12-26). Only Facebook gets one winner. ----
  // Football keeps one version per video: the same one as before, picked after Instagram.
  let yt: typeof all[number] | null = null;
  const ytAll: typeof all = [], ytKey = (v: typeof all[number]) => `${prefix}yt:${folderId}:${stem(v.f.name).trim().toLowerCase()}`;
  if (real.length && await getSetting(run, 'youtube_auto') && await getSetting(run, 'youtube_refresh')) {
    if (isFootball(env)) {
      if (!await run.first(`SELECT 1 FROM posts WHERE ${ACTIVE} AND unique_key = ?`, `${prefix}yt:${folderId}:${base}`)) for (const v of real) {
        const { info } = await checkVideo(run, v.f);
        if (info && !checkYoutube(info).length && thumbs.has(v.f.id)) { yt = v; break; }
      }
    } else {
      // A version that is on YouTube already, or on its way there, is left alone. A cancelled one isn't there, so it goes again
      const there = await run.all<{ video_md5: string; unique_key: string }>(
        `SELECT video_md5, unique_key FROM posts WHERE +platform = 'youtube' AND dry_run = ?1 AND ${ACTIVE} AND unique_key IN (SELECT value FROM json_each(?2))
         UNION SELECT video_md5, unique_key FROM posts WHERE +platform = 'youtube' AND dry_run = ?1 AND ${ACTIVE} AND +status <> 'waiting' AND video_md5 IN (SELECT value FROM json_each(?3))`,
        dry ? 1 : 0, JSON.stringify(real.map(ytKey)), JSON.stringify(real.map(v => v.f.md5Checksum)));
      for (const v of real) {
        if (there.some(t => t.video_md5 === v.f.md5Checksum || t.unique_key === ytKey(v))) continue;
        const { info } = await checkVideo(run, v.f);
        if (info && !checkYoutube(info).length && thumbs.has(v.f.id)) ytAll.push(v);
      }
    }
  }

  // ---- 24-hour limits ----
  const busy = await run.all<{ platform: string; t: number }>(
    `SELECT platform, COALESCE(published_at, due_at) AS t FROM posts WHERE dry_run = ?1 AND status IN ${BUSY}
     UNION ALL SELECT platform, published_at FROM posts WHERE dry_run = ?1 AND +status = 'posted' AND platform IN ${PLATFORMS} AND published_at > ?2`, dry ? 1 : 0, run.now - DAY);
  const on = (platform: string) => busy.filter(b => b.platform === platform).map(b => b.t);
  const times = input.peak ? peakTimes(start, picked.length, on('instagram')) : picked.map((_, i) => start + i * gap * MIN);
  const over: string[] = [];
  const igPeak = peak24h(on('instagram'), times);
  if (igPeak > IG_LIMIT) over.push(`This puts ${igPeak} Instagram posts in one 24-hour stretch. The limit is ${IG_LIMIT}, so ${igPeak - IG_LIMIT} will ${input.autoShift ? 'move to the next free slot' : 'be blocked'}.`);
  if (fb && peak24h(on('facebook'), [times.at(-1)! + 60 * MIN]) > FB_LIMIT) over.push(`Facebook's limit of ${FB_LIMIT} Reels in 24 hours would be passed too.`);
  const ytTimes = ytAll.map(v => times[picked.indexOf(v)]), ytPeak = ytAll.length ? peak24h(on('youtube'), ytTimes) : 0;
  if (ytPeak > YT_LIMIT) over.push(`This puts ${ytPeak} YouTube posts in one 24-hour stretch. The limit is ${YT_LIMIT}.`);
  if (over.length && !input.confirm) throw new UserError(over, true);

  // ---- Save, all or nothing ----
  const batchId = crypto.randomUUID();
  const assets = new Map<string, string>();
  const stmts = [run.stmt('INSERT INTO batches (id, folder_id, video_name, caption, auto_shift, dry_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    batchId, folderId, new Set(all.map(v => v.base)).size > 1 ? base.toUpperCase() : name, captions.get(picked[0].f.id)!, input.autoShift ? 1 : 0, dry ? 1 : 0, run.now)];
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
    stmts.push(run.stmt(`INSERT INTO posts (id, batch_id, platform, version, file_name, unique_key, video_md5, video_asset_id, thumb_asset_id, trial, due_at, status, dry_run, created_at, own_caption)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(), batchId, platform, v.version, v.f.name, prefix + key, v.f.md5Checksum, video, thumb, trial ? 1 : 0, due, status, dry ? 1 : 0, run.now, captions.get(v.f.id)!));
  };
  picked.forEach((v, i) => post('instagram', v, `ig:${v.f.md5Checksum}${again ? `:${times[i]}` : ''}`, isTrial(v), times[i], 'scheduled'));
  if (fb) post('facebook', fb, `fb:${folderId}:${base}`, false, null, 'waiting');
  if (yt) post('youtube', yt, `yt:${folderId}:${base}`, false, null, 'waiting');
  ytAll.forEach((v, i) => post('youtube', v, ytKey(v).slice(prefix.length), false, ytTimes[i], 'scheduled'));
  try { await run.batch(stmts); }
  catch (e) {
    if (/UNIQUE/.test((e as Error).message)) throw new UserError('One of these was just scheduled already. Reload the page.');
    throw e;
  }
  return {
    batchId, count: picked.length, first: times[0], last: times.at(-1)!,
    facebook: fb ? null : `Not going to Facebook: ${fbNote}.`,
    youtube: ytAll.length,
  };
}

const onPage = async (run: Run, texts: string[]) => { const titles = await pageTitles(run); return texts.some(t => titles.has(titleOf(t))); };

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
  try { due = parseSpain(String(at)); } catch (e) { throw new UserError((e as Error).message); }
  const p = await run.first<PostRow & { dry_run: number; video_asset_id: string; thumb_asset_id: string }>('SELECT * FROM posts WHERE id = ?', id);
  if (!p) throw new UserError('Post not found.');
  if (Boolean(p.dry_run) !== isDry(run.env)) throw new UserError('This post is from the other mode (dry run or live).');
  // Facebook's best version: not before this time. It is still picked then, with the newest numbers, and never earlier than an hour after Instagram
  if (p.status === 'waiting') {
    if (due < run.now) throw new UserError('Pick a time that is still to come.');
    if (!await run.exec("UPDATE posts SET due_at = ? WHERE id = ? AND status = 'waiting'", due, id)) throw new UserError('It changed a moment ago. Reload and try again.');
    return;
  }
  const again = p.status === 'failed' || p.status === 'blocked';
  if (!again && !['scheduled', 'preparing', 'ready'].includes(p.status)) throw new UserError('This post can\'t be moved any more.');
  if (due < run.now + (p.status === 'ready' ? 2 * MIN : LEAD)) throw new UserError(`Pick a time at least ${p.status === 'ready' ? 2 : 15} minutes from now.`);
  // Keep the platform's ID when a publish was attempted: the engine then first checks whether it went out after all
  const keep = !again || p.attempted_at !== null;
  let moved: D1Result[];
  try {
    moved = await run.batch([
      run.stmt(`UPDATE posts SET due_at = ?, status = ?, remote_id = ?, create_tries = 0, publish_tries = 0, accepted = 0, next_check_at = NULL, error = NULL, note = NULL, told = NULL
        WHERE id = ? AND status = ?`, due, keep && p.remote_id ? 'preparing' : 'scheduled', keep ? p.remote_id : null, id, p.status),
      run.stmt("UPDATE assets SET status = 'pending', attempts = 0, error = NULL WHERE id IN (?, ?) AND status IN ('failed', 'deleted')", p.video_asset_id, p.thumb_asset_id),
    ]);
  } catch (e) {
    if (/UNIQUE/.test((e as Error).message)) throw new UserError('This video is already in the queue or posted.');
    throw e;
  }
  if (!moved[0].meta.changes) throw new UserError('It changed a moment ago. Reload and try again.');
}

// ---- YouTube ----
/** Whether new videos go to YouTube too. */
export async function youtubeAuto(run: Run, on: boolean) {
  if (on && !await getSetting(run, 'youtube_refresh')) throw new UserError('Connect YouTube first.');
  await run.batch([putSetting(run, 'youtube_auto', on ? '1' : '')]);
}

/** Sends one posted version to YouTube as well, now. Each version once. */
export async function toYoutube(run: Run, id: string) {
  const dry = isDry(run.env) ? 1 : 0;
  if (!await getSetting(run, 'youtube_refresh')) throw new UserError('Connect YouTube first.');
  const p = await run.first<PostRow & { video_md5: string; video_asset_id: string; thumb_asset_id: string; folder_id: string; caption: string }>(
    `SELECT p.*, b.folder_id, COALESCE(p.own_caption, b.caption) AS caption FROM posts p JOIN batches b ON b.id = p.batch_id
     WHERE p.id = ? AND p.platform <> 'youtube' AND p.status = 'posted' AND p.dry_run = ?`, id, dry);
  if (!p) throw new UserError('Only a version that is already posted can be sent to YouTube.');
  if (p.thumb_asset_id === p.video_asset_id) throw new UserError('This version has no thumbnail, so it can\'t go to YouTube.');
  const seen = await run.first<{ result: string }>('SELECT result FROM checks WHERE md5 = ?', p.video_md5), info = seen && (JSON.parse(seen.result) as Check).info;
  const bad = info ? checkYoutube(info) : [];
  if (bad.length) throw new UserError(`Not a Short: ${bad.join('; ')}.`);
  try {
    await run.batch([
      run.stmt(`INSERT INTO posts (id, batch_id, platform, version, file_name, unique_key, video_md5, video_asset_id, thumb_asset_id, trial, due_at, status, dry_run, created_at, own_caption)
        VALUES (?, ?, 'youtube', ?, ?, ?, ?, ?, ?, 0, ?, 'scheduled', ?, ?, ?)`, crypto.randomUUID(), p.batch_id, p.version, p.file_name,
        `${dry ? 'dry:' : ''}yt:${p.folder_id}:${isFootball(run.env) ? versionOf(run.env, p.file_name).base : stem(p.file_name).trim().toLowerCase()}`, p.video_md5, p.video_asset_id, p.thumb_asset_id, run.now, dry, run.now, p.caption),
      run.stmt("UPDATE assets SET status = 'pending', attempts = 0, error = NULL WHERE id IN (?, ?) AND status IN ('failed', 'deleted')", p.video_asset_id, p.thumb_asset_id),
    ]);
  } catch (e) {
    if (/UNIQUE/.test((e as Error).message)) throw new UserError('YouTube already has this version, or it is in the queue.');
    throw e;
  }
}

export interface YoutubeInput {
  /** Where the covers are, if not beside the videos: NAME 1.jpg for NAME 1.mp4 */
  coverFolderId?: string;
  folderId: string; name?: string;
  /** Each with its own Spanish time. Without a caption, the caption files in Drive are used. */
  items: { fileId: string; at: string; caption?: string }[];
}

/** Schedules versions for YouTube alone, each at its own time, whether or not they go on Instagram. All or nothing. */
export async function scheduleYoutube(run: Run, input: YoutubeInput) {
  const dry = isDry(run.env), prefix = dry ? 'dry:' : '', folderId = assertId(input.folderId);
  const items = Array.isArray(input.items) ? input.items : [];
  if (!await getSetting(run, 'youtube_refresh')) throw new UserError('Connect YouTube first.');
  if (!items.length) throw new UserError('Pick at least one version.');
  if (items.length > 50) throw new UserError('At most 50 versions at once.');

  const c = await folderContents(run, folderId), problems: string[] = [];
  const images = input.coverFolderId ? (await folderContents(run, input.coverFolderId)).images : c.images;
  const picked: { f: DriveFile; at: number; caption: string; thumb: DriveFile | null }[] = [];
  const titles = new Map<string, string>();
  for (const i of items) {
    const f = c.videos.find(v => v.id === i.fileId);
    if (!f) { problems.push('Some files are no longer in this folder. Reload it.'); continue; }
    const bad = (e: string) => problems.push(`${f.name}: ${e}`);
    let at = 0;
    try { at = parseSpain(String(i.at)); } catch (e) { bad((e as Error).message); }
    if (at && at < run.now + LEAD) bad('the time must be at least 15 minutes from now, so the video can be prepared.');
    if (at > run.now + 180 * DAY) bad('the time is more than 6 months away.');
    const { base } = versionOf(run.env, f.name), file = ownCaption(f, c) ?? captionOf(c, base);
    const caption = (typeof i.caption === 'string' ? i.caption.replace(/\r\n?/g, '\n').trim() : '') || (file ? await readCaption(run, file) : '');
    if (!caption) bad('no caption.'); else checkCaption(caption).forEach(bad);
    // The first line is the title. The same one twice looks like spam
    const title = caption.split('\n')[0].trim().toLowerCase(), twin = titles.get(title);
    if (title && twin) bad(`has the same title as ${twin}.`); else titles.set(title, f.name);
    const { info, errors } = await checkVideo(run, f);
    if (!info) errors.forEach(bad); else checkYoutube(info).forEach(e => bad(`${e}.`));
    const t = thumbFor(f, images, coverOf(c, base));
    if (!t || checkThumb({ size: Number(t.size ?? 0) }).errors.length) bad('no usable thumbnail. Make one first.');
    picked.push({ f, at, caption, thumb: t && !checkThumb({ size: Number(t.size ?? 0) }).errors.length ? t : null });
  }
  if (new Set(picked.map(p => p.f.md5Checksum)).size < picked.length) problems.push('Two of the files are identical.');
  for (const d of await run.all<{ file_name: string; status: string }>(
    `SELECT file_name, status FROM posts WHERE ${ACTIVE} AND +platform = 'youtube' AND +status <> 'waiting' AND dry_run = ? AND video_md5 IN (SELECT value FROM json_each(?))`,
    dry ? 1 : 0, JSON.stringify(picked.map(p => p.f.md5Checksum)))) problems.push(`${d.file_name} is already ${d.status === 'posted' ? 'on YouTube' : 'in the YouTube queue'}.`);
  const busy = await run.all<{ t: number }>(
    `SELECT COALESCE(published_at, due_at) AS t FROM posts WHERE +platform = 'youtube' AND dry_run = ?1 AND status IN ${BUSY}
     UNION ALL SELECT published_at FROM posts WHERE platform = 'youtube' AND dry_run = ?1 AND +status = 'posted' AND published_at > ?2`, dry ? 1 : 0, run.now - DAY);
  const peak = peak24h(busy.map(b => b.t), picked.map(p => p.at));
  if (peak > YT_LIMIT) problems.push(`This puts ${peak} YouTube posts in one 24-hour stretch. The limit is ${YT_LIMIT}.`);
  if (problems.length) throw new UserError(problems);

  const batchId = crypto.randomUUID(), covers = new Map<string, string>();
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : await folderName(run, folderId);
  const stmts = [run.stmt('INSERT INTO batches (id, folder_id, video_name, caption, auto_shift, dry_run, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
    batchId, folderId, name, picked[0].caption, dry ? 1 : 0, run.now)];
  const asset = (f: DriveFile, kind: 'video' | 'thumb') => {
    const id = crypto.randomUUID();
    stmts.push(run.stmt('INSERT INTO assets (id, batch_id, kind, drive_file_id, name, mime, md5, size, token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, batchId, kind, f.id, f.name, kind === 'thumb' ? 'image/jpeg' : /\.mov$/i.test(f.name) ? 'video/quicktime' : 'video/mp4', f.md5Checksum, Number(f.size), randomToken()));
    return id;
  };
  for (const p of picked) {
    const video = asset(p.f, 'video');
    let cover = video; // See hasThumb()
    if (p.thumb) { cover = covers.get(p.thumb.id) ?? asset(p.thumb, 'thumb'); covers.set(p.thumb.id, cover); }
    stmts.push(run.stmt(`INSERT INTO posts (id, batch_id, platform, version, file_name, unique_key, video_md5, video_asset_id, thumb_asset_id, trial, due_at, status, dry_run, created_at, own_caption)
      VALUES (?, ?, 'youtube', ?, ?, ?, ?, ?, ?, 0, ?, 'scheduled', ?, ?, ?)`, crypto.randomUUID(), batchId, versionOf(run.env, p.f.name).version, p.f.name,
      `${prefix}yt:${folderId}:${stem(p.f.name).trim().toLowerCase()}`, p.f.md5Checksum, video, cover, p.at, dry ? 1 : 0, run.now, p.caption));
  }
  try { await run.batch(stmts); }
  catch (e) {
    if (/UNIQUE/.test((e as Error).message)) throw new UserError('One of these is already on YouTube or in its queue.');
    throw e;
  }
  return { batchId, count: picked.length, first: Math.min(...picked.map(p => p.at)), last: Math.max(...picked.map(p => p.at)) };
}

export interface CoversInput {
  /** The Drive folder with the covers. Each is named after its video: NAME 1.jpg for NAME 1.mp4 */
  folderId: string;
  /** caption: replaces the post's own, as long as the upload hasn't started */
  items: { id: string; caption?: string }[];
}

/** Gives YouTube posts a cover afterwards: a live Short gets it now, a planned one when it goes public. */
export async function youtubeCovers(run: Run, input: CoversInput) {
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) throw new UserError('Pick at least one post.');
  if (items.length > 10) throw new UserError('At most 10 posts at once.');
  const { images } = await folderContents(run, input.folderId), dry = isDry(run.env);
  const one = async (i: CoversInput['items'][number]) => {
    const p = await run.first<PostRow & { dry_run: number }>("SELECT * FROM posts WHERE id = ? AND platform = 'youtube'", String(i.id));
    if (!p || Boolean(p.dry_run) !== dry) throw new UserError('Post not found.');
    const live = p.status === 'posted';
    if (!live && !['scheduled', 'preparing', 'ready'].includes(p.status)) throw new UserError('This post is not live and not planned.');
    const cover = named(images, stem(p.file_name).trim().toLowerCase());
    if (!cover) throw new UserError('No cover with this name in the folder.');
    const { errors } = checkThumb({ size: Number(cover.size ?? 0) });
    if (errors.length) throw new UserError(errors);
    const caption = typeof i.caption === 'string' ? i.caption.replace(/\r\n?/g, '\n').trim() : '';
    if (caption) {
      if (p.status !== 'scheduled' || p.remote_id) throw new UserError('The video is already uploaded, so its caption stays.');
      const wrong = checkCaption(caption);
      if (wrong.length) throw new UserError(wrong);
    }
    if (live && !dry) await setCover(run, p.remote_id!, cover.id);
    const asset = crypto.randomUUID();
    const done = await run.batch([
      run.stmt("INSERT INTO assets (id, batch_id, kind, drive_file_id, name, mime, md5, size, token) VALUES (?, ?, 'thumb', ?, ?, 'image/jpeg', ?, ?, ?)",
        asset, p.batch_id, cover.id, cover.name, cover.md5Checksum, Number(cover.size), randomToken()),
      run.stmt('UPDATE posts SET thumb_asset_id = ?, own_caption = COALESCE(?, own_caption) WHERE id = ? AND status = ?', asset, caption || null, p.id, p.status),
    ]);
    if (!done[1].meta.changes) throw new UserError('It changed a moment ago. Try again.');
    return p.file_name;
  };
  const results: { id: string; file?: string; error?: string }[] = [];
  // One bad cover doesn't stop the rest
  for (const i of items) {
    try { results.push({ id: i.id, file: await one(i) }); }
    catch (e) { results.push({ id: i.id, error: (e as Error).message }); }
  }
  return { results };
}

// ---- Everything the page shows ----
/** What went out in the last days, with its numbers: for Analytics. Asked for when that tab opens, not every minute. */
export async function stats(run: Run, days: number) {
  const dry = isDry(run.env) ? 1 : 0, since = run.now - Math.min(Math.max(Math.round(days) || 30, 1), 90) * DAY;
  const [posts, failed, views] = [
    await run.all(`SELECT p.id, p.batch_id, p.platform, p.version, p.file_name, p.trial, p.published_at, p.permalink, p.views, p.likes,
        p.platform = 'instagram' AND p.unique_key LIKE '%ig:%:%' AS again,
        CASE WHEN t.kind = 'thumb' THEN t.drive_file_id END AS thumb
      FROM posts p JOIN assets t ON t.id = p.thumb_asset_id
      WHERE p.status = 'posted' AND p.published_at > ?2 AND p.dry_run = ?1 ORDER BY p.published_at LIMIT 4000`, dry, since),
    await run.all<{ platform: string; n: number }>("SELECT platform, COUNT(*) AS n FROM posts WHERE status IN ('failed', 'blocked') AND due_at > ?2 AND dry_run = ?1 GROUP BY platform", dry, since),
    await getSetting(run, 'views'),
  ];
  return { now: run.now, since, posts, failed, igViews: Boolean(views) };
}

/** Ten new videos (no remakes, no trial reels) that went out before the three days Home already shows, with all their posts. `skip` pages further back. */
export async function earlier(run: Run, before = run.now - 3 * DAY, skip = 0) {
  const rows = await run.all<{ file_name: string; published_at: number; trial: number; again: number }>(`SELECT p.id, p.batch_id, p.platform, p.version, p.file_name, p.trial, p.due_at, p.status, p.permalink, p.published_at, p.error, p.note, p.views, p.likes,
      p.platform = 'instagram' AND p.unique_key LIKE '%ig:%:%' AS again, b.video_name, b.folder_id, CASE WHEN t.kind = 'thumb' THEN t.drive_file_id END AS thumb, va.drive_file_id AS video
    FROM posts p JOIN batches b ON b.id = p.batch_id JOIN assets t ON t.id = p.thumb_asset_id JOIN assets va ON va.id = p.video_asset_id
    WHERE p.dry_run = ?1 AND p.status = 'posted' AND p.published_at <= ?2 AND p.published_at > ?3
    ORDER BY p.published_at DESC LIMIT 1500`, isDry(run.env) ? 1 : 0, before, before - 120 * DAY);
  const name = (file: string) => { const m = stem(file).match(/^(.*\S)\s+(\d+)(?:\s+(\D+))?$/); return m ? m[1] + (m[3] ? ` ${m[3].trim()}` : '') : stem(file); };
  const fresh = rows.filter(r => !r.trial && !r.again && !/\s(re|remake)$/i.test(stem(r.file_name))); // The same rule as kindOf in public/upload/slots.js
  const names = [...new Set(fresh.map(r => name(r.file_name)))], keep = new Set(names.slice(skip, skip + 10));
  return { posts: fresh.filter(r => keep.has(name(r.file_name))), videos: keep.size, more: names.length > skip + 10 };
}

/** Everything still to go out, and what happened since ?2. In parts, so each finds its posts by time: together they would go through every post ever made. */
const NOW_AND_NEXT = `SELECT * FROM posts WHERE status IN ('waiting', 'scheduled', 'preparing', 'ready', 'publishing')
  UNION ALL SELECT * FROM posts WHERE +status = 'posted' AND platform IN ${PLATFORMS} AND published_at > ?2
  UNION ALL SELECT * FROM posts WHERE status IN ('failed', 'blocked', 'cancelled', 'skipped') AND due_at > ?2
  UNION ALL SELECT * FROM posts WHERE status IN ('failed', 'blocked', 'cancelled', 'skipped') AND due_at IS NULL AND created_at > ?2`;

export interface QueueAsk { /** IDs or how they start, with what else is queued of the same videos */ ids?: string[]; batches?: string[]; /** Only what is due or went out between these */ from?: number; to?: number }
/** What chat needs of the queue: no covers, no messages, and only the posts it asks for. Always with what failed in the last 3 days, unless it asks for certain posts. */
export async function queue(run: Run, ask: QueueAsk) {
  const dry = isDry(run.env) ? 1 : 0, from = ask.from ?? run.now - 3 * DAY, to = ask.to ?? 9e15;
  const COLS = 'p.id, p.batch_id, p.platform, p.file_name, p.trial, p.due_at, p.status, p.permalink, p.published_at, p.error, p.note, p.video_md5 AS md5';
  type Row = PostRow & { published_at: number | null; md5: string };
  let posts: Row[];
  if (ask.batches) posts = await run.all<Row>(`SELECT ${COLS} FROM posts p WHERE p.dry_run = ? AND p.batch_id IN (SELECT value FROM json_each(?))`, dry, JSON.stringify(ask.batches));
  else if (ask.ids) {
    const ids = ask.ids.filter(i => /^[0-9a-f-]{8,36}$/.test(i)); // g comes after every character of an ID
    const own = await run.all<Row>(`SELECT ${COLS} FROM json_each(?2) j CROSS JOIN posts p ON p.id >= j.value AND p.id < j.value || 'g' WHERE p.dry_run = ?1`, dry, JSON.stringify(ids));
    const same = await run.all<Row>(`SELECT ${COLS} FROM posts p WHERE p.dry_run = ? AND +p.status IN ${OPEN} AND p.video_md5 IN (SELECT value FROM json_each(?))`, dry, JSON.stringify(own.map(p => p.md5)));
    posts = [...new Map([...own, ...same].map(p => [p.id, p])).values()];
  } else posts = await run.all<Row>(`SELECT ${COLS} FROM posts p WHERE p.dry_run = ?1 AND p.status = 'waiting'
    UNION ALL SELECT ${COLS} FROM posts p WHERE p.dry_run = ?1 AND p.status IN ${BUSY} AND p.due_at BETWEEN ?2 AND ?3
    UNION ALL SELECT ${COLS} FROM posts p WHERE p.dry_run = ?1 AND +p.status = 'posted' AND p.platform IN ${PLATFORMS} AND p.published_at BETWEEN ?2 AND ?3
    UNION ALL SELECT ${COLS} FROM posts p WHERE p.dry_run = ?1 AND p.status IN ('failed', 'blocked', 'cancelled', 'skipped') AND p.due_at > ?4`, dry, from, to, run.now - 3 * DAY);
  const set = new Map((await run.all<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key IN ('paused', 'drive_error', 'youtube_error', 'youtube_auto')")).map(s => [s.key, s.value]));
  const counts = await run.all<{ platform: string; n: number }>(`SELECT platform, COUNT(*) AS n FROM posts WHERE platform IN ${PLATFORMS} AND dry_run = ? AND published_at > ? GROUP BY platform`, dry, run.now - DAY);
  const n = (p: string) => counts.find(c => c.platform === p)?.n ?? 0, at = (p: Row) => p.published_at ?? p.due_at ?? 9e15;
  return {
    now: run.now, dry: Boolean(dry), paused: set.get('paused') || null, driveError: set.get('drive_error') || null, posts: posts.sort((a, b) => at(a) - at(b)),
    usage: { instagram: [n('instagram'), IG_LIMIT], facebook: [n('facebook'), FB_LIMIT], youtube: [n('youtube'), YT_LIMIT] },
    youtube: { error: set.get('youtube_error') || null, auto: Boolean(set.get('youtube_auto')) },
  };
}

export async function state(run: Run) {
  const { env } = run, dry = isDry(env) ? 1 : 0;
  const [posts, events, counts, paused, driveError, google, canSave] = [
    await run.all(`SELECT p.id, p.batch_id, p.platform, p.version, p.file_name, p.trial, p.due_at, p.status, p.permalink, p.published_at, p.error, p.note, p.views, p.likes,
        p.platform = 'instagram' AND p.unique_key LIKE '%ig:%:%' AS again, b.video_name, b.folder_id, CASE WHEN t.kind = 'thumb' THEN t.drive_file_id END AS thumb, va.drive_file_id AS video
      FROM (${NOW_AND_NEXT}) p JOIN batches b ON b.id = p.batch_id JOIN assets t ON t.id = p.thumb_asset_id JOIN assets va ON va.id = p.video_asset_id
      WHERE p.dry_run = ?1
      ORDER BY COALESCE(p.published_at, p.due_at, 9e15) LIMIT 1500`, dry, run.now - 3 * DAY),
    await run.all('SELECT at, level, message FROM events ORDER BY id DESC LIMIT 60'),
    await run.all<{ platform: string; n: number }>('SELECT platform, COUNT(*) AS n FROM posts WHERE platform IN (\'instagram\', \'facebook\', \'youtube\') AND dry_run = ? AND published_at > ? GROUP BY platform', dry, run.now - DAY),
    await getSetting(run, 'paused'),
    await getSetting(run, 'drive_error'),
    env.GOOGLE_REFRESH_TOKEN ? 'secret' : await driveSetting(run, 'google_refresh'),
    env.GOOGLE_REFRESH_TOKEN ? '1' : await driveSetting(run, 'google_save'),
  ];
  const yt = Object.fromEntries((await run.all<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key IN ('youtube_channel', 'youtube_error', 'youtube_auto')")).map(s => [s.key, s.value]));
  const n = (p: string) => counts.find(c => c.platform === p)?.n ?? 0;
  return {
    now: run.now, build: env.VERSION?.id ?? '', dry: Boolean(dry), paused, driveError, posts, events, notices: await recentNotices(run),
    space: env.SPACE ?? 'gaming', football: Boolean(env.DB_FOOTBALL ?? env.HOME),
    drive: Boolean(google), canSave: Boolean(canSave), meta: Boolean(env.META_TOKEN && env.IG_USER_ID && env.FB_PAGE_ID),
    usage: { instagram: [n('instagram'), IG_LIMIT], facebook: [n('facebook'), FB_LIMIT], youtube: [n('youtube'), YT_LIMIT] },
    youtube: { channel: yt.youtube_channel ?? null, wanted: env.YT_CHANNEL_NAME, error: yt.youtube_error ?? null, auto: Boolean(yt.youtube_auto) },
  };
}
