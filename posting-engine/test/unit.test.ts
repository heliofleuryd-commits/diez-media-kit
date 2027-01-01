import assert from 'node:assert/strict';
import { videoTexts } from '../src/platforms/youtube.ts';
import { test } from 'node:test';
import { checkCaption, checkFacebook, checkInstagram, isRemake, original, parseVersion, peak24h, titleOf } from '../src/rules.ts';
import { parseSpain, peakTimes, toSpain } from '../src/time.ts';
import { probe } from '../src/mp4.ts';
import { readStatus } from '../src/platforms/facebook.ts';
import { toMetaError } from '../src/meta.ts';
import { mp4 } from './fakes.ts';
// @ts-ignore: plain JavaScript, as the page loads it
import { kindOf, slotGrid, slotRows } from '../public/upload/slots.js';

const iso = (s: string) => new Date(parseSpain(s)).toISOString();

test('Spanish time: winter, summer and both clock changes', () => {
  assert.equal(iso('2026-12-20T18:00'), '2026-12-20T17:00:00.000Z');
  assert.equal(iso('2027-07-01T18:00'), '2027-07-01T16:00:00.000Z');
  assert.equal(iso('2027-03-28T01:59'), '2027-03-28T00:59:00.000Z');
  assert.throws(() => parseSpain('2027-03-28T02:30'), /clocks change/);
  assert.equal(iso('2027-03-28T03:00'), '2027-03-28T01:00:00.000Z');
  assert.equal(iso('2027-10-31T02:30'), '2027-10-31T00:30:00.000Z'); // First of the two
  assert.equal(iso('2027-10-31T03:00'), '2027-10-31T02:00:00.000Z');
  assert.equal(toSpain(Date.parse('2027-07-01T22:30:00Z')), '2027-07-02T00:30');
  assert.throws(() => parseSpain('tomorrow'));
});

test('peak times run on into the next day and follow the clock change', () => {
  const t = peakTimes(parseSpain('2027-03-27T20:00'), 4, [parseSpain('2027-03-28T16:00')]).map(toSpain);
  assert.deepEqual(t, ['2027-03-27T20:00', '2027-03-27T22:00', '2027-03-28T00:00', '2027-03-28T18:00']);
});

test('version numbers from file names', () => {
  assert.deepEqual(parseVersion('MONEY GLITCH 12.mp4'), { base: 'money glitch', version: 12 });
  assert.deepEqual(parseVersion('CRIM v1.mp4'), { base: 'crim', version: 1 });
  assert.deepEqual(parseVersion('GTA 6 map_v3.mov'), { base: 'gta 6 map', version: 3 });
  assert.deepEqual(parseVersion('v2.mp4'), { base: '', version: 2 });
  assert.deepEqual(parseVersion('GWAGON (4).mp4'), { base: 'gwagon', version: 4 });
  assert.equal(parseVersion('HUNTER RIFLE 1 TP.mp4').version, null);
});

test('rolling 24h count', () => {
  const H = 3600_000;
  assert.equal(peak24h([], [0, H, 2 * H]), 3);
  assert.equal(peak24h([0], [24 * H]), 1);
  assert.equal(peak24h([0], [24 * H - 1]), 2);
  assert.equal(peak24h([1, 2, 3], [100 * H]), 1); // Old peaks don't count against new posts
  assert.equal(peak24h([10 * H], [0]), 2); // A new post can also crowd a later one
});

test('MP4 header', async () => {
  for (const moovLast of [false, true]) {
    const file = mp4({ seconds: 73, size: 2_000_000, moovLast });
    const info = await probe(file.length, async (o, n) => file.subarray(o, o + n));
    assert.deepEqual(info, {
      duration: 73, width: 1080, height: 1920, fps: 60, videoCodec: 'avc1', audioCodec: 'mp4a', audioRate: 48000, audioChannels: 2, moovAtFront: !moovLast,
    });
  }
  const junk = new Uint8Array(5000).fill(65);
  await assert.rejects(probe(junk.length, async (o, n) => junk.subarray(o, o + n)), /not an MP4/);
});

test('platform rules', async () => {
  const of = async (o: Parameters<typeof mp4>[0]) => { const f = mp4(o); return probe(f.length, async (a, n) => f.subarray(a, a + n)); };
  const ok = await of({});
  assert.deepEqual(checkInstagram(190e6, ok).errors, []);
  assert.match(checkInstagram(350e6, ok).errors[0], /300 MB/);
  assert.match(checkInstagram(1e6, await of({ codec: 'ap4h' })).errors[0], /codec/);
  assert.match(checkInstagram(1e6, await of({ fps: 120 })).errors[0], /fps/);
  assert.deepEqual(checkFacebook(ok), []);
  assert.match(checkFacebook(await of({ seconds: 107 }))[0], /3 to 90s/);
  assert.equal(checkCaption('x'.repeat(2201)).length, 1);
  assert.equal(checkCaption(Array.from({ length: 31 }, (_, i) => `#a${i}`).join(' ')).length, 1);
  assert.equal(checkCaption('Title\n\n#gta6 #gaming @diez.gg').length, 0);
});

test('Facebook status and Meta errors', () => {
  assert.equal(readStatus({ video_status: 'processing', uploading_phase: { status: 'in_progress' } }).state, 'processing');
  assert.equal(readStatus({ video_status: 'processing', uploading_phase: { status: 'completed' }, publishing_phase: { status: 'not_started' } }).state, 'ready');
  assert.equal(readStatus({ publishing_phase: { status: 'completed', publish_status: 'published' } }).state, 'published');
  assert.match(readStatus({ uploading_phase: { status: 'complete' }, processing_phase: { status: 'not_started', error: { message: 'Resolution too low' } } }).detail!, /Resolution too low/);
  assert.equal(toMetaError({ code: 190 }, 400).kind, 'token');
  assert.equal(toMetaError({ code: 9, error_subcode: 2207042 }, 400).kind, 'limit');
  assert.equal(toMetaError({ code: 4, error_subcode: 2207051 }, 400).kind, 'restricted');
});

test('YouTube texts: first line is the title, tags stay under the limit', () => {
  const t = videoTexts('Get a <FREE> car in GTA 6! 🔥\n\nHow.\n\n#GTA6 #Shorts #PS5');
  assert.equal(t.title, 'Get a FREE car in GTA 6! 🔥');
  assert.equal(t.description.match(/#shorts/gi)!.length, 1);
  assert.ok(t.tags.includes('ps5'));
  const long = videoTexts(`${'word '.repeat(40)}\n\n${Array.from({ length: 30 }, (_, i) => `#averylongtagnumber${i}`).join(' ')}`);
  assert.ok(long.title.length <= 100 && long.title.endsWith('…'));
  assert.ok(long.tags.join('').length + long.tags.length * 3 <= 480);
  assert.match(long.description, /#Shorts$/);
});

test('slot grid: every row adds up to 50, and no more is called free than the 24-hour limit takes', () => {
  const at = (s: string) => parseSpain(s), days = ['2026-12-29', '2026-12-30', '2026-12-31'].map((day, i) => ({ day, open: at(`${day}T10:00`), end: at(`${['2026-12-30', '2026-12-31', '2027-01-01'][i]}T00:00`) }));
  const put = (start: string, n: number, kind: string, gap = 1) => Array.from({ length: n }, (_, i) => ({ t: at(start) + i * gap * 60_000, day: start.slice(0, 10), kind }));
  const total = (r: any) => r.trial + r.repost + r.new + r.free + r.held;
  // An evening of 50, then nothing: the next day opens as those posts turn a day old
  let g = slotGrid(put('2026-12-29T21:00', 50, 'new'), days, at('2026-12-29T09:00'), 50);
  assert.deepEqual(g[0], { day: '2026-12-29', trial: 0, repost: 0, new: 50, free: 0, held: 0, from: null });
  assert.equal(g[1].free, 50); assert.equal(g[1].from, at('2026-12-30T21:00'));
  assert.equal(g[2].free, 50); assert.equal(g[2].from, null);
  // Late posts today and an early full day tomorrow leave less than the day's own count says
  g = slotGrid([...put('2026-12-29T23:30', 30, 'new'), ...put('2026-12-30T10:00', 10, 'trial'), ...put('2026-12-31T10:00', 15, 'repost'), ...put('2026-12-31T11:00', 25, 'new')], days, at('2026-12-29T09:00'), 50);
  assert.deepEqual([g[0].free, g[0].held], [20, 0]);
  assert.deepEqual([g[1].trial, g[1].free, g[1].held], [10, 20, 20]); // 10 before 23:30, 10 after
  assert.ok(g.every(r => total(r) === 50));
  g = slotGrid([...put('2026-12-29T23:30', 30, 'new'), ...put('2026-12-31T00:00', 50, 'repost')], days, at('2026-12-29T09:00'), 50);
  assert.deepEqual([g[1].free, g[1].held, total(g[1])], [0, 50, 50]);
  // Checked against trying every order on small random days
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 40; round++) {
    const H = 3_600_000, start = at('2026-12-29T00:00'), posts = Array.from({ length: rnd(9) }, () => { const t = start + rnd(72) * H; return { t, day: toSpain(t).slice(0, 10), kind: 'new' }; });
    if (peak24h([], posts.map(p => p.t)) > 3) continue;
    const r = slotGrid(posts, days, 0, 3)[1], hours = Array.from({ length: 14 }, (_, i) => days[1].open + i * H);
    const most = (from: number, have: number[]): number => { let m = have.length; for (let i = from; i < hours.length && m < 3; i++) if (peak24h(posts.map(p => p.t), [...have, hours[i]]) <= 3) m = Math.max(m, most(i, [...have, hours[i]])); return m; };
    assert.equal(r.free, Math.min(most(0, []), 3 - r.new));
  }
});

test('slot grid: rows from the database count as trial, repost or new, on their Spanish day', () => {
  const at = parseSpain, now = at('2026-12-29T14:00'), row = (file_name: string, x: object = {}) => ({ file_name, status: 'scheduled', trial: 0, again: 0, due_at: at('2026-12-30T00:30'), published_at: null, ...x });
  const g = slotRows([row('CAR 1.mp4'), row('CAR 2 RE.mp4'), row('CAR 3.mp4', { again: 1 }), row('CAR 4 RE.mp4', { trial: 1 }), row('CARE 5.mp4', { status: 'cancelled' }), row('CAR 6.mp4', { status: 'failed' }),
    row('CAR 7.mp4', { status: 'posted', due_at: at('2026-12-28T23:59'), published_at: at('2026-12-29T00:01') })], now, 50);
  assert.equal(g.length, 15); assert.equal(g[14].day, '2027-01-12');
  assert.deepEqual([g[0].new, g[0].free, g[0].held], [1, 46, 3]); // The 4 just after midnight share their 24 hours with today
  assert.deepEqual([g[1].trial, g[1].repost, g[1].new, g[1].free], [1, 2, 1, 46]);
  assert.deepEqual(g[1].posts.map((p: any) => p.kind), ['new', 'repost', 'repost', 'trial']); assert.equal(g[0].posts[0].live, true);
});

test('only a new video counts as new: not a trial reel, a remake or a post queued again', () => {
  const kind = (file_name: string, x: object = {}) => kindOf({ file_name, trial: 0, again: 0, ...x });
  assert.deepEqual(['HITMAN EASTER EGG 1.mp4', 'COMET OFF ROAD 15.mp4', 'KANE.mp4', 'FIRE.mp4', 'CARE 5.mp4'].map(n => kind(n)), Array(5).fill('new'));
  assert.deepEqual([kind('GIORGIOS GARAGE MOD 2.mp4', { trial: 1 }), kind('AMG 3 RE.mp4', { trial: 1 })], ['trial', 'trial']);
  assert.deepEqual([kind('AMG 3 RE.mp4'), kind('BAGGIO RE.mp4'), kind('MARCINIAK REMAKE.mp4'), kind('THRAX 15.mp4', { again: 1 })], Array(4).fill('repost'));
});

test('remakes are known by name, titles match whatever their capitals and emoji', () => {
  assert.deepEqual(['TWO BANKS 3 RE.mp4', 'TWO BANKS RE', 'TWO BANKS 3.mp4', 'STORE 1.mp4', 'FIRE.mp4'].map(isRemake), [true, true, false, false, false]);
  assert.deepEqual(['TWO BANKS 3 RE.mp4', 'TWO BANKS RE', 'two banks'].map(original), ['two banks', 'two banks', 'two banks']);
  assert.equal(titleOf('\uFEFFSECRET Loot in GTA 6! 🤯\n\n#gta6'), titleOf('Secret loot, in GTA 6'));
});
