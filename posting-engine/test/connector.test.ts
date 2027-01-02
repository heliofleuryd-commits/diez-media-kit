// The Claude connector on diez.gg, start to end: the real website and the real Worker, against fake Drive and Meta servers.
// Needs the website's own packages and a build first: npm ci && npx next build, in the folder above.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Fakes, mp4 } from './fakes.ts';
import { root, startWorker, type Worker } from './worker.ts';
import { toSpain } from '../src/time.ts';

const MIN = 60_000, PORT = 3177, SITE = `http://localhost:${PORT}`, ADMIN = 'test-admin-password';
const f = new Fakes(), jpg = new Uint8Array(5000).fill(9); jpg[0] = 0xff; jpg[1] = 0xd8;
let w: Worker, site: ChildProcess, gta = '', ball = '', bearer = '', seed = 0;

const rpc = async (method: string, params?: unknown) => {
  const res = await fetch(`${SITE}/api/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return { status: res.status, data: await res.json() as any };
};
const call = async (name: string, args: object) => {
  const { result } = (await rpc('tools/call', { name, arguments: args })).data;
  const text = result.content[0].text as string;
  let data: any = text; try { data = JSON.parse(text); } catch { /* plain words */ }
  return { error: result.isError === true, text, data };
};
const add = (folder: string, name: string, cover = true, caption = true) => {
  const v = f.add(folder, `${name}.mp4`, mp4({ seed: ++seed, seconds: 60, size: 100_000 + seed }));
  if (cover) f.add(folder, `${name}.jpg`, jpg, 'image/jpeg');
  if (caption) f.add(folder, `${name}.txt`, `${name} title\n\n#tag`, 'text/plain');
  return v;
};
const at = (days: number, h: number) => { const d = toSpain(Date.now() + days * 86_400_000).slice(0, 10); return `${d} ${String(h).padStart(2, '0')}:00`; };
/** Signs in to the fake YouTube the way the page does. */
async function youtubeOn(space: string, channel: string) {
  const res = await fetch(`${SITE}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'diez.gg', password: ADMIN }) });
  const cookie = `${res.headers.get('set-cookie')!.split(';')[0]}; diez_space=${space}`;
  f.ytChannel = channel;
  const to = new URL((await fetch(`${w.url}/upload/oauth/youtube/start`, { redirect: 'manual', headers: { cookie } })).headers.get('location')!);
  await fetch(`${to.searchParams.get('redirect_uri')}?code=yt&state=${to.searchParams.get('state')}`, { redirect: 'manual' });
  assert.equal((await w.call('youtube-auto', { on: true }, { cookie })).status, 200);
}
const rows = (lines: string[]) => lines.map(l => { const [, time, platform, status, file] = l.split(' | '); return `${file} ${platform} ${status} ${time.slice(11)}`; }).sort();

before(async () => {
  await f.start();
  gta = f.folder('GTA6', 'root'); ball = f.folder('DiezBall', 'root');
  w = await startWorker(f, { SITE_URL: SITE });
  site = spawn(process.execPath, [join(root, '../node_modules/next/dist/bin/next'), 'start', '-p', String(PORT)], {
    cwd: join(root, '..'), stdio: 'ignore', env: { ...process.env, ADMIN_PASSWORD: ADMIN, ADMIN_JWT_SECRET: 'test-jwt-secret', POSTING_ENGINE_URL: w.url },
  });
  for (let i = 0; !await fetch(`${SITE}/api/mcp`).then(r => r.status === 405, () => false); i++) { if (i > 100) throw new Error('The website did not start: run npx next build first.'); await new Promise(r => setTimeout(r, 300)); }
});
after(async () => { site?.kill(); await w?.stop(); f.stop(); });

test('signing in: only with the admin password, and only Claude gets the code', async () => {
  assert.equal((await rpc('tools/list')).status, 401);
  const register = (uri: string) => fetch(`${SITE}/api/mcp/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [uri] }) });
  assert.equal((await register('https://evil.example/cb')).status, 400);
  const redirect_uri = 'https://claude.ai/api/mcp/auth_callback', { client_id } = await (await register(redirect_uri)).json() as any;
  const verifier = randomBytes(32).toString('base64url');
  const approve = (password: string) => fetch(`${SITE}/api/mcp/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ client_id, redirect_uri, state: 's', response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), password }) });
  assert.equal((await approve('wrong')).status, 200);
  const to = new URL((await approve(ADMIN)).headers.get('location')!);
  assert.equal(to.origin, 'https://claude.ai');
  const t = await (await fetch(`${SITE}/api/mcp/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id, redirect_uri, code: to.searchParams.get('code')!, code_verifier: verifier }) })).json() as any;
  bearer = t.access_token;
  const { tools } = (await rpc('tools/list')).data.result;
  assert.ok(tools.every((x: any) => x.inputSchema.type === 'object' && x.description && x.annotations && !x.run));
  // A connector token is not an admin login
  assert.equal((await fetch(`${SITE}/api/admin/session`, { headers: { Cookie: `admin_token=${bearer}` } })).status, 401);
});

test('gaming: preview queues nothing, then versions go in the order asked, move and cancel', async () => {
  for (const n of [1, 2, 3]) add(gta, `HEIST ${n}`);
  add(gta, 'BARE 1', false, false);
  assert.match((await call('list_videos', { channel: 'gaming' })).text, /HEIST/);
  const found = (await call('list_videos', { channel: 'gaming', search: 'heist' })).data;
  assert.deepEqual(found.videos.map((x: string) => x.split(' | ')[3]), ['free', 'free', 'free']);
  const args = { channel: 'gaming', videos: [{ file: 'HEIST 3' }, { file: 'heist 1.mp4', caption: 'My own title\n\n#gta6' }], startAt: at(3, 20), gapMinutes: 5 };
  const plan = (await call('schedule_posts', { ...args, preview: true })).data;
  assert.deepEqual(plan.plan.map((p: any) => [p.file, p.instagram.slice(11), p.title, p.problems]), [['HEIST 3.mp4', '20:00', 'HEIST 3 title', undefined], ['HEIST 1.mp4', '20:05', 'My own title', undefined]]);
  assert.equal((await call('list_queue', { channel: 'gaming' })).data.posts.length, 0);
  assert.match((await call('schedule_posts', { ...args, videos: [{ file: 'BARE 1' }], preview: true })).text, /no cover/);
  const bare = await call('schedule_posts', { ...args, videos: [{ file: 'BARE 1', caption: 'x' }], preview: false });
  assert.ok(bare.error); assert.match(bare.text, /Nothing was queued[\s\S]*thumbnail/);
  const done = await call('schedule_posts', { ...args, preview: false });
  assert.ok(!done.error, done.text);
  const ig = done.data.queued.filter((l: string) => l.includes('| instagram |'));
  assert.deepEqual(ig.map((l: string) => l.split(' | ').slice(1).join(' ').slice(11)).sort(), ['20:00 instagram scheduled HEIST 3.mp4', '20:05 instagram scheduled HEIST 1.mp4']);
  assert.ok((await call('schedule_posts', { ...args, preview: false })).error, 'not twice');
  const id = ig[0].split(' | ')[0];
  assert.match((await call('get_caption', { channel: 'gaming', id: ig.find((l: string) => l.includes('HEIST 1'))!.split(' | ')[0] })).text, /My own title/);
  assert.match((await call('move_posts', { channel: 'gaming', moves: [{ id, at: at(4, 21) }] })).text, /moved to/);
  assert.equal((await call('list_queue', { channel: 'gaming', day: at(4, 21).slice(0, 10) })).data.posts.length, 1);
  assert.match((await call('cancel_posts', { channel: 'gaming', ids: [id] })).text, /: cancelled/);
  assert.equal((await call('list_queue', { channel: 'gaming', platform: 'instagram' })).data.posts.length, 1);
  assert.equal((await call('list_queue', { channel: 'football' })).data.posts.length, 0, 'football is its own queue');
});

test('covers: the link saves one cover for one video, and nothing else', async () => {
  const link = (await call('cover_upload_link', { channel: 'gaming', file: 'BARE 1' })).text.match(/'(http[^']+)'/)![1];
  const send = (url: string, body: Uint8Array) => fetch(url, { method: 'POST', body: body as unknown as BodyInit });
  assert.equal((await send(link.slice(0, -3) + 'abc', jpg)).status, 401);
  assert.equal((await send(link, new Uint8Array(10))).status, 400);
  const saved = await send(link, jpg);
  assert.equal(saved.status, 200, await saved.text());
  assert.match((await call('list_videos', { channel: 'gaming', search: 'BARE' })).text, /BARE 1\.mp4 \| cover/);
});

test('bad input is refused in plain words', async () => {
  assert.match((await call('schedule_posts', { channel: 'gaming', videos: [{ file: 'HEIST 2' }], startAt: 'tomorrow', gapMinutes: 1, preview: false })).text, /startAt/);
  assert.match((await call('cancel_posts', { channel: 'gaming', ids: ['00000000'] })).text, /No post/);
  assert.match((await call('schedule_posts', { channel: 'football', videos: [{ file: 'X' }], startAt: at(3, 20), gapMinutes: 1, preview: false })).text, /No video called/);
});

test('football: each video on YouTube 5 minutes before Instagram, nothing doubled, and only one platform if asked', async () => {
  await youtubeOn('football', 'YTBALL');
  for (const n of ['MESSI', 'PELE', 'ZIDANE', 'NOCOVER']) add(ball, n, n !== 'NOCOVER');
  const go = (videos: string[], more = {}) => call('schedule_posts', { channel: 'football', videos: videos.map(file => ({ file })), startAt: at(3, 19), gapMinutes: 60, preview: false, ...more });
  assert.deepEqual(rows((await go(['PELE', 'MESSI'])).data.queued), ['MESSI.mp4 instagram scheduled 20:00', 'MESSI.mp4 youtube scheduled 19:55', 'PELE.mp4 instagram scheduled 19:00', 'PELE.mp4 youtube scheduled 18:55']);
  assert.deepEqual(rows((await go(['ZIDANE'], { startAt: at(4, 19), platforms: ['instagram'] })).data.queued), ['ZIDANE.mp4 instagram scheduled 19:00']);
  assert.deepEqual(rows((await go(['ZIDANE'], { startAt: at(5, 19), platforms: ['youtube'] })).data.queued), ['ZIDANE.mp4 youtube scheduled 19:00']);
  assert.ok((await go(['NOCOVER'])).error);
  // Instagram refuses what is queued already: the YouTube post made just before must not stay behind
  const two = add(ball, 'RONALDO'), first = await go(['RONALDO'], { startAt: at(6, 19), platforms: ['instagram'] });
  assert.ok(two && !first.error);
  assert.match((await go(['RONALDO'], { startAt: at(7, 19) })).text, /already in the queue/);
  assert.deepEqual(rows((await call('list_queue', { channel: 'football', search: 'RONALDO' })).data.posts), ['RONALDO.mp4 instagram scheduled 19:00']);
  const left = await call('cancel_posts', { channel: 'football', ids: [(await call('list_queue', { channel: 'football', search: 'PELE', platform: 'instagram' })).data.posts[0].split(' | ')[0]] });
  assert.match(left.text, /Still queued[\s\S]*youtube/);
});

test('gaming with YouTube: same time by default, other order and earlier if asked', async () => {
  await youtubeOn('gaming', 'YTGAMING');
  for (const n of [1, 2, 3, 4]) add(gta, `VAULT ${n}`);
  const go = (files: string[], more = {}) => call('schedule_posts', { channel: 'gaming', videos: files.map(file => ({ file })), startAt: at(8, 20), gapMinutes: 1, preview: false, ...more });
  const a = await go(['VAULT 2', 'VAULT 1']);
  assert.deepEqual(rows(a.data.queued.filter((l: string) => !l.includes('| facebook |'))), ['VAULT 1.mp4 instagram scheduled 20:01', 'VAULT 1.mp4 youtube scheduled 20:01', 'VAULT 2.mp4 instagram scheduled 20:00', 'VAULT 2.mp4 youtube scheduled 20:00']);
  assert.equal(a.data.queued.filter((l: string) => l.includes('| facebook | waiting')).length, 1);
  assert.deepEqual(rows((await go(['VAULT 3'], { startAt: at(9, 20), youtubeMinutesBefore: 10, platforms: ['instagram', 'youtube'] })).data.queued), ['VAULT 3.mp4 instagram scheduled 20:00', 'VAULT 3.mp4 youtube scheduled 19:50']);
  assert.deepEqual(rows((await go(['VAULT 4'], { startAt: at(10, 20), platforms: ['instagram'] })).data.queued), ['VAULT 4.mp4 instagram scheduled 20:00']);
  assert.equal(f.media.length + f.fbPosts.length, 0, 'nothing was published');
});

test('X and Facebook sets: upload a picture, queue it, move and cancel', async () => {
  const link = (await call('picture_upload_link', {})).text.match(/'(http[^']+\/picture[^']+)'/)![1];
  const send = (body: Uint8Array, url = link) => fetch(url.replace('NAME', 'twenty%20cars'), { method: 'POST', body });
  assert.equal((await send(new Uint8Array(20))).status, 400);
  assert.equal((await send(jpg, link.replace(/t=[^&]+/, `t=${bearer}`))).status, 401);
  const { id, name } = await (await send(jpg)).json() as any;
  assert.equal(name, 'twenty cars.jpg');
  const post = (platform: string, text: string) => ({ platform, at: at(3, 12), text, files: [id] });
  assert.match((await call('schedule_social', { posts: [post('x', 'on diez.gg')] })).text, /web address/);
  const made = (await call('schedule_social', { posts: [post('x', 'Twenty cars'), post('facebook', 'Twenty cars')] })).data.scheduled;
  assert.equal(made.length, 2);
  const list = (await call('list_social', { platform: 'x' })).data;
  assert.equal(list.x, 'not connected yet'); assert.match(list.posts[0], /12:00 \| x \| scheduled \| 1 file \| Twenty cars/);
  assert.match((await call('move_social', { moves: [{ id: made[0].id, at: at(3, 15) }] })).text, /moved/);
  assert.deepEqual((await call('cancel_social', { ids: made.map((m: any) => m.id) })).data.cancelled.length, 2);
  assert.match((await call('check_x', {})).text, /not connected yet.*oauth\/x\/start/);
  const res = await fetch(`${SITE}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'diez.gg', password: ADMIN }) });
  const to = new URL((await fetch(`${w.url}/upload/oauth/x/start`, { redirect: 'manual', headers: { cookie: res.headers.get('set-cookie')!.split(';')[0] } })).headers.get('location')!);
  f.xChallenge = to.searchParams.get('code_challenge')!;
  assert.equal((await fetch(`${to.searchParams.get('redirect_uri')}?code=xcode&state=${to.searchParams.get('state')}`)).status, 200);
  assert.match((await call('check_x', {})).text, /@diezDOTgg/);
  assert.equal((await call('list_social', { platform: 'x' })).data.x, 'connected');
});
