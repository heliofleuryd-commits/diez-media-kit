// The real Worker and D1 (local), against fake Drive and Meta servers. Time is simulated minute by minute.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Fakes, md5, mp4 } from './fakes.ts';
import { PASSWORD, startWorker, type Worker } from './worker.ts';
import { toLondon } from '../src/time.ts';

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
  w.call('schedule', { folderId: v.id, items: v.files.map(x => ({ fileId: x.id })), startAt: toLondon(start), gapMinutes: 10, ...o });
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

  test('normal run: Instagram on time, Facebook once, one hour later, then the links close', async () => {
    const v = video('HAPPY', 3, { size: 40_000_000 }), at = slot();
    const items = v.files.map((x, i) => ({ fileId: x.id, trial: i === 1 }));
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
    await run(at + 60 * MIN, at + 65 * MIN);
    assert.deepEqual(fbPosts(v).map(p => [(p.at - at) / MIN, p.cover]), [[60, true]]);
    assert.equal(f.fb.get(fbPosts(v)[0].id)!.sha, md5(v.files[0].data), 'Facebook got v1');
    assert.equal(await statuses(v), 'f:posted i:posted i:posted i:posted');
    assert.match((await posts(v))[0].permalink, /instagram\.com\/reel/);
    assert.match((await posts(v)).at(-1).permalink, /^https:\/\/www\.facebook\.com\/reel\//);
    for (const m of live) assert.equal((await fetch(f.containers.get(m.container)!.params.video_url)).status, 404, 'link closed');

    // A later version of the same video: Instagram yes, Facebook never again
    v.files = [f.add(v.id, 'HAPPY 4.mp4', mp4({ seed: 252 }))];
    const at2 = at + DAY;
    assert.match((await plan(v, at2)).data.facebook, /already posted/);
    await run(at2 - 30 * MIN, at2 + 70 * MIN);
    assert.equal(livePosts(v).length, 4);
    assert.equal(fbPosts(v).length, 1);
  });

  test('a thumbnail problem never blocks Instagram; Facebook needs one and gets no #Shorts', async () => {
    const none = video('NOTHUMB', 1, {}, { thumb: false, caption: true }), changed = video('NEWTHUMB', 1), tags = video('TAGS', 1), at = slot();
    const r = await plan(none, at);
    assert.equal(r.status, 200);
    assert.match(r.data.cover, /picks the cover/);
    assert.match(r.data.facebook, /no usable thumbnail/);
    f.files.find(x => x.parent === tags.id && x.name === 'caption.txt')!.data = new TextEncoder().encode('TAGS title\n\n#GTA6 #Shorts #ViceCity');
    tags.caption = 'TAGS title\n\n#GTA6 #Shorts #ViceCity';
    await plan(changed, at); await plan(tags, at);
    f.files.find(x => x.parent === changed.id && x.name === 'thumb.jpg')!.data = new Uint8Array(6000).fill(8);
    await run(at - 92 * MIN, at + 65 * MIN);
    for (const v of [none, changed]) {
      assert.equal(livePosts(v).length, 1);
      assert.equal(f.containers.get(livePosts(v)[0].container)!.params.cover_url, undefined);
      assert.match((await posts(v)).find((p: any) => p.platform === 'instagram').note, /No custom cover/);
    }
    assert.equal(await statuses(none), 'i:posted');
    assert.equal(await statuses(changed), 'f:failed i:posted');
    assert.equal(livePosts(tags).length, 1);
    assert.equal(f.fbPosts.filter(p => p.description === 'TAGS title\n\n#GTA6 #ViceCity').length, 1);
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
    await run(at - 92 * MIN, at + 65 * MIN);
    for (const v of [a, b]) {
      assert.equal(livePosts(v).length, 1); assert.equal(fbPosts(v).length, 1);
      const sent = f.containers.get(livePosts(v)[0].container)!.params;
      assert.ok(sent.cover_url);
      // Unticked in Instagram's terms: no AI label, no paid partnership, not a trial
      assert.deepEqual(Object.keys(sent).filter(k => /ai_gen|paid|branded|trial/.test(k)), []);
    }
    assert.equal((await w.call(`folder?id=${id}`)).data.kits['bp rolls'].onFacebook, true);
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
    assert.deepEqual((await w.call('meta')).data, { page: 'Diez', instagram: 'diez.gg' });
  });

  test('peak times: free slots only', async () => {
    const a = video('PEAKA', 2), b = video('PEAKB', 2), at = slot(); // noon UTC
    assert.equal((await plan(a, at, { peak: true })).status, 200);
    assert.equal((await plan(b, at, { peak: true })).status, 200);
    const at2 = async (v: V) => (await posts(v)).filter((p: any) => p.platform === 'instagram').map((p: any) => toLondon(p.due_at).slice(11));
    assert.deepEqual(await at2(a), ['15:00', '17:00']);
    assert.deepEqual(await at2(b), ['19:00', '21:00']);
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
    assert.equal(await statuses(once), 'f:scheduled i:posted');
    assert.equal(await statuses(twice), 'f:skipped i:failed');
    // Retry by hand: posts, and Facebook comes back to life
    const p = (await posts(twice)).find((x: any) => x.platform === 'instagram');
    const at2 = at + 120 * MIN;
    assert.equal((await w.call('retime', { id: p.id, at: toLondon(at2) })).status, 200);
    await run(at + 60 * MIN, at2 + 70 * MIN);
    assert.equal(await statuses(twice), 'f:posted i:posted');
    assert.equal(livePosts(twice).length, 1);
  });

  test('a video Instagram can\'t process, or never finishes, fails and never publishes', async () => {
    const bad = video('BADPROC', 1), slow = video('SLOW', 1), stuck = video('STUCK', 1), at = slot();
    f.behave[bad.caption] = { processingError: true };
    f.behave[slow.caption] = { slowPolls: 32 };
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

  test('cancel and change time', async () => {
    const v = video('EDIT', 3), at = slot();
    await plan(v, at);
    const [a, b] = await posts(v);
    await run(at - 30 * MIN, at - 5 * MIN);
    assert.equal((await w.call('cancel', { id: a.id })).status, 200);
    assert.equal((await w.call('retime', { id: b.id, at: toLondon(at + 40 * MIN) })).status, 200);
    await run(at - 4 * MIN, at + 45 * MIN);
    assert.deepEqual(livePosts(v).map(m => (m.at - at) / MIN), [20, 40]);
    assert.equal((await w.call('cancel', { id: b.id })).status, 400);
    await run(at + 46 * MIN, at + 85 * MIN);
    assert.deepEqual(fbPosts(v).map(m => (m.at - at) / MIN), [80], 'one hour after the first post that went out');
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
    await run(at - 95 * MIN, at + 65 * MIN);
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
    await w.tick(at - 19 * MIN);
    assert.equal((await fetch(u)).status, 404);
  });

  test('no token in the logs, and the fakes saw nothing unexpected', async () => {
    const all = w.log() + JSON.stringify((await w.call('state')).data);
    for (const secret of ['system-token', 'page-token', 'drive-access', 'csecret']) {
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
