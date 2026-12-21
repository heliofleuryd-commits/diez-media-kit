// Times are typed and shown in UK time, stored as UTC milliseconds.
const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** UTC ms -> "2026-12-20T18:00" UK wall clock. */
export function toLondon(ms: number): string {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The default posting times, UK. */
export const PEAK_HOURS = [15, 17, 19, 21, 23];

/** The next n peak times from `from` on, leaving out those already taken. */
export function peakTimes(from: number, n: number, taken: number[] = []): number[] {
  const busy = new Set(taken), out: number[] = [];
  for (let day = Date.parse(`${toLondon(from).slice(0, 10)}T00:00Z`); out.length < n; day += 86_400_000) {
    for (const h of PEAK_HOURS) {
      const t = parseLondon(`${new Date(day).toISOString().slice(0, 10)}T${h}:00`);
      if (t >= from && !busy.has(t) && out.length < n) out.push(t);
    }
  }
  return out;
}

/** "2026-12-20T18:00" UK wall clock -> UTC ms. Throws on a time the spring clock change skips. */
export function parseLondon(s: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) throw new Error('Pick a date and time.');
  const wall = Date.parse(`${s}:00Z`);
  // UK is UTC+0 or UTC+1: try both. BST first, so a repeated autumn hour means its first occurrence.
  for (const offset of [3_600_000, 0]) if (toLondon(wall - offset) === s) return wall - offset;
  throw new Error(`${s.replace('T', ' ')} doesn't exist in the UK: the clocks change then.`);
}
