// The slot grid: how Instagram's 50 places a day are used, and how many are left.
// The desktop app loads this same file, so both always count alike.
const DAY = 86_400_000;

/** Posts that would share a 24-hour stretch with one at t, in the busiest such stretch. `times` is sorted. */
function busiest(times, t) {
  const near = times.filter(x => x > t - DAY && x < t + DAY);
  let max = 0;
  for (const end of [t, ...near.filter(x => x > t)]) max = Math.max(max, near.filter(x => x > end - DAY && x <= end).length);
  return max;
}

/**
 * One row per day. posts: { t, day, kind: 'trial' | 'repost' | 'new' }, days: { day, open, end } in UTC ms, open being the first posting hour.
 * free: places that can still be used that day. held: places the day has left, but that posts of the evening before or the day after
 * keep closed, because the limit counts any 24 hours. trial + repost + new + free + held is the limit. from: when the first one opens.
 */
export function slotGrid(posts, days, now, limit) {
  const all = posts.map(p => p.t).sort((a, b) => a - b);
  return days.map(({ day, open, end }) => {
    const mine = posts.filter(p => p.day === day), n = kind => mine.filter(p => p.kind === kind).length, left = Math.max(limit - mine.length, 0);
    const start = Math.max(open, now), times = all.filter(t => t > open - 2 * DAY && t < end + DAY);
    let free = 0, from = null;
    // A place only opens when a post turns 24 hours old. Filling each one as early as possible fits the most.
    for (const t of [...new Set([start, ...times.map(x => x + DAY)])].filter(t => t >= start && t < end).sort((a, b) => a - b)) {
      const room = Math.min(limit - busiest(times, t), left - free);
      if (room <= 0) continue;
      from ??= t; free += room;
      times.push(...Array(room).fill(t)); times.sort((a, b) => a - b);
    }
    return { day, trial: n('trial'), repost: n('repost'), new: n('new'), free, held: left - free, from: from !== null && from > start ? from : null };
  });
}

/** What a post is, the same everywhere: a trial reel, a repost ("AMG 3 RE.mp4", "BAGGIO RE.mp4", or queued with "post again", whatever the file is called), or a new video. */
export const kindOf = p => p.trial ? 'trial' : p.again || /\S\s+(re|remake)\.[^.]+$/i.test(p.file_name) ? 'repost' : 'new';

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const wall = ms => { const p = Object.fromEntries(clock.formatToParts(ms).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
const utc = s => { const ms = Date.parse(`${s}:00Z`); return ms - (Date.parse(`${wall(ms)}:00Z`) - ms); };
const nextDay = (day, n) => new Date(Date.parse(`${day}T12:00Z`) + n * DAY).toISOString().slice(0, 10);
const FIRST_HOUR = '10:00'; // The day's first posts
const COUNTS = ['scheduled', 'preparing', 'ready', 'publishing', 'posted'];

/** The grid from today on, straight from Instagram's rows in the database, each day with its posts in order. */
export function slotRows(rows, now, limit, count = 15) {
  const today = wall(now).slice(0, 10);
  const posts = rows.filter(p => COUNTS.includes(p.status) && (p.published_at ?? p.due_at)).map(p => ({
    file: p.file_name, live: p.status === 'posted',
    t: p.published_at ?? Math.max(p.due_at, now), day: wall(p.published_at ?? p.due_at).slice(0, 10),
    kind: kindOf(p),
  })).sort((a, b) => a.t - b.t);
  const days = Array.from({ length: count }, (_, i) => nextDay(today, i)).map(day => ({ day, open: utc(`${day}T${FIRST_HOUR}`), end: utc(`${nextDay(day, 1)}T00:00`) }));
  return slotGrid(posts, days, now, limit).map(r => ({ ...r, posts: posts.filter(p => p.day === r.day) }));
}
