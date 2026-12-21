import { hasThumb, HOUR, IG_LIMIT, type Run, type WorkRow } from '../env.ts';
import { graphGet, graphPost, MetaError, userToken } from '../meta.ts';
import { mediaUrl, ownCount, type Platform } from './types.ts';

// video_url, not a resumable upload: Meta's resumable syntax lists neither share_to_feed nor trial_params.
export function containerParams(run: Run, p: WorkRow): Record<string, string> {
  return {
    media_type: 'REELS',
    video_url: mediaUrl(run, p.v_token, 'mp4'),
    ...(hasThumb(p) ? { cover_url: mediaUrl(run, p.t_token, 'jpg') } : {}),
    caption: p.caption,
    share_to_feed: 'true',
    ...(p.trial ? { trial_params: JSON.stringify({ graduation_strategy: 'MANUAL' }) } : {}),
  };
}

async function permalink(run: Run, id: string): Promise<string | null> {
  try { return (await graphGet<{ permalink?: string }>(run, userToken(run), id, { fields: 'permalink' })).permalink ?? null; }
  catch { return null; } // The post is live; a missing link must not make it look failed
}

export const instagram: Platform = {
  label: 'Instagram',
  maxAgeMs: 23 * HOUR, // Containers expire after 24h

  async create(run, p) {
    return (await graphPost<{ id: string }>(run, userToken(run), `${run.env.IG_USER_ID}/media`, containerParams(run, p))).id;
  },

  async status(run, p) {
    const j = await graphGet<{ status_code: string; status?: string }>(run, userToken(run), p.remote_id!, { fields: 'status_code,status' });
    switch (j.status_code) {
      case 'FINISHED': return { state: 'ready' };
      case 'PUBLISHED': return { state: 'published' };
      case 'IN_PROGRESS': return { state: 'processing' };
      case 'EXPIRED': return { state: 'dead', detail: 'Instagram\'s prepared upload expired' };
      case 'ERROR': return { state: 'dead', detail: `Instagram couldn't process the video: ${j.status ?? 'no reason given'}` };
      default: throw new MetaError(`Unknown Instagram status "${j.status_code}"`);
    }
  },

  async remaining(run, p) {
    const j = await graphGet<{ data: { quota_usage?: number; config?: { quota_total?: number } }[] }>(
      run, userToken(run), `${run.env.IG_USER_ID}/content_publishing_limit`, { fields: 'quota_usage,config' });
    const q = j.data?.[0];
    if (typeof q?.quota_usage !== 'number') throw new MetaError('Instagram didn\'t say how many posts are left today');
    // Meta's counter can lag behind posts made seconds ago, so take the higher of the two counts
    return Math.min(q.config?.quota_total ?? IG_LIMIT, IG_LIMIT) - Math.max(q.quota_usage, await ownCount(run, p));
  },

  async publish(run, p) {
    const { id } = await graphPost<{ id: string }>(run, userToken(run), `${run.env.IG_USER_ID}/media_publish`, { creation_id: p.remote_id! });
    return { done: { mediaId: id, permalink: await permalink(run, id) } };
  },

  async find(run, p) {
    const j = await graphGet<{ data: { id: string; caption?: string; permalink?: string; timestamp: string }[] }>(
      run, userToken(run), `${run.env.IG_USER_ID}/media`, { fields: 'id,caption,permalink,timestamp', limit: '10' });
    const known = new Set((await run.all<{ media_id: string }>(
      "SELECT media_id FROM posts WHERE platform = 'instagram' AND media_id IS NOT NULL ORDER BY published_at DESC LIMIT 50")).map(x => x.media_id));
    const hit = j.data
      .filter(m => !known.has(m.id) && Date.parse(m.timestamp) >= (p.attempted_at ?? 0) - 60_000 && (m.caption ?? '').trim() === p.caption)
      .at(-1);
    return hit ? { mediaId: hit.id, permalink: hit.permalink ?? null } : null;
  },
};
