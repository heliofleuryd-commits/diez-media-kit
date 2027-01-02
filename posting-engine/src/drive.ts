import { getSetting, home, isFootball, putSetting, type Env, type Run } from './env.ts';
import { decrypt, encrypt, randomToken, safeEqual, sign } from './crypto.ts';
import { probe, type VideoInfo } from './mp4.ts';

export class DriveError extends Error {
  readonly auth: boolean;
  constructor(message: string, auth = false) { super(message); this.auth = auth; }
}

export interface DriveFile {
  id: string; name: string; mimeType: string; size?: string; md5Checksum?: string; createdTime?: string; parents?: string[];
  imageMediaMetadata?: { width?: number; height?: number };
}
interface TokenAnswer { access_token?: string; refresh_token?: string; scope?: string; expires_in?: number; error?: string }

const FOLDER = 'application/vnd.google-apps.folder';
const GDOC = 'application/vnd.google-apps.document';
const FIELDS = 'id,name,mimeType,size,md5Checksum,createdTime,imageMediaMetadata(width,height)';
const api = (env: Env) => env.GOOGLE_API_BASE || 'https://www.googleapis.com';
export const googleCallback = (env: Env) => `${env.WORKER_URL}/upload/oauth/google/callback`;

let cached: { token: string; until: number; for: string } | null = null;

export async function askToken(run: Run, params: Record<string, string>): Promise<{ status: number; j: TokenAnswer }> {
  const { env } = run;
  const res = await run.fetch(env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, ...params }),
  });
  return { status: res.status, j: await res.json<TokenAnswer>().catch(() => ({})) };
}

/** The football folder is in the same Drive as gaming, so football uses gaming's Drive sign-in until it gets its own. */
export const driveSetting = async (run: Run, key: string) => await getSetting(run, key) ?? (run.env.HOME ? getSetting(home(run), key) : null);

// ---- Sign-in ----
export async function connectUrl(run: Run) {
  const { env } = run;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new DriveError('Add the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets first (see SETUP.md).');
  if (!env.WORKER_URL) throw new DriveError('WORKER_URL is not set in wrangler.jsonc.');
  const state = `${isFootball(env) ? 'ball-' : ''}${randomToken()}`;
  await run.batch([putSetting(run, 'google_state', `${state}.${Date.now() + 10 * 60_000}`)]);
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: googleCallback(env), response_type: 'code',
    // Reads everything; drive.file only adds files of its own (the covers made on the page), and can't change or delete Diez's
    scope: 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent', state,
  })}`;
}

export async function finishConnect(run: Run, code: string, state: string) {
  const [want, until] = (await getSetting(run, 'google_state') ?? '').split('.');
  if (!want || want !== state || Number(until) < Date.now()) throw new DriveError('This sign-in link expired. Press Connect Google Drive again.');
  await run.exec("DELETE FROM settings WHERE key = 'google_state'"); // One use only
  const { status, j } = await askToken(run, { code, redirect_uri: googleCallback(run.env), grant_type: 'authorization_code' });
  if (!j.refresh_token) throw new DriveError(`Google didn't return a long-term sign-in (${j.error ?? status}).`);
  if (j.scope && !j.scope.includes('drive.readonly')) throw new DriveError('Tick the Google Drive permission on the Google screen, then try again.');
  cached = null;
  await run.batch([
    putSetting(run, 'google_save', j.scope?.includes('drive.file') ? '1' : ''),
    putSetting(run, 'google_refresh', await encrypt(run.env.GOOGLE_CLIENT_SECRET!, j.refresh_token)),
    run.stmt("DELETE FROM settings WHERE key = 'drive_error'"),
  ]);
}

async function accessToken(run: Run): Promise<string> {
  const { env } = run;
  const boxed = env.GOOGLE_REFRESH_TOKEN ? null : await driveSetting(run, 'google_refresh');
  const key = boxed ?? env.GOOGLE_REFRESH_TOKEN;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !key) throw new DriveError('Google Drive is not connected.', true);
  if (cached && cached.for === key && cached.until > Date.now()) return cached.token;
  let refresh = key;
  if (boxed) {
    try { refresh = await decrypt(env.GOOGLE_CLIENT_SECRET, boxed); }
    catch { throw new DriveError('The Google client secret changed. Connect Google Drive again.', true); }
  }
  const { status, j } = await askToken(run, { refresh_token: refresh, grant_type: 'refresh_token' });
  if (!j.access_token) {
    const gone = status === 400 || status === 401;
    throw new DriveError(gone ? `Google sign-in expired or was revoked (${j.error ?? status}). Connect Google Drive again.` : `Google sign-in failed (${status}).`, gone);
  }
  cached = { token: j.access_token, until: Date.now() + ((j.expires_in ?? 3600) - 120) * 1000, for: key };
  return cached.token;
}

async function get(run: Run, path: string, headers: Record<string, string> = {}, timeoutMs?: number): Promise<Response> {
  const token = await accessToken(run);
  const res = await run.fetch(`${api(run.env)}/drive/v3/${path}`, { headers: { ...headers, Authorization: `Bearer ${token}` } }, timeoutMs);
  if (res.ok) return res;
  if (res.status === 401) { cached = null; throw new DriveError('Google Drive refused the sign-in. Connect Google Drive again.', true); }
  const j = await res.json<{ error?: { message?: string } }>().catch(() => null);
  throw new DriveError(res.status === 404 ? 'File not found in Google Drive. Was it moved or deleted?' : `Google Drive: ${j?.error?.message ?? res.status}`);
}

// ---- Folders and files ----
const quote = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function list(run: Run, q: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let page = '';
  do {
    const p = new URLSearchParams({
      q: `${q} and trashed = false`, fields: `nextPageToken,files(${FIELDS})`, orderBy: 'name_natural', pageSize: '1000',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(page ? { pageToken: page } : {}),
    });
    const j = await (await get(run, `files?${p}`)).json<{ files: DriveFile[]; nextPageToken?: string }>();
    out.push(...j.files);
    page = j.nextPageToken ?? '';
  } while (page && out.length < 5000);
  return out;
}

/** The path to the folder the page opens first. Stops at the deepest part that exists. */
export async function rootPath(run: Run): Promise<{ id: string; name: string }[]> {
  const path = [{ id: 'root', name: 'My Drive' }];
  for (const name of run.env.DRIVE_ROOT_PATH.split('/').filter(Boolean)) {
    const hit = (await list(run, `'${path.at(-1)!.id}' in parents and mimeType = '${FOLDER}' and name = '${quote(name)}'`))[0];
    if (!hit) break;
    path.push({ id: hit.id, name: hit.name });
  }
  return path;
}

export function assertId(id: unknown): string {
  if (typeof id !== 'string' || !/^[\w-]{1,200}$/.test(id)) throw new DriveError('Bad Drive ID.');
  return id;
}

/** Covers and captions may sit in this subfolder, so the folder itself holds only videos. */
const KIT_FOLDER = 'thumbnails';
const isKitFolder = (f: DriveFile) => f.mimeType === FOLDER && f.name.trim().toLowerCase() === KIT_FOLDER;

export async function folderContents(run: Run, id: string) {
  const files = await list(run, `'${assertId(id)}' in parents`);
  const kit = files.find(isKitFolder);
  if (kit) files.push(...(await list(run, `'${kit.id}' in parents`)).filter(f => f.mimeType !== FOLDER && !f.mimeType.startsWith('video/')));
  const named = (...names: string[]) => (f: DriveFile) => names.includes(f.name.trim().toLowerCase());
  return {
    folders: files.filter(f => f.mimeType === FOLDER && !isKitFolder(f)),
    videos: files.filter(f => f.mimeType.startsWith('video/') || /\.(mp4|mov)$/i.test(f.name)),
    images: files.filter(f => f.mimeType === 'image/jpeg').sort((a, b) => (b.createdTime ?? '').localeCompare(a.createdTime ?? '')), // A newer cover replaces an older one
    texts: files.filter(f => /\.txt$/i.test(f.name) && (f.mimeType === 'text/plain' || f.mimeType === GDOC)),
    thumb: files.find(f => named('thumb.jpg', 'thumb.jpeg')(f) && f.mimeType === 'image/jpeg') ?? null,
    // A caption saved through Claude's Drive connector can arrive as a Google Doc
    caption: files.find(named('caption.txt')) ?? files.find(f => named('caption')(f) && (f.mimeType === GDOC || f.mimeType === 'text/plain')) ?? null,
  };
}

/** Every video below a folder, with the path to the folder it sits in. One question to Drive per folder. */
export async function videosBelow(run: Run, path: { id: string; name: string }[]) {
  const out: { f: DriveFile; path: { id: string; name: string }[] }[] = [];
  let level = [path];
  for (let depth = 0; level.length && depth < 5; depth++) {
    const lists = await Promise.all(level.slice(0, 30).map(p => list(run, `'${assertId(p.at(-1)!.id)}' in parents`)));
    const next: typeof level = [];
    lists.forEach((files, i) => {
      for (const f of files) {
        if (f.mimeType === FOLDER) { if (!isKitFolder(f)) next.push([...level[i], { id: f.id, name: f.name }]); }
        else if (f.mimeType.startsWith('video/') || /\.(mp4|mov)$/i.test(f.name)) out.push({ f, path: level[i] });
      }
    });
    level = next;
  }
  return out;
}

export async function folderName(run: Run, id: string) {
  return (await (await get(run, `files/${assertId(id)}?fields=name&supportsAllDrives=true`)).json<{ name: string }>()).name;
}
export async function fileMeta(run: Run, id: string): Promise<DriveFile & { trashed?: boolean }> {
  return (await get(run, `files/${assertId(id)}?fields=${FIELDS},trashed&supportsAllDrives=true`)).json();
}

export async function readCaption(run: Run, f: DriveFile): Promise<string> {
  if (f.mimeType !== GDOC && Number(f.size ?? 0) > 100_000) throw new DriveError('caption.txt is too big to be a caption.');
  const res = await get(run, f.mimeType === GDOC ? `files/${f.id}/export?mimeType=text/plain` : `files/${f.id}?alt=media&supportsAllDrives=true`);
  return (await res.text()).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
}

/** Google's own small picture of a video. null: none made yet. */
export async function preview(run: Run, id: string): Promise<Response | null> {
  const { thumbnailLink } = await (await get(run, `files/${assertId(id)}?fields=thumbnailLink&supportsAllDrives=true`)).json<{ thumbnailLink?: string }>();
  if (!thumbnailLink) return null;
  const host = new URL(thumbnailLink).hostname; // The token only ever goes to Google
  if (!/(^|\.)(googleusercontent|google)\.com$/.test(host) && host !== new URL(api(run.env)).hostname) return null;
  const res = await run.fetch(thumbnailLink.replace(/=s\d+$/, '=s480'), { headers: { Authorization: `Bearer ${await accessToken(run)}` } });
  return res.ok && res.headers.get('Content-Type')?.startsWith('image/') ? res : null;
}

// ---- Covers made on the page ----
/** Saves a cover as NAME 7.jpg, in the thumbnails folder if there is one, else beside its video. Always a new file, so a post that is already queued keeps the cover it has. */
export async function saveCover(run: Run, videoId: string, jpg: Uint8Array) {
  if (jpg.length > 4e6 || jpg[0] !== 0xff || jpg[1] !== 0xd8) throw new DriveError('That is not a JPG under 4 MB.');
  const { name, parents } = await (await get(run, `files/${assertId(videoId)}?fields=name,parents&supportsAllDrives=true`)).json<DriveFile>();
  const kit = parents?.[0] ? (await list(run, `'${parents[0]}' in parents and mimeType = '${FOLDER}' and name = '${KIT_FOLDER}'`))[0] : null;
  return createFile(run, `${name.replace(/\.[^.]+$/, '').trim()}.jpg`, kit ? [kit.id] : parents, 'image/jpeg', jpg);
}
async function createFile(run: Run, name: string, parents: string[] | undefined, mimeType: string, bytes: Uint8Array) {
  const cut = `diez${randomToken()}`, meta = { name, parents, mimeType };
  const res = await run.fetch(`${api(run.env)}/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name`, {
    method: 'POST', headers: { Authorization: `Bearer ${await accessToken(run)}`, 'Content-Type': `multipart/related; boundary=${cut}` },
    body: new Blob([`--${cut}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${cut}\r\nContent-Type: ${mimeType}\r\n\r\n`, bytes, `\r\n--${cut}--`]),
  });
  const j = await res.json<{ id?: string; name?: string; error?: { message?: string } }>().catch(() => null);
  if (!res.ok || !j?.id) throw new DriveError(`Google Drive did not save ${name}: ${j?.error?.message ?? res.status}`);
  return { id: j.id, name: j.name ?? name };
}

/** Pictures for X and Facebook sit together in one folder of their own, away from the videos. */
const PICTURES = 'Diez Studio pictures';
export async function savePicture(run: Run, name: string, bytes: Uint8Array) {
  const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : null;
  if (!type || bytes.length > 4e6) throw new DriveError('That is not a JPG or PNG under 4 MB.');
  let folder: string | undefined = (await list(run, `'root' in parents and mimeType = '${FOLDER}' and name = '${PICTURES}'`))[0]?.id;
  if (!folder) {
    const res = await run.fetch(`${api(run.env)}/drive/v3/files?fields=id`, {
      method: 'POST', headers: { Authorization: `Bearer ${await accessToken(run)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: PICTURES, mimeType: FOLDER, parents: ['root'] }),
    });
    folder = (await res.json<{ id?: string }>().catch(() => null))?.id;
    if (!res.ok || !folder) throw new DriveError(`Google Drive did not make the folder ${PICTURES} (${res.status}).`);
  }
  const clean = name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 100) || 'picture';
  return createFile(run, `${clean}.${type === 'image/png' ? 'png' : 'jpg'}`, [folder], type, bytes);
}

/** A link to watch one video for 3 hours, straight from the Worker, and its keyframes. */
export async function watchVideo(run: Run, id: string) {
  const f = await fileMeta(run, id);
  if (!f.mimeType.startsWith('video/') || !Number(f.size)) throw new DriveError('That is not a video.');
  const keys: number[] = [];
  await inspect(run, f, keys);
  const key = `${f.id}.${f.size}.${run.now + 3 * 3_600_000}`;
  return { url: `${run.env.WORKER_URL}/watch/${isFootball(run.env) ? 'ball/' : ''}${key}.${await sign(run.env.GOOGLE_CLIENT_SECRET!, `watch:${key}`)}`, keys };
}
const PIECE = 3_000_000; // Jumping through a video only needs a little around each spot
export async function watch(req: Request, run: Run, path: string): Promise<Response> {
  const [, key, id, size, until, sig] = path.match(/^\/watch\/(([\w-]+)\.(\d+)\.(\d+))\.([0-9a-f]{64})$/) ?? [];
  if (!key || req.method !== 'GET' || Number(until) < run.now || !await safeEqual(sig, await sign(run.env.GOOGLE_CLIENT_SECRET!, `watch:${key}`))) return new Response('Not found', { status: 404 });
  const total = Number(size), m = req.headers.get('Range')?.match(/^bytes=(\d+)-(\d*)$/), start = Number(m?.[1] ?? 0);
  if (start >= total) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
  const end = Math.min(total, start + PIECE, m?.[2] ? Number(m[2]) + 1 : total) - 1;
  const body = await downloadRange(run, id, start, end - start + 1, total);
  return new Response(body, { status: 206, headers: {
    'Content-Type': 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': run.env.SITE_URL, 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

export const download = (run: Run, id: string) => get(run, `files/${assertId(id)}?alt=media&supportsAllDrives=true`);

/** Streams one slice of a file; the body is never held in memory. */
export async function downloadRange(run: Run, id: string, offset: number, length: number, total: number, timeoutMs = 110_000): Promise<ReadableStream> {
  const res = await get(run, `files/${assertId(id)}?alt=media&supportsAllDrives=true`, { Range: `bytes=${offset}-${offset + length - 1}` }, timeoutMs);
  if (!res.body || (res.status !== 206 && length !== total)) throw new DriveError('Google Drive ignored the partial download request.');
  return res.body;
}

export async function inspect(run: Run, f: DriveFile, keys?: number[]): Promise<VideoInfo> {
  const size = Number(f.size ?? 0);
  if (!size || !f.md5Checksum) throw new DriveError('still uploading to Drive, or empty');
  return probe(size, async (offset, length) => {
    const buf = new Uint8Array(await new Response(await downloadRange(run, f.id, offset, length, size)).arrayBuffer());
    if (buf.length !== length) throw new DriveError('Google Drive sent an incomplete answer');
    return buf;
  }, keys);
}
