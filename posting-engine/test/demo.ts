// The page and engine with made-up videos, for trying things out: node test/demo.ts, then http://localhost:8787/upload
// Password: local-test-password. Nothing leaves this computer.
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fakes, mp4 } from './fakes.ts';
import { PASSWORD, startWorker } from './worker.ts';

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
const w = await startWorker(f, {}, 8787);
console.log(`Ready: ${w.url}/upload  password: ${PASSWORD}`);
setInterval(() => w.tick(Date.now()).catch(e => console.error(e.message)), 20_000);
