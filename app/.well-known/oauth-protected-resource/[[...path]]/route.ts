import { NextResponse } from 'next/server';
import { getOrigin } from '@/lib/mcpAuth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const o = getOrigin(req);
  return NextResponse.json({ resource: `${o}/api/mcp`, authorization_servers: [o], bearer_methods_supported: ['header'] });
}
