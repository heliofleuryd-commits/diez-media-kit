import { NextResponse } from 'next/server';
import { getItem } from '@/lib/batches';
import { markFailed, verifyQstash } from '@/lib/scheduler';

export const dynamic = 'force-dynamic';

// QStash calls this when it has run out of retries for a message.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await verifyQstash(req, raw))) return NextResponse.json({ error: 'Bad signature' }, { status: 401 });
  try {
    const cb = JSON.parse(raw) as { body?: string; status?: number };
    const original = JSON.parse(Buffer.from(cb.body || '', 'base64').toString('utf8')) as { itemId?: string; action?: string };
    if (original.itemId && original.action === 'publish') {
      const it = await getItem(original.itemId);
      if (it?.status === 'scheduled') await markFailed(original.itemId, 'Gave up after repeated retries (Instagram was not ready or unreachable)');
    }
  } catch {}
  return NextResponse.json({ ok: true });
}
