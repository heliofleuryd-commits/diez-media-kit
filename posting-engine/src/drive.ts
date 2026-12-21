import { getSetting, putSetting, type Env, type Run } from './env.ts';
import { decrypt, encrypt, randomToken } from './crypto.ts';
import { probe, type VideoInfo } from './mp4.ts';

export class DriveError extends Error {
  readonly auth: boolean;
  constructor(message: string, auth = false) { super(message); this.auth = auth; }
}

export interface DriveFile {
  id: string; name: string; mimeType: string; size?: string; md5Checksum?: string; createdTime?: string;
  imageMediaMetadata?: { width?: number; height?: number };
}
interface TokenAnswer { access_token?: string; refresh_token?: string; scope?: string; expires_in?: number; error?: string }

const FOLDER = 'application/vnd.google-apps.folder';
const GDOC = 'application/vnd.google-apps.document';
const FIELDS = 'id,name,mimeType,size,md5Checksum,createdTime,imageMediaMetadata(width,height)';
const api = (env: Env) => env.GOOGLE_API_BASE || 'https://www.googleapis.com';
const callback = (env: Env) => `${env.WORKER_URL}/upload/oauth/google/callback`;

let cached: { token: string; until: number; for: string } | null = null;

async function askToken(run: Run, params: Record<string, string>): Promise<{ status: number; j: TokenAnswer }> {
  const { env } = run;
  const res = await run.fetch(env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, ...params }),
  });
  return { status: res.status, j: await res.json<TokenAnswer>().catch(() => ({})) };
}

// ---- Sign-in ----
export async function connectUrl(run: Run) {
  const { env } = run;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new DriveError('Add the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets first (see SETUP.md).');
  if (!env.WORKER_URL) throw new DriveError('WORKER_URL is not set in wrangler.jsonc.');
  const state = randomToken();
  await run.batch([putSetting(run, 'google_state', `${state}.${Date.now() + 10 * 60_000}`)]);
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: callback(env), response_type: 'code',
    scope: 'https://www.googleapis.com/auth/drive.readonly', access_type: 'offline', prompt: 'consent', state,
  })}`;
}

export async function finishConnect(run: Run, code: string, state: string) {
  const [want, until] = (await getSetting(run, 'google_state') ?? '').split('.');
  if (!want || want !== state || Number(until) < Date.now()) throw new DriveError('This sign-in link expired. Press Connect Google Drive again.');
  await run.exec("DELETE FROM settings WHERE key = 'google_state'"); // One use only
  const { status, j } = await askToken(run, { code, redirect_uri: callback(run.env), grant_type: 'authorization_code' });
  if (!j.refresh_token) throw new DriveError(`Google didn't return a long-term sign-in (${j.error ?? status}).`);
  if (j.scope && !j.scope.includes('drive.readonly')) throw new DriveError('Tick the Google Drive permission on the Google screen, then try again.');
  cached = null;
  await run.batch([
    putSetting(run, 'google_refresh', await encrypt(run.env.GOOGLE_CLIENT_SECRET!, j.refresh_token)),
    run.stmt("DELETE FROM settings WHERE key = 'drive_error'"),
  ]);
}

async function accessToken(run: Run): Promise<string> {
  const { env } = run;
  const boxed = env.GOOGLE_REFRESH_TOKEN ? null : await getSetting(run, 'google_refresh');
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

export async function folderContents(run: Run, id: string) {
  const files = await list(run, `'${assertId(id)}' in parents`);
  const named = (...names: string[]) => (f: DriveFile) => names.includes(f.name.trim().toLowerCase());
  return {
    folders: files.filter(f => f.mimeType === FOLDER),
    videos: files.filter(f => f.mimeType.startsWith('video/') || /\.(mp4|mov)$/i.test(f.name)),
    images: files.filter(f => f.mimeType === 'image/jpeg'),
    texts: files.filter(f => /\.txt$/i.test(f.name) && (f.mimeType === 'text/plain' || f.mimeType === GDOC)),
    thumb: files.find(f => named('thumb.jpg', 'thumb.jpeg')(f) && f.mimeType === 'image/jpeg') ?? null,
    // A caption saved through Claude's Drive connector can arrive as a Google Doc
    caption: files.find(named('caption.txt')) ?? files.find(f => named('caption')(f) && (f.mimeType === GDOC || f.mimeType === 'text/plain')) ?? null,
  };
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

export const download = (run: Run, id: string) => get(run, `files/${assertId(id)}?alt=media&supportsAllDrives=true`);

/** Streams one slice of a file; the body is never held in memory. */
export async function downloadRange(run: Run, id: string, offset: number, length: number, total: number, timeoutMs = 110_000): Promise<ReadableStream> {
  const res = await get(run, `files/${assertId(id)}?alt=media&supportsAllDrives=true`, { Range: `bytes=${offset}-${offset + length - 1}` }, timeoutMs);
  if (!res.body || (res.status !== 206 && length !== total)) throw new DriveError('Google Drive ignored the partial download request.');
  return res.body;
}

export async function inspect(run: Run, f: DriveFile): Promise<VideoInfo> {
  const size = Number(f.size ?? 0);
  if (!size || !f.md5Checksum) throw new DriveError('still uploading to Drive, or empty');
  return probe(size, async (offset, length) => {
    const buf = new Uint8Array(await new Response(await downloadRange(run, f.id, offset, length, size)).arrayBuffer());
    if (buf.length !== length) throw new DriveError('Google Drive sent an incomplete answer');
    return buf;
  });
}
