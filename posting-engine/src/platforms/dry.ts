// Dry run: walks through the same steps, logs the exact request, contacts nobody.
import type { Run, WorkRow } from '../env.ts';
import { containerParams } from './instagram.ts';
import { finishParams } from './facebook.ts';
import { insertBody, publicBody } from './youtube.ts';
import type { Platform } from './types.ts';

const log = (run: Run, p: WorkRow, what: string, params: object) =>
  run.batch([run.event('info', `DRY RUN, not sent: ${what} ${JSON.stringify(params)}`, p.id)]);

export const dry = (real: Platform, name: WorkRow['platform']): Platform => ({
  label: real.label,
  maxAgeMs: real.maxAgeMs,
  async create(run, p) {
    if (name === 'instagram') await log(run, p, 'POST /{ig-user}/media', containerParams(run, p));
    else if (name === 'youtube') await log(run, p, 'POST /youtube/v3/videos', insertBody(p));
    else await log(run, p, 'POST /{page}/video_reels', { upload_phase: 'start' });
    return `dry_${p.id}`;
  },
  async status() { return { state: 'ready' }; },
  async remaining() { return 1; },
  async publish(run, p) {
    if (name === 'instagram') await log(run, p, 'POST /{ig-user}/media_publish', { creation_id: p.remote_id });
    else if (name === 'youtube') await log(run, p, 'PUT /youtube/v3/videos', publicBody(p));
    else await log(run, p, 'POST /{page}/video_reels', finishParams(p));
    return { done: { mediaId: `dry_${p.id}`, permalink: null } };
  },
  async find(_run, p) { return { mediaId: `dry_${p.id}`, permalink: null }; },
});
