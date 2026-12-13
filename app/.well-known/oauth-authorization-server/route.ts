import { NextResponse } from 'next/server';
import { getOrigin } from '@/lib/mcpAuth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const o = getOrigin(req);
  return NextResponse.json({
    issuer: o,
    authorization_endpoint: `${o}/api/mcp/oauth/authorize`,
    token_endpoint: `${o}/api/mcp/oauth/token`,
    registration_endpoint: `${o}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
}
