// Tools exposed to Claude through the custom connector (MCP). All logic lives in lib/batches + lib/scheduler,
// so the chat and the upload page behave identically.

import { z } from 'zod';
import { buildCaption, getBatch, getPresets, listBatches, patchBatch, patchItem, savePreset } from './batches';
import { cancelBatch, cancelItem, scheduleBatch } from './scheduler';
import { formatLondon, parseLondon } from './time';

type Batch = NonNullable<Awaited<ReturnType<typeof getBatch>>>;

function describeBatch(b: Batch) {
  return {
    batchId: b.id,
    name: b.name,
    tags: b.tags,
    videos: b.items.map((i, idx) => ({
      position: idx + 1,
      itemId: i.id,
      file: i.fileName,
      description: i.description,
      fullCaption: buildCaption(i, b),
      mode: i.mode,
      status: i.status,
      goesLiveUK: i.scheduledAt ? formatLondon(i.scheduledAt) : null,
      permalink: i.permalink || null,
      error: i.error || null,
    })),
  };
}

const text = (v: unknown) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (m: string) => ({ isError: true, content: [{ type: 'text', text: m }] });

const Mode = z.enum(['feed', 'trial']);

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: any) => Promise<ReturnType<typeof text>>;
}

export const TOOLS: Tool[] = [
  {
    name: 'list_batches',
    description: 'List the most recent Instagram Reel batches uploaded on diez.gg/upload (newest first) with a status summary.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => text((await listBatches()).map(b => ({
      batchId: b.id, name: b.name, videos: b.items.length,
      statuses: b.items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.status]: (m[i.status] || 0) + 1 }), {}),
      createdUK: formatLondon(b.createdAt),
    }))),
  },
  {
    name: 'get_batch',
    description: 'Get one batch: tag block, and for every video its position, file name, caption, main-feed/trial mode, status and UK go-live time.',
    inputSchema: { type: 'object', properties: { batchId: { type: 'string' } }, required: ['batchId'] },
    run: async (a) => {
      const b = await getBatch(String(a.batchId));
      return b ? text(describeBatch(b)) : fail('Batch not found');
    },
  },
  {
    name: 'list_tag_presets',
    description: 'List the saved tag sets (e.g. GTA, Call of Duty).',
    inputSchema: { type: 'object', properties: {} },
    run: async () => text(await getPresets()),
  },
  {
    name: 'save_tag_preset',
    description: 'Create or update a saved tag set by name. Same name overwrites.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, tags: { type: 'string', description: 'e.g. "#gta6 #gta6money #fyp"' } }, required: ['name', 'tags'] },
    run: async (a) => {
      const p = z.object({ name: z.string().min(1).max(40), tags: z.string().max(2000) }).safeParse(a);
      return p.success ? text(await savePreset(p.data)) : fail('name and tags are required');
    },
  },
  {
    name: 'set_batch_tags',
    description: 'Set the tag block appended to every caption in a batch — either from a saved tag set (presetName) or with literal text (tags).',
    inputSchema: { type: 'object', properties: { batchId: { type: 'string' }, presetName: { type: 'string' }, tags: { type: 'string' } }, required: ['batchId'] },
    run: async (a) => {
      let tags: string | undefined = typeof a.tags === 'string' ? a.tags : undefined;
      let presetId: string | undefined;
      if (a.presetName) {
        const p = (await getPresets()).find(x => x.name.toLowerCase() === String(a.presetName).toLowerCase());
        if (!p) return fail(`No tag set called "${a.presetName}"`);
        tags = p.tags; presetId = p.id;
      }
      if (tags === undefined) return fail('Provide presetName or tags');
      const b = await patchBatch(String(a.batchId), { tags, presetId });
      return b ? text(describeBatch(b)) : fail('Batch not found');
    },
  },
  {
    name: 'set_captions',
    description: 'Set the description (1–2 lines, no hashtags — tags are added automatically) for videos in a batch, by position (1 = first). Use this after writing caption variations in chat. Does not post anything. Videos that are already scheduled or published are left alone.',
    inputSchema: {
      type: 'object',
      properties: {
        batchId: { type: 'string' },
        captions: { type: 'array', items: { type: 'object', properties: { position: { type: 'number' }, description: { type: 'string' } }, required: ['position', 'description'] } },
      },
      required: ['batchId', 'captions'],
    },
    run: async (a) => {
      const p = z.object({ batchId: z.string(), captions: z.array(z.object({ position: z.number().int().min(1), description: z.string().min(1).max(1500) })).min(1).max(30) }).safeParse(a);
      if (!p.success) return fail('Invalid captions');
      const b = await getBatch(p.data.batchId);
      if (!b) return fail('Batch not found');
      const skipped: number[] = [];
      for (const c of p.data.captions) {
        const it = b.items[c.position - 1];
        if (!it) return fail(`No video at position ${c.position}`);
        if (it.status === 'scheduled' || it.status === 'published') { skipped.push(c.position); continue; }
        await patchItem(it.id, { description: c.description.trim() });
      }
      const fresh = (await getBatch(b.id))!;
      return text({ ...describeBatch(fresh), skippedBecauseScheduledOrPublished: skipped });
    },
  },
  {
    name: 'schedule_batch',
    description:
      'Schedule every video in a batch to post to Instagram. startAt is UK time "YYYY-MM-DD HH:mm" (24h). gapMinutes is the spacing between videos. ' +
      'firstMode/restMode: "feed" = main feed Reel, "trial" = trial Reel (shown to non-followers first). ' +
      'ALWAYS call first with dryRun=true, show the user the captions and exact UK times, and only call again with dryRun=false after they confirm.',
    inputSchema: {
      type: 'object',
      properties: {
        batchId: { type: 'string' },
        startAt: { type: 'string', description: 'UK time, e.g. "2026-12-14 20:00"' },
        gapMinutes: { type: 'number' },
        firstMode: { type: 'string', enum: ['feed', 'trial'] },
        restMode: { type: 'string', enum: ['feed', 'trial'] },
        dryRun: { type: 'boolean', description: 'true = only preview the schedule' },
      },
      required: ['batchId', 'startAt', 'gapMinutes', 'dryRun'],
    },
    run: async (a) => {
      const p = z.object({
        batchId: z.string(), startAt: z.string(), gapMinutes: z.number().min(0).max(1440),
        firstMode: Mode.default('feed'), restMode: Mode.default('trial'), dryRun: z.boolean(),
      }).safeParse(a);
      if (!p.success) return fail('Invalid input');
      try {
        const plan = await scheduleBatch(p.data.batchId, {
          startAt: parseLondon(p.data.startAt), gapMinutes: p.data.gapMinutes,
          firstMode: p.data.firstMode, restMode: p.data.restMode, dryRun: p.data.dryRun,
        });
        const b = (await getBatch(p.data.batchId))!;
        return text({
          dryRun: p.data.dryRun,
          note: p.data.dryRun ? 'Preview only — nothing scheduled yet. Confirm with the user, then call again with dryRun=false.' : 'Scheduled.',
          videos: plan.map(x => ({ position: x.order + 1, file: x.fileName, mode: x.mode, goesLiveUK: formatLondon(x.scheduledAt), caption: buildCaption({ description: x.description }, b) })),
        });
      } catch (e: any) { return fail(e?.message || 'Failed'); }
    },
  },
  {
    name: 'cancel_batch',
    description: 'Cancel all scheduled (not yet posted) videos in a batch. They go back to drafts.',
    inputSchema: { type: 'object', properties: { batchId: { type: 'string' } }, required: ['batchId'] },
    run: async (a) => {
      try { await cancelBatch(String(a.batchId)); } catch (e: any) { return fail(e?.message || 'Failed'); }
      return text(describeBatch((await getBatch(String(a.batchId)))!));
    },
  },
  {
    name: 'cancel_item',
    description: 'Cancel one scheduled video (by itemId from get_batch). It goes back to draft.',
    inputSchema: { type: 'object', properties: { itemId: { type: 'string' } }, required: ['itemId'] },
    run: async (a) => {
      const it = await cancelItem(String(a.itemId));
      return it ? text({ itemId: it.id, status: it.status }) : fail('Item not found');
    },
  },
];
