// Scheduling: each item gets two QStash messages —
//   prepare (≈10 min before): create the Instagram container so processing is done in time
//   publish (at scheduledAt): publish it
// QStash is used because Vercel Hobby cron only runs daily; QStash delivers at exact times.

import { Client, Receiver } from '@upstash/qstash';
import { buildCaption, getBatch, getItem, patchItem, type Item, type ItemMode } from './batches';
import { createReelContainer, getContainerStatus, getPermalink, publishContainer, IgError } from './instagram';
import { del } from '@vercel/blob';

const PREPARE_LEAD_MS = 10 * 60 * 1000;
const CONTAINER_TTL_MS = 20 * 3600 * 1000; // Instagram expires containers after 24h

export function baseUrl(): string {
  const b = process.env.PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_BASE_URL || 'https://diez.gg';
  return b.replace(/\/$/, '');
}

function qstash() {
  if (!process.env.QSTASH_TOKEN) throw new Error('QSTASH_TOKEN is not set');
  // QSTASH_URL is only needed for EU-region Upstash accounts (shown next to the token in the console).
  return new Client({ token: process.env.QSTASH_TOKEN, ...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}) });
}

export async function verifyQstash(req: Request, rawBody: string): Promise<boolean> {
  const signature = req.headers.get('upstash-signature');
  if (!signature || !process.env.QSTASH_CURRENT_SIGNING_KEY || !process.env.QSTASH_NEXT_SIGNING_KEY) return false;
  const receiver = new Receiver({
    currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY,
    nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY,
  });
  try { return await receiver.verify({ signature, body: rawBody }); } catch { return false; }
}

export interface ScheduleOptions {
  startAt: number;                 // UTC ms for the first video
  gapMinutes: number;              // spacing between videos
  firstMode?: ItemMode;            // default 'feed'
  restMode?: ItemMode;             // default 'trial'
  dryRun?: boolean;
}

export interface PlannedItem { id: string; order: number; fileName: string; description: string; mode: ItemMode; scheduledAt: number; }

export async function scheduleBatch(batchId: string, opts: ScheduleOptions): Promise<PlannedItem[]> {
  const batch = await getBatch(batchId);
  if (!batch) throw new Error('Batch not found');
  if (!batch.items.length) throw new Error('Batch has no videos');
  if (opts.gapMinutes < 0 || opts.gapMinutes > 24 * 60) throw new Error('Gap must be 0–1440 minutes');
  const todo = batch.items.filter(i => i.status !== 'published');
  if (todo.some(i => i.status === 'scheduled')) throw new Error('Already scheduled — cancel first');
  const empty = todo.find(i => !i.description.trim());
  if (empty) throw new Error(`Video "${empty.fileName}" has no caption`);
  if (opts.startAt < Date.now() - 60_000) throw new Error('Start time is in the past');

  const plan: PlannedItem[] = todo.map((it, idx) => ({
    id: it.id, order: it.order, fileName: it.fileName, description: it.description,
    mode: idx === 0 ? (opts.firstMode || 'feed') : (opts.restMode || 'trial'),
    scheduledAt: opts.startAt + idx * opts.gapMinutes * 60_000,
  }));
  if (opts.dryRun) return plan;

  const q = qstash();
  const url = `${baseUrl()}/api/ig/publish-item`;
  for (const p of plan) {
    const prepareAt = Math.max(Date.now() + 1000, p.scheduledAt - PREPARE_LEAD_MS);
    const prep = await q.publishJSON({ url, body: { itemId: p.id, action: 'prepare' }, notBefore: Math.floor(prepareAt / 1000), retries: 3 });
    const pub = await q.publishJSON({ url, body: { itemId: p.id, action: 'publish' }, notBefore: Math.floor(Math.max(p.scheduledAt, Date.now() + 2000) / 1000), retries: 6, failureCallback: `${baseUrl()}/api/ig/publish-failed` });
    await patchItem(p.id, {
      mode: p.mode, scheduledAt: p.scheduledAt, status: 'scheduled', error: undefined,
      containerId: undefined, containerAt: undefined,
      prepareMsgId: (prep as any).messageId, publishMsgId: (pub as any).messageId,
    });
  }
  return plan;
}

async function cancelMessages(it: Item) {
  const q = qstash();
  for (const id of [it.prepareMsgId, it.publishMsgId]) {
    if (id) await q.messages.delete(id).catch(() => {});
  }
}

export async function cancelItem(itemId: string) {
  const it = await getItem(itemId);
  if (!it || it.status !== 'scheduled') return it;
  await cancelMessages(it);
  return patchItem(itemId, { status: 'draft', prepareMsgId: undefined, publishMsgId: undefined, scheduledAt: undefined });
}

export async function cancelBatch(batchId: string) {
  const b = await getBatch(batchId);
  if (!b) throw new Error('Batch not found');
  for (const it of b.items) if (it.status === 'scheduled') await cancelItem(it.id);
}

// ── Callback logic (called by /api/ig/publish-item) ─────────────────────────────
export type StepResult = { ok: true; note?: string } | { ok: false; retry: boolean; error: string };

async function ensureContainer(it: Item): Promise<string> {
  const fresh = it.containerId && it.containerAt && Date.now() - it.containerAt < CONTAINER_TTL_MS;
  if (fresh) return it.containerId!;
  const batch = await getBatch(it.batchId);
  if (!batch) throw new Error('Batch no longer exists');
  const id = await createReelContainer({ videoUrl: it.blobUrl, caption: buildCaption(it, batch), mode: it.mode });
  await patchItem(it.id, { containerId: id, containerAt: Date.now() });
  return id;
}

export async function runStep(itemId: string, action: 'prepare' | 'publish'): Promise<StepResult> {
  const it = await getItem(itemId);
  if (!it) return { ok: true, note: 'item gone' };
  if (it.status !== 'scheduled') return { ok: true, note: `skipped (${it.status})` };

  try {
    const containerId = await ensureContainer(it);
    if (action === 'prepare') return { ok: true, note: 'container created' };

    const { status, detail } = await getContainerStatus(containerId);
    if (status === 'IN_PROGRESS') return { ok: false, retry: true, error: 'Instagram is still processing the video' };
    if (status === 'ERROR' || status === 'EXPIRED') {
      await patchItem(itemId, { containerId: undefined, containerAt: undefined });
      return { ok: false, retry: status === 'EXPIRED', error: `Instagram ${status}${detail ? `: ${detail}` : ''}` };
    }
    if (status === 'PUBLISHED') return { ok: true, note: 'already published' };

    const mediaId = await publishContainer(containerId);
    const permalink = await getPermalink(mediaId);
    await patchItem(itemId, { status: 'published', mediaId, permalink, error: undefined });
    await del(it.blobUrl).catch(() => {});
    return { ok: true };
  } catch (e: any) {
    const retry = e instanceof IgError ? e.retryable : false;
    return { ok: false, retry, error: e?.message || 'Unknown error' };
  }
}

export async function markFailed(itemId: string, error: string) {
  await patchItem(itemId, { status: 'failed', error });
}
