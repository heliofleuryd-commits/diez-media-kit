// Minimal single-user OAuth 2.1 (authorization code + PKCE + dynamic client registration)
// for the Claude custom connector. Fully stateless: clients, codes and tokens are signed JWTs.
//
// SECURITY: these JWTs are signed with a key derived from ADMIN_JWT_SECRET but *different* from the
// admin-cookie key, because lib/auth.ts only checks signatures. Sharing the key would let a (public)
// client_id or an MCP token be replayed as an admin cookie.

import { createHash, timingSafeEqual } from 'crypto';
import { SignJWT, jwtVerify } from 'jose';

function key() {
  const s = process.env.ADMIN_JWT_SECRET;
  if (!s) throw new Error('ADMIN_JWT_SECRET is not set');
  return new TextEncoder().encode(`${s}::mcp-oauth`);
}

type Use = 'client' | 'code' | 'access' | 'refresh' | 'cover' | 'picture';

async function sign(use: Use, claims: Record<string, unknown>, ttl?: string) {
  let j = new SignJWT({ ...claims, use }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt();
  if (ttl) j = j.setExpirationTime(ttl);
  return j.sign(key());
}

async function verify<T = Record<string, any>>(token: string, use: Use): Promise<T | null> {
  try {
    const { payload } = await jwtVerify(token, key());
    return payload.use === use ? (payload as T) : null;
  } catch { return null; }
}

export const signClient = (redirectUris: string[], name?: string) => sign('client', { redirect_uris: redirectUris, name });
export const verifyClient = (id: string) => verify<{ redirect_uris: string[]; name?: string }>(id, 'client');

export const signCode = (c: { client_id: string; redirect_uri: string; code_challenge: string }) => sign('code', c, '5m');
export const verifyCode = (code: string) => verify<{ client_id: string; redirect_uri: string; code_challenge: string }>(code, 'code');

/** A link that can do one thing: save a cover for one video. */
export const signCover = (c: { channel: 'gaming' | 'football'; file: string }) => sign('cover', c, '30m');
export const verifyCover = (t: string) => verify<{ channel: 'gaming' | 'football'; file: string }>(t, 'cover');

/** A link that can do one thing: put pictures in the folder for X and Facebook. */
export const signPicture = () => sign('picture', {}, '30m');
export const verifyPicture = async (t: string) => Boolean(await verify(t, 'picture'));

export async function issueTokens(clientId: string) {
  return {
    access_token: await sign('access', { client_id: clientId }, '30d'),
    refresh_token: await sign('refresh', { client_id: clientId }, '180d'),
    token_type: 'Bearer',
    expires_in: 30 * 24 * 3600,
  };
}
export const verifyRefresh = (t: string) => verify<{ client_id: string }>(t, 'refresh');

export async function verifyBearer(req: Request): Promise<boolean> {
  const h = req.headers.get('authorization') || '';
  const m = h.match(/^Bearer (.+)$/i);
  return m ? Boolean(await verify(m[1], 'access')) : false;
}

export function pkceOk(verifier: string, challenge: string) {
  const computed = createHash('sha256').update(verifier).digest('base64url');
  const a = Buffer.from(computed), b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function passwordOk(input: string) {
  const real = process.env.ADMIN_PASSWORD || '';
  if (!real) return false;
  const a = createHash('sha256').update(input).digest(), b = createHash('sha256').update(real).digest();
  return timingSafeEqual(a, b);
}

export function getOrigin(req: Request) {
  const h = req.headers;
  const host = h.get('x-forwarded-host') || h.get('host') || new URL(req.url).host;
  const proto = h.get('x-forwarded-proto') || (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

/** Anyone can register a client, so the approval page only ever sends its code to Claude (or to localhost for dev tools). */
export function redirectAllowed(uri: string) {
  try {
    const u = new URL(uri);
    return (u.protocol === 'https:' && ['claude.ai', 'claude.com'].includes(u.hostname)) || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'));
  } catch { return false; }
}

/** Blocks password guessing on the approval page: 10 failures per 15 minutes. */
export async function tooManyAttempts(): Promise<boolean> {
  try {
    const { kv } = await import('@vercel/kv');
    const n = Number((await kv.get('ig:oauth:fails')) || 0);
    return n >= 10;
  } catch { return false; }
}
export async function recordFailure() {
  try {
    const { kv } = await import('@vercel/kv');
    const n = await kv.incr('ig:oauth:fails');
    if (n === 1) await kv.expire('ig:oauth:fails', 15 * 60);
  } catch {}
}
