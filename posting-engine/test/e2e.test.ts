// The real Worker and D1 (local), against fake Drive and Meta servers. Time is simulated minute by minute.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Fakes, md5, mp4, Phone } from './fakes.ts';
import { PASSWORD, startWorker, type Worker } from './worker.ts';
import { toSpain } from '../src/time.ts';

const MIN = 60_000, DAY = 86_400_000;
const f = new Fakes();
let w: Worker;
let day = 0, seed = 0;
let gta = '', root = '';

/** Each scenario gets its own days, so 24h limits don't mix. */
const slot = () => Math.ceil((Date.now() + (day += 3) * DAY) / DAY) * DAY + 12 * 60 * MIN;
const run = async (from: number, to: number) => { for (let t = from; t <= to; t += MIN) await w.tick(t); };

function video(name: string, versions: number, o: Parameters<typeof mp4>[0] = {}, extras = { thumb: true, caption: true }) {
  const id = f.folder(name, root);
  const files = Array.from({ length: versions }, (_, i) => f.add(id, `${name} ${i + 1}.mp4`, mp4({ ...o, seed: ++seed % 250, seconds: (o.seconds ?? 60), size: (o.size ?? 100_000) + seed })));
  if (extras.thumb) f.add(id, 'thumb.jpg', new Uint8Array(5000).fill(7), 'image/jpeg');
  if (extras.caption) f.add(id, 'caption.txt', `\uFEFF${name} title\r\n\r\n#gta6`, 'text/plain');
  return { id, files, caption: `${name} title\n\n#gta6` };
}
type V = ReturnType<typeof video>;
const plan = (v: V, start: number, o: object = {}) =>
  w.call('schedule', { folderId: v.id, items: v.files.map(x => ({ fileId: x.id })), startAt: toSpain(start), gapMinutes: 10, ...o });
const posts = async (v: V) => (await w.call('state')).data.posts.filter((p: any) => p.folder_id === v.id);
const statuses = async (v: V) => (await posts(v)).map((p: any) => `${p.platform[0]}:${p.status}`).sort().join(' ');
const livePosts = (v: V) => f.media.filter(m => m.caption === v.caption);
const fbPosts = (v: V) => f.fbPosts.filter(m => m.description === v.caption);

before(async () => {
  await f.start();
  gta = f.folder('GTA6', 'root'); root = f.folder('trial reels', gta);
  w = await startWorker(f);
  assert.equal((await w.call('state')).status, 401);
  assert.equal((await w.call('login', { password: 'wrong' })).status, 400);
  assert.equal((await w.call('login', { password: PASSWORD })).status, 200);
});
after(async () => { await w?.stop(); f.stop(); });

describe('posting engine', () => {
  test('access: forged requests and unknown media are refused', async () => {
    assert.equal((await w.call('cancel', { id: 'x' }, { 'X-Diez': '' })).status, 400);
    assert.equal((await w.call('state', undefined, { cookie: 'diez_upload=9999999999999.abc' })).status, 401);
    assert.equal((await fetch(`${w.url}/media/${'a'.repeat(48)}.mp4`)).status, 404);
    assert.equal((await w.call('state', undefined, { cookie: 'admin_token=good.admin.token' })).status, 200, 'the diez.gg admin login works');
    assert.equal((await w.call('state', undefined, { cookie: 'admin_token=bad.admin.token' })).status, 401);
    assert.equal((await w.call('cancel', { id: 'x' }, { cookie: 'admin_token=good.admin.token', 'X-Diez': '' })).status, 400);
    assert.equal((await w.call('root')).data.path.at(-1).id, gta);
  });

  test('football: its own queue and folder, Instagram only until YouTube is connected, and gaming never sees it', async () => {
    const ball = { cookie: 'admin_token=good.admin.token; diez_space=football' };
    const folder = f.folder('DiezBall', 'root'), at = slot();
    const file = f.add(folder, 'MESSI.mp4', mp4({ seed: 240, seconds: 60, size: 123_456 }));
    f.add(folder, 'MESSI.jpg', new Uint8Array(5000).fill(9), 'image/jpeg');
    f.add(folder, 'MESSI.txt', 'Why Messi cried\n\n#football', 'text/plain');
    const st = (await w.call('state', undefined, ball)).data;
    assert.equal(st.space, 'football'); assert.equal(st.posts.length, 0); assert.equal(st.youtube.wanted, 'Diez Ball');
    assert.equal((await w.call('root', undefined, ball)).data.path.at(-1).name, 'DiezBall');
    // A tab left on gaming says so itself, whatever the shared cookie turned into
    assert.equal((await w.call('state', undefined, { ...ball, 'X-Diez-Space': 'gaming' })).data.space, 'gaming');
    assert.equal((await w.call('state', undefined, { cookie: 'admin_token=good.admin.token', 'X-Diez-Space': 'football' })).data.space, 'football');
    const r = await w.call('schedule', { folderId: folder, items: [{ fileId: file.id }], startAt: toSpain(at), gapMinutes: 1 }, { ...ball, 'X-Diez': '1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.facebook, /football goes to Instagram and YouTube/);
    assert.ok(!(await w.call('state')).data.posts.some((p: any) => p.file_name === 'MESSI.mp4'), 'gaming does not see the football post');
    for (let t = at - 95 * MIN; t <= at + 5 * MIN; t += MIN) await w.tick(t); // Gaming's run leaves it alone
    assert.equal(f.media.filter(m => m.caption.startsWith('Why Messi cried')).length, 0);
    for (let t = at - 95 * MIN; t <= at + 5 * MIN; t += MIN) await w.tick(t, true);
    const live = f.media.filter(m => m.caption.startsWith('Why Messi cried'));
    assert.equal(live.length, 1, w.log().slice(-2000));
    assert.match(f.containers.get(live[0].container)!.params.video_url, /\/media\/ball\//);
    const after = (await w.call('state', undefined, ball)).data.posts;
    assert.deepEqual(after.map((p: any) => `${p.platform}:${p.status}`), ['instagram:posted']);
  });

  test('blocks bad folders and bad videos with a clear reason', async () => {
    const at = slot();
    const why = async (v: V) => { const r = await plan(v, at); assert.equal(r.status, 400); return r.data.problems.join(' '); };
    assert.match(await why(video('NOCAP', 1, {}, { thumb: true, caption: false })), /caption\.txt is missing/);
    assert.match(await why(video('PRORES', 1, { codec: 'apch' })), /codec/);
    const big = video('BIG', 1); big.files[0].size = 400e6;
    assert.match(await why(big), /300 MB/);
    const mixed = video('MIXED', 1); mixed.files.push(f.add(mixed.id, 'OTHER 1.mp4', mp4({ seed: 251 })));
    assert.match(await why(mixed), /different videos/);
    assert.match((await plan(video('SOON', 1), Date.now() + 5 * MIN)).data.error, /15 minutes/);
  });

  test('normal run: Instagram on time, an hour after the last one the best version goes to Facebook, then the links close', async () => {
    const v = video('HAPPY', 3, { size: 40_000_000 }), at = slot();
    const items = v.files.map((x, i) => ({ fileId: x.id, trial: i === 1 }));
    f.views[md5(v.files[2].data)] = 900; f.views[md5(v.files[0].data)] = 400;
    f.driveBreaks = 1; // Drive drops the connection once, mid-file: Meta must not get half a video
    assert.equal((await plan(v, at, { items })).status, 200);
    assert.match((await plan(v, at, { items })).data.error, /already in the queue/);
    await run(at - 95 * MIN, at - MIN);
    assert.equal(livePosts(v).length, 0, 'nothing before its slot');
    await run(at, at + 59 * MIN);
    const live = livePosts(v);
    assert.deepEqual(live.map(m => (m.at - at) / MIN), [0, 10, 20]);
    assert.deepEqual(live.map(m => m.trial), [false, true, false]);
    live.forEach((m, i) => {
      const c = f.containers.get(m.container)!;
      assert.equal(c.sha, md5(v.files[i].data), 'Meta received the exact file');
      assert.equal(c.params.media_type, 'REELS');
      assert.equal(c.params.share_to_feed, 'true');
      assert.equal(c.params.trial_params, i === 1 ? '{"graduation_strategy":"MANUAL"}' : undefined);
    });
    assert.equal(fbPosts(v).length, 0);
    await run(at + 60 * MIN, at + 79 * MIN);
    assert.equal(fbPosts(v).length, 0, 'not before the last one had its hour');
    await run(at + 80 * MIN, at + 88 * MIN);
    assert.deepEqual(fbPosts(v).map(p => p.cover), [true]);
    assert.ok((fbPosts(v)[0].at - at) / MIN <= 84);
    assert.equal(f.fb.get(fbPosts(v)[0].id)!.sha, md5(v.files[2].data), 'Facebook got the version with the most views');
    assert.deepEqual((await posts(v)).filter((p: any) => p.platform === 'instagram').map((p: any) => p.views), [400, 0, 900]);
    assert.match((await posts(v)).at(-1).note, /900 views/);
    assert.equal(await statuses(v), 'f:posted i:posted i:posted i:posted');
    assert.match((await posts(v))[0].permalink, /instagram\.com\/reel/);
    assert.match((await posts(v)).at(-1).permalink, /^https:\/\/www\.facebook\.com\/reel\//);
    await run(at + 89 * MIN, at + 98 * MIN); // Links close every ten minutes
    for (const m of live) assert.equal((await fetch(f.containers.get(m.container)!.params.video_url)).status, 404, 'link closed');

    // A later version of the same video: Instagram yes, Facebook never again
    v.files = [f.add(v.id, 'HAPPY 4.mp4', mp4({ seed: 252 }))];
    const at2 = at + DAY;
    assert.match((await plan(v, at2)).data.facebook, /already posted/);
    await run(at2 - 30 * MIN, at2 + 70 * MIN);
    assert.equal(livePosts(v).length, 4);
    assert.equal(fbPosts(v).length, 1);
  });

  test('nothing goes out without a thumbnail; Facebook gets no #Shorts', async () => {
    const none = video('NOTHUMB', 1, {}, { thumb: false, caption: true }), changed = video('NEWTHUMB', 1), tags = video('TAGS', 1), at = slot();
    const r = await plan(none, at);
    assert.equal(r.status, 400);
    assert.match(JSON.stringify(r.data), /No usable thumbnail/);
    f.files.find(x => x.parent === tags.id && x.name === 'caption.txt')!.data = new TextEncoder().encode('TAGS title\n\n#GTA6 #Shorts #ViceCity');
    tags.caption = 'TAGS title\n\n#GTA6 #Shorts #ViceCity';
    await plan(changed, at); await plan(tags, at);
    f.files.find(x => x.parent === changed.id && x.name === 'thumb.jpg')!.data = new Uint8Array(6000).fill(8);
    await run(at - 92 * MIN, at + 70 * MIN);
    for (const v of [none, changed]) assert.equal(livePosts(v).length, 0);
    assert.match(await statuses(changed), /i:failed/);
    assert.equal(livePosts(tags).length, 1);
    assert.equal(f.fbPosts.filter(p => p.description === 'TAGS title\n\n#GTA6 #ViceCity').length, 1);
  });

  test('the bank lists, from every folder, the videos with versions that are not on Instagram', async () => {
    const v = video('BANKED', 3), spare = video('SPARE', 2), at = slot();
    assert.equal((await w.call('schedule', { folderId: v.id, items: v.files.slice(0, 2).map(x => ({ fileId: x.id })), startAt: toSpain(at), gapMinutes: 10 })).status, 200);
    const bank = (await w.call('bank')).data.videos, of = (name: string) => bank.find((g: any) => g.base === name);
    assert.deepEqual([of('banked').left, of('banked').total, of('banked').face], [1, 3, v.files[2].id]);
    assert.deepEqual([of('spare').left, of('spare').total, of('spare').path.at(-1).id], [2, 2, spare.id]);
    assert.deepEqual(of('banked').queued.sort(), v.files.slice(0, 2).map(x => x.id).sort());
    assert.ok(bank.every((g: any) => g.left > 0 || g.queued.length > 0));
    assert.deepEqual(bank.map((g: any) => g.uploaded), bank.map((g: any) => g.uploaded).sort((a: number, b: number) => b - a));
    const whole = video('WHOLE', 1);
    assert.equal((await w.call('schedule', { folderId: whole.id, items: [{ fileId: whole.files[0].id }], startAt: toSpain(slot()), gapMinutes: 10 })).status, 200);
    const all = (await w.call('bank')).data.videos.find((g: any) => g.base === 'whole');
    assert.deepEqual([all.left, all.queued], [0, [whole.files[0].id]]); // Still shows while it waits in the queue
    await w.call('cancel-batch', { id: (await posts(v))[0].batch_id });
    assert.equal((await w.call('bank')).data.videos.find((g: any) => g.base === 'banked').left, 3);
  });

  test('a folder lists the newest uploads first', async () => {
    const id = f.folder('LOOSE', root), now = Date.now();
    for (const [name, age] of [['3 CARS 1.mp4', 19 * DAY], ['FOCUS 1.mp4', 2 * MIN], ['FOCUS 2.mp4', MIN]] as const) f.add(id, name, mp4({ seed: ++seed % 250 })).created = now - age;
    const { videos } = (await w.call(`folder?id=${id}`)).data;
    assert.deepEqual(videos.map((v: any) => [v.name, v.base, now - v.uploaded]), [['FOCUS 2.mp4', 'focus', MIN], ['FOCUS 1.mp4', 'focus', 2 * MIN], ['3 CARS 1.mp4', '3 cars', 19 * DAY]]);
  });

  test('loose videos in one folder each get their own cover, caption and Facebook post', async () => {
    const id = f.folder('GTA6 LOOSE', root), at = slot(), text = (s: string) => new TextEncoder().encode(s);
    const make = (name: string) => {
      const file = f.add(id, `${name} 1.mp4`, mp4({ seed: ++seed % 250, size: 100_000 + seed }));
      f.add(id, `${name}.jpg`, new Uint8Array(5000).fill(seed), 'image/jpeg');
      f.add(id, `${name}.txt`, text(`${name} caption`), 'text/plain');
      f.add(id, `${name}.about.txt`, text('not for posting'), 'text/plain');
      return { id, files: [file], caption: `${name} caption` };
    };
    const a = make('FOCUS MODE'), b = make('BP ROLLS'), bare = f.add(id, 'NOTHING 1.mp4', mp4({ seed: ++seed % 250 }));
    const { kits } = (await w.call(`folder?id=${id}`)).data;
    assert.equal((await w.call(`caption?id=${kits['focus mode'].captionId}`)).data.caption, a.caption);
    assert.equal(kits.nothing.captionId, null);
    assert.match((await plan({ id, files: [bare], caption: '' }, at)).data.problems.join(), /NOTHING\.txt/);
    for (const v of [a, b]) { const r = await plan(v, at); assert.equal(r.status, 200); assert.equal(r.data.facebook, null); }
    await run(at - 92 * MIN, at + 70 * MIN);
    for (const v of [a, b]) {
      assert.equal(livePosts(v).length, 1); assert.equal(fbPosts(v).length, 1);
      const sent = f.containers.get(livePosts(v)[0].container)!.params;
      assert.ok(sent.cover_url);
      // Unticked in Instagram's terms: no AI label, no paid partnership, not a trial
      assert.deepEqual(Object.keys(sent).filter(k => /ai_gen|paid|branded|trial/.test(k)), []);
    }
    assert.equal((await w.call(`folder?id=${id}`)).data.kits['bp rolls'].facebook.final, true);
  });

  test('each version gets its own cover and caption; one without files uses the shared ones', async () => {
    const id = f.folder('OWN KITS', root), at = slot(), text = (s: string) => new TextEncoder().encode(s);
    const files = [1, 2, 3].map(n => f.add(id, `CHILL MODE ${n}.mp4`, mp4({ seed: ++seed % 250, size: 100_000 + seed })));
    for (const n of ['', ' 1', ' 2']) {
      f.add(id, `CHILL MODE${n}.jpg`, new Uint8Array(5000).fill(++seed), 'image/jpeg');
      f.add(id, `CHILL MODE${n}.txt`, text(`own kit${n}`), 'text/plain');
    }
    const seen = (await w.call(`folder?id=${id}`)).data;
    assert.deepEqual(seen.videos.filter((v: any) => v.ownCaption && v.ownThumb).map((v: any) => v.version).sort(), [1, 2]);
    const go = (items: object[]) => w.call('schedule', { folderId: id, items, startAt: toSpain(at), gapMinutes: 10 });
    assert.match((await go([{ fileId: files[0].id }, { fileId: files[1].id, caption: '#a '.repeat(31) }])).data.problems.join(), /CHILL MODE 2\.mp4: .*31 hashtags/);
    const r = await go([{ fileId: files[0].id }, { fileId: files[1].id, caption: 'typed for 2' }, { fileId: files[2].id }]);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    f.views[md5(files[1].data)] = 70; f.canReadViews = false; // Likes decide until the key can read views
    await run(at - 27 * MIN, at + 90 * MIN);
    f.canReadViews = true;
    const mine = f.media.filter(m => ['own kit 1', 'typed for 2', 'own kit'].includes(m.caption));
    assert.deepEqual(mine.map(m => m.caption), ['own kit 1', 'typed for 2', 'own kit']);
    assert.equal(new Set(mine.map(m => f.containers.get(m.container)!.params.cover_url)).size, 3, 'three different covers');
    assert.equal(f.fbPosts.filter(m => m.description === 'typed for 2').length, 1, 'Facebook gets the caption of the best version');
  });

  test('covers and captions can sit in a thumbnails folder', async () => {
    const v = video('TIDY', 2, {}, { thumb: false, caption: false }), at = slot(), kit = f.folder('thumbnails', v.id);
    const pics = [1, 2].map(n => f.add(kit, `TIDY ${n}.jpg`, new Uint8Array(5000).fill(20 + n), 'image/jpeg'));
    const texts = [1, 2].map(n => f.add(kit, `TIDY ${n}.txt`, `Tidy title ${n} in GTA 6\n\n#gta6`, 'text/plain'));
    const view = (await w.call(`folder?id=${v.id}`)).data;
    assert.deepEqual(view.folders, [], 'the folder is not listed as videos');
    for (const [i, file] of v.files.entries()) {
      const x = view.videos.find((x: any) => x.id === file.id);
      assert.deepEqual([x.ownThumb, x.ownCaption], [pics[i].id, texts[i].id]);
    }
    assert.equal((await plan(v, at)).status, 200);
    await run(at - 95 * MIN, at + 12 * MIN);
    const live = f.media.filter(m => m.caption.startsWith('Tidy title'));
    assert.deepEqual(live.map(m => m.caption.split('\n')[0]), ['Tidy title 1 in GTA 6', 'Tidy title 2 in GTA 6']);
    assert.ok(live.every(m => f.containers.get(m.container)!.params.cover_url));
  });

  test('a caption written on the page wins over the file; previews and the quiet Meta check work', async () => {
    const a = video('TYPED', 1), b = video('TYPEDONLY', 1, {}, { thumb: true, caption: false }), at = slot();
    assert.equal((await plan(a, at, { caption: ' My own words\r\n#gta6 ' })).status, 200);
    assert.equal((await plan(b, at, { caption: '  ' })).status, 400);
    assert.match((await plan(b, at, { caption: '#a '.repeat(31) })).data.problems.join(), /31 hashtags/);
    assert.equal((await plan(b, at, { caption: 'Only typed' })).status, 200);
    await run(at - 92 * MIN, at + 2 * MIN);
    assert.deepEqual([a, b].map((_, i) => f.media.filter(m => m.caption === ['My own words\n#gta6', 'Only typed'][i]).length), [1, 1]);
    const pic = await w.fetch(`preview?id=${a.files[0].id}`);
    assert.deepEqual([pic.status, pic.headers.get("content-type")], [200, "image/svg+xml"]);
    assert.deepEqual((await w.call('meta')).data, { page: 'Diez', instagram: 'diez.gg', views: true });
  });

  test('peak times: free slots only', async () => {
    const a = video('PEAKA', 2), b = video('PEAKB', 2), at = slot(); // noon UTC
    assert.equal((await plan(a, at, { peak: true })).status, 200);
    assert.equal((await plan(b, at, { peak: true })).status, 200);
    const at2 = async (v: V) => (await posts(v)).filter((p: any) => p.platform === 'instagram').map((p: any) => toSpain(p.due_at).slice(11));
    assert.deepEqual(await at2(a), ['16:00', '18:00']);
    assert.deepEqual(await at2(b), ['20:00', '22:00']);
    for (const v of [a, b]) await w.call('cancel-batch', { id: (await posts(v))[0].batch_id });
  });

  test('overlapping cron runs post once', async () => {
    const v = video('OVERLAP', 2), at = slot();
    await plan(v, at, { gapMinutes: 1 });
    f.now = at;
    await run(at - 30 * MIN, at - MIN);
    await Promise.all([w.tick(at + MIN), w.tick(at + MIN), w.tick(at + MIN)]);
    await run(at + 2 * MIN, at + 70 * MIN);
    assert.equal(livePosts(v).length, 2);
    assert.equal(fbPosts(v).length, 1);
  });

  test('published, but the answer got lost: found again, not posted twice', async () => {
    const v = video('LOST', 1), at = slot();
    f.behave[v.caption] = { publish: ['ok-but-hangs-up'], fbFinish: ['ok-but-hangs-up'] };
    await plan(v, at);
    await run(at - 30 * MIN, at + 70 * MIN);
    assert.equal(livePosts(v).length, 1);
    assert.equal(fbPosts(v).length, 1);
    assert.equal(await statuses(v), 'f:posted i:posted');
    assert.match((await posts(v))[0].permalink, /instagram/);
  });

  test('a refused publish is retried once, then fails; Facebook is skipped', async () => {
    const once = video('ONCE', 1), twice = video('TWICE', 1), at = slot();
    f.behave[once.caption] = { publish: ['error'] };
    f.behave[twice.caption] = { publish: ['error', 'error', 'ok'] };
    await plan(once, at); await plan(twice, at);
    const calls = f.publishCalls.length;
    await run(at - 30 * MIN, at + 12 * MIN);
    assert.equal(f.publishCalls.length - calls, 4);
    assert.equal(await statuses(once), 'f:waiting i:posted');
    assert.equal(await statuses(twice), 'f:skipped i:failed');
    // Retry by hand: posts, and Facebook comes back to life
    const p = (await posts(twice)).find((x: any) => x.platform === 'instagram');
    const at2 = at + 120 * MIN;
    assert.equal((await w.call('retime', { id: p.id, at: toSpain(at2) })).status, 200);
    await run(at + 60 * MIN, at2 + 70 * MIN);
    assert.equal(await statuses(twice), 'f:posted i:posted');
    assert.equal(livePosts(twice).length, 1);
  });

  test('Facebook\'s best version can be held until a later time', async () => {
    const v = video('HOLD', 2), at = slot();
    await plan(v, at);
    const fb = (await posts(v)).find((x: any) => x.platform === 'facebook'), until = at + 26 * 60 * MIN;
    assert.equal((await w.call('retime', { id: fb.id, at: toSpain(until) })).status, 200);
    await run(at - 30 * MIN, at + 100 * MIN);
    assert.equal(fbPosts(v).length, 0);
    assert.equal((await posts(v)).find((x: any) => x.platform === 'facebook').status, 'waiting');
    await run(until - 5 * MIN, until - MIN);
    assert.equal(fbPosts(v).length, 0);
    await run(until, until + 15 * MIN);
    assert.equal(fbPosts(v).length, 1);
    assert.equal((await posts(v)).find((x: any) => x.platform === 'facebook').status, 'posted');
  });

  test('a video Instagram can\'t process, or never finishes, fails and never publishes', async () => {
    const bad = video('BADPROC', 1), slow = video('SLOW', 1), stuck = video('STUCK', 1), at = slot();
    f.behave[bad.caption] = { processingError: true };
    f.behave[slow.caption] = { slowPolls: 10 };
    f.behave[stuck.caption] = { neverReady: true };
    for (const v of [bad, slow, stuck]) await plan(v, at);
    await run(at - 30 * MIN, at + 35 * MIN);
    assert.equal([...f.containers.values()].filter(c => c.params.caption === bad.caption).length, 2);
    assert.equal(await statuses(bad), 'f:skipped i:failed');
    assert.match((await posts(bad)).find((p: any) => p.error).error, /couldn't process/);
    assert.ok(livePosts(slow)[0].at > at, 'a little late is fine');
    assert.equal(await statuses(stuck), 'f:skipped i:failed');
    assert.match((await posts(stuck)).find((p: any) => p.error).error, /Missed its slot/);
  });

  test('24-hour limit: blocked, or moved if allowed', async () => {
    const block = video('BLOCK', 1), shift = video('SHIFT', 1), at = slot();
    await plan(block, at); await plan(shift, at, { autoShift: true });
    f.quota = 50;
    await run(at - 30 * MIN, at + 2 * MIN);
    assert.equal(livePosts(block).length + livePosts(shift).length, 0);
    assert.equal(await statuses(block), 'f:skipped i:blocked');
    const moved = (await posts(shift)).find((p: any) => p.platform === 'instagram');
    assert.ok(moved.due_at > at + 2 * MIN);
    f.quota = 0;
    await run(moved.due_at - MIN, moved.due_at + MIN);
    assert.equal(livePosts(shift).length, 1);

    // Warned when scheduling, before it happens
    const many = video('MANY', 48), more = video('MORE', 4), at2 = slot();
    assert.equal((await plan(many, at2)).status, 200);
    const r = await plan(more, at2 + 5 * MIN);
    assert.equal(r.status, 409);
    assert.match(r.data.error, /52 Instagram posts/);
    const ig = (await posts(many))[0];
    await w.call('cancel-batch', { id: ig.batch_id });
    assert.equal((await plan(more, at2)).status, 200);
    await w.call('cancel-batch', { id: (await posts(more))[0].batch_id });
  });

  test('dead token stops the queue until it is fixed', async () => {
    const v = video('TOKEN', 2), at = slot();
    await plan(v, at);
    await run(at - 30 * MIN, at - MIN);
    f.tokenDead = true;
    await run(at, at + MIN);
    assert.match((await w.call('state')).data.paused, /access token/);
    const calls = f.metaCalls.length;
    await run(at + 2 * MIN, at + 4 * MIN);
    assert.equal(f.metaCalls.length, calls, 'nothing is sent while stopped');
    assert.equal((await w.call('check-meta', {})).status, 502);
    f.tokenDead = false;
    assert.deepEqual((await w.call('check-meta', {})).data, { page: 'Diez', instagram: 'diez.gg' });
    await run(at + 5 * MIN, at + 12 * MIN);
    assert.equal(livePosts(v).length, 2);
  });

  test('12 posts a minute apart need few Meta requests, and a request limit only delays them', async () => {
    const v = video('CALM', 12), at = slot();
    assert.equal((await plan(v, at, { gapMinutes: 1 })).status, 200);
    let calls = f.metaCalls.length;
    await run(at - 95 * MIN, at + 12 * MIN);
    assert.equal(livePosts(v).length, 12);
    assert.deepEqual(livePosts(v).map(m => (m.at - at) / MIN), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    calls = f.metaCalls.length - calls;
    assert.ok(calls <= 130, `${calls} requests`);

    const slow = video('SLOWDOWN', 4), at2 = slot();
    assert.equal((await plan(slow, at2, { gapMinutes: 1 })).status, 200);
    await run(at2 - 95 * MIN, at2);
    assert.equal(livePosts(slow).length, 1);
    f.rateLimited = true;
    calls = f.metaCalls.length;
    await run(at2 + MIN, at2 + 45 * MIN);
    assert.ok(f.metaCalls.length - calls <= 25, `${f.metaCalls.length - calls} requests while limited`);
    f.rateLimited = false;
    await run(at2 + 46 * MIN, at2 + 60 * MIN);
    assert.equal(livePosts(slow).length, 4, 'late, but all out, once each');
    assert.equal((await posts(slow)).filter((p: any) => p.status === 'posted').length, 4);
  });

  test('cancel and change time', async () => {
    const v = video('EDIT', 3), at = slot();
    await plan(v, at);
    const [a, b] = await posts(v);
    await run(at - 30 * MIN, at - 5 * MIN);
    assert.equal((await w.call('cancel', { id: a.id })).status, 200);
    assert.equal((await w.call('retime', { id: b.id, at: toSpain(at + 40 * MIN) })).status, 200);
    await run(at - 4 * MIN, at + 45 * MIN);
    assert.deepEqual(livePosts(v).map(m => (m.at - at) / MIN), [20, 40]);
    assert.equal((await w.call('cancel', { id: b.id })).status, 400);
    await run(at + 46 * MIN, at + 99 * MIN);
    assert.equal(fbPosts(v).length, 0);
    await run(at + 100 * MIN, at + 108 * MIN);
    assert.equal(fbPosts(v).length, 1, 'one hour after the last post that went out');
  });

  test('Drive problems: changed file fails, over 90s skips Facebook only', async () => {
    const v = video('CHANGED', 1), late = video('CHANGEDLATE', 1), long = video('LONG', 1, { seconds: 107 }), at = slot();
    await plan(v, at);
    assert.match((await plan(long, at)).data.facebook, /107s/);
    v.files[0].data = mp4({ seed: 253 });
    await plan(late, at);
    await run(at - 92 * MIN, at - 60 * MIN);
    late.files[0].data = mp4({ seed: 254 }); // After the check, before Meta downloads it
    await run(at - 59 * MIN, at + 65 * MIN);
    for (const x of [v, late]) {
      assert.equal(await statuses(x), 'f:skipped i:failed');
      assert.match((await posts(x)).find((p: any) => p.error).error, /changed after it was scheduled/);
      assert.equal(livePosts(x).length, 0);
    }
    assert.equal(await statuses(long), 'i:posted');
  });

  test('a busy stretch: 40 posts a minute apart all go out, within the free plan\'s limits', async () => {
    const v = video('BUSY', 40), at = slot();
    await plan(v, at, { gapMinutes: 1 });
    await run(at - 95 * MIN, at + 108 * MIN);
    const late = livePosts(v).map((m, i) => (m.at - at) / MIN - i);
    assert.equal(late.length, 40);
    assert.deepEqual([...new Set(late)], [0], 'every one on its minute');
    assert.equal(fbPosts(v).length, 1);
    const runs = [...w.log().matchAll(/run: (\d+) requests, (\d+) queries/g)];
    assert.ok(runs.length > 20);
    const most = [1, 2].map(i => Math.max(...runs.map(m => +m[i])));
    console.log('most requests / queries in one run:', most);
    assert.ok(most[0] <= 50 && most[1] <= 50, String(most));
  });

  test('media supports ranges', async () => {
    const v = video('RANGE', 1), at = slot();
    await plan(v, at);
    await run(at - 30 * MIN, at - 20 * MIN);
    const u = [...f.containers.values()].find(c => c.params.caption === v.caption)!.params.video_url;
    const r = await fetch(u, { headers: { Range: 'bytes=10-19' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-length'), '10');
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), v.files[0].data.slice(10, 20));
    assert.equal((await fetch(u, { method: 'HEAD' })).headers.get('content-length'), String(v.files[0].data.length));
    await w.call('cancel-batch', { id: (await posts(v))[0].batch_id });
    await run(at - 19 * MIN, at - 10 * MIN);
    assert.equal((await fetch(u)).status, 404);
  });

  test('covers made on the page: saved beside the video, the newest wins, and the video can be watched', async () => {
    const v = video('MAKER', 2), id = v.files[1].id, jpg = Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3, 250]);
    const cookie = 'admin_token=good.admin.token';
    const save = (body: Uint8Array, headers = {}) => fetch(`${w.url}/upload/api/cover?id=${id}`, { method: 'POST', headers: { cookie, 'X-Diez': '1', ...headers }, body });
    assert.equal((await save(jpg, { 'X-Diez': '' })).status, 400);
    assert.equal((await save(jpg, { cookie: '' })).status, 401);
    assert.equal((await save(new TextEncoder().encode('nope'))).status, 502);
    f.add(v.id, 'MAKER 2.jpg', new Uint8Array(9), 'image/jpeg').created = Date.now() - DAY;
    const made = await (await save(jpg)).json() as { id: string; name: string };
    assert.equal(made.name, 'MAKER 2.jpg');
    assert.deepEqual(f.files.find(x => x.id === made.id)!.data, jpg);
    const seen = (await w.call(`folder?id=${v.id}`)).data.videos.find((x: any) => x.id === id);
    assert.equal(seen.ownThumb, made.id);

    const { url, keys } = (await w.call(`watch?id=${id}`)).data;
    assert.deepEqual(keys, [], 'this file lists no keyframes');
    const part = await fetch(url, { headers: { Range: 'bytes=100-' } });
    assert.equal(part.status, 206);
    assert.equal(md5(new Uint8Array(await part.arrayBuffer())), md5(v.files[1].data.subarray(100)));
    assert.equal((await fetch(url.slice(0, -1) + (url.endsWith('0') ? '1' : '0'))).status, 404);
    assert.equal((await fetch(url.replace(id, v.files[0].id))).status, 404);
  });

  test('YouTube: only the gaming channel connects; the winner goes there with title, cover and #Shorts, once', async () => {
    const connect = async () => {
      const s = await fetch(`${w.url}/upload/oauth/youtube/start`, { redirect: 'manual', headers: { cookie: 'admin_token=good.admin.token' } });
      const to = new URL(s.headers.get('location')!);
      assert.equal(to.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/yt-analytics.readonly');
      return fetch(`${to.searchParams.get('redirect_uri')}?code=yt&state=${to.searchParams.get('state')}`);
    };
    const yt = async () => (await w.call('state')).data.youtube;
    assert.equal((await fetch(`${w.url}/upload/oauth/youtube/start`)).status, 401);
    assert.equal((await fetch(`${w.url}/upload/oauth/google/callback?code=yt&state=yt-guess`)).status, 400);
    assert.equal((await w.call('youtube-auto', { on: true })).status, 400);
    f.ytChannel = 'FOOTBALL';
    const no = await connect();
    assert.equal(no.status, 400);
    assert.match(await no.text(), /channel FOOTBALL.*only posts to DIEZ/);
    assert.equal((await yt()).channel, null);
    f.ytChannel = 'YTGAMING';
    assert.equal((await connect()).status, 200);
    assert.match((await yt()).channel, /YTGAMING/);

    // Connected, but automatic posting is off: nothing goes there until it is sent by hand
    const off = video('YTOFF', 2), at0 = slot();
    await plan(off, at0);
    await run(at0 - 30 * MIN, at0 + 80 * MIN);
    assert.equal(await statuses(off), 'f:posted i:posted i:posted');
    assert.equal(f.yt.size, 0);
    const fbRow = (await posts(off)).find((p: any) => p.platform === 'facebook');
    assert.equal((await w.call('youtube-now', { id: 'x' })).status, 400);
    assert.equal((await w.call('youtube-now', { id: (await posts(off))[0].id })).status, 200, 'any posted version can be sent');
    assert.equal((await w.call('youtube-now', { id: (await posts(off))[0].id })).status, 400, 'each version once');
    assert.ok(fbRow);
    const hand = (await posts(off)).find((p: any) => p.platform === 'youtube');
    await w.call('cancel', { id: hand.id });

    assert.equal((await w.call('youtube-auto', { on: true })).status, 200);
    const v = video('YTWIN', 2, { size: 150_000_000 }), long = video('YTLONG', 1, { seconds: 107 }), at = slot();
    f.views[md5(v.files[1].data)] = 500;
    f.ytBreaks = 1; // The upload breaks off halfway and goes on from there
    await plan(v, at); await plan(long, at);
    await run(at - 95 * MIN, at + 20 * MIN);
    assert.equal([...f.yt.values()].filter(x => x.snippet.title.startsWith('YTWIN')).length, 2, 'with Instagram, not an hour later');
    await run(at + 21 * MIN, at + 85 * MIN);
    assert.equal(await statuses(v), 'f:posted i:posted i:posted y:posted y:posted', 'every version on YouTube, one winner on Facebook');
    assert.equal(await statuses(long), 'i:posted y:posted', 'too long for Facebook, fine as a Short');
    const shorts = [...f.yt.values()].filter(x => x.snippet.title === 'YTWIN title'), x = shorts[0];
    assert.deepEqual(shorts.map(s => md5(s.got)).sort(), v.files.map(file => md5(file.data)).sort(), 'the exact files, each once');
    assert.equal((await plan(v, slot())).status, 400, 'not a second time');
    assert.equal(x.snippet.description, 'YTWIN title\n\n#gta6\n\n#Shorts');
    assert.equal(x.snippet.categoryId, '20');
    assert.equal(x.cover, md5(new Uint8Array(5000).fill(7)));
    assert.deepEqual([x.status.privacyStatus, x.status.selfDeclaredMadeForKids, x.status.containsSyntheticMedia], ['public', false, false]);
    assert.ok((x.publicAt! - at) / MIN <= 80);
    assert.match((await posts(v)).find((p: any) => p.platform === 'youtube').permalink, /youtube\.com\/shorts\/Y/);

    // A refused cover keeps the video private; a dead sign-in says so and leaves the rest alone
    const bare = video('YTCOVER', 1), at2 = slot();
    f.ytCoverFails = true;
    await plan(bare, at2); await run(at2 - 30 * MIN, at2 + 75 * MIN);
    f.ytCoverFails = false;
    assert.equal(await statuses(bare), 'f:posted i:posted y:failed');
    assert.equal([...f.yt.values()].at(-1)!.status.privacyStatus, 'private');
    await w.call('youtube-auto', { on: false });
  });

  test('YouTube: a cancelled version goes there again when it is scheduled again, one still queued there does not', async () => {
    // The test before this one ends with YouTube switched off or signed out
    const s = await fetch(`${w.url}/upload/oauth/youtube/start`, { redirect: 'manual', headers: { cookie: 'admin_token=good.admin.token' } }), to = new URL(s.headers.get('location')!);
    f.ytChannel = 'YTGAMING';
    assert.equal((await fetch(`${to.searchParams.get('redirect_uri')}?code=yt&state=${to.searchParams.get('state')}`)).status, 200);
    assert.equal((await w.call('youtube-auto', { on: true })).status, 200);
    const v = video('YTAGAIN', 2), at = slot();
    assert.equal((await plan(v, at)).data.youtube, 2);
    await w.call('cancel-batch', { id: (await posts(v))[0].batch_id });
    assert.equal(await statuses(v), 'f:cancelled i:cancelled i:cancelled y:cancelled y:cancelled');
    assert.equal((await plan(v, at)).data.youtube, 2, 'both again');
    const open = async (platform: string) => (await posts(v)).filter((p: any) => p.platform === platform && p.status === 'scheduled');
    assert.equal((await open('youtube')).length, 2);
    for (const p of await open('instagram')) await w.call('cancel', { id: p.id });
    await w.call('cancel', { id: (await open('youtube')).find((p: any) => p.version === 1).id });
    assert.equal((await plan(v, at)).data.youtube, 1, 'only the version that is no longer queued on YouTube');
    assert.deepEqual((await open('youtube')).map((p: any) => p.version).sort(), [1, 2]);
    for (const id of new Set((await posts(v)).map((p: any) => p.batch_id))) await w.call('cancel-batch', { id });
  });

  test('YouTube on its own: many versions, each at its own time and title, without Instagram', async () => {
    const v = video('YTONLY', 4), at = slot(), before = f.media.length;
    const item = (i: number, min: number, caption = `Title ${i}\n\n#gta6`) => ({ fileId: v.files[i].id, at: toSpain(at + min * MIN), caption });
    const go = (items: object[]) => w.call('youtube-schedule', { folderId: v.id, name: 'YT BATCH', items });
    assert.match((await go([item(0, 0), item(1, 20, 'title 0')])).data.error, /same title/);
    assert.match((await go([{ ...item(0, 0), at: toSpain(Date.now()) }])).data.error, /15 minutes/);
    assert.equal((await posts(v)).length, 0, 'all or nothing');
    assert.equal((await go([item(0, 0), item(1, 20), item(2, 40)])).status, 200);
    assert.match((await go([item(1, 90), item(3, 100)])).data.error, /already in the YouTube queue/);
    await run(at - 30 * MIN, at + 10 * MIN);
    const mine = () => [...f.yt.values()].filter(x => /^Title \d$/.test(x.snippet.title));
    assert.deepEqual(mine().filter(x => x.publicAt).map(x => x.snippet.title), ['Title 0'], 'only the first one is public');
    await run(at + 11 * MIN, at + 50 * MIN);
    assert.equal(await statuses(v), 'y:posted y:posted y:posted');
    assert.deepEqual(mine().map(x => md5(x.got)), v.files.slice(0, 3).map(x => md5(x.data)));
    for (const [i, x] of mine().entries()) assert.ok(x.publicAt! >= at + i * 20 * MIN && x.publicAt! <= at + (i * 20 + 5) * MIN, 'on time');
    assert.match((await go([item(1, 90)])).data.error, /already on YouTube/);
    assert.equal(f.media.length, before, 'nothing on Instagram');
  });

  test('YouTube covers afterwards: on a live Short now, on a planned one when it goes public', async () => {
    const v = video('YTLATER', 3, {}, { thumb: false, caption: false }), at = slot(), covers = f.folder('covers', 'root'), first = f.folder('first covers', 'root');
    const jpg = (i: number) => new Uint8Array([255, 216, 255, i]);
    for (const x of v.files) f.add(first, x.name.replace('.mp4', '.jpg'), jpg(9), 'image/jpeg');
    for (const i of [1, 2]) f.add(covers, `${v.files[i - 1].name.replace(/\.mp4$/, '')}.jpg`, jpg(i), 'image/jpeg');
    const items = v.files.map((x, i) => ({ fileId: x.id, at: toSpain(at + i * 60 * MIN), caption: `Cover ${i}` }));
    assert.match((await w.call('youtube-schedule', { folderId: v.id, items })).data.error, /no usable thumbnail/);
    assert.equal((await w.call('youtube-schedule', { folderId: v.id, coverFolderId: first, name: 'YTLATER', items })).status, 200);
    await run(at - 30 * MIN, at + 10 * MIN);
    const on = (n: string) => [...f.yt.values()].find(x => x.snippet.title === n)!, now = await posts(v);
    const id = (i: number) => now.find((x: any) => x.file_name === v.files[i].name).id;
    assert.equal(on('Cover 0').cover, md5(jpg(9)));
    const go = async (list: object[]) => (await w.call('youtube-covers', { folderId: covers, items: list })).data.results;
    f.ytCoverFails = true;
    assert.match((await go([{ id: id(0) }]))[0].error, /Not allowed/);
    f.ytCoverFails = false;
    const r = await go([{ id: id(0) }, { id: id(1), caption: 'Cover new' }, { id: id(2) }, { id: 'nope' }, { id: id(0), caption: 'Too late' }]);
    assert.deepEqual(r.map((x: any) => Boolean(x.error)), [false, false, true, true, true]);
    assert.match(r[2].error, /No cover/);
    assert.equal(on('Cover 0').cover, md5(jpg(1)), 'the live one has it at once');
    await run(at + 11 * MIN, at + 130 * MIN);
    assert.equal(await statuses(v), 'y:posted y:posted y:posted');
    assert.equal(on('Cover new').cover, md5(jpg(2)));
    assert.equal(on('Cover 2').cover, md5(jpg(9)), 'no new one, so it keeps its own');
  });

  test('the phone: one message when a new video is out, and what goes wrong', async () => {
    const p = new Phone(f.url, 'one'); f.phones.push(p);
    assert.equal((await w.call('push-on', { ...p.subscription, endpoint: 'https://evil.example/x' })).status, 400, 'only real push servers');
    p.key = (await w.call('push')).data.key;
    assert.equal((await w.call('push')).data.key, p.key, 'the key stays the same');
    assert.equal((await w.call('push-on', p.subscription)).status, 200);
    assert.equal((await w.call('push-test', { endpoint: p.endpoint })).status, 200);
    assert.equal(p.got.pop()!.kind, 'test');

    const v = video('PHONE', 3), at = slot(), said = (kind: string) => p.got.filter(n => n.kind === kind && n.title.includes('PHONE'));
    await w.call('youtube-auto', { on: true });
    f.views[md5(v.files[1].data)] = 50;
    await plan(v, at, { gapMinutes: 1 });
    await run(at - 30 * MIN, at + MIN);
    assert.equal(p.got.filter(n => n.title.includes('PHONE')).length, 0, 'nothing while the batch is going out');
    await run(at + 2 * MIN, at + 61 * MIN);
    assert.equal(said('report').length, 1);
    assert.equal((said('report')[0].at - at) / MIN, 2, 'with the last post');
    assert.match(said('report')[0].title, /all 3 are live/);
    assert.match(said('report')[0].body, new RegExp(`goes to Facebook at ${toSpain(at + 62 * MIN).slice(11)}`));
    await run(at + 62 * MIN, at + 85 * MIN);
    assert.equal(p.got.filter(n => n.title.includes('PHONE')).length, 1, 'one message for the whole batch');
    const listed = (await w.call('state')).data.notices.filter((n: any) => n.title.includes('PHONE'));
    assert.ok(listed.some((n: any) => /all done/.test(n.title) && /Version 2 is live on Facebook\./.test(n.body) && /3 versions are live on YouTube\./.test(n.body)), 'the rest is in the list');
    assert.ok(listed.some((n: any) => n.title === 'Live on YouTube: PHONE'));
    assert.equal(said('bad').length, 0);
    assert.match(said('report')[0].url, /^\/upload#video=/);
    await w.call('youtube-auto', { on: false });

    // YouTube on its own: only in the list, called after the video and not after the Drive folder
    const yt = async (v: V, start: number, gap: number) => assert.equal((await w.call('youtube-schedule', { folderId: v.id, name: 'FOLDER', items: v.files.map((x, i) => ({ fileId: x.id, at: toSpain(start + i * gap * MIN), caption: `${x.name} title` })) })).status, 200);
    const tube = video('TUBE', 4), atY = slot(), tubes = () => p.got.filter(n => /TUBE|FOLDER/.test(n.title));
    await yt(tube, atY, 30);
    await run(atY - 30 * MIN, atY + 80 * MIN);
    assert.equal(await statuses(tube), 'y:posted y:posted y:posted y:ready');
    assert.deepEqual(tubes(), [], 'nothing while they are going out');
    await run(atY + 81 * MIN, atY + 130 * MIN);
    assert.deepEqual(tubes(), []);
    assert.ok((await w.call('state')).data.notices.some((n: any) => n.title === 'TUBE: all 4 are live on YouTube ✅'));
    assert.equal((await w.call('state')).data.notices.filter((n: any) => n.title === 'Live on YouTube: FOLDER').length, 3, 'the others are in the list');

    // Each new video is a message; a repost, a remake and a trial are not, even with nothing else around (31 December 2026)
    const solo = [video('SOLOA', 1), video('SOLOB', 1), video('SOLOC', 1)], atS = atY + DAY, solos = () => p.got.filter(n => n.title.includes('SOLO')).map(n => n.title);
    await yt(solo[0], atS, 1);
    await plan(solo[1], atS + 5 * MIN); await plan(solo[2], atS + 35 * MIN);
    await run(atS - 30 * MIN, atS + 30 * MIN);
    assert.deepEqual(solos(), ['SOLOB: it is live ✅']);
    await run(atS + 31 * MIN, atS + 45 * MIN);
    assert.deepEqual(solos(), ['SOLOB: it is live ✅', 'SOLOC: it is live ✅']);
    const re = video('QUIET', 1), tryOut = video('QUIETTRIAL', 1), atQ = atS + 180 * MIN;
    re.files[0].name = 'QUIET 1 RE.mp4';
    await plan(re, atQ); await plan(tryOut, atQ + 120 * MIN, { items: [{ fileId: tryOut.files[0].id, trial: true }] });
    await plan(solo[1], atQ + 240 * MIN, { items: [{ fileId: solo[1].files[0].id, caption: 'Again' }], repost: true });
    await run(atQ - 30 * MIN, atQ + 240 * MIN + 15 * MIN);
    assert.equal(await statuses(tryOut), 'i:posted');
    assert.deepEqual(p.got.filter(n => n.title.includes('QUIET')).map(n => n.title), []);
    assert.equal(solos().length, 2, 'a repost is not told');

    // Half of a video now and half hours later: told once, when the last half is out
    const half = video('HALVES', 4), atH = atS + 540 * MIN, some = (...n: number[]) => ({ items: n.map(i => ({ fileId: half.files[i].id })) });
    await plan(half, atH, some(0, 1)); await plan(half, atH + 240 * MIN, some(2, 3));
    const halves = () => p.got.filter(n => n.title.includes('HALVES')).length;
    await run(atH - 30 * MIN, atH + 40 * MIN);
    assert.equal(halves(), 0);
    await run(atH + 240 * MIN - 30 * MIN, atH + 240 * MIN + 40 * MIN);
    assert.equal(halves(), 1);

    // A video queued in parts that go out together: one message, for all of them
    const parts = video('PARTS', 4), atP = atS + DAY, only = (...n: number[]) => ({ items: n.map(i => ({ fileId: parts.files[i].id })), gapMinutes: 2 });
    await plan(parts, atP, only(0, 2)); await plan(parts, atP + MIN, only(1)); await plan(parts, atP + 5 * MIN, only(3));
    await run(atP - 30 * MIN, atP + 20 * MIN);
    assert.deepEqual(p.got.filter(n => n.title.includes('PARTS')).map(n => n.title), ['PARTS: all 4 are live ✅']);

    // A failure is told at once, with its reason, and is in the report. A retry that fails again is told again.
    const bad = video('PHONEBAD', 2), at2 = slot();
    f.behave[bad.caption] = { processingError: true };
    await plan(bad, at2);
    await run(at2 - 30 * MIN, at2 + 16 * MIN);
    const fails = () => p.got.filter(n => n.kind === 'bad' && n.title === 'Failed on Instagram: PHONEBAD');
    assert.equal(fails().length, 1, 'one warning for the batch');
    assert.ok(fails()[0].at < at2, 'known before its slot');
    assert.match(fails()[0].body, /^Versions? 1.*: .{10,}/);
    const report = p.got.filter(n => n.kind === 'report' && n.title.startsWith('PHONEBAD'));
    assert.equal(report.length, 1);
    assert.match(report[0].title, /2 of 2 failed/);
    const before = fails().length, again = (await posts(bad)).find((x: any) => x.status === 'failed');
    // The retry has to be in the future of the real clock too, so use a later slot
    assert.equal((await w.call('retime', { id: again.id, at: toSpain(at2 + DAY) })).status, 200);
    await run(at2 + DAY - 30 * MIN, at2 + DAY);
    assert.equal(fails().length, before + 1);

    // A push server that is down gets it later; a removed app is forgotten
    const late = video('PHONELATE', 1), at3 = slot();
    p.answer = 503;
    await plan(late, at3); await run(at3 - 30 * MIN, at3 + MIN);
    p.answer = 201; await run(at3 + 2 * MIN, at3 + 6 * MIN);
    assert.deepEqual(p.got.filter(n => n.title.includes('PHONELATE')).map(n => n.kind), ['report']);
    f.tokenDead = true;
    const dead = video('PHONEDEAD', 1), at5 = slot();
    await plan(dead, at5); await run(at5 - 30 * MIN, at5 - 20 * MIN);
    f.tokenDead = false;
    assert.equal(p.got.filter(n => n.title === 'Posting has stopped').length, 1, 'told once');
    await w.call('check-meta', {});
    p.answer = 410;
    await run(at5 - 19 * MIN, at5 + MIN);
    assert.deepEqual((await w.call('push')).data.devices, []);
  });

  test('a trial reel stays on Instagram', async () => {
    const v = video('TRIALONLY', 1), at = slot();
    await w.call('youtube-auto', { on: true });
    const r = await plan(v, at, { items: [{ fileId: v.files[0].id, trial: true }] });
    assert.equal(r.status, 200); assert.match(r.data.facebook, /trial reels stay on Instagram/);
    await run(at - 30 * MIN, at + 2 * MIN);
    assert.equal(await statuses(v), 'i:posted');
    assert.deepEqual(livePosts(v).map(m => m.trial), [true]);
    const [p] = await posts(v);
    assert.equal(p.video, v.files[0].id, 'the file to open in Drive');
    assert.equal((await w.call(`post-caption?id=${p.id}`)).data.caption, v.caption);
    assert.equal((await w.call('post-caption?id=nope')).status, 400);
    await w.call('youtube-auto', { on: false });
  });

  test('a repost: the same video again, only when asked, on Instagram alone', async () => {
    const v = video('AGAIN', 1), at = slot(), items = [{ fileId: v.files[0].id, caption: 'Posted again' }];
    await plan(v, at); await run(at - 30 * MIN, at + 2 * MIN);
    const at2 = slot();
    assert.match((await plan(v, at2, { items })).data.error, /already posted/);
    const r = await plan(v, at2, { items, repost: true });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.facebook, /reposts stay on Instagram/);
    assert.match((await plan(v, at2 + 5 * MIN, { items, repost: true })).data.error, /already in the queue/);
    await run(at2 - 30 * MIN, at2 + 2 * MIN);
    assert.equal((await posts(v)).filter((p: any) => p.platform === 'instagram' && p.status === 'posted').length, 2);
  });

  test('Facebook gets no repeats: remakes, videos it had before and titles already on the Page stay off, unless marked as different', async () => {
    const one = (folder: string, name: string, title = name) => {
      const id = f.folder(folder, root), file = f.add(id, `${name}.mp4`, mp4({ seed: ++seed % 250, seconds: 60, size: 100_000 + seed }));
      f.add(id, 'thumb.jpg', new Uint8Array(5000).fill(7), 'image/jpeg'); f.add(id, 'caption.txt', `${title}\n\n#gta6`, 'text/plain');
      return { id, files: [file], caption: `${title}\n\n#gta6` };
    };
    const at = slot(), kit = async (v: V) => Object.values((await w.call(`folder?id=${v.id}`)).data.kits as Record<string, any>)[0].facebook;
    const fresh = one('NEWBANK', 'NEWBANK 1'), byHand = one('HANDMADE', 'HANDMADE 1', 'Posted by hand meanwhile');
    assert.equal(await kit(fresh), null);
    for (const v of [fresh, byHand]) assert.equal((await plan(v, at)).data.facebook, null, 'a new video goes');
    // The same video from another folder, and remakes by file name and by folder name
    const moved = one('NEWBANK COPY', 'NEWBANK 2'), re = one('SETS', 'NEWBANK 3 RE'), re2 = one('SETS 2', 'NEWBANK 4 RE'), never = one('VIRAL REMAKES', 'OLDTHING 1');
    assert.match((await plan(moved, at + MIN)).data.facebook, /already posted or queued/);
    for (const v of [re2, never]) { assert.equal((await kit(v)).final, false); assert.match((await plan(v, at + 2 * MIN)).data.facebook, /remakes stay off it/); }
    // Marked as more than 30% different: it goes, but only one remake of a video
    assert.equal((await plan(re, at + 3 * MIN, { facebookDifferent: true })).data.facebook, null);
    const re3 = one('SETS 3', 'NEWBANK 5 RE');
    assert.equal((await kit(re3)).final, true);
    assert.match((await plan(re3, at + 4 * MIN, { facebookDifferent: true })).data.facebook, /a remake of this video is already/);
    await run(at - 95 * MIN, at + 30 * MIN);
    // Helio posts one on the Page himself before its hour is over; the hourly run sees it
    f.pageMessage = 'Posted by HAND, meanwhile!\n\n#gta6';
    await w.tick(at + 40 * MIN, 'stats');
    await run(at + 41 * MIN, at + 75 * MIN);
    assert.equal(await statuses(fresh), 'f:posted i:posted'); assert.equal(await statuses(re), 'f:posted i:posted');
    assert.equal(await statuses(byHand), 'f:skipped i:posted'); assert.equal(fbPosts(byHand).length, 0);
    for (const v of [moved, re2, never, re3]) { assert.equal(await statuses(v), 'i:posted', 'Instagram is not touched'); assert.equal(fbPosts(v).length, 0); }
    // From then on that title is known when scheduling
    assert.match((await plan(one('ANOTHER NAME', 'ANOTHER NAME 1', 'Posted by hand meanwhile'), at + DAY)).data.facebook, /already has a post with this title/);
    f.pageMessage = 'Planned in Meta\n\n#gta6';
  });

  test('ideas: shared from the phone, or written down', async () => {
    const list = async () => (await w.call('ideas')).data, { link } = await list();
    const share = (x: string, base = link) => fetch(base.replace(/^https?:\/\/[^/]+/, w.url) + x).then(async r => [r.status, await r.text()] as const);
    const tik = 'https://www.tiktok.com/@a/video/123';
    assert.deepEqual(await share(`${tik}?_r=1&_t=abc`), [200, `Saved: About ${tik}`]);
    assert.match((await share(encodeURIComponent(`${tik}?x=2`)))[1], /^Already saved/);
    assert.deepEqual(await share('https://www.instagram.com/reel/ABC/?igsh=xyz=='), [200, 'Saved: Instagram video']);
    assert.match((await share('https://www.instagram.com/share/Fxyz'))[1], /^Already saved/, 'its short link is the same reel');
    assert.equal((await share('https://www.youtube.com/watch?v=gone&si=1'))[0], 200, 'saved even without a title');
    assert.equal((await share('https://vm.tiktok.com/ZMabc/'))[1], 'Saved: TikTok video');
    assert.match((await share('https://www.tiktok.com/@maker/video/gone9'))[1], /^Already saved/, 'the short link and the full one are the same video');
    const short = (await list()).ideas.find((i: any) => i.author === '@maker');
    await w.call('idea-delete', { id: short.id });
    assert.equal((await share(''))[0], 400);
    assert.equal((await share(tik, link.replace(/save\/[^?]+/, 'save/wrong')))[0], 403);
    assert.equal((await w.call('idea', { text: 'Bugatti at the docks' })).status, 200);
    const { ideas } = await list();
    assert.deepEqual(ideas.map((i: any) => i.source).sort(), ['Instagram', 'Note', 'TikTok', 'YouTube']);
    const t = ideas.find((i: any) => i.source === 'TikTok');
    assert.equal(t.link, tik); assert.equal(t.author, 'Someone'); assert.equal(t.cover, 1);
    assert.equal(ideas.find((i: any) => i.source === 'YouTube').link, 'https://www.youtube.com/watch?v=gone');
    const cover = await fetch(`${w.url}/upload/api/idea-cover?id=${t.id}`, { headers: { cookie: 'admin_token=good.admin.token' } });
    assert.deepEqual([cover.status, cover.headers.get('content-type'), [...new Uint8Array(await cover.arrayBuffer())]], [200, 'image/jpeg', [0xff, 0xd8, 1, 2, 3]]);
    await w.call('idea-change', { id: t.id, note: 'Use this hook', topic: 'Robbing the police station', planned: true, done: true });
    const after = (await list()).ideas.find((i: any) => i.id === t.id);
    assert.equal(after.note, 'Use this hook'); assert.ok(after.done_at); assert.ok(after.planned_at); assert.equal(after.topic, 'Robbing the police station');
    await w.call('idea-delete', { id: t.id });
    assert.equal((await list()).ideas.length, 3);
    assert.equal((await fetch(`${w.url}/upload/api/ideas`)).status, 401);
  });

  test('the app stays logged in for a year', async () => {
    const send = (cookie: string) => fetch(`${w.url}/upload/api/remember`, { method: 'POST', headers: { cookie, 'X-Diez': '1' } });
    assert.equal((await send('')).status, 401);
    const set = (await send('admin_token=good.admin.token')).headers.get('set-cookie')!;
    assert.match(set, /Max-Age=31536000/);
    assert.equal((await w.call('state', undefined, { cookie: set.split(';')[0] })).status, 200);
  });

  test('the hourly stats run saves each post\'s numbers and YouTube\'s retention curve, and posts nothing', async () => {
    const before = f.media.length, at = slot() + 5 * DAY; // A few days after the last scenarios, so their posts are 3 days old or more
    await w.tick(at, 'stats');
    const s = (await w.call('stats-saved')).data;
    assert.ok(s.stats.rows > 0 && s.stats.with_views > 0, JSON.stringify(s));
    assert.ok(s.retention.rows > 0, JSON.stringify(s));
    assert.equal(s.settings.stats_ig_error, undefined); assert.equal(s.settings.stats_yt_error, undefined);
    const page = JSON.parse(s.settings.page_posts); // What is live on the Page, for the desktop app
    assert.equal(page.at, at); assert.deepEqual(page.posts.map((p: any) => p.slice(1)), [['Planned in Meta', 'https://www.facebook.com/reel/1/']]);
    assert.equal(s.settings.page_posts_error, undefined);
    await w.tick(at + 60 * MIN, 'stats'); // The same day again adds no rows
    const again = (await w.call('stats-saved')).data;
    assert.equal(again.stats.rows, s.stats.rows);
    const ball = (await w.call('stats-saved', undefined, { cookie: 'admin_token=good.admin.token; diez_space=football' })).data; // Football's side also saves every reel of the account
    assert.ok(ball.channel.some((c: any) => c.platform === 'instagram' && c.rows > 0), JSON.stringify(ball));
    assert.equal(ball.settings.channel_instagram_error, undefined);
    assert.equal(f.media.length, before);
  });

  test('Home can load the ten original videos from before the last three days, without remakes', async () => {
    const at = slot() + 12 * DAY, old = video('OLDIE', 2), id = f.folder('REDO', root);
    const re = { id, files: [f.add(id, 'REDO 1 RE.mp4', mp4({ seed: ++seed % 250, seconds: 60, size: 100_000 + seed }))], caption: 'REDO title\n\n#gta6' };
    f.add(id, 'thumb.jpg', new Uint8Array(5000).fill(7), 'image/jpeg'); f.add(id, 'caption.txt', 'REDO title\n\n#gta6', 'text/plain');
    assert.equal((await plan(old, at)).status, 200);
    assert.equal((await plan(re, at + 30 * MIN)).status, 200);
    await run(at - 27 * MIN, at + 120 * MIN);
    assert.ok((await w.call(`earlier?before=${at - DAY}`)).data.posts.every((p: any) => !p.file_name.startsWith('OLDIE')), 'only what went out before the given moment');
    const { posts } = (await w.call(`earlier?before=${at + 4 * DAY}`)).data, names = new Set(posts.map((p: any) => p.file_name.replace(/ \d+\.mp4$/, '')));
    assert.ok(posts.some((p: any) => p.file_name === 'OLDIE 1.mp4' && p.platform === 'instagram' && p.status === 'posted'), JSON.stringify(posts.slice(0, 3)));
    assert.ok(posts.every((p: any) => !/ RE\.mp4$/.test(p.file_name)), 'no remakes');
    assert.ok(names.size <= 10, `${names.size} videos`);
    const far = (await w.call(`earlier?before=${at + 4 * DAY}&skip=500`)).data;
    assert.deepEqual([far.posts.length, far.videos, far.more], [0, 0, false], 'paging past the end gives nothing');
    const page2 = (await w.call(`earlier?before=${at + 4 * DAY}&skip=10`)).data;
    assert.ok(page2.posts.every((p: any) => !names.has(p.file_name.replace(/ \d+\.mp4$/, ''))), 'the next page has other videos');
    assert.deepEqual((await w.call('earlier')).data.posts.filter((p: any) => p.published_at > Date.now() - 3 * DAY), [], 'by default nothing from the last three days');
  });

  test('no token in the logs, and the fakes saw nothing unexpected', async () => {
    const all = w.log() + JSON.stringify((await w.call('state')).data);
    for (const secret of ['system-token', 'page-token', 'drive-access', 'csecret', 'yt-access', 'yt-refresh']) {
      // wrangler prints the --var names and values it was started with, so only look at lines our code wrote
      const ours = all.split('\n').filter(l => !l.includes('env.'));
      assert.ok(!ours.some(l => l.includes(secret)), secret);
    }
    assert.deepEqual(f.errors, []);
  });
});

test('dry run goes through the whole queue without calling Meta', async () => {
  const live = w;
  const d = await startWorker(f, { DRY_RUN: 'true', GOOGLE_REFRESH_TOKEN: '' });
  try {
    w = d;
    await d.call('login', { password: PASSWORD });
    assert.equal((await d.call('root')).status, 502, 'Drive not connected yet');
    // Connect Google Drive, as the button does
    assert.equal((await fetch(`${d.url}/upload/oauth/google/callback?code=x&state=guess`)).status, 400);
    const login = await fetch(`${d.url}/upload/api/login`, { method: 'POST', headers: { 'X-Diez': '1' }, body: JSON.stringify({ password: PASSWORD }) });
    const start = await fetch(`${d.url}/upload/oauth/google/start`, { redirect: 'manual', headers: { cookie: login.headers.get('set-cookie')!.split(';')[0] } });
    const to = new URL(start.headers.get('location')!);
    assert.equal(to.searchParams.get('access_type'), 'offline');
    const back = `${to.searchParams.get('redirect_uri')}?code=x&state=${to.searchParams.get('state')}`;
    assert.equal((await fetch(back)).status, 200);
    assert.equal((await fetch(back)).status, 400, 'works once');

    const v = video('DRY', 2), at = slot(), calls = f.metaCalls.length;
    assert.equal((await plan(v, at)).status, 200);
    await run(at - 27 * MIN, at + 75 * MIN);
    assert.equal(await statuses(v), 'f:posted i:posted i:posted');
    assert.equal(f.metaCalls.length, calls);
    const log = (await d.call('state')).data.events.map((e: any) => e.message).join('\n');
    assert.match(log, /DRY RUN, not sent: POST \/\{ig-user\}\/media .*"share_to_feed":"true"/);
    assert.match(log, /DRY RUN, not sent: POST \/\{page\}\/video_reels .*"video_state":"PUBLISHED"/);
  } finally { w = live; await d.stop(); }
});
