'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { getDailySpend, addSpend, formatCost } from '@/lib/football/costTracker';
import { EmptyState, PageHeader, Segmented, Spend } from '@/app/components/ui';
import { Icon } from '@/app/components/ui/icons';
import { ShortsAnalysis } from './ShortsAnalysis';

interface Idea {
  rank: number;
  title: string;
  subject: string;
  hook: string;
  angle: string;
  source: 'current' | 'evergreen';
  relevance: 'HOT' | 'WARM' | 'TIMELESS';
}

const REL_STYLE: Record<string, string> = {
  HOT: 'bg-red-100 text-red-700 border-red-200',
  WARM: 'bg-amber-100 text-amber-700 border-amber-200',
  TIMELESS: 'bg-violet-100 text-violet-700 border-violet-200',
};

// ── Video Ideas tab ─────────────────────────────────────────────────────────
function VideoIdeas() {
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [cached, setCached] = useState(false);

  async function safeJson(res: Response) {
    const t = await res.text();
    try { return JSON.parse(t); } catch { return { ok: false, error: `Server returned invalid response (${res.status})` }; }
  }
  const apply = useCallback((d: any) => {
    setIdeas(d.ideas || []); setDate(d.date || null); setCached(!!d.cached);
    if (d.cost && !d.cached) addSpend(d.cost);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/football/video-ideas');
        const d = await safeJson(res);
        if (!cancelled && d.ok && d.ideas?.length) apply(d);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [apply]);

  async function generate() {
    setLoading(true); setError(null);
    try {
      const res = await fetch('/api/football/video-ideas', { method: 'POST' });
      const d = await safeJson(res);
      if (!d.ok) throw new Error(d.error || 'Failed');
      apply(d);
    } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setLoading(false); }
  }

  return (
    <div>
      {ideas.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 mb-5">
          <button onClick={generate} disabled={loading} className="btn-primary"><Icon name="refresh" className={loading ? 'animate-spin' : ''} />{loading ? 'Finding ideas…' : 'New ideas'}</button>
          {date && <span className="text-sm text-dim">{date}{cached ? ', saved' : ''}</span>}
        </div>
      )}

      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 mb-5"><p className="text-[13px] text-red-700 font-semibold">{error}</p></div>}

      {ideas.length === 0 && (
        <EmptyState icon="spark" title={loading ? 'Finding story ideas…' : 'Get story ideas'}
          action={<button onClick={generate} disabled={loading} className="btn-primary">{loading ? 'Looking…' : 'Get video ideas'}</button>}>
          Emotional football stories from right now and from history. Each one can go straight to the Emotional Storyteller.
        </EmptyState>
      )}

      <div className="grid xl:grid-cols-2 gap-4">
        {ideas.map(idea => {
          const topic = `${idea.subject} — ${idea.angle}`;
          return (
            <div key={idea.rank} className="panel p-5 flex flex-col items-start">
              <div className="flex items-center gap-2 flex-wrap mb-1">
                <span className={`text-xs font-bold px-1.5 py-0.5 rounded border ${REL_STYLE[idea.relevance] || REL_STYLE.TIMELESS}`}>{idea.relevance}</span>
                <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-soft text-dim">{idea.source === 'current' ? 'Current' : 'All-time'}</span>
                <span className="text-xs text-dim font-semibold">{idea.subject}</span>
              </div>
              <h3 className="font-bold text-lg text-ink leading-tight">{idea.title}</h3>
              <p className="text-sm text-ink font-semibold leading-relaxed mt-2">"{idea.hook}"</p>
              <p className="text-[13px] text-dim leading-relaxed mt-1">{idea.angle}</p>
              <Link href={`/football/emotional-storyteller?topic=${encodeURIComponent(topic)}`}
                className="btn-ghost mt-4">
                Write script
              </Link>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── YouTube Lab shell ────────────────────────────────────────────────────────
export function YouTubeLab() {
  const [tab, setTab] = useState<'ideas' | 'titles'>('ideas');

  return (
    <div className="flex flex-col h-full">
      <PageHeader title="YouTube Lab" sub="Story ideas, and which Shorts titles get views">
        <Spend today={getDailySpend()} format={formatCost} />
        <Segmented label="Tool" value={tab} onChange={setTab} options={[{ value: 'ideas', label: 'Video ideas' }, { value: 'titles', label: 'Shorts titles' }]} />
      </PageHeader>
      <div className="flex-1 min-h-0 overflow-y-auto"><div className="max-w-5xl mx-auto px-5 sm:px-7 py-6">
        {tab === 'ideas' ? <VideoIdeas /> : <ShortsAnalysis embedded />}
      </div></div>
    </div>
  );
}
