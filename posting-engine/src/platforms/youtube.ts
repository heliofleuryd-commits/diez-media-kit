// YouTube Shorts. The video goes up as private, straight from Drive, and only publish() makes it public,
// so a broken or repeated upload can never show up on the channel.
import { DAY, getSetting, isFootball, MIN, putSetting, YT_LIMIT, type Env, type Run, type WorkRow } from '../env.ts';
import { decrypt, encrypt, randomToken } from '../crypto.ts';
import { askToken, download, downloadRange, googleCallback, DriveError } from '../drive.ts';
import { ownCount, type Platform } from './types.ts';

const SCOPE = 'https://www.googleapis.com/auth/youtube';
/** Read-only numbers and the retention curve, for Diez Content Studio. Asked for at sign-in; posting works without it. */
const ANALYTICS = 'https://www.googleapis.com/auth/yt-analytics.readonly';
const TAGS = ['gta 6', 'gta vi', 'grand theft auto 6', 'gta 6 secrets', 'gta 6 tips', 'vice city', 'rockstar games', 'shorts'];
const FOOTBALL_TAGS = ['football', 'soccer', 'football stories', 'football history', 'football shorts', 'shorts'];
/** Cloudflare refuses to send more than 100 MB in one request. YouTube wants multiples of 256 KB. */
const PIECE = 64 * 1024 * 1024;
const PIECE_TIME = 2 * MIN;
const api = (env: Env) => env.GOOGLE_API_BASE || 'https://www.googleapis.com';

// ---- Sign-in: its own, because the channel can sit under another Google account than Drive ----
export const isYoutubeState = (state: string) => state.replace(/^ball-/, '').startsWith('yt-');

export async function youtubeConnectUrl(run: Run) {
  const { env } = run;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.WORKER_URL) throw new DriveError('Google is not set up yet (see SETUP.md).');
  const state = `${isFootball(env) ? 'ball-' : ''}yt-${randomToken()}`;
  await run.batch([putSetting(run, 'youtube_state', `${state}.${Date.now() + 10 * MIN}`)]);
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: googleCallback(env), response_type: 'code', scope: `${SCOPE} ${ANALYTICS}`, access_type: 'offline', prompt: 'consent select_account', state,
  })}`;
}

export async function finishYoutube(run: Run, code: string, state: string) {
  const [want, until] = (await getSetting(run, 'youtube_state') ?? '').split('.');
  if (!want || want !== state || Number(until) < Date.now()) throw new DriveError('This sign-in link expired. Press Connect next to YouTube again.');
  await run.exec("DELETE FROM settings WHERE key = 'youtube_state'"); // One use only
  const { status, j } = await askToken(run, { code, redirect_uri: googleCallback(run.env), grant_type: 'authorization_code' });
  if (!j.access_token || !j.refresh_token) throw new DriveError(`Google didn't return a long-term sign-in (${j.error ?? status}).`);
  if (!j.scope?.split(' ').includes(SCOPE)) throw new DriveError('Tick the YouTube permission on the Google screen, then try again.');
  const { items } = await call<{ items?: { id: string; snippet: { title: string; customUrl?: string } }[] }>(run, j.access_token, '/youtube/v3/channels?part=snippet&mine=true');
  const mine = items?.[0];
  // Diez has more than one channel. Each side takes its own and no other.
  if (mine?.id !== run.env.YT_CHANNEL_ID) {
    throw new DriveError(`Not connected: ${mine ? `that is the channel ${mine.snippet.title} (${mine.snippet.customUrl ?? mine.id})` : 'that account has no channel'}, and ${isFootball(run.env) ? 'football' : 'gaming'} only posts to ${run.env.YT_CHANNEL_NAME}. Go back, press Connect again and pick that channel.`);
  }
  await run.batch([
    putSetting(run, 'youtube_refresh', await encrypt(run.env.GOOGLE_CLIENT_SECRET!, j.refresh_token)),
    putSetting(run, 'youtube_channel', `${mine.snippet.title}${mine.snippet.customUrl ? ` (${mine.snippet.customUrl})` : ''}`),
    run.stmt("DELETE FROM settings WHERE key = 'youtube_error'"),
  ]);
}

let cached: { token: string; until: number; for: string } | null = null;
export const youtubeToken = (run: Run) => token(run);
async function token(run: Run): Promise<string> {
  const boxed = await getSetting(run, 'youtube_refresh');
  if (!boxed) throw new Error('YouTube is not connected.');
  if (cached?.for === boxed && cached.until > Date.now()) return cached.token;
  const { status, j } = await askToken(run, { refresh_token: await decrypt(run.env.GOOGLE_CLIENT_SECRET!, boxed), grant_type: 'refresh_token' });
  if (!j.access_token) {
    const gone = status === 400 || status === 401;
    const why = gone ? 'The YouTube sign-in expired or was removed. Connect YouTube again.' : `Google sign-in failed (${status}).`;
    if (gone) await run.batch([putSetting(run, 'youtube_error', why)]);
    throw new Error(why);
  }
  cached = { token: j.access_token, until: Date.now() + ((j.expires_in ?? 3600) - 600) * 1000, for: boxed };
  return cached.token;
}

// ---- Requests ----
async function send(run: Run, key: string, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try { res = await run.fetch(`${api(run.env)}${path}`, { ...init, headers: { ...init.headers as Record<string, string>, Authorization: `Bearer ${key}` } }); }
  catch (e) { throw new Error(`No answer from YouTube (${(e as Error)?.name === 'TimeoutError' ? 'timed out' : 'network error'})`); }
  if (res.ok) return res;
  if (res.status === 401) cached = null;
  throw await toError(res);
}
async function toError(res: Response) {
  const j = await res.json<{ error?: { message?: string; errors?: { reason?: string }[] } }>().catch(() => null);
  const text = (j?.error?.message ?? `HTTP ${res.status}`).replace(/<[^>]*>/g, ''), reason = j?.error?.errors?.[0]?.reason;
  return new Error(`YouTube: ${text}${reason ? ` (${reason})` : ''}`);
}
const call = async <T>(run: Run, key: string, path: string, init?: RequestInit) => (await send(run, key, path, init)).json<T>();
const jsonBody = (method: string, body: object, headers: Record<string, string> = {}): RequestInit =>
  ({ method, headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers }, body: JSON.stringify(body) });

// ---- What is sent ----
/** The caption's first line is the title; the whole caption is the description. YouTube refuses < and >. */
export function videoTexts(caption: string, football = false) {
  const clean = caption.replace(/[<>]/g, '').trim(), line = clean.split('\n')[0].trim();
  const title = line.length <= 100 ? line : `${line.slice(0, 99).replace(/\s+\S*$/, '')}…`;
  const description = /#shorts(?![\p{L}\p{N}_])/iu.test(clean) ? clean : `${clean}\n\n#Shorts`;
  const own = [...clean.matchAll(/#([\p{L}\p{N}_]+)/gu)].map(m => m[1].toLowerCase());
  const tags: string[] = [];
  for (const t of new Set([...(football ? FOOTBALL_TAGS : TAGS), ...own])) if ([...tags, t].map(x => x.length + 3).reduce((a, b) => a + b, 0) <= 480) tags.push(t);
  return { title, description, tags };
}
const status = (privacyStatus: 'private' | 'public') =>
  ({ privacyStatus, selfDeclaredMadeForKids: false, containsSyntheticMedia: false, embeddable: true, license: 'youtube', publicStatsViewable: true });
export const insertBody = (p: WorkRow, football = false) => ({ snippet: { ...videoTexts(p.caption, football), categoryId: football ? '17' : '20', defaultLanguage: 'en', defaultAudioLanguage: 'en' }, status: status('private') }); // 20 = Gaming, 17 = Sports
export const publicBody = (p: WorkRow) => ({ id: p.remote_id, status: status('public') });

interface Uploaded { id?: string; snippet?: { channelId?: string } }
/** Streams the file from Drive to YouTube in pieces, without holding it. After a break it asks how much arrived and goes on from there. */
async function upload(run: Run, p: WorkRow, session: string): Promise<Uploaded> {
  const total = p.v_size, stop = Date.now() + 9 * MIN; // Well within the lane's lock
  let from = 0, breaks = 0, problem = 'too slow';
  while (from < total && breaks < 3 && Date.now() < stop) {
    const length = Math.min(PIECE, total - from);
    let res: Response | null = null;
    try {
      const body = new FixedLengthStream(length);
      (await downloadRange(run, p.v_file_id, from, length, total, PIECE_TIME)).pipeTo(body.writable).catch(() => {}); // Shows up as a failed request
      res = await run.fetch(session, { method: 'PUT', body: body.readable, redirect: 'manual', headers: { 'Content-Type': p.v_mime, 'Content-Range': `bytes ${from}-${from + length - 1}/${total}` } }, PIECE_TIME);
    } catch (e) {
      if (e instanceof DriveError) throw e;
      problem = (e as Error)?.name === 'TimeoutError' ? 'timed out' : 'connection lost'; // The original text could hold the upload address
    }
    if (res?.ok) return res.json<Uploaded>();
    if (res && res.status !== 308) {
      if (res.status < 500) throw await toError(res);
      problem = `HTTP ${res.status}`; res = null;
    }
    if (!res) {
      breaks++;
      res = await run.fetch(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${total}` }, redirect: 'manual' }).catch(() => null);
      if (res?.ok) return res.json<Uploaded>();
      if (res?.status !== 308) continue; // No answer: send the same piece again
    }
    const next = Number(res.headers.get('Range')?.match(/-(\d+)$/)?.[1] ?? -1) + 1;
    if (next === from) { breaks++; problem ||= 'nothing arrived'; }
    from = next;
  }
  throw new Error(`The upload to YouTube broke off (${problem})`);
}

/** Puts a JPEG from Drive on a video, also on one that is already public. */
export async function setCover(run: Run, videoId: string, fileId: string) {
  const img = await (await download(run, fileId)).arrayBuffer();
  await send(run, await token(run), `/upload/youtube/v3/thumbnails/set?uploadType=media&videoId=${encodeURIComponent(videoId)}`,
    { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: img });
}

interface Video {
  status?: { uploadStatus?: string; privacyStatus?: string; failureReason?: string; rejectionReason?: string };
  processingDetails?: { processingStatus?: string };
}
/** Views, and likes plus comments, of up to 50 of our videos in one request. */
export async function videoStats(run: Run, ids: string[]) {
  const { items } = await call<{ items?: { id: string; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }>(
    run, await token(run), `/youtube/v3/videos?part=statistics&id=${ids.map(encodeURIComponent).join(',')}`);
  return (items ?? []).filter(v => v.statistics).map(v => ({ id: v.id, views: Number(v.statistics!.viewCount ?? 0), likes: Number(v.statistics!.likeCount ?? 0) + Number(v.statistics!.commentCount ?? 0) }));
}

const seconds = (iso = '') => { const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso); return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : null; };
/** 50 of the channel's own public uploads, newest first, with their live numbers. Two requests. */
export async function channelPage(run: Run, after: string) {
  const key = await token(run), list = `UU${run.env.YT_CHANNEL_ID.slice(2)}`;
  const l = await call<{ items?: { contentDetails: { videoId: string } }[]; nextPageToken?: string }>(run, key, `/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${list}${after ? `&pageToken=${encodeURIComponent(after)}` : ''}`);
  const ids = (l.items ?? []).map(i => i.contentDetails.videoId);
  if (!ids.length) return { rows: [], next: '' };
  const { items } = await call<{ items?: { id: string; snippet: { title: string; description?: string; publishedAt: string }; status?: { privacyStatus?: string }; contentDetails?: { duration?: string }; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }>(
    run, key, `/youtube/v3/videos?part=snippet,status,contentDetails,statistics&id=${ids.map(encodeURIComponent).join(',')}`);
  const n = (v?: string) => v === undefined ? null : Number(v);
  return {
    next: l.nextPageToken ?? '',
    rows: (items ?? []).map(v => ({ v, sec: seconds(v.contentDetails?.duration) })).filter(({ v, sec }) => v.status?.privacyStatus === 'public' && sec !== null && sec <= 180)
      .map(({ v, sec }) => ({ code: v.id, title: v.snippet.title, text: (v.snippet.description ?? '').slice(0, 600), link: `https://www.youtube.com/shorts/${v.id}`, at: Date.parse(v.snippet.publishedAt), seconds: sec,
        views: n(v.statistics?.viewCount), likes: n(v.statistics?.likeCount), comments: n(v.statistics?.commentCount) })),
  };
}

export const youtube: Platform = {
  label: 'YouTube',
  maxAgeMs: 365 * DAY, // A private video stays

  async create(run, p) {
    const start = await send(run, await token(run), '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      jsonBody('POST', insertBody(p, isFootball(run.env)), { 'X-Upload-Content-Type': p.v_mime, 'X-Upload-Content-Length': String(p.v_size) }));
    const session = start.headers.get('Location');
    if (!session) throw new Error('YouTube gave no upload address');
    const v = await upload(run, p, session);
    if (!v.id) throw new Error('YouTube gave no ID for the video');
    if (v.snippet?.channelId !== run.env.YT_CHANNEL_ID) throw new Error(`The video landed on another channel than ${run.env.YT_CHANNEL_NAME}. It is private there. Connect YouTube again`);
    return v.id;
  },

  async status(run, p) {
    const { items } = await call<{ items?: Video[] }>(run, await token(run), `/youtube/v3/videos?part=status,processingDetails&id=${encodeURIComponent(p.remote_id!)}`);
    const v = items?.[0], age = run.now - p.remote_created_at!;
    if (!v) return age < 10 * MIN ? { state: 'processing' } : { state: 'dead', detail: 'YouTube no longer has this video' };
    const up = v.status?.uploadStatus ?? '';
    if (['failed', 'rejected', 'deleted'].includes(up)) return { state: 'dead', detail: `YouTube ${up} the video: ${v.status?.failureReason ?? v.status?.rejectionReason ?? 'no reason given'}` };
    if (v.status?.privacyStatus === 'public') return { state: 'published' };
    // A Short only keeps its own thumbnail once processing is done. Don't lose the slot over a slow one.
    return { state: v.processingDetails?.processingStatus === 'succeeded' || up === 'processed' || age > 20 * MIN ? 'ready' : 'processing' };
  },

  async remaining(run, p) { return YT_LIMIT - await ownCount(run, p); },

  async publish(run, p) {
    const key = await token(run);
    // Never public without its thumbnail: a failure here leaves the video private, and the engine tries once more
    try { await setCover(run, p.remote_id!, p.t_file_id); }
    catch (e) { throw new Error(`Thumbnail not set, so it stays private: ${(e as Error).message}`); }
    const v = await call<Video>(run, key, '/youtube/v3/videos?part=status', jsonBody('PUT', publicBody(p)));
    if (v.status?.privacyStatus !== 'public') throw new Error('YouTube kept the video private');
    return { done: await youtube.find(run, p) };
  },

  async find(_run, p) { return { mediaId: p.remote_id!, permalink: `https://www.youtube.com/shorts/${p.remote_id}` }; },
};
