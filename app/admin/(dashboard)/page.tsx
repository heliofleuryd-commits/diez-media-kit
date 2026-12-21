'use client';
import { useCallback, useEffect, useState } from 'react';
import { EmptyState, PageHeader, Segmented } from '@/app/components/ui';
import { Icon } from '@/app/components/ui/icons';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Summary {
  uniqueAllTime: number; uniqueHomeAllTime: number; uniqueLoadoutsAllTime: number;
  unique7d: number; unique30d: number;
  homeUnique7d: number; homeUnique30d: number;
  loadoutsUnique7d: number; loadoutsUnique30d: number;
  views7d: number; views30d: number;
  homeViews7d: number; homeViews30d: number;
  loadoutsViews7d: number; loadoutsViews30d: number;
  newVisitors30d: number; returningVisitors30d: number;
  avgDurationAll: number; avgDurationHome: number; avgDurationLoadouts: number;
  ctaClicks7d: number; ctaClicks30d: number;
}
interface AnalyticsData {
  summary: Summary;
  dailyViews: Record<string, number>;
  dailyViewsHome: Record<string, number>;
  dailyViewsLoadouts: Record<string, number>;
  dailyUniques: Record<string, number>;
  dailyUniquesHome: Record<string, number>;
  dailyUniquesLoadouts: Record<string, number>;
  topReferrers: { referrer: string; count: number }[];
  topCountries: { country: string; count: number }[];
  deviceCounts: Record<string, number>;
  ctaCounts: Record<string, number>;
  recentVisitors: { timestamp: number; country: string; device: string; referrer: string; path: string; isNew: boolean }[];
}

type Win = '7d' | '30d';
type PageTab = 'all' | 'home' | 'loadouts';
type Metric = 'views' | 'uniques';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDuration(s: number) {
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

const names = new Intl.DisplayNames('en-GB', { type: 'region' });
function country(code: string) {
  try { return (code?.length === 2 && names.of(code.toUpperCase())) || 'Unknown'; } catch { return 'Unknown'; }
}

// ─── Pieces ───────────────────────────────────────────────────────────────────

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** One bar per day. Point at a day, or move to it with the arrow keys, to read its number. */
function DailyChart({ data, unit }: { data: Record<string, number>; unit: string }) {
  const days = Object.entries(data);
  const [at, setAt] = useState<number | null>(null);
  const max = Math.max(...days.map(([, v]) => v), 1), total = days.reduce((n, [, v]) => n + v, 0);
  const shown = at !== null ? days[at] : null;
  return (
    <div>
      <p className="text-sm text-dim mb-4" aria-live="polite">
        <strong className="text-2xl font-extrabold text-ink tabular-nums">{(shown ? shown[1] : total).toLocaleString()}</strong>{' '}
        {unit} {shown ? `on ${day(shown[0])}` : `added up over ${days.length} days`}
      </p>
      <div className="flex items-stretch h-44 border-b border-line" role="group" aria-label={`${unit} per day`} tabIndex={0}
        onMouseLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={e => {
          const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (step) { e.preventDefault(); setAt(i => Math.min(days.length - 1, Math.max(0, (i ?? days.length - (step > 0 ? 1 : 0)) + step))); }
        }}>
        {days.map(([d, n], i) => (
          <div key={d} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)} className="flex-1 flex items-end px-px sm:px-0.5">
            <div className="w-full rounded-t transition-colors" style={{ height: `${n / max * 100}%`, minHeight: n ? 3 : 0, background: at === null || at === i ? '#7c3aed' : '#cdbcf5' }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-dim mt-2">
        <span>{days[0] && day(days[0][0])}</span><span>{days.length > 2 && day(days[Math.floor(days.length / 2)][0])}</span><span>Today</span>
      </div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div className="panel p-5">
      <p className="text-sm text-dim">{label}</p>
      <p className="text-3xl font-extrabold tracking-tight tabular-nums mt-1">{typeof value === 'number' ? value.toLocaleString() : value}</p>
      {note && <p className="text-xs text-dim mt-1">{note}</p>}
    </div>
  );
}

function Ranked({ title, rows, empty }: { title: string; rows: { label: string; value: number; note?: string }[]; empty: string }) {
  const max = Math.max(...rows.map(r => r.value), 1);
  return (
    <section className="panel p-5">
      <h2 className="font-bold mb-4">{title}</h2>
      {!rows.length && <p className="text-sm text-dim">{empty}</p>}
      <ul className="space-y-3.5">
        {rows.map(r => (
          <li key={r.label}>
            <div className="flex justify-between gap-3 text-sm mb-1.5">
              <span className="truncate">{r.label}</span>
              <span className="font-bold tabular-nums whitespace-nowrap">{r.value.toLocaleString()}{r.note && <span className="font-medium text-dim"> {r.note}</span>}</span>
            </div>
            <div className="h-2 rounded-full bg-soft overflow-hidden"><div className="h-full rounded-full bg-[#7c3aed]" style={{ width: `${r.value / max * 100}%` }} /></div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const CTA: Record<string, string> = { temu: '£0 Temu Haul', thunderpick: 'Thunderpick Loadouts', 'lets-talk': "Let's Talk", loadouts: 'All My Loadouts' };
const percent = (n: number, total: number) => `${total ? Math.round(n / total * 100) : 0}%`;

// ─── Dashboard ────────────────────────────────────────────────────────────────

export default function AdminDashboard() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<'storage' | 'load' | null>(null);
  const [win, setWin] = useState<Win>('30d');
  const [page, setPage] = useState<PageTab>('all');
  const [metric, setMetric] = useState<Metric>('uniques');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/analytics');
      if (r.status === 401) { window.location.href = '/admin/login'; return; }
      const d = await r.json();
      if (d.error) setProblem('storage'); else { setData(d); setProblem(null); }
    } catch { setProblem('load'); }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const s = data?.summary, week = win === '7d';
  const pick = <T,>(all: T, home: T, loadouts: T) => page === 'all' ? all : page === 'home' ? home : loadouts;
  const daily = data && (metric === 'uniques'
    ? pick(data.dailyUniques, data.dailyUniquesHome, data.dailyUniquesLoadouts)
    : pick(data.dailyViews, data.dailyViewsHome, data.dailyViewsLoadouts));
  const chart = daily && Object.fromEntries(Object.entries(daily).slice(week ? -7 : 0));
  const devices = Object.entries(data?.deviceCounts ?? {}).sort((a, b) => b[1] - a[1]);
  const allDevices = devices.reduce((n, [, v]) => n + v, 0);
  const known = s ? s.newVisitors30d + s.returningVisitors30d : 0;

  return (
    <>
      <PageHeader title="Analytics" sub="Who visits diez.gg">
        <Segmented label="Page" value={page} onChange={setPage} options={[{ value: 'all', label: 'All pages' }, { value: 'home', label: 'Home' }, { value: 'loadouts', label: 'Loadouts' }]} />
        <Segmented label="Period" value={win} onChange={setWin} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }]} />
        <button onClick={load} disabled={loading} className="btn-ghost"><Icon name="refresh" size={16} className={loading ? 'animate-spin' : ''} />Refresh</button>
      </PageHeader>

      <div className="max-w-6xl mx-auto px-5 sm:px-7 py-6 space-y-5">
        {loading && !data && <div className="grid grid-cols-2 lg:grid-cols-4 gap-4" aria-label="Loading">{[0, 1, 2, 3].map(i => <div key={i} className="panel h-28 animate-pulse" />)}</div>}
        {problem && !loading && (
          <EmptyState icon="chart" title={problem === 'storage' ? 'The visitor database is not connected' : "Couldn't load the numbers"}
            action={<button onClick={load} className="btn-primary">Try again</button>}>
            {problem === 'storage' ? 'In Vercel, open this project, go to Storage, connect the Upstash KV database and redeploy.' : 'Check your internet connection.'}
          </EmptyState>
        )}

        {data && s && chart && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Visitors" value={week ? pick(s.unique7d, s.homeUnique7d, s.loadoutsUnique7d) : pick(s.unique30d, s.homeUnique30d, s.loadoutsUnique30d)}
                note={`${pick(s.uniqueAllTime, s.uniqueHomeAllTime, s.uniqueLoadoutsAllTime).toLocaleString()} all time`} />
              <Stat label="Page views" value={week ? pick(s.views7d, s.homeViews7d, s.loadoutsViews7d) : pick(s.views30d, s.homeViews30d, s.loadoutsViews30d)} />
              <Stat label="Time on page" value={pick(s.avgDurationAll, s.avgDurationHome, s.avgDurationLoadouts) ? fmtDuration(pick(s.avgDurationAll, s.avgDurationHome, s.avgDurationLoadouts)) : '0s'} note="Average, last 30 days" />
              <Stat label="Button clicks" value={week ? s.ctaClicks7d : s.ctaClicks30d} note="All pages" />
            </div>

            <section className="panel p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                <h2 className="font-bold">Day by day</h2>
                <Segmented label="Count" value={metric} onChange={setMetric} options={[{ value: 'uniques', label: 'Visitors' }, { value: 'views', label: 'Page views' }]} />
              </div>
              <DailyChart data={chart} unit={metric === 'uniques' ? 'daily visitors' : 'page views'} />
            </section>

            <p className="text-sm text-dim pt-2">The figures below cover all pages over the last 30 days.</p>
            <div className="grid md:grid-cols-2 gap-5">
              <Ranked title="Where they come from" empty="No visits yet" rows={data.topReferrers.map(r => ({ label: r.referrer, value: r.count }))} />
              <Ranked title="Countries" empty="No visits yet" rows={data.topCountries.map(c => ({ label: country(c.country), value: c.count }))} />
              <Ranked title="Buttons clicked" empty="No clicks yet" rows={Object.entries(data.ctaCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: CTA[k] ?? k, value: v }))} />
              <div className="space-y-5">
                <Ranked title="Devices" empty="No visits yet" rows={devices.map(([k, v]) => ({ label: k[0].toUpperCase() + k.slice(1), value: v, note: percent(v, allDevices) }))} />
                <Ranked title="New or returning" empty="No visits yet" rows={known ? [{ label: 'New', value: s.newVisitors30d, note: percent(s.newVisitors30d, known) }, { label: 'Returning', value: s.returningVisitors30d, note: percent(s.returningVisitors30d, known) }] : []} />
              </div>
            </div>

            <section className="panel p-5">
              <h2 className="font-bold mb-3">Latest visitors</h2>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-sm">
                  <thead><tr className="text-left text-dim border-b border-line">{['Time', 'Visitor', 'Page', 'Country', 'Device', 'Came from'].map(t => <th key={t} className="font-semibold pb-2.5 pr-4">{t}</th>)}</tr></thead>
                  <tbody>
                    {!data.recentVisitors.length && <tr><td colSpan={6} className="py-5 text-dim">No visitors yet</td></tr>}
                    {data.recentVisitors.map((v, i) => (
                      <tr key={i} className="border-b border-line last:border-0">
                        <td className="py-2.5 pr-4 whitespace-nowrap tabular-nums">{new Date(v.timestamp).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="pr-4"><span className={`px-2 py-0.5 rounded-md text-xs font-semibold ${v.isNew ? 'bg-violet-100 text-violet-800' : 'bg-soft text-dim'}`}>{v.isNew ? 'New' : 'Returning'}</span></td>
                        <td className="pr-4">{v.path || '/'}</td>
                        <td className="pr-4 whitespace-nowrap">{country(v.country)}</td>
                        <td className="pr-4 capitalize">{v.device}</td>
                        <td className="truncate max-w-[180px] text-dim">{v.referrer || 'Direct'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </>
  );
}
