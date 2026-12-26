import { NextRequest, NextResponse } from 'next/server';
import { recordVisit } from '@/lib/growVisits';

// At most 30 counts per address per minute
const tries = new Map<string, { count: number; resetAt: number }>();
function limited(ip: string) {
  const now = Date.now(), t = tries.get(ip);
  if (!t || now > t.resetAt) { tries.set(ip, { count: 1, resetAt: now + 60_000 }); return false; }
  return ++t.count > 30;
}

/** The grow page calls this once when it opens, with where the visitor came from. No cookies. */
export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (limited(ip)) return new NextResponse(null, { status: 204 });
  const b = await req.json().catch(() => null) as { source?: unknown } | null;
  await recordVisit({ source: b?.source, ip, userAgent: req.headers.get('user-agent') ?? '' })
    .catch(e => console.error('grow visit not counted', e));
  return new NextResponse(null, { status: 204 });
}
