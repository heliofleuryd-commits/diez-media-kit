import { NextRequest, NextResponse } from 'next/server';
import { addSignup, cleanEmail, saveAnswer, validEmail } from '@/lib/grow';

// At most 8 tries per address per minute
const tries = new Map<string, { count: number; resetAt: number }>();
function limited(ip: string) {
  const now = Date.now(), t = tries.get(ip);
  if (!t || now > t.resetAt) { tries.set(ip, { count: 1, resetAt: now + 60_000 }); return false; }
  return ++t.count > 8;
}
const ipOf = (req: NextRequest) =>
  req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

/** A new signup: first name, email, and a ticked consent box. */
export async function POST(req: NextRequest) {
  if (limited(ipOf(req))) return NextResponse.json({ error: 'Too many tries. Wait a minute.' }, { status: 429 });
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: 'Something went wrong. Try again.' }, { status: 400 });
  if (b.website) return NextResponse.json({ ok: true, id: 'x' }); // a field people never see: only bots fill it
  const email = cleanEmail(b.email);
  if (!String(b.firstName ?? '').trim()) return NextResponse.json({ error: 'Add your first name.' }, { status: 400 });
  if (!validEmail(email)) return NextResponse.json({ error: 'That email doesn\'t look right.' }, { status: 400 });
  if (b.consent !== true) return NextResponse.json({ error: 'Tick the box so I can email you.' }, { status: 400 });

  const signup = await addSignup({
    firstName: b.firstName, email, source: b.source,
    country: req.headers.get('x-vercel-ip-country') || '',
  }).catch(e => { console.error('grow signup not saved', e); return null; });
  if (!signup) return NextResponse.json({ error: 'Signups are closed for a moment. Try again soon.' }, { status: 503 });
  return NextResponse.json({ ok: true, id: signup.id });
}

/** The optional answer, sent after signing up. */
export async function PATCH(req: NextRequest) {
  if (limited(ipOf(req))) return NextResponse.json({ error: 'Too many tries. Wait a minute.' }, { status: 429 });
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  const ok = b ? await saveAnswer(cleanEmail(b.email), String(b.id ?? ''), b.answer).catch(() => false) : false;
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'That didn\'t save. Try again.' }, { status: 400 });
}
