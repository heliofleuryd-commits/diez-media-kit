// Upload batches, items and tag presets — persisted in Vercel KV.
// Items are stored one key each so concurrent QStash callbacks never overwrite each other.

import { del } from '@vercel/blob';

export type ItemMode = 'feed' | 'trial';
export type ItemStatus = 'draft' | 'scheduled' | 'published' | 'failed' | 'cancelled';

export interface Item {
  id: string;
  batchId: string;
  order: number;
  fileName: string;
  size: number;
  blobUrl: string;
  description: string;     // 1–2 lines, unique per video
  mode: ItemMode;
  status: ItemStatus;
  scheduledAt?: number;    // UTC ms
  containerId?: string;
  containerAt?: number;    // when the container was created (they expire after 24h)
  mediaId?: string;
  permalink?: string;
  error?: string;
  prepareMsgId?: string;   // QStash message ids, kept so we can cancel
  publishMsgId?: string;
  updatedAt: number;
}

export interface Batch {
  id: string;
  name: string;
  presetId?: string;
  tags: string;            // tag block appended to every caption (editable per batch)
  itemIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface TagPreset { id: string; name: string; tags: string; }

const IDS = 'ig:batch-ids';
const batchKey = (id: string) => `ig:batch:${id}`;
const itemKey = (id: string) => `ig:item:${id}`;
const PRESETS = 'ig:tagpresets';

async function kvClient() {
  const { kv } = await import('@vercel/kv');
  return kv;
}

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function buildCaption(item: Pick<Item, 'description'>, batch: Pick<Batch, 'tags'>) {
  return [item.description.trim(), batch.tags.trim()].filter(Boolean).join('\n\n');
}

// ── Tag presets ──────────────────────────────────────────────────────────────
export async function getPresets(): Promise<TagPreset[]> {
  const kv = await kvClient();
  return (await kv.get<TagPreset[]>(PRESETS)) || [];
}

export async function savePreset(p: { id?: string; name: string; tags: string }): Promise<TagPreset[]> {
  const kv = await kvClient();
  const list = await getPresets();
  const preset: TagPreset = { id: p.id || newId(), name: p.name.trim(), tags: p.tags.trim() };
  const i = list.findIndex(x => x.id === preset.id || x.name.toLowerCase() === preset.name.toLowerCase());
  if (i >= 0) list[i] = { ...preset, id: list[i].id }; else list.push(preset);
  await kv.set(PRESETS, list);
  return list;
}

export async function deletePreset(id: string): Promise<TagPreset[]> {
  const kv = await kvClient();
  const list = (await getPresets()).filter(p => p.id !== id);
  await kv.set(PRESETS, list);
  return list;
}

// ── Batches + items ──────────────────────────────────────────────────────────
export async function getItem(id: string): Promise<Item | null> {
  const kv = await kvClient();
  return (await kv.get<Item>(itemKey(id))) || null;
}

export async function patchItem(id: string, patch: Partial<Item>): Promise<Item | null> {
  const kv = await kvClient();
  const cur = await kv.get<Item>(itemKey(id));
  if (!cur) return null;
  const next = { ...cur, ...patch, updatedAt: Date.now() };
  await kv.set(itemKey(id), next);
  return next;
}

export async function getBatch(id: string): Promise<(Batch & { items: Item[] }) | null> {
  const kv = await kvClient();
  const b = await kv.get<Batch>(batchKey(id));
  if (!b) return null;
  const items = (await Promise.all(b.itemIds.map(i => kv.get<Item>(itemKey(i))))).filter(Boolean) as Item[];
  return { ...b, items: items.sort((a, c) => a.order - c.order) };
}

export async function listBatches(): Promise<(Batch & { items: Item[] })[]> {
  const kv = await kvClient();
  const ids = ((await kv.smembers(IDS)) as string[]) || [];
  const all = (await Promise.all(ids.map(getBatch))).filter(Boolean) as (Batch & { items: Item[] })[];
  return all.sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
}

export interface SaveItemInput { id?: string; fileName: string; size: number; blobUrl: string; description: string; mode: ItemMode; }
export interface SaveBatchInput { id?: string; name?: string; presetId?: string; tags: string; items: SaveItemInput[]; }

/** Create or update a batch. Items without an id are new; items missing from the list are removed. */
export async function saveBatch(input: SaveBatchInput) {
  const kv = await kvClient();
  const now = Date.now();
  const existing = input.id ? await kv.get<Batch>(batchKey(input.id)) : null;
  const id = existing?.id || newId();

  const oldItems = existing ? ((await Promise.all(existing.itemIds.map(i => kv.get<Item>(itemKey(i))))).filter(Boolean) as Item[]) : [];
  const locked = oldItems.filter(i => i.status === 'scheduled' || i.status === 'published');
  const keepIds = new Set(input.items.map(i => i.id).filter(Boolean));
  for (const lockedItem of locked) {
    if (!keepIds.has(lockedItem.id)) throw new Error('Cancel scheduled items before removing them');
  }

  const itemIds: string[] = [];
  for (let order = 0; order < input.items.length; order++) {
    const it = input.items[order];
    const prev = it.id ? oldItems.find(o => o.id === it.id) : undefined;
    const itemId = prev?.id || newId();
    if (prev && (prev.status === 'scheduled' || prev.status === 'published')) {
      itemIds.push(itemId); // locked: leave untouched
      continue;
    }
    const item: Item = {
      ...(prev || { status: 'draft' as ItemStatus }),
      id: itemId, batchId: id, order,
      fileName: it.fileName, size: it.size, blobUrl: it.blobUrl,
      description: it.description, mode: it.mode,
      status: prev && prev.status !== 'failed' && prev.status !== 'cancelled' ? prev.status : 'draft',
      updatedAt: now,
    };
    await kv.set(itemKey(itemId), item);
    itemIds.push(itemId);
  }

  // Drop removed items (and their video files).
  for (const old of oldItems) {
    if (!itemIds.includes(old.id)) {
      await kv.del(itemKey(old.id));
      await del(old.blobUrl).catch(() => {});
    }
  }

  const batch: Batch = {
    id,
    name: input.name?.trim() || existing?.name || `Batch ${new Date(now).toISOString().slice(0, 10)}`,
    presetId: input.presetId,
    tags: input.tags,
    itemIds,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await kv.set(batchKey(id), batch);
  await kv.sadd(IDS, id);
  return (await getBatch(id))!;
}

export async function patchBatch(id: string, patch: Partial<Pick<Batch, 'name' | 'tags' | 'presetId'>>) {
  const kv = await kvClient();
  const b = await kv.get<Batch>(batchKey(id));
  if (!b) return null;
  await kv.set(batchKey(id), { ...b, ...patch, updatedAt: Date.now() });
  return getBatch(id);
}

export async function deleteBatch(id: string) {
  const kv = await kvClient();
  const b = await getBatch(id);
  if (!b) return;
  if (b.items.some(i => i.status === 'scheduled')) throw new Error('Cancel the schedule first');
  for (const it of b.items) {
    await kv.del(itemKey(it.id));
    if (it.status !== 'published') await del(it.blobUrl).catch(() => {});
  }
  await kv.del(batchKey(id));
  await kv.srem(IDS, id);
}
