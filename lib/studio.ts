// Talks to Diez Studio (posting-engine/) from the server, the way its own page does, so every check it makes applies here too.
// No key of its own: the engine accepts the admin login, and this site signs one for itself that lasts a week and never leaves the server.

import { signToken } from './auth';

export type Channel = 'gaming' | 'football';

const ENGINE = process.env.POSTING_ENGINE_URL || 'https://diez-posting-engine.diez-posting-engine.workers.dev';

/** refused: Diez Studio said no, so nothing was changed. Otherwise the answer got lost and it may have gone through. */
export class StudioError extends Error {
  constructor(message: string, readonly refused: boolean, readonly confirm = false) { super(message); }
}

let login: { token: string; until: number } | null = null; // The engine remembers a login for a minute, so keep using the same one
async function adminToken() {
  if (!process.env.ADMIN_JWT_SECRET && !process.env.ADMIN_PASSWORD) throw new StudioError('The admin login is not set up on diez.gg.', true);
  if (!login || login.until < Date.now()) login = { token: await signToken(), until: Date.now() + 24 * 3_600_000 };
  return login.token;
}

export async function studio<T = any>(channel: Channel, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Diez-From': 'chat', Cookie: `admin_token=${await adminToken()}; diez_space=${channel}` };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    headers['X-Diez'] = '1';
    if (body instanceof Uint8Array) { headers['Content-Type'] = 'image/jpeg'; payload = body as unknown as BodyInit; }
    else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  let res: Response;
  try {
    res = await fetch(`${ENGINE}/upload/api/${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body: payload, cache: 'no-store', signal: AbortSignal.timeout(50_000) });
  } catch { throw new StudioError('Diez Studio did not answer. Look at the queue before trying again: it may have gone through.', false); }
  const data = await res.json().catch(() => null) as any;
  if (!res.ok || !data) {
    const problems = Array.isArray(data?.problems) && data.problems.length ? data.problems.join('\n') : data?.error;
    throw new StudioError(problems || `Diez Studio answered ${res.status}.`, res.status >= 400 && res.status < 500, data?.confirm === true);
  }
  return data as T;
}
