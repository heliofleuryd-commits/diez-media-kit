import { NextRequest, NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';
import { cleanEmail, listSignups, removeSignup, toCsv } from '@/lib/grow';
import { cleanSource, listVisits, madridDay } from '@/lib/growVisits';

/** Visitors next to signups for the last 30 days, per source, so the signup rate can be read off. */
async function visitSummary(signups: { createdAt: number; source: string }[]) {
  const days = await listVisits(30).catch(() => []);
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, n) => a + n, 0);
  const today = madridDay(), weekFrom = madridDay(Date.now() - 6 * 864e5), monthFrom = madridDay(Date.now() - 29 * 864e5);
  const by = new Map<string, { source: string; visitors: number; views: number; signups: number }>();
  const row = (s: string) => { if (!by.has(s)) by.set(s, { source: s, visitors: 0, views: 0, signups: 0 }); return by.get(s)!; };
  days.forEach(d => {
    Object.entries(d.visitors).forEach(([s, n]) => { row(s).visitors += n; });
    Object.entries(d.views).forEach(([s, n]) => { row(s).views += n; });
  });
  const recent = signups.filter(s => madridDay(s.createdAt) >= monthFrom);
  recent.forEach(s => { row(cleanSource(s.source)).signups += 1; });
  return {
    today: sum(days.find(d => d.day === today)?.visitors ?? {}),
    week: days.filter(d => d.day >= weekFrom).reduce((a, d) => a + sum(d.visitors), 0),
    weekSignups: signups.filter(s => madridDay(s.createdAt) >= weekFrom).length,
    bySource: Array.from(by.values()).sort((a, b) => b.visitors - a.visitors || b.signups - a.signups),
  };
}

export const dynamic = 'force-dynamic';

/** Everyone who signed up at /grow. Add ?format=csv for a file to open in Excel or import elsewhere. */
export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const signups = await listSignups();
  if (req.nextUrl.searchParams.get('format') !== 'csv') return NextResponse.json({ signups, visits: await visitSummary(signups) });
  return new NextResponse('\ufeff' + toCsv(signups), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="diez-grow-signups-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}

/** Removes one person, for when they ask to be deleted. */
export async function DELETE(req: NextRequest) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => null) as { email?: string } | null;
  const email = cleanEmail(b?.email);
  if (!email) return NextResponse.json({ error: 'No email given.' }, { status: 400 });
  await removeSignup(email);
  return NextResponse.json({ ok: true });
}
