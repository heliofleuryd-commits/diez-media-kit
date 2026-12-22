// How the posted reels are doing, and which version goes to Facebook and YouTube: the one with the most views, an hour after the last one went out.
import { DAY, FB_DELAY, HOUR, getSetting, isDry, putSetting, type Run } from './env.ts';
import { graphGet, MetaError, userToken } from './meta.ts';

interface Media { id: string; like_count?: number; comments_count?: number; insights?: { data?: { name: string; values?: { value?: number }[] }[] } }

/** Saves views and likes of the newest posts. views is false while the Meta key may not read them. */
export async function readStats(run: Run): Promise<{ views: boolean }> {
  const list = (fields: string) => graphGet<{ data: Media[] }>(run, userToken(run), `${run.env.IG_USER_ID}/media`, { fields, limit: '60' });
  let views = true, media: Media[];
  try { media = (await list('id,like_count,comments_count,insights.metric(views){name,values}')).data; }
  catch (e) {
    if (!(e instanceof MetaError) || e.kind !== 'other') throw e;
    views = false;
    media = (await list('id,like_count,comments_count')).data;
  }
  const rows = media.map(m => ({
    id: m.id, likes: (m.like_count ?? 0) + (m.comments_count ?? 0), views: m.insights?.data?.find(d => d.name === 'views')?.values?.[0]?.value ?? null,
  }));
  await run.batch([
    run.stmt(`UPDATE posts SET likes = j.value ->> 'likes', views = COALESCE(j.value ->> 'views', views)
      FROM json_each(?) j WHERE posts.platform = 'instagram' AND posts.media_id = j.value ->> 'id'`, JSON.stringify(rows)),
    putSetting(run, 'views', views ? '1' : ''),
  ]);
  return { views };
}

const OPEN = "('scheduled', 'preparing', 'ready', 'publishing')";
const DUE = `
  SELECT f.batch_id, b.video_name, MAX(i.published_at) AS last, MAX(f.platform = 'facebook') AS fb, MAX(f.platform = 'youtube') AS yt
  FROM posts f JOIN batches b ON b.id = f.batch_id JOIN posts i ON i.batch_id = f.batch_id AND i.platform = 'instagram' AND i.status = 'posted'
  WHERE f.platform <> 'instagram' AND f.status = 'waiting' AND f.dry_run = ?1
    AND NOT EXISTS (SELECT 1 FROM posts o WHERE o.batch_id = f.batch_id AND o.platform = 'instagram' AND o.status IN ${OPEN})
  GROUP BY f.batch_id HAVING last <= ?2 ORDER BY last LIMIT 1`;
// Only versions the platform takes, with a cover of their own. Whatever Facebook takes, YouTube takes too (see rules.ts).
const FITS = {
  facebook: "json_array_length(c.result, '$.facebook') = 0",
  youtube: "c.result ->> '$.info.duration' <= 180 AND c.result ->> '$.info.width' <= c.result ->> '$.info.height'",
};
const best = (platform: keyof typeof FITS) => `
  SELECT p.*, COALESCE(p.own_caption, b.caption) AS caption FROM posts p JOIN batches b ON b.id = p.batch_id
  WHERE p.batch_id = ? AND p.platform = 'instagram' AND p.trial = 0 AND p.status = 'posted' AND p.thumb_asset_id <> p.video_asset_id
    AND EXISTS (SELECT 1 FROM checks c WHERE c.md5 = p.video_md5 AND ${FITS[platform]})
  ORDER BY p.views DESC NULLS LAST, p.likes DESC NULLS LAST, p.version LIMIT 1`;

interface Best { file_name: string; version: number | null; video_md5: string; video_asset_id: string; thumb_asset_id: string; caption: string; views: number | null; likes: number | null }

export async function pickWinner(run: Run) {
  const dry = isDry(run.env), { now } = run;
  const f = await run.first<{ batch_id: string; video_name: string; last: number; fb: number; yt: number }>(DUE, dry ? 1 : 0, now - FB_DELAY);
  if (!f || await getSetting(run, 'paused')) return;
  if (!dry) {
    try { await readStats(run); }
    catch (e) { // Try again every minute, and after 2 hours go with the numbers there are
      if (now < f.last + FB_DELAY + 2 * HOUR) return void console.error('views:', (e as Error).message);
    }
  }
  const p = await run.first<Best>(best(f.fb ? 'facebook' : 'youtube'), f.batch_id);
  // Nothing for Facebook: YouTube, which takes longer videos, gets its own pick next minute
  if (!p) return void await run.exec("UPDATE posts SET status = 'skipped', note = ? WHERE batch_id = ? AND platform = ? AND status = 'waiting'",
    `No posted version fits ${f.fb ? 'Facebook' : 'YouTube'}`, f.batch_id, f.fb ? 'facebook' : 'youtube');
  const why = p.views !== null ? `${p.views} views` : p.likes !== null ? `${p.likes} likes and comments, views can't be read yet` : 'no numbers yet';
  await run.batch([
    run.stmt(`UPDATE posts SET status = 'scheduled', due_at = ?, version = ?, file_name = ?, video_md5 = ?, video_asset_id = ?, thumb_asset_id = ?, own_caption = ?, note = ?
      WHERE batch_id = ? AND platform <> 'instagram' AND status = 'waiting'`, now, p.version, p.file_name, p.video_md5, p.video_asset_id, p.thumb_asset_id, p.caption, `Best on Instagram: ${why}`, f.batch_id),
    run.stmt("UPDATE assets SET status = 'pending', attempts = 0, error = NULL WHERE id IN (?, ?) AND status IN ('failed', 'deleted')", p.video_asset_id, p.thumb_asset_id),
    run.event('info', `${f.video_name}: ${p.file_name} did best on Instagram (${why}), so it goes to ${[f.fb && 'Facebook', f.yt && 'YouTube'].filter(Boolean).join(' and ')}`),
  ]);
}

/** Every 10 minutes while something was posted in the last 3 days. */
export async function trackViews(run: Run) {
  if (isDry(run.env) || Math.floor(run.now / 60_000) % 10 || await getSetting(run, 'paused')) return;
  if (!await run.first("SELECT 1 FROM posts WHERE platform = 'instagram' AND dry_run = 0 AND published_at > ?", run.now - 3 * DAY)) return;
  try { await readStats(run); } catch (e) { console.error('views:', (e as Error).message); }
}
