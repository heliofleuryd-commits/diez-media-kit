// Visit counts for diez.gg/grow, with no cookies and nothing stored on the visitor's device.
// A visitor is told apart for one day by a code made from their address and browser; the codes are deleted after two days.

import { createHash } from 'crypto';

const DAYS = 'grow:visit-days';
const dayKey = (d: string) => `grow:visits:${d}`;        // hash: v:<source> = visitors, p:<source> = page views
const seenKey = (d: string) => `grow:visit-seen:${d}`;   // set of one-day visitor codes

export const madridDay = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date(t));

/** One short name per source, so 'Story', 'story ' and 'STORY' count together. */
export const cleanSource = (v: unknown) =>
  String(v ?? '').toLowerCase().replace(/^(www|l|m|lm)\./, '').replace(/[^a-z0-9._-]+/g, '').slice(0, 40) || 'direct';

interface Counts {
  sadd(key: string, member: string): Promise<number>;
  hincrby(key: string, field: string, by: number): Promise<number>;
  hgetall<T>(key: string): Promise<T | null>;
  hlen(key: string): Promise<number>;
  smembers(key: string): Promise<string[]>;
  expire(key: string, seconds: number): Promise<unknown>;
}

// On a developer's machine without the real store, counts live in memory until the server restarts
const sets = new Map<string, Set<string>>(), hashes = new Map<string, Record<string, number>>();
const devCounts: Counts = {
  sadd: async (k, m) => { const s = sets.get(k) ?? new Set<string>(); sets.set(k, s); if (s.has(m)) return 0; s.add(m); return 1; },
  hincrby: async (k, f, by) => { const h = hashes.get(k) ?? {}; hashes.set(k, h); return (h[f] = (h[f] ?? 0) + by); },
  hgetall: async <T>(k: string) => (hashes.get(k) as T) ?? null,
  hlen: async k => Object.keys(hashes.get(k) ?? {}).length,
  smembers: async k => Array.from(sets.get(k) ?? []),
  expire: async () => {},
};

async function getCounts(): Promise<Counts | null> {
  if (!/^https:\/\//.test(process.env.KV_REST_API_URL ?? '') || !process.env.KV_REST_API_TOKEN)
    return process.env.NODE_ENV === 'production' ? null : devCounts;
  const { kv } = await import('@vercel/kv');
  return kv as unknown as Counts;
}

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|monitor|curl|wget|python|node-fetch/i;

/** Counts one page view, and one visitor the first time that person comes from that source that day. */
export async function recordVisit(input: { source: unknown; ip: string; userAgent: string }): Promise<boolean> {
  if (!input.userAgent || BOT.test(input.userAgent)) return false;
  const kv = await getCounts();
  if (!kv) return false;
  const day = madridDay();
  let source = cleanSource(input.source);
  if ((await kv.hlen(dayKey(day))) > 120) source = 'other'; // a flood of made-up sources can't fill the store
  const code = createHash('sha256')
    .update(`${day}|${process.env.KV_REST_API_TOKEN ?? 'dev'}|${input.ip}|${input.userAgent}`).digest('hex').slice(0, 20);
  const isNew = await kv.sadd(seenKey(day), `${source}:${code}`);
  await kv.expire(seenKey(day), 2 * 86400);
  await kv.sadd(DAYS, day);
  await kv.hincrby(dayKey(day), `p:${source}`, 1);
  if (isNew) await kv.hincrby(dayKey(day), `v:${source}`, 1);
  return true;
}

export interface DayVisits { day: string; visitors: Record<string, number>; views: Record<string, number> }

/** Visits for the last N days (Spanish time), newest first. */
export async function listVisits(days = 30): Promise<DayVisits[]> {
  const kv = await getCounts();
  if (!kv) return [];
  const from = madridDay(Date.now() - (days - 1) * 864e5);
  const wanted = (await kv.smembers(DAYS)).filter(d => d >= from).sort().reverse();
  return Promise.all(wanted.map(async day => {
    const h = (await kv.hgetall<Record<string, number | string>>(dayKey(day))) ?? {};
    const out: DayVisits = { day, visitors: {}, views: {} };
    for (const [f, n] of Object.entries(h)) (f.startsWith('v:') ? out.visitors : out.views)[f.slice(2)] = Number(n) || 0;
    return out;
  }));
}
