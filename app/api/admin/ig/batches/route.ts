import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthenticated } from '@/lib/auth';
import { listBatches, saveBatch } from '@/lib/batches';

export const dynamic = 'force-dynamic';

const Body = z.object({
  id: z.string().optional(),
  name: z.string().max(80).optional(),
  presetId: z.string().optional(),
  tags: z.string().max(2000).default(''),
  items: z.array(z.object({
    id: z.string().optional(),
    fileName: z.string().max(200),
    size: z.number().max(300 * 1024 * 1024),
    blobUrl: z.string().url().refine(u => u.includes('.blob.vercel-storage.com'), 'Must be a Vercel Blob URL'),
    description: z.string().max(1500),
    mode: z.enum(['feed', 'trial']),
  })).min(1).max(30),
});

export async function GET() {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ batches: await listBatches() });
}

// Create or update a batch (items without id are new; missing ones are removed).
export async function POST(req: Request) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid input' }, { status: 400 });
  try {
    return NextResponse.json({ batch: await saveBatch(parsed.data) });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Save failed' }, { status: 400 });
  }
}
