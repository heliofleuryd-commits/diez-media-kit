import { NextResponse } from 'next/server';
import { redirectAllowed, signClient } from '@/lib/mcpAuth';

export const dynamic = 'force-dynamic';

// Dynamic client registration. Registering grants nothing: every login still needs the admin password.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const uris: string[] = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5 || !uris.every(redirectAllowed)) {
    return NextResponse.json({ error: 'invalid_redirect_uri' }, { status: 400 });
  }
  const client_id = await signClient(uris, typeof body.client_name === 'string' ? body.client_name.slice(0, 60) : undefined);
  return NextResponse.json({
    client_id, client_name: body.client_name, redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
  }, { status: 201 });
}
