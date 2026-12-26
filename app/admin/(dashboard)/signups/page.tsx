'use client';

import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/app/components/ui';

interface Visits { today: number; week: number; weekSignups: number; bySource: { source: string; visitors: number; views: number; signups: number }[] }
const rate = (signups: number, visitors: number) => visitors ? `${(100 * signups / visitors).toFixed(signups && signups / visitors < 0.1 ? 1 : 0)}%` : '–';
interface Signup { id: string; firstName: string; email: string; answer: string; createdAt: number; source: string; country: string }

const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Madrid' });
const time = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });

export default function SignupsPage() {
  const [rows, setRows] = useState<Signup[] | null>(null);
  const [visits, setVisits] = useState<Visits | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');

  async function load() {
    try {
      const res = await fetch('/api/admin/signups', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setRows(data.signups); setVisits(data.visits ?? null); setError('');
    } catch { setError('The list did not load. Refresh the page.'); }
  }
  useEffect(() => { load(); }, []);

  async function remove(s: Signup) {
    if (!confirm(`Delete ${s.email} for good? Use this when someone asks to be removed.`)) return;
    const res = await fetch('/api/admin/signups', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: s.email }) });
    if (res.ok) load(); else setError('That did not delete. Try again.');
  }

  const all = rows ?? [];
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? all.filter(s => `${s.firstName} ${s.email} ${s.source} ${s.answer}`.toLowerCase().includes(n)) : all;
  }, [all, q]);
  const week = all.filter(s => s.createdAt > Date.now() - 7 * 864e5).length;
  const today = all.filter(s => day(s.createdAt) === day(Date.now())).length;
  const sources = useMemo(() => {
    const m = new Map<string, number>();
    all.forEach(s => m.set(s.source, (m.get(s.source) ?? 0) + 1));
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [all]);

  return (
    <div className="studio min-h-full flex flex-col">
      <PageHeader title="Signups" sub="Everyone who asked for the free course at diez.gg/grow">
        <a href="/api/admin/signups?format=csv" className="btn-primary">Export CSV</a>
      </PageHeader>
      <div className="p-5 sm:p-7 flex flex-col gap-5">
        {error && <p role="alert" className="panel p-4 text-[#b91c1c] font-semibold">{error}</p>}
        <div className="grid grid-cols-3 gap-3 max-w-xl">
          {[['Total', all.length], ['Last 7 days', week], ['Today', today]].map(([label, n]) => (
            <div key={label} className="panel p-4">
              <div className="text-xs font-semibold text-dim">{label}</div>
              <div className="text-2xl font-extrabold text-ink mt-1">{rows ? n : '…'}</div>
            </div>
          ))}
        </div>
        <div>
          <h2 className="text-sm font-bold text-ink">Visits to the page</h2>
          <p className="text-xs text-dim mt-0.5">One visitor is one person per day, counted without cookies. Counting started 26 Dec 2026.</p>
          <div className="grid grid-cols-3 gap-3 max-w-xl mt-3">
            {[['Visitors today', visits?.today], ['Visitors, last 7 days', visits?.week], ['Signup rate, last 7 days', visits ? rate(visits.weekSignups, visits.week) : undefined]].map(([label, n]) => (
              <div key={label as string} className="panel p-4">
                <div className="text-xs font-semibold text-dim">{label}</div>
                <div className="text-2xl font-extrabold text-ink mt-1">{n ?? '…'}</div>
              </div>
            ))}
          </div>
          {visits && visits.bySource.length > 0 && (
            <div className="panel overflow-x-auto mt-3 max-w-xl">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-dim border-b border-line">
                  <tr>{['Source, last 30 days', 'Visitors', 'Page views', 'Signups', 'Rate'].map(h => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {visits.bySource.map(s => (
                    <tr key={s.source} className="border-b border-line last:border-0">
                      <td className="px-4 py-2.5 font-semibold text-ink">{s.source}</td>
                      <td className="px-4 py-2.5 text-ink">{s.visitors}</td>
                      <td className="px-4 py-2.5 text-dim">{s.views}</td>
                      <td className="px-4 py-2.5 text-ink">{s.signups}</td>
                      <td className="px-4 py-2.5 text-ink">{rate(s.signups, s.visitors)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {sources.length > 0 && (
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="text-dim font-semibold py-1">Came from:</span>
            {sources.map(([s, n]) => <span key={s} className="rounded-full bg-soft text-ink font-semibold px-3 py-1">{s} · {n}</span>)}
          </div>
        )}
        <input className="field max-w-sm" placeholder="Search name, email, source or answer" value={q} onChange={e => setQ(e.target.value)} aria-label="Search signups" />
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-dim border-b border-line">
              <tr>{['First name', 'Email', 'Signed up', 'Source', 'What\'s stopping them', ''].map(h => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map(s => (
                <tr key={s.id} className="border-b border-line last:border-0 align-top">
                  <td className="px-4 py-3 font-semibold text-ink">{s.firstName}</td>
                  <td className="px-4 py-3 text-ink">{s.email}</td>
                  <td className="px-4 py-3 text-dim whitespace-nowrap">{day(s.createdAt)}, {time(s.createdAt)}</td>
                  <td className="px-4 py-3 text-dim">{s.source}{s.country ? ` · ${s.country}` : ''}</td>
                  <td className="px-4 py-3 text-ink min-w-[14rem]">{s.answer || <span className="text-dim">No answer</span>}</td>
                  <td className="px-4 py-3 text-right"><button onClick={() => remove(s)} className="text-dim hover:text-[#b91c1c] font-semibold">Delete</button></td>
                </tr>
              ))}
              {rows && shown.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-dim">{all.length ? 'Nobody matches that search.' : 'No signups yet. They appear here the moment someone signs up.'}</td></tr>
              )}
              {!rows && !error && <tr><td colSpan={6} className="px-4 py-8 text-center text-dim">Loading…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
