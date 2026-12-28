// The daily read of the football accounts, on a real SQLite and with made-up answers from Meta and YouTube.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { channelLane } from '../src/channel.ts';
import { encrypt } from '../src/crypto.ts';
import { DAY, HOUR, Run, type Env } from '../src/env.ts';

const dir = new URL('../migrations/', import.meta.url), T0 = Date.parse('2026-12-28T10:13:00Z');

async function setup(o: { views: boolean; igCount: number; ytCount: number }) {
  const sql = new DatabaseSync(':memory:');
  for (const f of readdirSync(dir).sort()) sql.exec(readFileSync(new URL(f, dir), 'utf8'));
  const prep = (q: string, a: unknown[] = []): any => ({
    bind: (...b: unknown[]) => prep(q, b),
    async all() { return { results: sql.prepare(q).all(...a as any[]) }; },
    async first() { return sql.prepare(q).get(...a as any[]) ?? null; },
    async run() { return { meta: { changes: Number(sql.prepare(q).run(...a as any[]).changes) } }; },
  });
  const DB = { prepare: (q: string) => prep(q), async batch(s: any[]) { return Promise.all(s.map(x => x.run())); } };
  const env = { DB, DRY_RUN: 'false', META_TOKEN: 't', GRAPH_VERSION: 'v1', GRAPH_BASE: 'http://x', GOOGLE_API_BASE: 'http://x', GOOGLE_TOKEN_URL: 'http://x/token', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    IG_USER_ID: 'BALL', YT_CHANNEL_ID: 'UCBALL', SPACE: 'football', HOME: { IG_USER_ID: 'GAMING' } } as unknown as Env;
  sql.prepare("INSERT INTO settings VALUES ('youtube_refresh', ?)").run(await encrypt('s', 'r'));
  const w = { now: T0, asked: [] as string[], grow: 0 };
  const ig = (i: number, views: boolean) => ({ caption: `Reel ${i}\n\n#football`, like_count: 10 + i + w.grow, comments_count: 1, timestamp: new Date(T0 - i * DAY - HOUR).toISOString(), permalink: `https://www.instagram.com/reel/C${i}/`, media_product_type: 'REELS', ...(views ? { view_count: 1000 + i + w.grow } : {}) });
  const page = (after: string | null, views: boolean) => { const from = Number(after ?? 0), to = Math.min(o.igCount, from + 50); return { data: Array.from({ length: to - from }, (_, k) => ig(from + k, views)), paging: to < o.igCount ? { cursors: { after: String(to) } } : {} }; };
  const answer = (u: URL): any => {
    const q = u.searchParams;
    if (u.pathname === '/token') return { access_token: 'a', expires_in: 3600 };
    if (u.pathname === '/v1/BALL') return { username: 'diezballl' };
    if (u.pathname === '/v1/GAMING') return o.views ? { business_discovery: { media: page(/after\((\d+)\)/.exec(q.get('fields')!)?.[1] ?? null, true) } } : { error: { code: 10, message: 'no permission' } };
    if (u.pathname === '/v1/BALL/media') return page(q.get('after'), false);
    if (u.pathname === '/youtube/v3/playlistItems') { assert.equal(q.get('playlistId'), 'UUBALL'); const from = Number(q.get('pageToken') ?? 0), to = Math.min(o.ytCount, from + 50); return { items: Array.from({ length: to - from }, (_, k) => ({ contentDetails: { videoId: `Y${from + k}` } })), ...(to < o.ytCount ? { nextPageToken: String(to) } : {}) }; }
    if (u.pathname === '/youtube/v3/videos') return { items: q.get('id')!.split(',').map(id => { const i = Number(id.slice(1)); return { id, snippet: { title: `Short ${i}`, description: 'd', publishedAt: new Date(T0 - i * DAY - HOUR).toISOString() }, status: { privacyStatus: i === 1 ? 'private' : 'public' }, contentDetails: { duration: i === 2 ? 'PT4M1S' : 'PT1M31S' }, statistics: { viewCount: String(5000 + i + w.grow), likeCount: '7', commentCount: '2' } }; }) };
    throw new Error(`unexpected ${u}`);
  };
  const tick = async (ext = 40) => {
    const run = new Run(env, w.now, ext, 40);
    run.fetch = async url => { run.ext++; const u = new URL(url); w.asked.push(u.pathname); const j = answer(u); return Response.json(j, { status: j.error ? 400 : 200 }); };
    await channelLane(run); return run;
  };
  const rows = (p: string) => sql.prepare('SELECT * FROM channel_videos WHERE platform = ? ORDER BY published_at DESC').all(p) as any[];
  const setting = (k: string) => (sql.prepare('SELECT value FROM settings WHERE key = ?').get(k) as any)?.value;
  return { w, tick, rows, setting };
}

test('football channel: reads every video once, then only the recent ones, and keeps the day 7 numbers', async () => {
  const s = await setup({ views: true, igCount: 171, ytCount: 139 });
  for (let i = 0; i < 6; i++) await s.tick(8); // A few pages an hour
  assert.equal(s.setting('channel_youtube_error'), undefined); assert.equal(s.setting('channel_instagram_error'), undefined);
  assert.equal(s.rows('instagram').length, 171);
  assert.equal(s.rows('youtube').length, 137, 'without the private and the long one');
  const c7 = () => s.rows('instagram').find(r => r.code === 'C7'), y3 = () => s.rows('youtube').find(r => r.code === 'Y3');
  assert.equal(c7().title, 'Reel 7'); assert.equal(c7().views, 1007); assert.equal(c7().day7_views, 1007); assert.equal(y3().day7_views, null); assert.equal(y3().seconds, 91);
  assert.equal(s.rows('instagram').find(r => r.code === 'C20').day7_views, null, 'too old when first seen');
  const n = s.w.asked.length; await s.tick(); assert.equal(s.w.asked.length, n, 'done for today');
  s.w.now += 4 * DAY; s.w.grow = 500; s.w.asked = []; await s.tick();
  assert.equal(s.w.asked.filter(p => p.endsWith('GAMING')).length, 1, 'one page is enough once everything was read');
  assert.equal(c7().views, 1507); assert.equal(c7().day7_views, 1007, 'day 7 stays'); assert.equal(y3().day7_views, 5503);
});

test('football channel: without the views permission it still saves likes and comments', async () => {
  const s = await setup({ views: false, igCount: 60, ytCount: 3 });
  await s.tick();
  assert.equal(s.rows('instagram').length, 60); assert.equal(s.rows('instagram')[0].views, null); assert.equal(s.rows('instagram')[0].likes, 10);
  assert.match(s.setting('channel_ig_views'), /^no /);
});
