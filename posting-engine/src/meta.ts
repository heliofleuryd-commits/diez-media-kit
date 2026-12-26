import type { Run } from './env.ts';

/**
 * token: the access token is dead. limit: the 24h posting limit. restricted: Meta flagged or limited the account.
 * rate: too many API requests in the last hour, clears by itself. network: no usable answer. other: anything else.
 */
export class MetaError extends Error {
  readonly kind: 'token' | 'limit' | 'restricted' | 'rate' | 'network' | 'other';
  constructor(message: string, kind: MetaError['kind'] = 'other') { super(message); this.kind = kind; }
  /** Affects every post, so the queue has to stop. */
  get stopsQueue() { return this.kind === 'token' || this.kind === 'restricted'; }
  /** Says nothing about this post, so it must never cost the post a try. */
  get notThePost() { return this.stopsQueue || this.kind === 'rate'; }
}

interface GraphError { message?: string; code?: number; error_subcode?: number; error_user_msg?: string }

/** App, user, Page and Instagram request limits. */
const RATE_CODES = [4, 17, 32, 613, 80001, 80002];

export function toMetaError(e: GraphError, status: number): MetaError {
  const sub = e.error_subcode;
  const kind = e.code === 190 ? 'token'
    : sub === 2207042 ? 'limit'
    : sub === 2207050 || sub === 2207051 || e.code === 368 ? 'restricted'
    : RATE_CODES.includes(e.code ?? 0) ? 'rate' : 'other';
  const text = e.error_user_msg || e.message || `HTTP ${status}`;
  return new MetaError(`${text} (Meta code ${e.code ?? status}${sub ? `/${sub}` : ''})`, kind);
}

async function send<T>(run: Run, url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try { res = await run.fetch(url, init); }
  // Never pass the original error on: it can contain the URL, and the URL contains the token
  catch (e) { throw new MetaError(`No answer from Meta (${(e as Error)?.name === 'TimeoutError' ? 'timed out' : 'network error'})`, 'network'); }
  const j = await res.json<{ error?: GraphError }>().catch(() => null);
  if (!res.ok || j?.error) throw toMetaError(j?.error ?? {}, res.status);
  if (!j) throw new MetaError('Meta sent an unreadable answer', 'network');
  return j as T;
}

const graph = (run: Run) => `${run.env.GRAPH_BASE || 'https://graph.facebook.com'}/${run.env.GRAPH_VERSION}`;

export const graphGet = <T>(run: Run, token: string, path: string, params: Record<string, string> = {}) =>
  send<T>(run, `${graph(run)}/${path}?${new URLSearchParams({ ...params, access_token: token })}`, {});

export function graphPost<T>(run: Run, token: string, path: string, params: Record<string, string> | FormData) {
  const body = params instanceof FormData ? params : new URLSearchParams(params);
  body.set('access_token', token);
  return send<T>(run, `${graph(run)}/${path}`, { method: 'POST', body });
}

/** Hosted-file upload: Meta fetches fileUrl itself. */
export const rupload = (run: Run, token: string, videoId: string, fileUrl: string) =>
  send<{ success?: boolean }>(run, `${run.env.RUPLOAD_BASE || 'https://rupload.facebook.com'}/video-upload/${run.env.GRAPH_VERSION}/${videoId}`, {
    method: 'POST', headers: { Authorization: `OAuth ${token}`, file_url: fileUrl },
  });

export function userToken(run: Run): string {
  if (!run.env.META_TOKEN) throw new MetaError('META_TOKEN is not set', 'token');
  return run.env.META_TOKEN;
}

let page: { token: string; from: string; until: number } | null = null;
/** Page posts need a Page token, derived from the System User token. Kept in memory only. */
export async function pageToken(run: Run): Promise<string> {
  const from = userToken(run);
  if (page && page.from === from && page.until > Date.now()) return page.token;
  const j = await graphGet<{ access_token?: string }>(run, from, run.env.FB_PAGE_ID, { fields: 'access_token' });
  if (!j.access_token) throw new MetaError('The token has no access to the Facebook Page. Assign the Page to the System User.');
  page = { token: j.access_token, from, until: Date.now() + 10 * 60_000 };
  return page.token;
}

/** Every Page the token can post to, with its Instagram account. No secrets in the answer. */
export async function metaPages(run: Run) {
  const j = await graphGet<{ data?: { id: string; name?: string; instagram_business_account?: { id: string; username?: string } }[] }>(
    run, userToken(run), 'me/accounts', { fields: 'id,name,instagram_business_account{id,username}', limit: '100' });
  return { pages: (j.data ?? []).map(p => ({ id: p.id, name: p.name ?? '', instagram: p.instagram_business_account ?? null })) };
}

/** Confirms the token works and that the Page's linked Instagram account is the expected one. */
export async function verifyAccounts(run: Run) {
  const { env } = run;
  const j = await graphGet<{ name?: string; instagram_business_account?: { id: string; username?: string } }>(
    run, userToken(run), env.FB_PAGE_ID, { fields: 'name,instagram_business_account{id,username}' });
  const ig = j.instagram_business_account;
  if (!ig) throw new MetaError('The token works, but shows no Instagram account linked to the Page.');
  if (ig.id !== env.IG_USER_ID) throw new MetaError(`Wrong Instagram ID in wrangler.jsonc: the Page is linked to ${ig.username ?? '?'} (${ig.id}), not ${env.IG_USER_ID}.`);
  return { page: j.name ?? '', instagram: ig.username ?? '' };
}
