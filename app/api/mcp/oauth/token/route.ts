import { NextResponse } from 'next/server';
import { issueTokens, pkceOk, verifyClient, verifyCode, verifyRefresh } from '@/lib/mcpAuth';

export const dynamic = 'force-dynamic';

const err = (error: string, status = 400) => NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
  const ct = req.headers.get('content-type') || '';
  const p: Record<string, string> = ct.includes('json')
    ? Object.fromEntries(Object.entries(await req.json().catch(() => ({}))).map(([k, v]) => [k, String(v)]))
    : Object.fromEntries(Array.from((await req.formData()).entries()).map(([k, v]) => [k, String(v)]));

  if (p.grant_type === 'authorization_code') {
    const code = await verifyCode(p.code || '');
    if (!code || code.client_id !== p.client_id || code.redirect_uri !== p.redirect_uri) return err('invalid_grant');
    if (!p.code_verifier || !pkceOk(p.code_verifier, code.code_challenge)) return err('invalid_grant');
    if (!(await verifyClient(p.client_id))) return err('invalid_client', 401);
    return NextResponse.json(await issueTokens(code.client_id), { headers: { 'Cache-Control': 'no-store' } });
  }

  if (p.grant_type === 'refresh_token') {
    const r = await verifyRefresh(p.refresh_token || '');
    if (!r || (p.client_id && r.client_id !== p.client_id)) return err('invalid_grant');
    return NextResponse.json(await issueTokens(r.client_id), { headers: { 'Cache-Control': 'no-store' } });
  }
  return err('unsupported_grant_type');
}
