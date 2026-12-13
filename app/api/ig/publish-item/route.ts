import { NextResponse } from 'next/server';
import { markFailed, runStep, verifyQstash } from '@/lib/scheduler';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Called by QStash at the scheduled time. Not behind the admin cookie — it is
// authenticated by QStash's request signature instead.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await verifyQstash(req, raw))) return NextResponse.json({ error: 'Bad signature' }, { status: 401 });

  let body: { itemId?: string; action?: 'prepare' | 'publish' };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: 'Bad body' }, { status: 400 }); }
  if (!body.itemId || (body.action !== 'prepare' && body.action !== 'publish')) {
    return NextResponse.json({ error: 'Bad body' }, { status: 400 });
  }

  const r = await runStep(body.itemId, body.action);
  if (r.ok) return NextResponse.json({ ok: true, note: r.note });

  // Retryable → non-2xx makes QStash retry with backoff. Otherwise record the failure and stop.
  if (r.retry) return NextResponse.json({ error: r.error }, { status: 503 });
  // A failed "prepare" isn't fatal: "publish" will try to create the container again.
  if (body.action === 'publish') await markFailed(body.itemId, r.error);
  return NextResponse.json({ ok: false, error: r.error });
}
