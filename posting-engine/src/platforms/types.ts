import { DAY, isFootball, type Run, type WorkRow } from '../env.ts';

export interface RemoteStatus {
  /** processing: wait. ready: may be published. published: it is live. dead: unusable, and not live. */
  state: 'processing' | 'ready' | 'published' | 'dead';
  detail?: string;
}
export interface Published { mediaId: string; permalink: string | null }

/** To add TikTok, YouTube or X: implement this and add it to the map in engine.ts. The engine does the rest. */
export interface Platform {
  label: string;
  /** How long a prepared upload stays usable. */
  maxAgeMs: number;
  /** Hand the video to the platform without publishing it. Returns the platform's ID for it. */
  create(run: Run, p: WorkRow): Promise<string>;
  status(run: Run, p: WorkRow): Promise<RemoteStatus>;
  /** Posts still allowed in the current 24 hours, not counting p itself. */
  remaining(run: Run, p: WorkRow): Promise<number>;
  /** Make it public. done = null: accepted, but not confirmed yet. note: something minor went wrong. */
  publish(run: Run, p: WorkRow): Promise<{ done: Published | null; note?: string }>;
  /** Look up a post that status() says is published. */
  find(run: Run, p: WorkRow): Promise<Published | null>;
}

export const mediaUrl = (run: Run, token: string, ext: 'mp4' | 'jpg') => `${run.env.WORKER_URL}/media/${isFootball(run.env) ? 'ball/' : ''}${token}.${ext}`;

/** Our own count of other posts in the last 24 hours, including any being published right now. */
export async function ownCount(run: Run, p: WorkRow): Promise<number> {
  return (await run.first<{ n: number }>(
    `SELECT COUNT(*) AS n FROM posts WHERE platform = ?1 AND dry_run = 0 AND id <> ?3
       AND (published_at > ?2 OR (status = 'publishing' AND attempted_at > ?2))`,
    p.platform, run.now - DAY, p.id))!.n;
}
