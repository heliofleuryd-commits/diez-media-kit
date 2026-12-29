import { NextResponse } from 'next/server';
import { passwordOk, recordFailure, signCode, tooManyAttempts, verifyClient } from '@/lib/mcpAuth';

export const dynamic = 'force-dynamic';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function page(params: Record<string, string>, error?: string, clientName?: string) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return new NextResponse(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to diez.gg</title>
<style>body{font-family:system-ui,sans-serif;background:#09090b;color:#fafafa;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
form{background:#111113;border:1px solid #27272a;border-radius:16px;padding:32px;width:min(360px,90vw)}h1{font-size:18px;margin:0 0 6px}p{color:#a1a1aa;font-size:13px;margin:0 0 20px}
input[type=password]{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #3f3f46;background:#18181b;color:#fff;font-size:15px}
button{margin-top:14px;width:100%;padding:12px;border:0;border-radius:10px;background:#00e5ff;color:#000;font-weight:700;font-size:15px;cursor:pointer}.e{color:#f87171;font-size:13px;margin-top:10px}</style></head>
<body><form method="post"><h1>Connect ${esc(clientName || 'Claude')} to diez.gg</h1><p>This lets Claude see your Diez Studio queue and schedule, move and cancel posts for gaming and football. Enter your admin password to approve.</p>
${hidden}<input type="password" name="password" placeholder="Admin password" autofocus required>${error ? `<div class="e">${esc(error)}</div>` : ''}<button>Approve</button></form></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
}

const FIELDS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type'] as const;

async function validate(p: Record<string, string>) {
  if (p.response_type !== 'code') return 'Unsupported response_type';
  if (p.code_challenge_method !== 'S256' || !p.code_challenge) return 'PKCE (S256) is required';
  const client = await verifyClient(p.client_id || '');
  if (!client) return 'Unknown client';
  if (!client.redirect_uris.includes(p.redirect_uri)) return 'redirect_uri does not match the registered client';
  return { name: client.name };
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const p = Object.fromEntries(FIELDS.map(f => [f, sp.get(f) || ''])) as Record<string, string>;
  const v = await validate(p);
  if (typeof v === 'string') return new NextResponse(v, { status: 400 });
  return page(p, undefined, v.name);
}

export async function POST(req: Request) {
  const form = await req.formData();
  const p = Object.fromEntries(FIELDS.map(f => [f, String(form.get(f) || '')])) as Record<string, string>;
  const v = await validate(p);
  if (typeof v === 'string') return new NextResponse(v, { status: 400 });

  if (await tooManyAttempts()) return page(p, 'Too many attempts. Try again in 15 minutes.', v.name);
  if (!passwordOk(String(form.get('password') || ''))) {
    await recordFailure();
    return page(p, 'Wrong password.', v.name);
  }

  const code = await signCode({ client_id: p.client_id, redirect_uri: p.redirect_uri, code_challenge: p.code_challenge });
  const url = new URL(p.redirect_uri);
  url.searchParams.set('code', code);
  if (p.state) url.searchParams.set('state', p.state);
  return NextResponse.redirect(url.toString(), 303);
}
