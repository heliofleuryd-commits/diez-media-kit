// Keeps the database under the free plan's 5 million rows read a day. Going over stops posting until midnight UTC, so the last part
// of the day's allowance is kept for posting: looking at the queue and scheduling from chat stop first, then the page.
import { home, type Run } from './env.ts';

export const READS_A_DAY = 5_000_000;
const CHAT_STOPS = 3_500_000, PAGE_STOPS = 4_250_000;
const day = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Adds what these runs read to today's count. Gaming and football share one allowance, so the count lives on the gaming side. */
export async function countReads(...runs: Run[]) {
  const n = runs.reduce((a, r) => a + r.read, 0);
  if (!n) return;
  for (const r of runs) r.read = 0;
  await home(runs[0]).exec(`INSERT INTO settings (key, value) VALUES ('reads', ?1 || ':' || ?2) ON CONFLICT(key) DO UPDATE
    SET value = ?1 || ':' || (?2 + CASE WHEN substr(value, 1, 10) = ?1 THEN CAST(substr(value, 12) AS INTEGER) ELSE 0 END)`, day(runs[0].now), n + 4);
}

export async function readsToday(run: Run) {
  const [on, n] = ((await home(run).first<{ value: string }>("SELECT value FROM settings WHERE key = 'reads'"))?.value ?? '').split(':');
  return on === day(run.now) ? Number(n) || 0 : 0;
}

/** What reads a lot. Cancelling or moving a post, and everything that posts, always works. */
const HEAVY = new Set(['GET state', 'GET queue', 'GET earlier', 'GET stats', 'GET bank', 'GET folder', 'POST schedule', 'POST youtube-schedule']);
export const mustRest = async (run: Run, route: string, chat: boolean) => HEAVY.has(route) && await readsToday(run) >= (chat ? CHAT_STOPS : PAGE_STOPS);
