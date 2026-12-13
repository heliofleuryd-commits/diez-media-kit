import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthenticated } from '@/lib/auth';
import { deletePreset, getPresets, savePreset } from '@/lib/batches';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ presets: await getPresets() });
}

const Save = z.object({ id: z.string().optional(), name: z.string().min(1).max(40), tags: z.string().max(2000) });

export async function POST(req: Request) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = Save.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Name and tags required' }, { status: 400 });
  return NextResponse.json({ presets: await savePreset(parsed.data) });
}

export async function DELETE(req: Request) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await req.json().catch(() => ({}));
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
  return NextResponse.json({ presets: await deletePreset(String(id)) });
}
