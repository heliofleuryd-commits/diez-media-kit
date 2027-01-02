// X: pictures, picture sets and videos on one account. X charges per post, and much more for a post with a link in it.
// Diez signs in once (OAuth 2.0; X refuses the older kind for apps made since December 2026). A sign-in lasts two hours and is renewed
// with a key that works once, so each new one is saved before anything else happens.
import { getSetting, Lock, MIN, putSetting, type Env, type Run } from '../env.ts';
import { decrypt, encrypt, randomToken } from '../crypto.ts';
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
export const xReady = async (run: Run) => Boolean(run.env.X_CLIENT_ID && run.env.X_CLIENT_SECRET && await getSetting(run, 'x_tokens'));

// ---- Sign-in ----
const SCOPES = 'tweet.read tweet.write users.read media.write offline.access';
const callback = (env: Env) => `${env.WORKER_URL}/upload/oauth/x/callback`;
const base64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
interface Tokens { access: string; until: number; refresh: string }
interface TokenAnswer { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }
/** Read once per run, and only replaced by this run itself. */
const held = new WeakMap<Run, Tokens>();

export async function xConnectUrl(run: Run) {
  const { env } = run;
  if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) throw new SocialError('Add the X_CLIENT_ID and X_CLIENT_SECRET secrets first (see SETUP.md).', 'stop');
  const state = randomToken(), verifier = randomToken() + randomToken();
  await run.batch([putSetting(run, 'x_state', `${state}.${Date.now() + 10 * MIN}.${verifier}`)]);
  const code_challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return `https://x.com/i/oauth2/authorize?${new URLSearchParams({
    response_type: 'code', client_id: env.X_CLIENT_ID, redirect_uri: callback(env), scope: SCOPES, state, code_challenge, code_challenge_method: 'S256',
  }).toString().replaceAll('+', '%20')}`;
}

async function askX(run: Run, params: Record<string, string>): Promise<{ status: number; j: TokenAnswer }> {
  const { env } = run;
  let res: Response;
  try {
    res = await run.fetch(`${api(env)}/2/oauth2/token`, {
      method: 'POST', body: new URLSearchParams(params), headers: { Authorization: `Basic ${btoa(`${encodeURIComponent(env.X_CLIENT_ID!)}:${encodeURIComponent(env.X_CLIENT_SECRET!)}`)}` },
    });
  } catch { throw new SocialError('No answer from X while signing in', 'unclear'); }
  return { status: res.status, j: await res.json<TokenAnswer>().catch(() => ({})) };
}
const toTokens = (j: TokenAnswer): Tokens => ({ access: j.access_token!, refresh: j.refresh_token!, until: Date.now() + (j.expires_in ?? 7200) * 1000 });
const boxed = (run: Run, t: Tokens) => encrypt(run.env.X_CLIENT_SECRET!, JSON.stringify(t));

export async function xFinishConnect(run: Run, code: string, state: string) {
  const [want, until, verifier] = (await getSetting(run, 'x_state') ?? '').split('.');
  if (!want || want !== state || Number(until) < Date.now()) throw new SocialError('This sign-in link expired. Open the connect link again.', 'stop');
  await run.exec("DELETE FROM settings WHERE key = 'x_state'"); // One use only
  const { status, j } = await askX(run, { code, grant_type: 'authorization_code', redirect_uri: callback(run.env), code_verifier: verifier });
  if (!j.access_token || !j.refresh_token) throw new SocialError(`X did not complete the sign-in (${j.error_description ?? j.error ?? status}).`, 'stop');
  const missing = SCOPES.split(' ').filter(s => !(j.scope ?? SCOPES).split(' ').includes(s));
  if (missing.length) throw new SocialError(`X did not give these permissions: ${missing.join(', ')}.`, 'stop');
  held.set(run, toTokens(j));
  await xVerify(run); // Before it is saved: no other account can ever be stored
  await run.batch([putSetting(run, 'x_tokens', await boxed(run, held.get(run)!)), run.stmt("DELETE FROM settings WHERE key = 'x_error'")]);
}

const read = async (run: Run): Promise<Tokens> => {
  const box = await getSetting(run, 'x_tokens');
  if (!box) throw new SocialError('X is not connected.', 'stop');
  try { return JSON.parse(await decrypt(run.env.X_CLIENT_SECRET!, box)); }
  catch { throw new SocialError('The X client secret changed. Connect X again.', 'stop'); }
};
/** A sign-in that works for at least `left` more. Called with time to spare before a post, so the post itself never has to wait for one. */
export async function xToken(run: Run, left = 2 * MIN): Promise<string> {
  let t = held.get(run) ?? await read(run);
  if (t.until - Date.now() < left) {
    // The renewal key works once: two at the same time would lose the sign-in
    const lock = new Lock(run, 'x_token', 3 * MIN);
    if (!await lock.acquire()) throw new SocialError('The X sign-in is being renewed', 'wait');
    try {
      t = await read(run); // Someone else may just have done it
      if (t.until - Date.now() < left) {
        const { status, j } = await askX(run, { refresh_token: t.refresh, grant_type: 'refresh_token' });
        if (!j.access_token) {
          if (status === 400 || status === 401) throw new SocialError(`The X sign-in ended (${j.error ?? status}). Connect X again.`, 'stop');
          throw new SocialError(`X could not renew the sign-in (${status})`, 'wait');
        }
        t = toTokens({ ...j, refresh_token: j.refresh_token ?? t.refresh });
        const save = putSetting(run, 'x_tokens', await boxed(run, t));
        for (let i = 0; ; i++) try { await run.batch([save]); break; } catch (e) { if (i === 3) throw e; } // Losing it means signing in again
      }
    } finally { await lock.release(); }
  }
  held.set(run, t);
  return t.access;
}

interface Problem { title?: string; detail?: string; errors?: { message?: string; detail?: string }[] }
async function call<T>(run: Run, method: string, path: string, body?: BodyInit, type?: string, timeoutMs?: number): Promise<T> {
  const Authorization = `Bearer ${await xToken(run)}`;
  let res: Response;
  try {
    res = await run.fetch(`${api(run.env)}${path}`, { method, headers: { Authorization, ...(type ? { 'Content-Type': type } : {}) }, body }, timeoutMs);
  } catch (e) { throw new SocialError(`No answer from X (${(e as Error)?.name === 'TimeoutError' ? 'timed out' : 'network error'})`, 'unclear'); }
  const text = await res.text().catch(() => '');
  let j: (T & Problem) | null = null;
  try { j = JSON.parse(text); } catch { /* Some good answers are empty */ }
  if (res.ok) return (j ?? {}) as T;
  const why = (j?.errors?.[0]?.message ?? j?.errors?.[0]?.detail ?? j?.detail ?? j?.title ?? `HTTP ${res.status}`).slice(0, 300);
  if (res.status === 402) throw new SocialError('The X credit is used up. Buy more at console.x.com, under Billing.', 'stop');
  if (res.status === 401) throw new SocialError(`X refused the sign-in: ${why}`, 'stop');
  if (res.status === 429) throw new SocialError(`X asked for a pause: ${why}`, 'wait');
  throw new SocialError(`X: ${why}`, res.status >= 500 ? 'unclear' : 'post');
}
const postJson = <T>(run: Run, path: string, body: object) => call<T>(run, 'POST', path, JSON.stringify(body), 'application/json');

/** Is this really Diez's account? */
export async function xVerify(run: Run) {
  const { data } = await call<{ data?: { username?: string } }>(run, 'GET', '/2/users/me');
  if (data?.username?.toLowerCase() !== run.env.X_USERNAME.toLowerCase()) throw new SocialError(`That is @${data?.username ?? '?'}, and posts only go to @${run.env.X_USERNAME}. Switch account on x.com and connect again.`, 'stop');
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
