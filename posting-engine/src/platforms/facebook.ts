import { FB_LIMIT, HOUR, type Run, type WorkRow } from '../env.ts';
import { download } from '../drive.ts';
import { graphGet, graphPost, MetaError, pageToken, rupload } from '../meta.ts';
import { mediaUrl, ownCount, type Platform, type RemoteStatus } from './types.ts';

interface Phase { status?: string; publish_status?: string; error?: { message?: string }; errors?: { message?: string }[] }
interface VideoStatus { video_status?: string; uploading_phase?: Phase; processing_phase?: Phase; publishing_phase?: Phase }

/** #Shorts is a YouTube tag. */
export const facebookCaption = (c: string) => c.replace(/[^\S\n]*#shorts(?![\p{L}\p{N}_])/giu, '').replace(/^[^\S\n]+/gm, '').trim();

export function finishParams(p: WorkRow): Record<string, string> {
  return { upload_phase: 'finish', video_id: p.remote_id ?? '', video_state: 'PUBLISHED', description: facebookCaption(p.caption) };
}

export function readStatus(s: VideoStatus): RemoteStatus {
  if (s.publishing_phase?.publish_status === 'published') return { state: 'published' };
  const bad = [s.uploading_phase, s.processing_phase, s.publishing_phase]
    .find(x => x?.status === 'error' || x?.error || x?.errors?.length || x?.publish_status === 'error');
  if (bad || ['error', 'expired', 'upload_failed'].includes(s.video_status ?? ''))
    return { state: 'dead', detail: `Facebook rejected the video: ${bad?.error?.message ?? bad?.errors?.[0]?.message ?? s.video_status ?? 'no reason given'}` };
  if (s.publishing_phase?.status === 'in_progress') return { state: 'processing' };
  // Meta's docs use both "complete" and "completed"
  if (s.uploading_phase?.status?.startsWith('complete') || ['upload_complete', 'ready'].includes(s.video_status ?? '')) return { state: 'ready' };
  return { state: 'processing' };
}

async function setCover(run: Run, p: WorkRow, token: string) {
  const img = await download(run, p.t_file_id);
  const form = new FormData();
  form.set('source', new File([await img.arrayBuffer()], 'thumb.jpg', { type: 'image/jpeg' }));
  form.set('is_preferred', 'true');
  await graphPost(run, token, `${p.remote_id}/thumbnails`, form);
}

export const facebook: Platform = {
  label: 'Facebook',
  maxAgeMs: 23 * HOUR,

  async create(run, p) {
    const token = await pageToken(run);
    const { video_id } = await graphPost<{ video_id: string }>(run, token, `${run.env.FB_PAGE_ID}/video_reels`, { upload_phase: 'start' });
    const up = await rupload(run, token, video_id, mediaUrl(run, p.v_token, 'mp4'));
    if (!up.success) throw new MetaError('Facebook didn\'t accept the video upload');
    return video_id;
  },

  async status(run, p) {
    const j = await graphGet<{ status?: VideoStatus }>(run, await pageToken(run), p.remote_id!, { fields: 'status' });
    if (!j.status) throw new MetaError('Facebook sent no video status');
    return readStatus(j.status);
  },

  async remaining(run, p) { return FB_LIMIT - await ownCount(run, p); },

  async publish(run, p) {
    const token = await pageToken(run);
    let note: string | undefined;
    // A missing cover is not worth losing the post over
    try { await setCover(run, p, token); } catch (e) { note = `Custom thumbnail not set: ${(e as Error).message}`; }
    const r = await graphPost<{ success?: boolean }>(run, token, `${run.env.FB_PAGE_ID}/video_reels`, finishParams(p));
    if (!r.success) throw new MetaError('Facebook didn\'t confirm the publish request');
    return { done: null, note }; // Confirmed by status() on the next runs
  },

  async find(run, p) {
    let link: string | undefined;
    try { link = (await graphGet<{ permalink_url?: string }>(run, await pageToken(run), p.remote_id!, { fields: 'permalink_url' })).permalink_url; }
    catch { /* The post is live anyway */ }
    return { mediaId: p.remote_id!, permalink: link ? new URL(link, 'https://www.facebook.com').href : `https://www.facebook.com/reel/${p.remote_id}` };
  },
};
