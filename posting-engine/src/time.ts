// Times are typed and shown in Spanish time, stored as UTC milliseconds.
const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** UTC ms -> "2026-12-20T18:00" Spanish wall clock. */
export function toSpain(ms: number): string {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The default posting times, Spain (15:00 to 23:00 in the UK). In order within one calendar day. */
export const PEAK_HOURS = [0, 16, 18, 20, 22];

/** The next n peak times from `from` on, leaving out those already taken. */
export function peakTimes(from: number, n: number, taken: number[] = []): number[] {
  const busy = new Set(taken), out: number[] = [];
  for (let day = Date.parse(`${toSpain(from).slice(0, 10)}T00:00Z`); out.length < n; day += 86_400_000) {
    for (const h of PEAK_HOURS) {
      const t = parseSpain(`${new Date(day).toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:00`);
      if (t >= from && !busy.has(t) && out.length < n) out.push(t);
    }
  }
  return out;
}

/** "2026-12-20T18:00" Spanish wall clock -> UTC ms. Throws on a time the spring clock change skips. */
export function parseSpain(s: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) throw new Error('Pick a date and time.');
  const wall = Date.parse(`${s}:00Z`);
  // Spain is UTC+1 or UTC+2: try both. Summer time first, so a repeated autumn hour means its first occurrence.
  for (const offset of [7_200_000, 3_600_000]) if (toSpain(wall - offset) === s) return wall - offset;
  throw new Error(`${s.replace('T', ' ')} doesn't exist in Spain: the clocks change then.`);
}
