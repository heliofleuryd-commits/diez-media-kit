// Instagram API (Instagram Login) — publish Reels, check processing, refresh the token.
// Docs: https://developers.facebook.com/docs/instagram-platform/content-publishing

// Two ways to get a token:
//  - Instagram Login (default): token from the Meta app's Instagram setup page → graph.instagram.com
//  - Facebook Login: a (never-expiring) Page access token for the Facebook Page linked to the Instagram account
//    → graph.facebook.com. Set IG_API_HOST=facebook for this route.
const GRAPH = process.env.IG_API_HOST === 'facebook' ? 'https://graph.facebook.com/v23.0' : 'https://graph.instagram.com/v23.0';
const TOKEN_KEY = 'ig:token';

export class IgError extends Error {
  code?: number;
  retryable: boolean;
  constructor(message: string, code?: number, retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

async function kvClient() {
  const { kv } = await import('@vercel/kv');
  return kv;
}

export function igConfigured() {
  return Boolean(process.env.IG_USER_ID && (process.env.IG_ACCESS_TOKEN || process.env.KV_REST_API_URL));
}

/** Refreshed token (KV) wins over the env var, since env vars can't be rewritten at runtime. */
export async function getToken(): Promise<string> {
  try {
    const kv = await kvClient();
    const saved = await kv.get<{ token: string }>(TOKEN_KEY);
    if (saved?.token) return saved.token;
  } catch {}
  const t = process.env.IG_ACCESS_TOKEN;
  if (!t) throw new IgError('IG_ACCESS_TOKEN is not set');
  return t;
}

function userId() {
  const id = process.env.IG_USER_ID;
  if (!id) throw new IgError('IG_USER_ID is not set');
  return id;
}

async function call<T = any>(method: 'GET' | 'POST', path: string, params: Record<string, string | undefined> = {}): Promise<T> {
  const token = await getToken();
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, v);
  qs.set('access_token', token);

  const url = method === 'GET' ? `${GRAPH}${path}?${qs}` : `${GRAPH}${path}`;
  const res = await fetch(url, {
    method,
    ...(method === 'POST' ? { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs } : {}),
    cache: 'no-store',
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const e = json.error || {};
    // 1/2 = transient API error, 4/17/32/613 = rate limits. Everything else is a real failure.
    const retryable = [1, 2, 4, 17, 32, 613].includes(e.code) || res.status >= 500;
    throw new IgError(e.message || `Instagram API ${res.status}`, e.code, retryable);
  }
  return json as T;
}

export interface ContainerInput {
  videoUrl: string;
  caption: string;
  mode: 'feed' | 'trial';
}

/** Step 1: ask Instagram to download + process the video. Returns the container id. */
export async function createReelContainer({ videoUrl, caption, mode }: ContainerInput): Promise<string> {
  const params: Record<string, string> = {
    media_type: 'REELS',
    video_url: videoUrl,
    caption,
  };
  if (mode === 'trial') {
    // Trial Reels are shown to non-followers first; MANUAL = we graduate them ourselves in the app.
    params.trial_params = JSON.stringify({ graduation_strategy: 'MANUAL' });
    params.share_to_feed = 'false';
  } else {
    params.share_to_feed = 'true';
  }
  const r = await call<{ id: string }>('POST', `/${userId()}/media`, params);
  return r.id;
}

export type ContainerStatus = 'IN_PROGRESS' | 'FINISHED' | 'ERROR' | 'EXPIRED' | 'PUBLISHED';

export async function getContainerStatus(containerId: string): Promise<{ status: ContainerStatus; detail?: string }> {
  const r = await call<{ status_code: ContainerStatus; status?: string }>('GET', `/${containerId}`, { fields: 'status_code,status' });
  return { status: r.status_code, detail: r.status };
}

/** Step 2: publish a FINISHED container. Returns the media id. */
export async function publishContainer(containerId: string): Promise<string> {
  const r = await call<{ id: string }>('POST', `/${userId()}/media_publish`, { creation_id: containerId });
  return r.id;
}

export async function getPermalink(mediaId: string): Promise<string | undefined> {
  try {
    const r = await call<{ permalink?: string }>('GET', `/${mediaId}`, { fields: 'permalink' });
    return r.permalink;
  } catch { return undefined; }
}

/** Long-lived tokens last 60 days; refresh weekly (token must be ≥ 24h old). */
export async function refreshTokenIfDue(force = false): Promise<{ refreshed: boolean; reason?: string }> {
  if (!igConfigured()) return { refreshed: false, reason: 'Instagram not configured' };
  if (process.env.IG_API_HOST === 'facebook') return { refreshed: false, reason: 'Facebook Page tokens do not expire' };
  const kv = await kvClient();
  const saved = await kv.get<{ token: string; refreshedAt: number }>(TOKEN_KEY);
  const weekMs = 7 * 24 * 3600 * 1000;
  if (!force && saved && Date.now() - saved.refreshedAt < weekMs) return { refreshed: false, reason: 'refreshed within the last 7 days' };

  const current = saved?.token || process.env.IG_ACCESS_TOKEN;
  if (!current) return { refreshed: false, reason: 'no token' };
  const res = await fetch(
    `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(current)}`,
    { cache: 'no-store' },
  );
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) throw new IgError(json.error?.message || `Token refresh failed (${res.status})`);
  await kv.set(TOKEN_KEY, { token: json.access_token, refreshedAt: Date.now() });
  return { refreshed: true };
}
