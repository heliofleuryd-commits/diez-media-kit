// The publish lane: runs every minute and moves each post one step closer to live.
import {
  DAY, FB_DELAY, hasThumb, LATE_GRACE, Lock, MIN, PREPARE_LEAD, getSetting, isDry, putSetting, type Run, type WorkRow,
} from './env.ts';
import { MetaError, verifyAccounts } from './meta.ts';
import type { Platform, Published } from './platforms/types.ts';
import { dry } from './platforms/dry.ts';
import { instagram } from './platforms/instagram.ts';
import { facebook } from './platforms/facebook.ts';

const live: Record<WorkRow['platform'], Platform> = { instagram, facebook };

const WORK = `
  SELECT p.*, b.caption, b.auto_shift,
         v.status AS v_status, v.token AS v_token, v.error AS v_error,
         t.status AS t_status, t.token AS t_token, t.drive_file_id AS t_file_id, t.error AS t_error
  FROM posts p JOIN batches b ON b.id = p.batch_id
  JOIN assets v ON v.id = p.video_asset_id JOIN assets t ON t.id = p.thumb_asset_id
  WHERE p.dry_run = ?1 AND (p.next_check_at IS NULL OR p.next_check_at <= ?2)
    AND (p.status = 'publishing' OR (p.status IN ('scheduled', 'preparing', 'ready') AND p.due_at <= ?3))
  ORDER BY p.status = 'publishing' DESC, p.due_at LIMIT 25`;

/** The queue is stopped until Diez presses Resume. Thrown to leave the lane. */
class Paused extends Error {}

export async function publishLane(run: Run) {
  const { env, now } = run;
  const isDryRun = isDry(env);
  const args = [isDryRun ? 1 : 0, now, now + PREPARE_LEAD];

  // No Instagram post left that could still succeed -> nothing to repeat on Facebook
  await run.exec(`UPDATE posts SET status = 'skipped', note = 'No Instagram post of this video went out'
    WHERE status = 'waiting' AND NOT EXISTS (SELECT 1 FROM posts i WHERE i.batch_id = posts.batch_id AND i.platform = 'instagram'
      AND i.status NOT IN ('failed', 'blocked', 'cancelled'))`);
  if (!(await run.all(WORK, ...args)).length) return;

  const lock = new Lock(run, 'publish', 3 * MIN);
  if (!await lock.acquire()) return;
  try {
    if (!isDryRun) {
      if (await getSetting(run, 'paused')) return;
      if (!env.WORKER_URL.startsWith('https://') && !env.GRAPH_BASE) throw await pause(run, 'WORKER_URL is not set in wrangler.jsonc, so Meta can\'t fetch the videos.');
      await ensureVerified(run);
    }
    for (const p of await run.all<WorkRow>(WORK, ...args)) {
      if (run.full || !await lock.renew()) break;
      try { await step(run, isDryRun ? dry(live[p.platform], p.platform) : live[p.platform], p, isDryRun); }
      catch (e) {
        if (e instanceof MetaError && e.stopsQueue) {
          throw await pause(run, e.kind === 'token' ? `Meta refused the access token: ${e.message}` : `Meta is limiting the account: ${e.message}`);
        }
        // A failed status check or similar. Nothing was published by it; the next minute tries again, up to the late cut-off.
        await run.batch([run.event('warn', `${p.file_name}: ${(e as Error).message}`, p.id)]);
      }
    }
  } catch (e) {
    if (!(e instanceof Paused)) throw e;
  } finally {
    await lock.release();
  }
}

async function pause(run: Run, reason: string) {
  await run.batch([putSetting(run, 'paused', reason), run.event('error', `Queue stopped. ${reason}`)]);
  return new Paused(reason);
}

/** Before the first live post: is this really the right Instagram account? */
async function ensureVerified(run: Run) {
  const want = `${run.env.FB_PAGE_ID}/${run.env.IG_USER_ID}`;
  if (await getSetting(run, 'verified') === want) return;
  try { await verifyAccounts(run); }
  catch (e) {
    if (e instanceof MetaError && e.kind === 'network') throw new Paused(); // Just try again next minute
    throw await pause(run, (e as Error).message);
  }
  await run.batch([putSetting(run, 'verified', want)]);
}

async function step(run: Run, platform: Platform, p: WorkRow, dryRun: boolean) {
  if (p.status === 'publishing') return verify(run, platform, p);
  const late = run.now > p.due_at! + LATE_GRACE;

  // A stale upload nobody tried to publish can simply be replaced
  if (p.remote_id && !p.attempted_at && run.now - p.remote_created_at! > platform.maxAgeMs) p.remote_id = null;

  if (!p.remote_id) {
    if (late) return fail(run, p, 'Missed its slot: the video wasn\'t ready in time. Pick a new time to try again.');
    if (!dryRun) {
      if (p.v_status === 'failed') return fail(run, p, p.v_error ?? 'Checking the video in Drive failed');
      // A thumbnail problem never costs an Instagram post. Facebook always gets its thumbnail.
      if (p.t_status === 'failed' && p.platform === 'facebook') return fail(run, p, p.t_error ?? 'Checking the thumbnail in Drive failed');
      if (p.v_status !== 'ready' || !['ready', 'failed'].includes(p.t_status)) return; // The files lane hasn't checked them yet
    }
    return create(run, platform, p);
  }

  const s = await platform.status(run, p).catch(e => {
    if (late && !(e instanceof MetaError && e.stopsQueue)) return null; // Can't even check it any more
    throw e;
  });
  if (s?.state === 'published') return finish(run, p, await platform.find(run, p));
  if (s?.state === 'dead') return retryOrFail(run, p, s.detail ?? 'The upload was rejected');
  if (late) return fail(run, p, `Missed its slot: ${platform.label} wasn't ready in time. Pick a new time to try again.`);
  if (!s || s.state === 'processing') return;
  if (p.due_at! <= run.now) return publish(run, platform, p);
  if (p.status !== 'ready') await run.exec("UPDATE posts SET status = 'ready' WHERE id = ? AND status = 'preparing'", p.id);
}

async function create(run: Run, platform: Platform, p: WorkRow) {
  let id: string;
  if (p.platform === 'instagram' && !hasThumb(p)) p.note = 'No custom cover: Instagram picks one';
  try { id = await platform.create(run, p); }
  catch (e) {
    if (e instanceof MetaError && e.stopsQueue) throw e;
    return retryOrFail(run, p, (e as Error).message);
  }
  await run.batch([
    run.stmt(`UPDATE posts SET status = CASE WHEN status = 'cancelled' THEN status ELSE 'preparing' END,
      remote_id = ?, remote_created_at = ?, attempted_at = NULL, error = NULL, note = ? WHERE id = ?`, id, run.now, p.note, p.id),
    run.event('info', `${p.file_name}: handed to ${platform.label} for processing`, p.id),
  ]);
}

async function publish(run: Run, platform: Platform, p: WorkRow) {
  if (await platform.remaining(run, p) <= 0) return limitReached(run, platform, p);

  // Claim it. If it was cancelled or moved a moment ago, this changes nothing and we stop.
  // attempted_at is saved BEFORE the call: from here on "did it go out?" is always checked, never assumed.
  const claimed = await run.exec(`UPDATE posts SET status = 'publishing', attempted_at = ?1, publish_tries = publish_tries + 1, accepted = 0
    WHERE id = ?2 AND (status = 'publishing' OR (status IN ('scheduled', 'preparing', 'ready') AND due_at <= ?1))`, run.now, p.id);
  if (claimed !== 1) return;

  try {
    const { done, note } = await platform.publish(run, p);
    if (note) p.note = note;
    if (done) return await finish(run, p, done);
    await run.batch([
      run.stmt('UPDATE posts SET accepted = 1, note = ? WHERE id = ?', p.note, p.id),
      run.event(note ? 'warn' : 'info', `${p.file_name}: ${platform.label} accepted it${note ? `. ${note}` : ''}`, p.id),
    ]);
  } catch (e) {
    if (e instanceof MetaError && e.kind === 'limit') return limitReached(run, platform, p);
    if (e instanceof MetaError && e.stopsQueue) throw e;
    // Stays in 'publishing'. An error answer doesn't prove it isn't live, so verify() checks before any retry.
    await run.batch([run.event('warn', `${p.file_name}: ${(e as Error).message}. Checking whether it went out.`, p.id)]);
  }
}

/** A publish call was made and there is no confirmed result yet. */
async function verify(run: Run, platform: Platform, p: WorkRow) {
  const age = run.now - p.attempted_at!;
  const s = await platform.status(run, p).catch(e => {
    if (age > 60 * MIN && !(e instanceof MetaError && e.stopsQueue)) return null;
    throw e;
  });
  if (s?.state === 'published') return finish(run, p, await platform.find(run, p));
  if (s?.state === 'dead') { // Confirmed not live, so a later manual retry may start from scratch
    await run.exec('UPDATE posts SET attempted_at = NULL, remote_id = NULL WHERE id = ?', p.id);
    return fail(run, p, s.detail ?? 'Publishing failed');
  }
  if (!s || p.accepted || s.state === 'processing') {
    return age > 60 * MIN ? fail(run, p, `${platform.label} never confirmed this post. Check the account before trying again.`) : undefined;
  }
  if (age < 2 * MIN) return; // Give a slow publish time to show up
  if (p.publish_tries < 2) return publish(run, platform, p);
  return fail(run, p, `${platform.label} refused to publish it twice. The log has its reason.`);
}

async function finish(run: Run, p: WorkRow, done: Published | null) {
  const stmts = [
    run.stmt("UPDATE posts SET status = 'posted', media_id = ?, permalink = ?, published_at = ?, error = NULL, note = ? WHERE id = ?",
      done?.mediaId ?? null, done?.permalink ?? null, run.now, done ? p.note : 'It is live, but its link couldn\'t be looked up', p.id),
    run.event('info', `${p.file_name}: posted`, p.id),
  ];
  // The video's first Instagram post starts the Facebook countdown. OR IGNORE: the unique key still rules.
  if (p.platform === 'instagram') stmts.push(run.stmt(
    "UPDATE OR IGNORE posts SET status = 'scheduled', due_at = ?, note = NULL WHERE batch_id = ? AND platform = 'facebook' AND status IN ('waiting', 'skipped')",
    run.now + FB_DELAY, p.batch_id));
  await run.batch(stmts);
}

async function fail(run: Run, p: WorkRow, error: string) {
  await run.batch([
    run.stmt("UPDATE posts SET status = 'failed', error = ? WHERE id = ? AND status <> 'cancelled'", error.slice(0, 1000), p.id),
    run.event('error', `${p.file_name}: ${error}`, p.id),
  ]);
}

/** A failed preparation step gets one retry. Only for cases where nothing can have been published. */
async function retryOrFail(run: Run, p: WorkRow, error: string) {
  const again = p.create_tries < 1;
  await run.batch([
    run.stmt(`UPDATE posts SET status = CASE WHEN status = 'cancelled' THEN status ELSE ? END, remote_id = NULL, attempted_at = NULL,
      create_tries = create_tries + 1, next_check_at = ?, error = ? WHERE id = ?`,
      again ? 'scheduled' : 'failed', run.now + MIN, error.slice(0, 1000), p.id),
    run.event(again ? 'warn' : 'error', `${p.file_name}: ${error}${again ? '. Trying once more.' : ''}`, p.id),
  ]);
}

async function limitReached(run: Run, platform: Platform, p: WorkRow) {
  if (!p.auto_shift) {
    await run.batch([
      run.stmt("UPDATE posts SET status = 'blocked', attempted_at = NULL, error = ? WHERE id = ? AND status <> 'cancelled'",
        `Blocked by limit: ${platform.label} allows no more posts in this 24 hours. Pick a new time.`, p.id),
      run.event('error', `${p.file_name}: blocked by ${platform.label}'s 24-hour limit`, p.id),
    ]);
    return;
  }
  // Next free slot: when the oldest post in the window drops out, and after any post already moved there
  const r = await run.first<{ oldest: number | null; moved: number | null }>(`SELECT
      (SELECT MIN(published_at) FROM posts WHERE platform = ?1 AND dry_run = 0 AND published_at > ?2) AS oldest,
      (SELECT MAX(due_at) FROM posts WHERE platform = ?1 AND note LIKE 'Moved:%' AND status IN ('scheduled', 'preparing', 'ready')) AS moved`,
    p.platform, run.now - DAY);
  const due = Math.max(run.now + 30 * MIN, (r?.oldest ?? 0) + DAY + MIN, (r?.moved ?? 0) + MIN);
  await run.batch([
    run.stmt(`UPDATE posts SET status = CASE WHEN remote_id IS NULL THEN 'scheduled' ELSE 'preparing' END, attempted_at = NULL, publish_tries = 0,
      due_at = ?, note = 'Moved: the 24-hour limit was reached' WHERE id = ? AND status <> 'cancelled'`, due, p.id),
    run.event('warn', `${p.file_name}: ${platform.label}'s 24-hour limit reached, moved to the next free slot`, p.id),
  ]);
}
