import { NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';
import { deleteBatch, getBatch } from '@/lib/batches';

export const dynamic = 'force-dynamic';

export async function GET(_: Request, { params }: { params: { id: string } }) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const batch = await getBatch(params.id);
  return batch ? NextResponse.json({ batch }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
}

export async function DELETE(_: Request, { params }: { params: { id: string } }) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    await deleteBatch(params.id);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Delete failed' }, { status: 400 });
  }
}
