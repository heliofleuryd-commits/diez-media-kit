import { NextResponse } from 'next/server';
import { verifyCover } from '@/lib/mcpAuth';
import { studio, StudioError } from '@/lib/studio';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Saves one cover in Drive. The signed link from the connector's cover_upload_link says for which video. */
export async function POST(req: Request) {
  const link = await verifyCover(new URL(req.url).searchParams.get('t') || '');
  if (!link) return NextResponse.json({ error: 'This link has expired. Ask for a new one.' }, { status: 401 });
  if (Number(req.headers.get('content-length') || 0) > 4e6) return NextResponse.json({ error: 'The cover is over 4 MB.' }, { status: 413 });
  const jpg = new Uint8Array(await req.arrayBuffer());
  if (jpg.length > 4e6 || jpg[0] !== 0xff || jpg[1] !== 0xd8) return NextResponse.json({ error: 'That is not a JPG under 4 MB.' }, { status: 400 });
  try { return NextResponse.json(await studio(link.channel, `cover?id=${encodeURIComponent(link.file)}`, jpg)); }
  catch (e) { return NextResponse.json({ error: e instanceof StudioError ? e.message : 'Something broke on diez.gg.' }, { status: 502 }); }
}
