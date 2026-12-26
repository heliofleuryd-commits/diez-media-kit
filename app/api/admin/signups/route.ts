import { NextRequest, NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';
import { cleanEmail, listSignups, removeSignup, toCsv } from '@/lib/grow';

export const dynamic = 'force-dynamic';

/** Everyone who signed up at /grow. Add ?format=csv for a file to open in Excel or import elsewhere. */
export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const signups = await listSignups();
  if (req.nextUrl.searchParams.get('format') !== 'csv') return NextResponse.json({ signups });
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
