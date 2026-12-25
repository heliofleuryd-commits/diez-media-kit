// One-off for the night of 25 to 26 December 2026: spreads the queued reposts to 20 a day on Instagram and on YouTube,
// every half hour from 10:00 Spanish time, in the order they already had. Runs once, as soon as the database answers
// again after its daily limit, and before anything is posted that minute. Safe to delete after that night.
import { DAY, MIN, getSetting, putSetting, type Run } from './env.ts';

const FROM = Date.UTC(2026, 11, 25, 16, 30), MISSED = Date.UTC(2026, 11, 25, 23, 0); // Reposts due after 17:30; before midnight they were missed
const START = Date.UTC(2026, 11, 26, 0, 0), END = Date.UTC(2026, 11, 27, 0, 0), FIRST = Date.UTC(2026, 11, 26, 9, 0); // 10:00 in Spain, winter time
const OPEN = "('scheduled', 'preparing', 'ready')";

export async function respread(run: Run) {
  if (run.now < START || run.now > END || await getSetting(run, 'respread')) return;
  const rows = await run.all<{ id: string; platform: 'instagram' | 'youtube'; status: string; video_asset_id: string; thumb_asset_id: string }>(
    `SELECT id, platform, status, video_asset_id, thumb_asset_id FROM posts
     WHERE platform IN ('instagram', 'youtube') AND dry_run = 0 AND file_name LIKE '% RE.mp4' AND due_at > ?1
       AND (status IN ${OPEN} OR (status = 'failed' AND platform = 'youtube' AND due_at < ?2)) ORDER BY due_at`, FROM, MISSED);
  const stmts = [putSetting(run, 'respread', String(run.now))], failed: [string, number][] = [];
  for (const [platform, offset] of [['instagram', 0], ['youtube', 15]] as const) {
    const slots: number[] = [];
    for (let d = 0; d < 40; d++) for (let i = 0; i < 20; i++) { const t = FIRST + d * DAY + (i * 30 + offset) * MIN; if (t > run.now + 40 * MIN) slots.push(t); }
    const plan = rows.filter(r => r.platform === platform).map((r, i) => [r.id, slots[i]] as [string, number]);
    failed.push(...plan.filter(([id]) => rows.find(r => r.id === id)!.status === 'failed'));
    for (let i = 0; i < plan.length; i += 150) stmts.push(run.stmt(
      `UPDATE posts SET due_at = j.value ->> 1, next_check_at = NULL FROM json_each(?) j WHERE posts.id = j.value ->> 0 AND posts.status IN ${OPEN}`, JSON.stringify(plan.slice(i, i + 150))));
  }
  if (failed.length) { // Missed while the database was out: back in the queue, the way "Try again" does it, without a notification each
    const assets = rows.filter(r => failed.some(([id]) => id === r.id)).flatMap(r => [r.video_asset_id, r.thumb_asset_id]);
    stmts.push(
      run.stmt(`UPDATE posts SET due_at = j.value ->> 1, status = CASE WHEN attempted_at IS NOT NULL AND remote_id IS NOT NULL THEN 'preparing' ELSE 'scheduled' END,
          remote_id = CASE WHEN attempted_at IS NOT NULL THEN remote_id END, create_tries = 0, publish_tries = 0, accepted = 0, next_check_at = NULL, error = NULL, note = NULL, told = 'posted'
        FROM json_each(?) j WHERE posts.id = j.value ->> 0 AND posts.status = 'failed'`, JSON.stringify(failed)),
      run.stmt("UPDATE assets SET status = 'pending', attempts = 0, error = NULL WHERE status IN ('failed', 'deleted') AND id IN (SELECT value FROM json_each(?))", JSON.stringify(assets)));
  }
  stmts.push(run.event('info', `Reposts spread to 20 a day on Instagram and YouTube: ${rows.length} moved`));
  await run.batch(stmts);
}
