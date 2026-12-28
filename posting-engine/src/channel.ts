// Once a day: the numbers of every video on the football accounts, also those posted by hand (the posts table doesn't know them).
// Diez Content Studio reads channel_videos to find the ones worth remaking. Nothing here posts or changes a post.
import { DAY, getSetting, isDry, putSetting, type Run } from './env.ts';
import { graphGet, MetaError, userToken } from './meta.ts';
import { channelPage } from './platforms/youtube.ts';
import { toSpain } from './time.ts';

export interface ChannelVideo { code: string; title: string; text: string; link: string; at: number; seconds: number | null; views: number | null; likes: number | null; comments: number | null }
/** After the first full read, only videos this young are read again. */
const FRESH = 35 * DAY;

const save = (run: Run, platform: string, rows: ChannelVideo[]) => {
  const at7 = (col: string) => `CASE WHEN ?2 - (j.value ->> 'at') BETWEEN ${7 * DAY} AND ${9 * DAY} THEN j.value ->> '${col}' END`;
  return run.stmt(`INSERT INTO channel_videos (platform, code, title, text, link, published_at, seconds, views, likes, comments, day7_views, day7_likes, updated_at)
    SELECT ?1, j.value ->> 'code', j.value ->> 'title', j.value ->> 'text', j.value ->> 'link', j.value ->> 'at', j.value ->> 'seconds', j.value ->> 'views', j.value ->> 'likes', j.value ->> 'comments',
      ${at7('views')}, ${at7('likes')}, ?2 FROM json_each(?3) j WHERE true
    ON CONFLICT(platform, code) DO UPDATE SET title = excluded.title, text = excluded.text, seconds = COALESCE(excluded.seconds, seconds),
      views = COALESCE(excluded.views, views), likes = COALESCE(excluded.likes, likes), comments = COALESCE(excluded.comments, comments),
      day7_views = COALESCE(day7_views, excluded.day7_views), day7_likes = COALESCE(day7_likes, excluded.day7_likes), updated_at = excluded.updated_at`,
    platform, run.now, JSON.stringify(rows));
};

const titleOf = (text: string) => (text.split('\n').find(l => l.trim()) ?? '').trim().slice(0, 150);

interface IgItem { caption?: string; like_count?: number; comments_count?: number; view_count?: number; timestamp?: string; permalink?: string; media_product_type?: string }
interface IgPage { data?: IgItem[]; paging?: { cursors?: { after?: string } } }
export const igVideo = (m: IgItem): ChannelVideo | null => {
  const code = /\/(?:reel|p|tv)\/([^/?]+)/.exec(m.permalink ?? '')?.[1];
  if (!code || !m.timestamp || (m.media_product_type && m.media_product_type !== 'REELS')) return null;
  return { code, title: titleOf(m.caption ?? ''), text: (m.caption ?? '').slice(0, 600), link: m.permalink!, at: Date.parse(m.timestamp), seconds: null, views: m.view_count ?? null, likes: m.like_count ?? null, comments: m.comments_count ?? null };
};

const IG_FIELDS = 'caption,like_count,comments_count,timestamp,permalink,media_product_type';
/** Views only come when another account asks (Business Discovery), so the gaming account asks for football. Without that permission: likes and comments. */
async function igPage(run: Run, after: string): Promise<IgPage> {
  const day = toSpain(run.now).slice(0, 10), asker = run.env.HOME?.IG_USER_ID;
  if (asker && asker !== run.env.IG_USER_ID && await getSetting(run, 'channel_ig_views') !== `no ${day}`) {
    try {
      const { username } = await graphGet<{ username?: string }>(run, userToken(run), run.env.IG_USER_ID, { fields: 'username' });
      const j = await graphGet<{ business_discovery?: { media?: IgPage } }>(run, userToken(run), asker,
        { fields: `business_discovery.username(${username}){media.limit(50)${after ? `.after(${after})` : ''}{${IG_FIELDS},view_count}}` });
      if (j.business_discovery?.media?.data) return j.business_discovery.media;
    } catch (e) { if (!(e instanceof MetaError) || e.kind !== 'other') throw e; }
    await run.batch([putSetting(run, 'channel_ig_views', `no ${day}`)]);
    after = ''; // The other list has its own page marks
  }
  return graphGet<IgPage>(run, userToken(run), `${run.env.IG_USER_ID}/media`, { fields: IG_FIELDS, limit: '50', ...(after ? { after } : {}) });
}

async function walk(run: Run, platform: 'instagram' | 'youtube', page: (after: string) => Promise<{ rows: ChannelVideo[]; next: string }>) {
  const day = toSpain(run.now).slice(0, 10), key = `channel_${platform}`;
  const [doneDay, mark = '', full = ''] = (await getSetting(run, key) ?? '').split('|');
  if (doneDay === day && mark === 'done') return;
  let after = doneDay === day ? mark : '', all = full;
  while (!run.full) {
    const { rows, next } = await page(after);
    const old = all === 'all' && rows.some(r => run.now - r.at > FRESH), done = old || !next;
    if (done) all = 'all';
    after = done ? 'done' : next;
    await run.batch([...(rows.length ? [save(run, platform, rows)] : []), putSetting(run, key, `${day}|${after}|${all}`), run.stmt('DELETE FROM settings WHERE key = ?', `${key}_error`)]);
    if (done) return;
  }
}

export async function channelLane(run: Run) {
  if (isDry(run.env)) return;
  const lanes: ['instagram' | 'youtube', () => Promise<void>][] = [
    ['youtube', async () => {
      if (!await getSetting(run, 'youtube_refresh')) return;
      await walk(run, 'youtube', after => channelPage(run, after));
    }],
    ['instagram', async () => {
      if (!run.env.META_TOKEN || !run.env.IG_USER_ID) return;
      await walk(run, 'instagram', async after => {
        const j = await igPage(run, after);
        return { rows: (j.data ?? []).map(igVideo).filter(v => v !== null), next: j.data?.length ? j.paging?.cursors?.after ?? '' : '' };
      });
    }],
  ];
  for (const [platform, go] of lanes) {
    if (run.full) return;
    try { await go(); } catch (e) { await run.batch([putSetting(run, `channel_${platform}_error`, (e as Error).message.slice(0, 300))]); }
  }
}
