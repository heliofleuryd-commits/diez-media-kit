// The page and engine with made-up videos, for trying things out: node test/demo.ts, then http://localhost:8787/upload
// Password: local-test-password. Nothing leaves this computer.
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fakes, mp4 } from './fakes.ts';
import { PASSWORD, startWorker } from './worker.ts';
import { toSpain } from '../src/time.ts';

const f = new Fakes();
await f.start();
const root = f.folder('trial reels', f.folder('GTA6', 'root'));
const jpg = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='), c => c.charCodeAt(0));
function add(name: string, n: number, seconds: number, caption = true) {
  const id = f.folder(name, root);
  for (let i = 1; i <= n; i++) f.add(id, `${name} ${i}.mp4`, mp4({ seconds, seed: i + name.length * 12 }));
  f.add(id, 'thumb.jpg', jpg, 'image/jpeg');
  if (caption) f.add(id, 'caption.txt', `${name}: this changes everything in GTA 6\n\nWould you try it? Tell me below.\n\n#gta6 #gta6news #rockstargames #gaming`, 'text/plain');
}
add('MONEY GLITCH', 12, 73);
add('GWAGON', 12, 107);
add('NO CAPTION YET', 3, 60, false);
const loose = f.files.find(x => x.id === root)!.parent;
function exportsOf(name: string, n: number, hoursAgo: number, kit: boolean) {
  for (let i = 1; i <= n; i++) f.add(loose, `${name} ${i}.mp4`, mp4({ seconds: 80 + i, seed: i + name.length * 9 })).created = Date.now() - hoursAgo * 3_600_000 + i * 60_000;
  if (!kit) return;
  f.add(loose, `${name}.jpg`, jpg, 'image/jpeg');
  f.add(loose, `${name}.txt`, `Secret ${name} Powers Nobody Uses in GTA 6! 🤯\n\nHere is how to use it in GTA 6, quick and easy. 👀\n\n#GTA6 #GTAVI #ViceCity`, 'text/plain');
}
exportsOf('FOCUS MODE', 12, 5, true);
for (let i = 1; i <= 11; i++) {
  f.add(loose, `FOCUS MODE ${i}.jpg`, jpg, 'image/jpeg');
  f.add(loose, `FOCUS MODE ${i}.txt`, `Caption number ${i} for this version in GTA 6! 🤯\n\n#gta6`, 'text/plain');
}
exportsOf('BP ROLLS', 12, 20, false);
// The thumbnail maker needs a video that really plays: put one at <temp folder>/diez-demo.mp4
const real = join(tmpdir(), 'diez-demo.mp4');
if (existsSync(real)) { const data = readFileSync(real); for (const x of f.files) if (x.name.startsWith('BP ROLLS 1.')) x.data = data; }
exportsOf('3 CARS', 10, 400, false);
// Football's own folder, so the switch at the top has another side to show
const ballRoot = f.folder('DiezBall', 'root');
for (const [name, hours] of [['KANE', 3], ['MESSI 20', 8], ['GUARDIOLA', 30], ['VOZINHA', 60]] as const) {
  f.add(ballRoot, `${name}.mp4`, mp4({ seconds: 70, seed: name.length * 7 })).created = Date.now() - hours * 3_600_000;
  f.add(ballRoot, `${name}.jpg`, jpg, 'image/jpeg');
  f.add(ballRoot, `${name}.txt`, `The story of ${name} nobody told you ⚽\n\n#football`, 'text/plain');
}
const w = await startWorker(f, {}, 8787);
// One video halfway through its posts, with a failure, and one for later today
await w.call('login', { password: PASSWORD });
const MIN = 60_000, first = Math.ceil(Date.now() / MIN + 16) * MIN;
f.behave['Caption number 3 for this version in GTA 6! 🤯\n\n#gta6'] = { processingError: true };
const send = async (name: string, at: number, gap: number, caption?: string, trial = false) => {
  const r = await w.call('schedule', { folderId: loose, startAt: toSpain(at), gapMinutes: gap, caption, items: f.files.filter(x => x.name.startsWith(`${name} `) && x.name.endsWith('.mp4')).map(x => ({ fileId: x.id, trial })) });
  if (r.status !== 200) console.error(r.data);
};
await send('FOCUS MODE', first, 1);
await send('BP ROLLS', first + 240 * MIN, 1, 'BULLETPROOF Rolls Royce in GTA 6!');
// Trial cuts and remakes of older videos: neither is a new video
for (const [name, file, trial] of [['GARAGE MOD', 'GARAGE MOD 2', true], ['BUGATTI MOD', 'BUGATTI MOD 3', true], ['AMG', 'AMG 3 RE', false], ['URUS', 'URUS 4 RE', false]] as const) {
  f.add(loose, `${file}.mp4`, mp4({ seconds: 70, seed: name.length * 11 })); f.add(loose, `${file}.jpg`, jpg, 'image/jpeg');
  await send(name, first + (trial ? 3 : 5) * MIN, 1, `${name} in GTA 6!`, trial);
}
const ball = { cookie: 'admin_token=good.admin.token; diez_space=football' };
for (const [i, name] of ['KANE', 'MESSI 20'].entries()) {
  const x = f.files.find(y => y.name === `${name}.mp4`)!;
  const r = await w.call('schedule', { folderId: ballRoot, startAt: toSpain(first + (300 + i * 60) * MIN), gapMinutes: 60, items: [{ fileId: x.id }] }, ball);
  if (r.status !== 200) console.error('football', r.data);
}
for (const text of ['Bugatti hidden at the docks\nOpen with the police chase', 'https://www.youtube.com/shorts/elBzwf9QbK0', 'https://www.instagram.com/reel/ABC123/ great hook, copy the first 3 seconds', 'https://www.tiktok.com/@someone/video/6718335390845095173']) await w.call('idea', { text });
for (let t = first - 15 * MIN; t <= first + 7 * MIN; t += MIN) await w.tick(t);
console.log(`Ready: ${w.url}/upload  password: ${PASSWORD}`);
setInterval(() => w.tick(Date.now()).catch(e => console.error(e.message)), 20_000);
