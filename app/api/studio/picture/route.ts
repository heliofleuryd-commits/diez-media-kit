import { NextResponse } from 'next/server';
import { verifyPicture } from '@/lib/mcpAuth';
import { studio, StudioError } from '@/lib/studio';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Saves one picture for X or Facebook in Drive. The signed link comes from the connector's picture_upload_link. */
export async function POST(req: Request) {
  const q = new URL(req.url).searchParams;
  if (!await verifyPicture(q.get('t') || '')) return NextResponse.json({ error: 'This link has expired. Ask for a new one.' }, { status: 401 });
  if (Number(req.headers.get('content-length') || 0) > 4e6) return NextResponse.json({ error: 'The picture is over 4 MB.' }, { status: 413 });
  const bytes = new Uint8Array(await req.arrayBuffer());
  const ok = (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x89 && bytes[1] === 0x50);
  if (!ok || bytes.length > 4e6) return NextResponse.json({ error: 'That is not a JPG or PNG under 4 MB.' }, { status: 400 });
  try { return NextResponse.json(await studio('gaming', `picture?name=${encodeURIComponent((q.get('name') || 'picture').slice(0, 120))}`, bytes)); }
  catch (e) { return NextResponse.json({ error: e instanceof StudioError ? e.message : 'Something broke on diez.gg.' }, { status: 502 }); }
}
