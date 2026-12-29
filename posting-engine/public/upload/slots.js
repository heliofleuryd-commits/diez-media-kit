// The slot grid on Home: how Instagram's 50 places a day are used, and how many are left.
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
