import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthenticated } from '@/lib/auth';
import { getBatch } from '@/lib/batches';
import { cancelBatch, scheduleBatch } from '@/lib/scheduler';
import { parseLondon } from '@/lib/time';

export const dynamic = 'force-dynamic';

const Body = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('schedule'),
    batchId: z.string(),
    startAt: z.string(),                       // UK wall-clock "YYYY-MM-DDTHH:mm" or ISO with offset
    gapMinutes: z.number().min(0).max(1440),
    firstMode: z.enum(['feed', 'trial']).default('feed'),
    restMode: z.enum(['feed', 'trial']).default('trial'),
  }),
  z.object({ action: z.literal('cancel'), batchId: z.string() }),
]);

export async function POST(req: Request) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const b = parsed.data;
  try {
    if (b.action === 'cancel') await cancelBatch(b.batchId);
    else await scheduleBatch(b.batchId, {
      startAt: parseLondon(b.startAt), gapMinutes: b.gapMinutes, firstMode: b.firstMode, restMode: b.restMode,
    });
    return NextResponse.json({ batch: await getBatch(b.batchId) });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Failed' }, { status: 400 });
  }
}
