import assert from 'node:assert/strict';
import { videoTexts } from '../src/platforms/youtube.ts';
import { test } from 'node:test';
import { checkCaption, checkFacebook, checkInstagram, parseVersion, peak24h } from '../src/rules.ts';
import { parseSpain, peakTimes, toSpain } from '../src/time.ts';
import { probe } from '../src/mp4.ts';
import { readStatus } from '../src/platforms/facebook.ts';
import { toMetaError } from '../src/meta.ts';
import { mp4 } from './fakes.ts';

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
