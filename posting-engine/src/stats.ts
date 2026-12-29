// The stats lane: once an hour, on its own cron line, it saves how every post of the last 28 days is doing.
// Diez Content Studio (the desktop analytics app) reads the two tables; nothing here posts or changes a post.
import { DAY, getSetting, isDry, putSetting, type Run } from './env.ts';
import { graphGet, MetaError, pageToken, userToken } from './meta.ts';
import { youtubeToken } from './platforms/youtube.ts';
import { toSpain } from './time.ts';

const KEEP = 28 * DAY;
const COLS = ['views', 'engaged_views', 'likes', 'comments', 'shares', 'saves', 'reach', 'avg_watch_s', 'avg_view_pct', 'watch_time_s', 'skip_rate', 'subs_gained'] as const;
export type Stat = { id: string } & Partial<Record<typeof COLS[number], number | null>>;

const save = (run: Run, day: string, rows: Stat[]) => run.stmt(
  `INSERT INTO post_stats (post_id, day, ${COLS.join(', ')}) SELECT j.value ->> 'id', ?1, ${COLS.map(c => `j.value ->> '${c}'`).join(', ')} FROM json_each(?2) j WHERE true
   ON CONFLICT(post_id, day) DO UPDATE SET ${COLS.map(c => `${c} = COALESCE(excluded.${c}, ${c})`).join(', ')}`, day, JSON.stringify(rows));

// ---- Instagram: 50 reels a request, newest first, a few pages an hour until the 28 days are covered ----
/** What Meta is asked for, best first. Without the insights permission the last one still gives likes and comments. */
const IG_ASKS = [
  'views,reach,likes,comments,shares,saved,ig_reels_avg_watch_time,ig_reels_video_view_total_time,reels_skip_rate',
  'views,reach,likes,comments,shares,saved,ig_reels_avg_watch_time,ig_reels_video_view_total_time',
  'views,reach,likes,comments,shares,saved',
  '',
];
interface IgMedia { id: string; timestamp?: string; like_count?: number; comments_count?: number; insights?: { data?: { name: string; values?: { value?: number }[]; total_value?: { value?: number } }[] } }

export function igStat(postId: string, m: IgMedia): Stat {
  const of = (name: string) => { const d = m.insights?.data?.find(x => x.name === name); return d?.values?.[0]?.value ?? d?.total_value?.value ?? null; };
  const ms = (name: string) => { const v = of(name); return v === null ? null : Math.round(v) / 1000; };
  return {
    id: postId, views: of('views'), reach: of('reach'), likes: of('likes') ?? m.like_count ?? null, comments: of('comments') ?? m.comments_count ?? null,
    shares: of('shares'), saves: of('saved'), avg_watch_s: ms('ig_reels_avg_watch_time'), watch_time_s: ms('ig_reels_video_view_total_time'), skip_rate: of('reels_skip_rate'),
  };
}

async function instagram(run: Run, day: string, pages: number) {
  if (!run.env.META_TOKEN || !run.env.IG_USER_ID) return;
  const [doneDay, cursor = ''] = (await getSetting(run, 'stats_ig') ?? '').split('|');
  if (doneDay === day && cursor === 'done') return;
  const ours = new Map((await run.all<{ id: string; media_id: string }>(
    "SELECT id, media_id FROM posts WHERE platform = 'instagram' AND dry_run = 0 AND media_id IS NOT NULL AND published_at > ?", run.now - KEEP)).map(p => [p.media_id, p.id]));
  if (!ours.size) return void await run.batch([putSetting(run, 'stats_ig', `${day}|done`)]);
  let ask = Math.min(Number(await getSetting(run, 'stats_ig_ask') ?? 0) || 0, IG_ASKS.length - 1), after = doneDay === day ? cursor : '';
  for (let n = 0; n < pages && !run.full; n++) {
    let j: { data: IgMedia[]; paging?: { cursors?: { after?: string }; next?: string } };
    for (;;) {
      const fields = `id,timestamp,like_count,comments_count${IG_ASKS[ask] ? `,insights.metric(${IG_ASKS[ask]}){name,values,total_value}` : ''}`;
      try { j = await graphGet(run, userToken(run), `${run.env.IG_USER_ID}/media`, { fields, limit: '50', ...(after ? { after } : {}) }); break; }
      catch (e) {
        // A metric Meta doesn't know, or no permission for insights: ask for less, and remember that for a day
        if (!(e instanceof MetaError) || e.kind !== 'other' || ask >= IG_ASKS.length - 1) throw e;
        ask++;
      }
    }
    const rows = j.data.filter(m => ours.has(m.id)).map(m => igStat(ours.get(m.id)!, m));
    const old = j.data.some(m => m.timestamp && Date.parse(m.timestamp) < run.now - KEEP);
    after = old || !j.paging?.next ? 'done' : j.paging.cursors?.after ?? 'done';
    await run.batch([
      ...(rows.length ? [save(run, day, rows),
        // The winner pick and the app's own Analytics use these two
        run.stmt(`UPDATE posts SET views = COALESCE(j.value ->> 'views', views) FROM json_each(?) j WHERE posts.id = j.value ->> 'id'`, JSON.stringify(rows))] : []),
      putSetting(run, 'stats_ig', `${day}|${after}`),
      putSetting(run, 'stats_ig_ask', `${ask}`),
      putSetting(run, 'stats_ig_level', IG_ASKS[ask] ? 'insights' : 'likes only: the Meta key has no insights permission'),
    ]);
    if (after === 'done') break;
  }
  // Tomorrow starts from the best question again, in case the key got the permission since
  if (after === 'done') await run.batch([putSetting(run, 'stats_ig_ask', '0')]);
}

// ---- YouTube Analytics ----
const analytics = (run: Run) => run.env.GOOGLE_API_BASE ? `${run.env.GOOGLE_API_BASE}/analytics/v2/reports` : 'https://youtubeanalytics.googleapis.com/v2/reports';
interface Report { columnHeaders?: { name: string }[]; rows?: (string | number)[][]; error?: { message?: string } }
async function report(run: Run, params: Record<string, string>): Promise<Report> {
  const res = await run.fetch(`${analytics(run)}?${new URLSearchParams({ ids: 'channel==MINE', ...params })}`, { headers: { Authorization: `Bearer ${await youtubeToken(run)}` } });
  const j = await res.json<Report>().catch(() => ({} as Report));
  if (!res.ok) throw new Error(`YouTube Analytics (${res.status}): ${j.error?.message ?? 'no reason given'}`);
  return j;
}
const YT_METRICS = 'views,engagedViews,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained';
export function ytStats(r: Report, ids: Map<string, string>): Stat[] {
  const at = (name: string) => (r.columnHeaders ?? []).findIndex(h => h.name === name), n = (row: (string | number)[], name: string) => at(name) < 0 ? null : Number(row[at(name)]);
  return (r.rows ?? []).filter(row => ids.has(String(row[at('video')]))).map(row => ({
    id: ids.get(String(row[at('video')]))!, views: n(row, 'views'), engaged_views: n(row, 'engagedViews'), likes: n(row, 'likes'), comments: n(row, 'comments'), shares: n(row, 'shares'),
    avg_watch_s: n(row, 'averageViewDuration'), avg_view_pct: n(row, 'averageViewPercentage'), watch_time_s: n(row, 'estimatedMinutesWatched') === null ? null : n(row, 'estimatedMinutesWatched')! * 60,
    subs_gained: n(row, 'subscribersGained'),
  }));
}

async function youtube(run: Run, day: string, curves: number) {
  if (!await getSetting(run, 'youtube_refresh')) return;
  const dates = { startDate: toSpain(run.now - KEEP - 7 * DAY).slice(0, 10), endDate: day };
  try {
    if (await getSetting(run, 'stats_yt') !== day) {
      const ours = await run.all<{ id: string; media_id: string }>(
        "SELECT id, media_id FROM posts WHERE platform = 'youtube' AND dry_run = 0 AND media_id IS NOT NULL AND published_at > ? ORDER BY published_at DESC LIMIT 800", run.now - KEEP);
      const after: D1PreparedStatement[] = [];
      for (let i = 0; i < ours.length && !run.full; i += 200) {
        const ids = new Map(ours.slice(i, i + 200).map(p => [p.media_id, p.id]));
        const rows = ytStats(await report(run, { ...dates, dimensions: 'video', metrics: YT_METRICS, filters: `video==${[...ids.keys()].join(',')}`, maxResults: '200' }), ids);
        if (rows.length) after.push(save(run, day, rows));
      }
      await run.batch([...after, putSetting(run, 'stats_yt', day), run.stmt("DELETE FROM settings WHERE key = 'stats_yt_error'")]);
    }
    // The curve: 3, 7 and 28 days after posting (YouTube's numbers are 2 to 3 days late)
    const due = await run.all<{ id: string; media_id: string }>(
      `SELECT p.id, p.media_id FROM posts p LEFT JOIN post_retention r ON r.post_id = p.id
       WHERE p.platform = 'youtube' AND p.dry_run = 0 AND p.media_id IS NOT NULL AND p.published_at > ?1
       GROUP BY p.id HAVING ((COUNT(r.day) = 0 AND p.published_at < ?2) OR (COUNT(r.day) = 1 AND p.published_at < ?3) OR (COUNT(r.day) = 2 AND p.published_at < ?4))
         AND COALESCE(MAX(r.day), '') <> ?5
       ORDER BY p.published_at LIMIT ?6`, run.now - KEEP - 3 * DAY, run.now - 3 * DAY, run.now - 7 * DAY, run.now - 28 * DAY, day, curves);
    for (const p of due) {
      if (run.full) break;
      const r = await report(run, { ...dates, dimensions: 'elapsedVideoTimeRatio', metrics: 'audienceWatchRatio,relativeRetentionPerformance', filters: `video==${p.media_id}` });
      await run.exec('INSERT OR REPLACE INTO post_retention (post_id, day, points) VALUES (?, ?, ?)', p.id, day, JSON.stringify(r.rows ?? []));
    }
  } catch (e) { // Usually: the sign-in has no Analytics permission yet, or the API is switched off in Google Cloud
    await run.batch([putSetting(run, 'stats_yt_error', (e as Error).message.slice(0, 300))]);
  }
}

export async function statsLane(run: Run, o = { pages: 6, curves: 5 }) {
  if (isDry(run.env)) return;
  const day = toSpain(run.now).slice(0, 10);
  try { await instagram(run, day, o.pages); }
  catch (e) { await run.batch([putSetting(run, 'stats_ig_error', (e as Error).message.slice(0, 300))]); return youtube(run, day, o.curves); }
  await run.exec("DELETE FROM settings WHERE key = 'stats_ig_error'");
  await youtube(run, day, o.curves);
}

// ---- What is live on the Facebook Page, also what was scheduled in Meta's planner: the posts table only knows our own ----
interface PagePost { id: string; message?: string; description?: string; created_time?: string; permalink_url?: string }
/** The newest posts as [when, first line, link], for Diez Content Studio: it marks its scheduled posts from this. */
export async function facebookPosts(run: Run) {
  if (isDry(run.env) || !run.env.META_TOKEN || !run.env.FB_PAGE_ID) return;
  try {
    const token = await pageToken(run), list = async (edge: string, text: string) =>
      (await graphGet<{ data?: PagePost[] }>(run, token, `${run.env.FB_PAGE_ID}/${edge}`, { fields: `id,${text},created_time,permalink_url`, limit: '50' })).data ?? [];
    let rows: PagePost[];
    try { rows = await list('published_posts', 'message'); }
    catch (e) { if (!(e instanceof MetaError) || e.kind !== 'other') throw e; rows = await list('video_reels', 'description'); }
    const posts = rows.filter(r => r.created_time && Date.parse(r.created_time) <= run.now)
      .map(r => [Date.parse(r.created_time!), (r.message ?? r.description ?? '').split('\n')[0].slice(0, 120), r.permalink_url ? new URL(r.permalink_url, 'https://www.facebook.com').href : null]);
    await run.batch([putSetting(run, 'page_posts', JSON.stringify({ at: run.now, posts })), run.stmt("DELETE FROM settings WHERE key = 'page_posts_error'")]);
  } catch (e) { await run.batch([putSetting(run, 'page_posts_error', (e as Error).message.slice(0, 300))]); }
}
