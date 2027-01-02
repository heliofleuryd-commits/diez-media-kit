// X posts and Facebook picture sets, on the real Worker against the fakes.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Fakes, md5, mp4 } from './fakes.ts';
import { PASSWORD, startWorker, type Worker } from './worker.ts';
import { toSpain } from '../src/time.ts';
import { hasLink } from '../src/social.ts';

const MIN = 60_000, DAY = 86_400_000, f = new Fakes();
let w: Worker, gta = '', day = 0, n = 0;
const slot = () => Math.ceil((Date.now() + (day += 2) * DAY) / DAY) * DAY + 12 * 60 * MIN;
const run = async (from: number, to: number) => { for (let t = from; t <= to; t += 3 * MIN) await w.tick(t, 'social'); };
const pic = (size = 3000) => { const b = new Uint8Array(size).fill(++n % 250); b[0] = 0xff; b[1] = 0xd8; b[2] = n >> 8; return f.add(gta, `pic ${n}.jpg`, b, 'image/jpeg'); };
const plan = (...items: object[]) => w.call('social-schedule', { items });
const post = async (id: string) => (await w.call('social')).data.posts.find((p: any) => p.id === id);
const sums = (...files: { data: Uint8Array }[]) => files.map(x => md5(x.data));

before(async () => {
  await f.start(); gta = f.folder('GTA6', 'root');
  w = await startWorker(f);
  assert.equal((await w.call('social')).status, 401);
  await w.call('login', { password: PASSWORD });
});
after(async () => { await w?.stop(); f.stop(); });

/** Goes through the sign-in as Diez would. */
const connect = async () => {
  const s = await fetch(`${w.url}/upload/oauth/x/start`, { redirect: 'manual', headers: { cookie: 'admin_token=good.admin.token' } }), to = new URL(s.headers.get('location')!);
  f.xChallenge = to.searchParams.get('code_challenge')!;
  return { to, done: await fetch(`${w.url}/upload/oauth/x/callback?code=xcode&state=${to.searchParams.get('state')}`) };
};
test('signing in to X: only Diez can start it, only the right account is kept', async () => {
  assert.equal((await fetch(`${w.url}/upload/oauth/x/start`)).status, 401);
  assert.equal((await w.call('social')).data.x.ready, false);
  assert.match((await w.call('x-check', {})).data.error, /not connected yet/);
  f.xUser = 'someone'; const no = await connect(); f.xUser = 'diezDOTgg';
  assert.equal(no.done.status, 400); assert.match(await no.done.text(), /@someone/);
  assert.equal((await w.call('social')).data.x.ready, false);
  const yes = await connect();
  assert.equal(yes.to.origin + yes.to.pathname, 'https://x.com/i/oauth2/authorize'); assert.match(yes.to.search, /scope=tweet\.read%20tweet\.write/);
  assert.equal(yes.done.status, 200, await yes.done.text());
  assert.equal((await fetch(`${w.url}/upload/oauth/x/callback?code=xcode&state=${yes.to.searchParams.get('state')}`)).status, 400, 'works once');
  assert.equal((await w.call('social')).data.x.ready, true);
});
test('links and web addresses are spotted, normal text is not', () => {
  for (const t of ['see https://a.b', 'go to diez.gg', 'www.x', 'levoshin.com/en']) assert.equal(hasLink(t), true, t);
  for (const t of ['20 cars.Come and see', 'GTA 6, ranked. #GTA6', '@diezDOTgg', '$8,500. Free.', 'v1.5 is out']) assert.equal(hasLink(t), false, t);
});

describe('X and Facebook sets', () => {
  test('a picture set goes to X and Facebook on time, in order, once', async () => {
    const at = slot(), p = Array.from({ length: 12 }, () => pic()), set = p.slice(0, 10), files = set.map(x => x.id);
    const r = await plan({ platform: 'x', at: toSpain(at), text: 'How to get it', files: p.map(x => x.id) }, { platform: 'facebook', at: toSpain(at), text: 'How to get it #Shorts', files });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await run(at - 39 * MIN, at - 3 * MIN);
    assert.equal(f.xPosts.length + f.pageSets.length, 0, 'nothing early');
    await run(at, at + 12 * MIN);
    assert.deepEqual(f.xPosts.map(x => [x.text, x.files]), [['How to get it', sums(...p)]]);
    assert.deepEqual(f.pageSets.map(x => [x.text, x.files]), [['How to get it', sums(...set)]]);
    const done = await post(r.data.scheduled[0].id);
    assert.equal(done.status, 'posted'); assert.match(done.permalink, /^https:\/\/x\.com\/diezDOTgg\/status\/\d+$/);
    const again = await plan({ platform: 'x', at: toSpain(at + DAY), text: 'other words', files: p.map(x => x.id) });
    assert.equal(again.status, 400); assert.match(again.data.error, /already posted/);
  });

  test('a big video goes up in pieces over more than one run, and survives a broken piece', async () => {
    const at = slot(), v = f.add(gta, 'BIG.mp4', mp4({ seconds: 138, size: 190_000_000, seed: 77 })), before = f.xPosts.length;
    const r = await plan({ platform: 'x', at: toSpain(at), text: 'Big one', files: [v.id] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    f.xAppendFails = 1;
    await run(at - 39 * MIN, at);
    assert.equal(f.xPosts.length, before + 1);
    assert.deepEqual(f.xPosts.at(-1)!.files, sums(v));
  });

  test('an unclear answer is never sent twice', async () => {
    const at = slot(), before = f.xPosts.length, { data } = await plan({ platform: 'x', at: toSpain(at), text: 'Unclear', files: [pic().id] }), id = data.scheduled[0].id;
    f.xAnswer = 'hang'; await run(at - 6 * MIN, at + 3 * MIN); f.xAnswer = null; await run(at + 6 * MIN, at + 30 * MIN);
    assert.equal(f.xPosts.length, before + 1);
    assert.equal((await post(id)).status, 'failed'); assert.match((await post(id)).error, /may or may not be live/);
    assert.equal((await w.call('social-move', { id, at: toSpain(at + DAY) })).status, 400);
  });

  test('a clear no gets one more try; no credit waits and says so', async () => {
    const at = slot(), { data } = await plan({ platform: 'x', at: toSpain(at), text: 'Refused', files: [pic().id] });
    f.xAnswer = 403; await run(at, at + 9 * MIN); f.xAnswer = null;
    assert.equal((await post(data.scheduled[0].id)).status, 'failed');
    const later = slot(), two = await plan({ platform: 'x', at: toSpain(later), text: 'Broke', files: [pic().id] }), before = f.xPosts.length;
    f.xAnswer = 402; await run(later, later + 6 * MIN);
    assert.match((await w.call('social')).data.x.error, /credit is used up/);
    f.xAnswer = null; await run(later + 9 * MIN, later + 9 * MIN);
    assert.equal(f.xPosts.length, before + 1);
    assert.equal((await post(two.data.scheduled[0].id)).status, 'posted');
    assert.equal((await w.call('social')).data.x.error, null);
  });

  test('cancelled and moved posts do as they are told', async () => {
    const at = slot(), before = f.xPosts.length, { data } = await plan({ platform: 'x', at: toSpain(at), text: 'a', files: [pic().id] }, { platform: 'x', at: toSpain(at), text: 'b', files: [pic().id] });
    const [a, b] = data.scheduled.map((x: any) => x.id);
    await w.call('social-cancel', { ids: [a] }); await w.call('social-move', { id: b, at: toSpain(at + 60 * MIN) });
    await run(at, at + 57 * MIN); assert.equal(f.xPosts.length, before);
    await run(at + 60 * MIN, at + 60 * MIN); assert.equal(f.xPosts.at(-1)!.text, 'b'); assert.equal(f.xPosts.length, before + 1);
  });

  test('the sign-in renews itself, and says so when it has ended', async () => {
    f.xLasts = 600; await connect(); f.xLasts = 7200; // About to run out
    const at = slot(), before = f.xPosts.length, turn = f.xTurn;
    await plan({ platform: 'x', at: toSpain(at), text: 'Renewed', files: [pic().id] }); await run(at - 6 * MIN, at);
    assert.equal(f.xPosts.length, before + 1); assert.equal(f.xTurn, turn + 1, 'renewed once, then kept');
    f.xLasts = 600; await connect(); f.xLasts = 7200; f.xTurn += 5; // Removed on x.com
    const later = slot(), { data } = await plan({ platform: 'x', at: toSpain(later), text: 'Ended', files: [pic().id] });
    await run(later, later);
    assert.match((await w.call('social')).data.x.error, /Connect X again/);
    await connect(); assert.equal((await w.call('social')).data.x.error, null);
    await run(later + 3 * MIN, later + 3 * MIN); assert.equal((await post(data.scheduled[0].id)).status, 'posted');
    assert.equal((await w.call('x-check', {})).data.account, 'diezDOTgg');
  });

  test('bad plans are refused whole', async () => {
    const at = toSpain(slot()), a = pic(), b = pic(), v = f.add(gta, 'V.mp4', mp4({ seed: 9 }));
    const no = async (why: RegExp, ...items: object[]) => { const r = await plan(...items); assert.equal(r.status, 400); assert.match(r.data.error, why); };
    await no(/link or web address/, { platform: 'x', at, text: 'see diez.gg', files: [a.id] });
    await no(/only pictures go to Facebook/, { platform: 'facebook', at, text: 'x', files: [v.id] });
    await no(/a video goes alone/, { platform: 'x', at, text: 'x', files: [v.id, a.id] });
    await no(/in the past/, { platform: 'x', at: toSpain(Date.now() - DAY), text: 'x', files: [a.id] });
    await no(/same as post 1/, { platform: 'x', at, text: 'x', files: [a.id] }, { platform: 'x', at, text: 'y', files: [a.id] });
    assert.equal((await plan({ platform: 'x', at, text: 'x', files: [a.id] }, { platform: 'x', at, text: 'y', files: [b.id] })).status, 200);
    const full = toSpain(slot());
    assert.equal((await plan(...Array.from({ length: 60 }, (_, i) => ({ platform: 'x', at: full, text: `words ${i}` })))).status, 200);
    await no(/ceiling is 60/, { platform: 'x', at: full, text: 'one too many' });
  });

  test('pictures are saved in their own folder', async () => {
    const jpg = new Uint8Array(4000).fill(5); jpg[0] = 0xff; jpg[1] = 0xd8;
    const cookie = 'admin_token=good.admin.token';
    const save = async (name: string, body: Uint8Array) => (await fetch(`${w.url}/upload/api/picture?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { cookie, 'X-Diez': '1' }, body })).json() as any;
    const one = await save('map/20 cars.png', jpg), two = await save('b', jpg);
    assert.equal(one.name, 'map 20 cars.jpg');
    const [x, y] = [one, two].map(r => f.files.find(z => z.id === r.id)!);
    assert.equal(x.parent, y.parent); assert.equal(f.files.find(z => z.id === x.parent)!.name, 'Diez Studio pictures'); assert.equal(md5(x.data), md5(jpg));
    assert.ok((await save('bad', new Uint8Array(10))).error);
    assert.deepEqual(f.errors, []);
  });
});
