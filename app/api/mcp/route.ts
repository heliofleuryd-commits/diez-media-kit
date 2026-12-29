import { NextResponse } from 'next/server';
import { getOrigin, verifyBearer } from '@/lib/mcpAuth';
import { TOOLS } from '@/lib/mcpTools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// MCP over Streamable HTTP (stateless, JSON responses). Added in Claude as a custom connector.
// Every request needs the OAuth bearer token issued after the admin-password approval.

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: any };

async function handle(msg: Rpc, origin: string) {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });

  switch (msg.method) {
    case 'initialize': {
      const wanted = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'diez-studio', version: '2.0.0' },
        instructions: 'Diez Studio (diez.gg/upload): schedules videos from Google Drive to Instagram, YouTube and Facebook, for the gaming and football channels. All times are Spanish. X and TikTok are not here. Never schedule, move or cancel anything the user has not asked for or agreed to.',
      });
    }
    case 'ping': return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ run: _, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === msg.params?.name);
      if (!tool) return error(-32602, `Unknown tool: ${msg.params?.name}`);
      try { return reply(await tool.run(msg.params?.arguments || {}, origin)); }
      catch (e: any) { return reply({ isError: true, content: [{ type: 'text', text: e?.message || 'Tool failed' }] }); }
    }
    default:
      return msg.id === undefined ? null : error(-32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(req: Request) {
  if (!(await verifyBearer(req))) {
    return new NextResponse(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer resource_metadata="${getOrigin(req)}/.well-known/oauth-protected-resource"`,
      },
    });
  }
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });

  const batch = Array.isArray(body);
  const out = (await Promise.all((batch ? body : [body]).map(m => handle(m, getOrigin(req))))).filter(Boolean);
  if (!out.length) return new NextResponse(null, { status: 202 }); // notifications only
  return NextResponse.json(batch ? out : out[0]);
}

export async function GET() {
  return new NextResponse('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
}
