// The files lane: checks each Drive file shortly before its slot, which opens its media link, and closes the link once
// every platform is done with it (within ten minutes). Nothing is stored: Meta downloads through the Worker, straight from Drive.
import { CHECK_LEAD, Lock, MIN, isDry, putSetting, type Run } from './env.ts';
import { downloadRange, DriveError, fileMeta } from './drive.ts';

export interface Asset {
  id: string; kind: string; drive_file_id: string; name: string; mime: string; md5: string; size: number;
  token: string; status: string; attempts: number;
}

const NEEDED = `
  SELECT a.* FROM assets a JOIN posts p ON a.id IN (p.video_asset_id, p.thumb_asset_id)
  WHERE a.status = 'pending' AND p.dry_run = 0 AND p.status = 'scheduled' AND p.due_at <= ?
  GROUP BY a.id ORDER BY MIN(p.due_at) LIMIT 6`;
const DONE = `
  UPDATE assets SET status = 'deleted' WHERE status = 'ready' AND NOT EXISTS (
    SELECT 1 FROM posts p WHERE p.batch_id = assets.batch_id AND assets.id IN (p.video_asset_id, p.thumb_asset_id)
      AND p.status IN ('waiting', 'scheduled', 'preparing', 'ready', 'publishing'))`;

/** Never post something other than what was scheduled. */
async function assertSame(run: Run, a: Asset) {
  const f = await fileMeta(run, a.drive_file_id);
  if (f.trashed) throw new DriveError('it is in the Drive bin');
  if (f.md5Checksum !== a.md5) throw new ChangedError('the file in Drive changed after it was scheduled. Cancel it and schedule it again');
}
class ChangedError extends DriveError {}

export async function filesLane(run: Run) {
  if (isDry(run.env)) return;
  const { now } = run;
  if (Math.floor(now / MIN) % 10 === 0) await run.exec(DONE); // Reads every open file's batch, so not every minute
  if (!(await run.all(NEEDED, now + CHECK_LEAD)).length) return;
  const lock = new Lock(run, 'files', 3 * MIN);
  if (!await lock.acquire()) return;
  try {
    for (const a of await run.all<Asset>(NEEDED, now + CHECK_LEAD)) {
      if (run.full) break;
      try {
        await assertSame(run, a);
        await run.exec("UPDATE assets SET status = 'ready', error = NULL WHERE id = ?", a.id);
      } catch (e) {
        const msg = (e as Error).message;
        if (e instanceof DriveError && e.auth) { // Not this file's fault: show the banner, keep trying
          await run.batch([putSetting(run, 'drive_error', msg)]);
          break;
        }
        const again = a.attempts < 1;
        await run.batch([
          run.stmt('UPDATE assets SET status = ?, attempts = attempts + 1, error = ? WHERE id = ?',
            again ? 'pending' : 'failed', `Checking ${a.name} in Drive failed: ${msg}`, a.id),
          run.event(again ? 'warn' : 'error', `Checking ${a.name}: ${msg}${again ? '. Trying once more.' : ''}`),
        ]);
      }
    }
  } finally {
    await lock.release();
  }
}

/** Where Meta fetches videos and covers. The long random name is the key; it works from the check until the post is done. */
export async function media(req: Request, run: Run, path: string): Promise<Response> {
  const notFound = () => new Response('Not found', { status: 404 });
  const token = path.match(/^\/media\/([0-9a-f]{48})\.(?:mp4|jpg)$/)?.[1];
  if (!token || !['GET', 'HEAD'].includes(req.method)) return notFound();
  const a = await run.first<Asset>("SELECT * FROM assets WHERE token = ? AND status = 'ready'", token);
  if (!a) return notFound();

  const headers = new Headers({
    'Accept-Ranges': 'bytes', ETag: `"${a.md5}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    'Content-Type': a.kind === 'thumb' ? 'image/jpeg' : a.mime,
  });
  const m = req.headers.get('Range')?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = a.size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = Math.max(0, a.size - Number(m[2]));
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${a.size}` } });
    headers.set('Content-Range', `bytes ${start}-${end}/${a.size}`);
  }
  const length = end - start + 1, status = headers.has('Content-Range') ? 206 : 200;
  headers.set('Content-Length', String(length));
  if (req.method === 'HEAD') return new Response(null, { status, headers });

  try {
    await assertSame(run, a);
    const body = await downloadRange(run, a.drive_file_id, start, length, a.size, 60 * MIN);
    // Keeps the exact length, and breaks the connection if Drive stops early, so Meta can't mistake half a file for a whole one
    const sized = new FixedLengthStream(length);
    body.pipeTo(sized.writable).catch(e => console.error(`media ${a.name}: ${(e as Error)?.message}`));
    return new Response(sized.readable, { status, headers });
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof ChangedError) { // The post then fails with this reason instead of Meta's vague one
      await run.exec("UPDATE assets SET status = 'failed', error = ? WHERE id = ? AND status = 'ready'", `${a.name}: ${msg}`, a.id);
    }
    if (e instanceof DriveError && e.auth) await run.batch([putSetting(run, 'drive_error', msg)]);
    console.error(`media ${a.name}: ${msg}`);
    return new Response('Unavailable', { status: 502 });
  }
}
