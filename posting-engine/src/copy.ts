// The copy lane: Drive -> R2 shortly before each slot, and clean-up once every platform is done with a file.
import { COPY_LEAD, Lock, MIN, R2_CAP_BYTES, isDry, putSetting, type Run } from './env.ts';
import { download, downloadRange, DriveError, fileMeta } from './drive.ts';

const PART = 32 * 1024 * 1024;

interface Asset {
  id: string; kind: string; drive_file_id: string; name: string; mime: string; md5: string; size: number;
  token: string; status: string; upload_id: string | null; parts: string; attempts: number;
}

const NEEDED = `
  SELECT a.* FROM assets a JOIN posts p ON a.id IN (p.video_asset_id, p.thumb_asset_id)
  WHERE a.status IN ('pending', 'copying') AND p.dry_run = 0 AND p.status = 'scheduled' AND p.due_at <= ?
  GROUP BY a.id ORDER BY MIN(p.due_at), a.size LIMIT 6`;
const DONE = `
  SELECT a.* FROM assets a WHERE a.status IN ('copying', 'ready') AND NOT EXISTS (
    SELECT 1 FROM posts p WHERE p.batch_id = a.batch_id AND a.id IN (p.video_asset_id, p.thumb_asset_id)
      AND p.status IN ('waiting', 'scheduled', 'preparing', 'ready', 'publishing')) LIMIT 5`;

export async function copyLane(run: Run) {
  if (isDry(run.env)) return;
  const { now } = run;
  const done = await run.all<Asset>(DONE);
  if (!done.length && !(await run.all(NEEDED, now + COPY_LEAD)).length) return;
  const lock = new Lock(run, 'copy', 3 * MIN);
  if (!await lock.acquire()) return;
  const stopAt = Date.now() + 4 * MIN;
  try {
    for (const a of done) await remove(run, a);
    let used = (await run.first<{ n: number | null }>("SELECT SUM(size) AS n FROM assets WHERE status IN ('copying', 'ready')"))?.n ?? 0;
    for (const a of await run.all<Asset>(NEEDED, now + COPY_LEAD)) {
      if (run.full || Date.now() > stopAt || !await lock.renew()) break;
      if (a.status === 'pending') {
        if (used + a.size > R2_CAP_BYTES) break; // Wait for earlier posts to finish and free space
        used += a.size;
      }
      try { await copy(run, a, lock, stopAt); }
      catch (e) {
        const msg = (e as Error).message;
        if (e instanceof DriveError && e.auth) { // Not this file's fault: show the banner, keep trying
          await run.batch([putSetting(run, 'drive_error', msg)]);
          break;
        }
        const again = a.attempts < 1;
        await run.batch([
          run.stmt('UPDATE assets SET status = ?, attempts = attempts + 1, error = ? WHERE id = ?',
            again ? a.status : 'failed', `Copying ${a.name} from Drive failed: ${msg}`, a.id),
          run.event(again ? 'warn' : 'error', `Copying ${a.name}: ${msg}${again ? '. Trying once more.' : ''}`),
        ]);
      }
    }
  } finally {
    await lock.release();
  }
}

async function copy(run: Run, a: Asset, lock: Lock, stopAt: number) {
  const { BUCKET } = run.env;
  if (a.status === 'pending') {
    const f = await fileMeta(run, a.drive_file_id);
    if (f.trashed) throw new DriveError('it is in the Drive bin');
    if (f.md5Checksum !== a.md5) throw new DriveError('the file in Drive changed after it was scheduled. Cancel it and schedule it again');
    if (a.kind === 'thumb') {
      await BUCKET.put(a.token, await (await download(run, a.drive_file_id)).arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' } });
      await run.exec("UPDATE assets SET status = 'ready', error = NULL WHERE id = ?", a.id);
      return;
    }
    a.upload_id = (await BUCKET.createMultipartUpload(a.token, { httpMetadata: { contentType: a.mime } })).uploadId;
    a.status = 'copying'; a.parts = '[]';
    await run.exec("UPDATE assets SET status = 'copying', upload_id = ?, parts = '[]' WHERE id = ?", a.upload_id, a.id);
  }
  // In slices, so a cut-off run continues where it stopped
  const up = BUCKET.resumeMultipartUpload(a.token, a.upload_id!);
  const parts: R2UploadedPart[] = JSON.parse(a.parts);
  for (let offset = parts.length * PART; offset < a.size; offset += PART) {
    if (run.full || Date.now() > stopAt || !await lock.renew()) return;
    const length = Math.min(PART, a.size - offset);
    const body = await downloadRange(run, a.drive_file_id, offset, length, a.size);
    const sized = new FixedLengthStream(length); // R2 needs the size up front; this also rejects a short answer
    const [part] = await Promise.all([up.uploadPart(parts.length + 1, sized.readable), body.pipeTo(sized.writable)]);
    parts.push({ partNumber: part.partNumber, etag: part.etag });
    a.attempts = 0;
    await run.exec('UPDATE assets SET parts = ?, attempts = 0 WHERE id = ?', JSON.stringify(parts), a.id);
  }
  try { await up.complete(parts); }
  catch (e) { // A run cut off right after completing leaves nothing to complete: fine if the file is there
    if ((await BUCKET.head(a.token))?.size !== a.size) throw e;
  }
  await run.batch([
    run.stmt("UPDATE assets SET status = 'ready', error = NULL WHERE id = ?", a.id),
    run.event('info', `${a.name}: copied from Drive`),
  ]);
}

async function remove(run: Run, a: Asset) {
  if (a.status === 'copying' && a.upload_id) {
    try { await run.env.BUCKET.resumeMultipartUpload(a.token, a.upload_id).abort(); } catch { /* Already finished or gone */ }
  }
  await run.env.BUCKET.delete(a.token);
  await run.exec("UPDATE assets SET status = 'deleted', upload_id = NULL, parts = '[]' WHERE id = ?", a.id);
}
