// Web Push: how a message gets from here to the app on the phone (RFC 8291 and 8292). Free, straight to Apple's or Google's push server.
import { decrypt, encrypt } from './crypto.ts';
import { DAY, HOUR, getSetting, type Run } from './env.ts';

const enc = new TextEncoder();
const P256 = { name: 'ECDSA', namedCurve: 'P-256' };
export const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

export interface Device { endpoint: string; p256dh: string; auth: string }
interface Keys { pub: string; key: JsonWebKey }

/** This Worker's own key pair, made on first use. The phone only accepts messages signed with it. */
export async function pushKeys(run: Run): Promise<Keys> {
  const secret = run.env.GOOGLE_CLIENT_SECRET ?? run.env.UPLOAD_PASSWORD;
  if (!secret) throw new Error('No secret to protect the push key with');
  const boxed = await getSetting(run, 'push_keys');
  if (boxed) try { return JSON.parse(await decrypt(secret, boxed)); } catch { /* The secret was changed: start again below */ }
  const pair = await crypto.subtle.generateKey(P256, true, ['sign', 'verify']) as CryptoKeyPair;
  const keys = { pub: b64(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer), key: await crypto.subtle.exportKey('jwk', pair.privateKey) as JsonWebKey };
  await run.batch([
    run.stmt('DELETE FROM settings WHERE key = ? AND value = ?', 'push_keys', boxed ?? ''),
    run.stmt('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', 'push_keys', await encrypt(secret, JSON.stringify(keys))),
    ...(boxed ? [run.stmt('DELETE FROM devices')] : []), // They only know the old key. The app signs up again when it opens.
  ]);
  return JSON.parse(await decrypt(secret, (await getSetting(run, 'push_keys'))!)); // Two at once: the first one counts
}

const HOSTS = /^https:\/\/(web\.push\.apple\.com|[\w-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com)\//;
/** Only real push servers, so this can't be used to call anything else. */
export const goodDevice = (run: Run, d: Partial<Device>): d is Device => {
  try {
    return typeof d.endpoint === 'string' && d.endpoint.length < 1000 && (HOSTS.test(d.endpoint) || Boolean(run.env.PUSH_BASE && d.endpoint.startsWith(run.env.PUSH_BASE)))
      && unb64(String(d.p256dh)).length === 65 && unb64(String(d.auth)).length === 16;
  } catch { return false; }
};

async function hkdf(salt: Uint8Array, secret: ArrayBuffer | Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** Only the phone itself can read the result. */
async function seal(d: Device, text: string) {
  const theirs = unb64(d.p256dh), pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
  const pub = await crypto.subtle.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256);
  const ikm = await hkdf(unb64(d.auth), shared, join(enc.encode('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(enc.encode(text), Uint8Array.of(2)));
  return join(salt, Uint8Array.of(0, 0, 16, 0, ours.length), ours, new Uint8Array(box));
}

async function proof(run: Run, keys: Keys, endpoint: string) {
  const part = (o: object) => b64(enc.encode(JSON.stringify(o)));
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor((Date.now() + 12 * HOUR) / 1000), sub: run.env.SITE_URL || run.env.WORKER_URL })}`;
  const key = await crypto.subtle.importKey('jwk', keys.key, P256, false, ['sign']);
  return `vapid t=${text}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(text)))}, k=${keys.pub}`;
}

/** ok: delivered to the push server. gone: the app was removed or notifications were turned off. */
export async function push(run: Run, keys: Keys, d: Device, message: object): Promise<{ state: 'ok' | 'gone' | 'failed'; error?: string }> {
  try {
    const res = await run.fetch(d.endpoint, {
      method: 'POST', body: await seal(d, JSON.stringify(message)), redirect: 'manual',
      headers: { Authorization: await proof(run, keys, d.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(DAY / 1000), Urgency: 'high' },
    }, 10_000);
    if (res.ok) { await res.body?.cancel(); return { state: 'ok' }; }
    const why = (await res.text()).slice(0, 200);
    return res.status === 404 || res.status === 410 ? { state: 'gone' } : { state: 'failed', error: `${res.status} ${why}` };
  } catch (e) { return { state: 'failed', error: (e as Error).message }; }
}
