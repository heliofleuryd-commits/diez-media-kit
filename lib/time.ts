// UK-time helpers. Helio schedules in Europe/London; we store UTC milliseconds.

const TZ = 'Europe/London';

function londonOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** "2026-12-14T20:00" or "2026-12-14 20:00" as UK wall-clock → UTC ms. Strings with Z/offset are taken as-is. */
export function parseLondon(input: string): number {
  const s = input.trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s) && s.includes('T')) {
    const t = Date.parse(s);
    if (Number.isNaN(t)) throw new Error(`Invalid date: ${input}`);
    return t;
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error(`Invalid date "${input}" — use YYYY-MM-DD HH:mm (UK time)`);
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let utc = wall - londonOffsetMs(wall);
  utc = wall - londonOffsetMs(utc); // second pass settles DST edges
  return utc;
}

/** UTC ms → "Sun 14 Dec, 20:00" in UK time. */
export function formatLondon(utcMs: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => parts.find(p => p.type === t)?.value || '';
  return `${g('weekday')} ${g('day')} ${g('month')}, ${g('hour')}:${g('minute')}`;
}

/** UTC ms → value for <input type="datetime-local"> in UK time. */
export function toLondonInput(utcMs: number): string {
  const d = new Date(utcMs + londonOffsetMs(utcMs));
  return d.toISOString().slice(0, 16);
}
