// The free database allows 5 million rows read a day, and going over stops posting. This counts what every repeating job reads,
// on a local D1 with a queue of two weeks, and fails when the jobs of every minute read too much. Alone: node --test test/reads.test.ts
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { getPlatformProxy } from 'wrangler';
import { Run, type Env } from '../src/env.ts';
import { publishLane, youtubeLane } from '../src/engine.ts';
import { filesLane } from '../src/files.ts';
import { notifyLane } from '../src/notify.ts';
import { state } from '../src/schedule.ts';
import { statsLane } from '../src/stats.ts';

const DAY = 86_400_000, HOUR = 3_600_000, MIN = 60_000;
const local = await getPlatformProxy<{ DB: D1Database }>({ persist: false }), db = local.env.DB;
for (const f of readdirSync('migrations').sort()) for (const s of readFileSync(`migrations/${f}`, 'utf8').replace(/--.*$/gm, '').split(';')) if (s.trim()) await db.prepare(s).run();

const now = Math.floor(Date.now() / HOUR) * HOUR + 7 * MIN; // Not a views minute
const posts: unknown[][] = [], batches: unknown[][] = [], assets: unknown[][] = [];
let n = 0;
/** Single reposts and sets of 12, like the queue. */
for (let day = -30; day <= 14; day++) for (let i = 0; i < 40;) {
  const size = i % 20 === 0 ? 12 : 1, b = `b${batches.length}`, past = day <= 0;
  batches.push([b, 'folder', 'VIDEO', 'caption', 0, 0, now - 40 * DAY, past ? 2 : 0]);
  for (let k = 0; k < size && i < 40; k++, i++) for (const platform of ['instagram', 'youtube']) {
    const id = `p${n++}`, due = now + day * DAY + (i % 20) * 30 * MIN - 11 * HOUR;
    if (platform === 'instagram') assets.push([`v${id}`, b, 'video', `d${id}`, 'x', 'video/mp4', id, 1, `v${id}`, past ? 'deleted' : 'pending'], [`t${id}`, b, 'thumb', `e${id}`, 'x', 'image/jpeg', id, 1, `t${id}`, past ? 'deleted' : 'pending']);
    const a = platform === 'instagram' ? id : `p${n - 2}`;
    posts.push([id, b, platform, k + 1, 'VIDEO 1.mp4', id, id, `v${a}`, `t${a}`, due, past ? 'posted' : 'scheduled', past ? `m${id}` : null, past ? due : null, 0, now - 40 * DAY, past ? 'posted' : null]);
  }
}
const put = async (sql: string, rows: unknown[][]) => { for (let i = 0; i < rows.length; i += 500) await db.batch(rows.slice(i, i + 500).map(r => db.prepare(sql).bind(...r))); };
await put('INSERT INTO batches (id, folder_id, video_name, caption, auto_shift, dry_run, created_at, reported) VALUES (?,?,?,?,?,?,?,?)', batches);
await put('INSERT INTO assets (id, batch_id, kind, drive_file_id, name, mime, md5, size, token, status) VALUES (?,?,?,?,?,?,?,?,?,?)', assets);
await put('INSERT INTO posts (id, batch_id, platform, version, file_name, unique_key, video_md5, video_asset_id, thumb_asset_id, due_at, status, media_id, published_at, dry_run, created_at, told) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', posts);
await db.batch(Array.from({ length: 8000 }, (_, i) => db.prepare('INSERT INTO events (at, level, message) VALUES (?, ?, ?)').bind(now - (8000 - i) * 1000, 'info', 'x')));
await db.batch(Array.from({ length: 900 }, (_, i) => db.prepare('INSERT INTO notices (at, kind, title, body, sent_at) VALUES (?, ?, ?, ?, ?)').bind(now - (900 - i) * 40 * MIN, 'live', 'x', 'x', 1)));

let seen: [string, number][] = [];
const count = (sql: string, r: any) => { seen.push([sql.replace(/\s+/g, ' ').trim().slice(0, 90), r.meta.rows_read]); return r; };
const wrap = (s: any, sql: string): any => ({
  raw: s, sql, bind: (...a: unknown[]) => wrap(s.bind(...a), sql), all: async () => count(sql, await s.all()), run: async () => count(sql, await s.run()),
  first: async () => count(sql, await s.all()).results[0] ?? null,
});
const env = { DRY_RUN: 'false', WORKER_URL: 'https://x', DB: {
  prepare: (sql: string) => wrap(db.prepare(sql), sql),
  batch: async (l: any[]) => (await db.batch(l.map(x => x.raw))).map((r, i) => count(l[i].sql, r)),
} } as unknown as Env;

console.log(`${posts.length} posts, ${posts.filter(p => p[10] === 'scheduled').length} still to go, ${batches.length} batches`);
const jobs: [string, number, () => Promise<unknown>][] = [
  ['publish lane', 1440, () => publishLane(new Run(env, now))], ['files lane', 1440, () => filesLane(new Run(env, now))],
  ['youtube lane', 1440, () => youtubeLane(new Run(env, now))], ['notify lane', 1440, () => notifyLane(new Run(env, now))],
  ['stats lane', 24, () => statsLane(new Run(env, now))], ['open app (per hour)', 20, () => state(new Run(env, now))],
];
const result: Record<string, number> = {};
for (const [name, times, job] of jobs) {
  seen = []; await job();
  result[name] = seen.reduce((a, [, r]) => a + r, 0);
  console.log(`${name}: ${result[name]} rows a run, ${(result[name] * times / 1e6).toFixed(2)} million ${name.includes('hour') ? 'an hour' : 'a day'}`);
  for (const [sql, r] of seen.filter(s => s[1] > 100)) console.log(`  ${r}\t${sql}`);
}
after(() => local.dispose());
test('the jobs of every minute read few rows, however long the queue is', () => {
  for (const [name, times] of jobs) if (times === 1440) assert.ok(result[name] < 150, `${name} reads ${result[name]} rows every minute`);
});
test('the open app stays under 250,000 rows an hour', () => assert.ok(result['open app (per hour)'] * 20 < 250_000, `${result['open app (per hour)']} rows each time`));
