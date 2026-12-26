// Signups for diez.gg/grow, kept in the site's KV store: one entry per email.

import { CONSENT_TEXT } from './growConsent';

export interface Signup {
  id: string;
  firstName: string;
  email: string;
  answer: string;
  createdAt: number;
  source: string;      // utm_source, or the site they came from, or 'direct'
  country: string;
  consentAt: number;
  consentText: string;
  confirmSentAt: number | null;
}

const KEY = 'grow:signups';

interface Store {
  hget<T>(key: string, field: string): Promise<T | null>;
  hset(key: string, kv: Record<string, unknown>): Promise<unknown>;
  hgetall<T>(key: string): Promise<T | null>;
  hdel(key: string, field: string): Promise<unknown>;
}

// On a developer's machine without the real store, signups live in memory until the server restarts
const memory = new Map<string, unknown>();
const devStore: Store = {
  hget: async <T>(_k: string, f: string) => (memory.get(f) as T) ?? null,
  hset: async (_k, kv) => { Object.entries(kv).forEach(([f, v]) => memory.set(f, v)); },
  hgetall: async <T>() => Object.fromEntries(memory) as T,
  hdel: async (_k, f) => { memory.delete(f); },
};

async function getKV(): Promise<Store | null> {
  if (!/^https:\/\//.test(process.env.KV_REST_API_URL ?? '') || !process.env.KV_REST_API_TOKEN)
    return process.env.NODE_ENV === 'production' ? null : devStore;
  const { kv } = await import('@vercel/kv');
  return kv as unknown as Store;
}

export const cleanEmail = (v: unknown) => String(v ?? '').trim().toLowerCase().slice(0, 200);
export const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);

/** Saves a signup. Signing up twice with one email keeps the first date and answer. */
export async function addSignup(input: { firstName: unknown; email: string; source: unknown; country: string }): Promise<Signup | null> {
  const kv = await getKV();
  if (!kv) return null;
  const old = await kv.hget<Signup>(KEY, input.email);
  const now = Date.now();
  const signup: Signup = {
    id: old?.id ?? `g_${Math.random().toString(36).slice(2)}${now.toString(36)}`,
    firstName: text(input.firstName, 60),
    email: input.email,
    answer: old?.answer ?? '',
    createdAt: old?.createdAt ?? now,
    source: old?.source ?? (text(input.source, 80) || 'direct'),
    country: old?.country ?? input.country,
    consentAt: now,
    consentText: CONSENT_TEXT,
    confirmSentAt: old?.confirmSentAt ?? null,
  };
  await kv.hset(KEY, { [input.email]: signup });
  return signup;
}

/** Stores the answer to the one question, for the signup that holds this id. */
export async function saveAnswer(email: string, id: string, answer: unknown): Promise<boolean> {
  const kv = await getKV();
  if (!kv) return false;
  const s = await kv.hget<Signup>(KEY, email);
  if (!s || s.id !== id) return false;
  await kv.hset(KEY, { [email]: { ...s, answer: text(answer, 1000) } });
  return true;
}

export async function listSignups(): Promise<Signup[]> {
  const kv = await getKV();
  if (!kv) return [];
  const all = (await kv.hgetall<Record<string, Signup>>(KEY)) ?? {};
  return Object.values(all).sort((a, b) => b.createdAt - a.createdAt);
}

export async function removeSignup(email: string): Promise<void> {
  const kv = await getKV();
  if (kv) await kv.hdel(KEY, email);
}

const cell = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

export function toCsv(rows: Signup[]): string {
  const head = ['first_name', 'email', 'answer', 'signup_date', 'utm_source', 'country', 'consent_date', 'consent_text'];
  const lines = rows.map(s => [
    s.firstName, s.email, s.answer, new Date(s.createdAt).toISOString(), s.source, s.country,
    new Date(s.consentAt).toISOString(), s.consentText,
  ].map(cell).join(','));
  return [head.join(','), ...lines].join('\r\n');
}
