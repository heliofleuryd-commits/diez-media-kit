const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map(x => parseInt(x, 16)));

export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(24)));
const sha = (s: string) => crypto.subtle.digest('SHA-256', enc.encode(s));

export async function safeEqual(a: string, b: string) {
  return crypto.subtle.timingSafeEqual(await sha(a), await sha(b));
}

export async function sign(secret: string, data: string) {
  const key = await crypto.subtle.importKey('raw', await sha(`sign:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

const aesKey = async (secret: string) =>
  crypto.subtle.importKey('raw', await sha(`encrypt:${secret}`), 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function encrypt(secret: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${hex(iv)}.${hex(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(text)))}`;
}
export async function decrypt(secret: string, boxed: string) {
  const [iv, data] = boxed.split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(iv) }, await aesKey(secret), unhex(data)));
}
