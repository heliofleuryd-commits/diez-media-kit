import { NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Lets the scheduler behind diez.gg/upload (posting-engine/) accept the admin login. */
export async function GET() {
  // Without a configured secret, lib/auth signs with a publicly known default
  const configured = Boolean(process.env.ADMIN_JWT_SECRET || process.env.ADMIN_PASSWORD);
  const ok = configured && (await isAuthenticated());
  return NextResponse.json({ ok }, { status: ok ? 200 : 401, headers: { 'Cache-Control': 'no-store' } });
}
