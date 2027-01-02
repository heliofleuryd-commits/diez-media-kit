// X: pictures, picture sets and videos on one account. X charges per post, and much more for a post with a link in it.
// The four keys belong to Diez's own app and account and don't expire, so there is no sign-in to keep alive.
import { getSetting, putSetting, type Env, type Run } from '../env.ts';
import { downloadRange } from '../drive.ts';

/**
 * post: X refuses this post. wait: too many requests, try later. stop: keys or credit, nothing can go out.
 * unclear: no usable answer, so it may or may not have worked.
 */
export class SocialError extends Error {
  readonly kind: 'post' | 'wait' | 'stop' | 'unclear';
  constructor(message: string, kind: SocialError['kind']) { super(message); this.kind = kind; }
}

/** X takes at most 8 MB at a time. */
export const SEGMENT = 8_000_000;
const api = (env: Env) => env.X_API_BASE || 'https://api.x.com';
export const xReady = (env: Env) => Boolean(env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET);

// ---- Signing (OAuth 1.0a) ----
const pct = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** The body isn't part of the signature: everything here is JSON or multipart. */
export async function oauthHeader(env: Env, method: string, url: string, nonce: string, seconds: number) {
  const u = new URL(url);
  const own: [string, string][] = [['oauth_consumer_key', env.X_API_KEY!], ['oauth_nonce', nonce], ['oauth_signature_method', 'HMAC-SHA1'],
    ['oauth_timestamp', String(seconds)], ['oauth_token', env.X_ACCESS_TOKEN!], ['oauth_version', '1.0']];
  const all = [...own, ...u.searchParams].map(([k, v]) => `${pct(k)}=${pct(v)}`).sort().join('&');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(`${pct(env.X_API_SECRET!)}&${pct(env.X_ACCESS_SECRET!)}`), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${method}&${pct(u.origin + u.pathname)}&${pct(all)}`));
  return `OAuth ${[...own, ['oauth_signature', btoa(String.fromCharCode(...new Uint8Array(sig)))]].map(([k, v]) => `${k}="${pct(v)}"`).join(', ')}`;
}

interface Problem { title?: string; detail?: string; errors?: { message?: string; detail?: string }[] }
async function call<T>(run: Run, method: string, path: string, body?: BodyInit, type?: string, timeoutMs?: number): Promise<T> {
  const url = `${api(run.env)}${path}`;
  let res: Response;
  try {
    const Authorization = await oauthHeader(run.env, method, url, crypto.randomUUID().replace(/-/g, ''), Math.floor(Date.now() / 1000));
    res = await run.fetch(url, { method, headers: { Authorization, ...(type ? { 'Content-Type': type } : {}) }, body }, timeoutMs);
  } catch (e) { throw new SocialError(`No answer from X (${(e as Error)?.name === 'TimeoutError' ? 'timed out' : 'network error'})`, 'unclear'); }
  const text = await res.text().catch(() => '');
  let j: (T & Problem) | null = null;
  try { j = JSON.parse(text); } catch { /* Some good answers are empty */ }
  if (res.ok) return (j ?? {}) as T;
  const why = (j?.errors?.[0]?.message ?? j?.errors?.[0]?.detail ?? j?.detail ?? j?.title ?? `HTTP ${res.status}`).slice(0, 300);
  if (res.status === 402) throw new SocialError('The X credit is used up. Buy more at console.x.com, under Billing.', 'stop');
  if (res.status === 401) throw new SocialError(`X refused the keys: ${why}`, 'stop');
  if (res.status === 429) throw new SocialError(`X asked for a pause: ${why}`, 'wait');
  throw new SocialError(`X: ${why}`, res.status >= 500 ? 'unclear' : 'post');
}
const postJson = <T>(run: Run, path: string, body: object) => call<T>(run, 'POST', path, JSON.stringify(body), 'application/json');

/** Before the first post: is this really Diez's account? */
export async function xVerify(run: Run) {
  const { env } = run, want = `${env.X_USERNAME}/${env.X_ACCESS_TOKEN!.split('-')[0]}`;
  if (await getSetting(run, 'x_verified') === want) return;
  const { data } = await call<{ data?: { username?: string } }>(run, 'GET', '/2/users/me');
  if (data?.username?.toLowerCase() !== env.X_USERNAME.toLowerCase()) throw new SocialError(`The X keys belong to @${data?.username ?? '?'}, not @${env.X_USERNAME}.`, 'stop');
  await run.batch([putSetting(run, 'x_verified', want)]);
}

// ---- Files ----
export interface Media { id: string; name: string; mime: string; size: number; md5: string }
/** How far one file is. next: the next piece of a video. wait: X is still working on it. */
export interface Prepared { id?: string; next?: number; sent?: boolean; done?: boolean }
interface Upload { data?: { id?: string; processing_info?: { state?: string; error?: { message?: string } } } }

const settle = (s: Prepared, r: Upload): Prepared => {
  const info = r.data?.processing_info;
  if (info?.state === 'failed') throw new SocialError(`X could not use the file${info.error?.message ? `: ${info.error.message}` : ''}`, 'post');
  return { id: s.id ?? r.data?.id, sent: true, done: !info || info.state === 'succeeded' };
};

export async function xPicture(run: Run, m: Media, bytes: ArrayBuffer): Promise<Prepared> {
  const form = new FormData();
  form.set('media', new File([bytes], m.name, { type: m.mime }));
  form.set('media_category', 'tweet_image');
  const s = settle({}, await call<Upload>(run, 'POST', '/2/media/upload', form));
  if (!s.id) throw new SocialError('X sent no ID for the picture', 'unclear');
  return s;
}

/** One piece, straight from Drive to X without holding it. */
async function append(run: Run, m: Media, id: string, index: number) {
  const from = index * SEGMENT, length = Math.min(SEGMENT, m.size - from), cut = `diez${crypto.randomUUID()}`, enc = new TextEncoder();
  const head = enc.encode(`--${cut}\r\nContent-Disposition: form-data; name="segment_index"\r\n\r\n${index}\r\n--${cut}\r\nContent-Disposition: form-data; name="media"; filename="part"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const tail = enc.encode(`\r\n--${cut}--\r\n`);
  const source = await downloadRange(run, m.id, from, length, m.size);
  const body = new FixedLengthStream(head.length + length + tail.length); // Breaks the request if Drive stops early
  const pump = async () => {
    let w = body.writable.getWriter();
    await w.write(head); w.releaseLock();
    await source.pipeTo(body.writable, { preventClose: true });
    w = body.writable.getWriter();
    await w.write(tail); await w.close();
  };
  pump().catch(e => body.writable.abort(e).catch(() => {})); // Shows up as a failed request
  await call(run, 'POST', `/2/media/upload/${id}/append`, body.readable, `multipart/form-data; boundary=${cut}`, 110_000);
}

/** Goes on where the last run stopped. save: keeps how far it is after every step. */
export async function xVideo(run: Run, m: Media, s: Prepared, save: (s: Prepared) => Promise<void>): Promise<Prepared> {
  if (!s.id) {
    const r = await postJson<Upload>(run, '/2/media/upload/initialize', { media_type: m.mime, total_bytes: m.size, media_category: 'tweet_video' });
    if (!r.data?.id) throw new SocialError('X sent no ID for the video', 'unclear');
    await save(s = { id: r.data.id, next: 0 });
  }
  const pieces = Math.ceil(m.size / SEGMENT);
  while (!s.sent && s.next! < pieces) {
    if (run.full) return s;
    await append(run, m, s.id!, s.next!);
    await save(s = { ...s, next: s.next! + 1 });
  }
  if (run.full) return s;
  if (!s.sent) await save(s = settle(s, await call<Upload>(run, 'POST', `/2/media/upload/${s.id}/finalize`)));
  else if (!s.done) await save(s = settle(s, await call<Upload>(run, 'GET', `/2/media/upload?command=STATUS&media_id=${s.id}`)));
  return s;
}

export async function xPost(run: Run, text: string, ids: string[]) {
  const r = await postJson<{ data?: { id?: string } }>(run, '/2/tweets', { ...(text ? { text } : {}), ...(ids.length ? { media: { media_ids: ids } } : {}) });
  if (!r.data?.id) throw new SocialError('X sent no ID for the post', 'unclear');
  return { id: r.data.id, permalink: `https://x.com/${run.env.X_USERNAME}/status/${r.data.id}` };
}
