'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { CopyButton, EmptyState, PageHeader, Segmented, Spend } from '@/app/components/ui';
import { ChatText } from '@/app/components/ui/chat';
import { Icon } from '@/app/components/ui/icons';
import { getDailySpend, addSpend, formatCost } from '@/lib/football/costTracker';

interface Story {
  rank: number;
  type: 'personal' | 'country';
  title: string;
  player: string | null;
  teams: string | null;
  relevance: 'HOT' | 'WARM' | 'EVERGREEN';
  why_today: string;
  headline: string;
  key_facts: string[];
  emotional_arc: string;
  script_angle: string;
  caution?: string;
  custom?: boolean;
}

type Filter = 'all' | 'personal' | 'country';
interface ChatMsg { role: 'user' | 'assistant'; content: string }

// ---- Client-side day cache ----
// Keeps loaded results on-screen across tab switches, open-story-then-back, and
// sidebar navigation with NO reload/flash. In-memory survives SPA navigation;
// localStorage survives full page reloads. Both reset on a new day. Refresh overwrites.
const DAY = () => new Date().toISOString().slice(0, 10);
function lsGet(key: string): any | null {
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); return c && c.day === DAY() ? c.p : null; } catch { return null; }
}
function lsSet(key: string, p: any) {
  try { localStorage.setItem(key, JSON.stringify({ day: DAY(), p })); } catch {}
}

type StoriesPayload = { stories: Story[]; date: string | null; cost: number };
let storiesMem: { day: string; p: StoriesPayload } | null = null;

const RELEVANCE_STYLE: Record<string, string> = {
  HOT: 'bg-red-100 text-red-700 border-red-200',
  WARM: 'bg-amber-100 text-amber-700 border-amber-200',
  EVERGREEN: 'bg-emerald-100 text-emerald-700 border-emerald-200',
};

// ---- Script Writer Chat ----

const PASS_LABELS_CURATED = ['Writing…', 'Drafting in Studio (toqueymedio only)…', 'Applying your viral style — hook, flow, length…'];
const PASS_LABELS_CUSTOM = ['Writing…', 'Researching the story…', 'Drafting in Studio (toqueymedio only)…', 'Applying your viral style — hook, flow, length…'];

function ScriptWriter({ story, onBack }: { story: Story; onBack: () => void }) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [scriptCost, setScriptCost] = useState(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, Math.floor(window.innerHeight * 0.5)) + 'px';
  }, [input]);

  async function callStage(payload: any) {
    const res = await fetch('/api/football/stories/script', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    try { return JSON.parse(text); } catch { return { ok: false, error: `Server returned invalid response (${res.status})` }; }
  }

  function track(c?: number) { if (c) { setScriptCost(x => x + c); addSpend(c); } }

  // First generation. Custom typed-in topics get a research pass first
  // (research → draft → viral); curated daily stories already have facts (draft → viral).
  async function generateScript() {
    setMessages([{ role: 'user', content: `Write the script for "${story.title}"` }]);
    setGenerating(true);
    try {
      let context: string | undefined;
      if (story.custom) {
        setProgress(1); // research
        const r = await callStage({ stage: 'research', topic: story.title });
        if (!r.ok) throw new Error(r.error || 'Research failed');
        track(r.cost);
        context = r.message;
      }

      setProgress(story.custom ? 2 : 1); // draft
      const draftRes = await callStage({ stage: 'draft', story, context });
      if (!draftRes.ok) throw new Error(draftRes.error || 'Draft failed');
      track(draftRes.cost);

      setProgress(story.custom ? 3 : 2); // viral
      const viralRes = await callStage({ stage: 'viral', draft: draftRes.message });
      if (!viralRes.ok) throw new Error(viralRes.error || 'Viral pass failed');
      track(viralRes.cost);

      setMessages(m => [...m, { role: 'assistant', content: viralRes.message }]);
    } catch (e) {
      setMessages(m => [...m, { role: 'assistant', content: `Error: ${e instanceof Error ? e.message : 'Network error'}` }]);
    } finally { setGenerating(false); setProgress(0); }
  }

  // Follow-up refinement
  async function refine(userText: string) {
    const newMsgs: ChatMsg[] = [...messages, { role: 'user', content: userText }];
    setMessages(newMsgs);
    setInput('');
    setGenerating(true);
    try {
      const data = await callStage({ stage: 'chat', messages: newMsgs.map(m => ({ role: m.role, content: m.content })) });
      if (!data.ok) throw new Error(data.error || 'Failed');
      track(data.cost);
      setMessages([...newMsgs, { role: 'assistant', content: data.message }]);
    } catch (e) {
      setMessages([...newMsgs, { role: 'assistant', content: `Error: ${e instanceof Error ? e.message : 'Network error'}` }]);
    } finally { setGenerating(false); }
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, generating, progress]);

  // Auto-generate on mount
  useEffect(() => {
    generateScript();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim() || generating) return;
    refine(input.trim());
  }

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="shrink-0 border-b border-line bg-white px-5 py-4">
        <div className="flex items-center gap-3">
          <button onClick={onBack} aria-label="Back to stories" className="btn-ghost !px-2.5"><Icon name="back" /></button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded border ${RELEVANCE_STYLE[story.relevance] || RELEVANCE_STYLE.EVERGREEN}`}>
                {story.relevance}
              </span>
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${story.type === 'personal' ? 'bg-violet-100 text-violet-700' : 'bg-blue-100 text-blue-700'}`}>
                {story.type}
              </span>
            </div>
            <h2 className="font-extrabold text-lg text-ink mt-1 leading-tight truncate">{story.title}</h2>
          </div>
          {scriptCost > 0 && (
            <span className="text-xs text-dim font-mono shrink-0">{formatCost(scriptCost)}</span>
          )}
        </div>
      </div>

      {/* Story context (collapsible) */}
      <StoryContext story={story} />

      {/* Chat messages */}
      <div className="flex-1 overflow-y-auto w-full max-w-3xl mx-auto px-5 py-6 space-y-5">
        {messages.map((msg, i) => (
          <div key={i} className={msg.role === 'user' ? 'flex justify-end' : ''}>
            {msg.role === 'user' ? (
              <div className="bg-accent rounded-2xl px-4 py-3 max-w-[85%]">
                <p className="text-[15px] text-white leading-relaxed whitespace-pre-wrap">{msg.content}</p>
              </div>
            ) : (
              <div className="panel px-5 py-4 max-w-full">
                <ChatText text={msg.content.replace(/^(\*\*.+?):\*\*$/gm, '$1**')} />
                {!msg.content.startsWith('Error:') && <div className="mt-4"><CopyButton text={msg.content} /></div>}
              </div>
            )}
          </div>
        ))}

        {generating && (
          <div className="bg-soft rounded-xl px-4 py-3">
            <div className="flex items-center gap-2">
              <div className="flex gap-1">
                <div className="w-1.5 h-1.5 bg-violet-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                <div className="w-1.5 h-1.5 bg-violet-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                <div className="w-1.5 h-1.5 bg-violet-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
              <span className="text-[13px] text-dim">{(story.custom ? PASS_LABELS_CUSTOM : PASS_LABELS_CURATED)[progress] || 'Writing…'}</span>
            </div>
            {progress > 0 && (
              <div className="flex gap-1 mt-2">
                {(story.custom ? [1, 2, 3] : [1, 2]).map(n => (
                  <div key={n} className={`h-1 rounded-full transition-all ${n <= progress ? 'bg-violet-500' : 'bg-gray-200'}`} style={{ width: 28 }} />
                ))}
              </div>
            )}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <form onSubmit={handleSubmit} className="shrink-0 border-t border-line bg-white px-5 py-3.5">
        <div className="flex gap-2.5 items-end max-w-3xl mx-auto">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSubmit(e as any); } }}
            placeholder="Ask for a change, like a darker hook or a shorter version" aria-label="Change the script"
            disabled={generating}
            rows={1}
            className="field flex-1 !min-h-[48px] !py-3 resize-none"
            style={{ minHeight: 44, maxHeight: '50vh' }}
          />
          <button
            type="submit"
            disabled={generating || !input.trim()}
            className="btn-primary !min-h-[48px]"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}

function StoryContext({ story }: { story: Story }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="shrink-0 border-b border-line bg-white">
      <button onClick={() => setOpen(o => !o)} className="w-full text-left px-5 py-2 flex items-center gap-2 hover:bg-soft transition-colors">
        <span className="text-xs font-bold text-dim">Story Context</span>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-dim" style={{ transform: open ? 'rotate(180deg)' : '' }}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <div className="px-5 pb-3 space-y-2">
          <p className="text-[13px] text-dim italic">"{story.headline}"</p>
          <div>
            <p className="text-xs font-bold text-dim mb-0.5">Key Facts</p>
            <ul className="space-y-0.5">
              {story.key_facts.map((f, i) => (
                <li key={i} className="text-xs text-dim flex gap-1"><span className="text-dim">•</span>{f}</li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-dim"><span className="text-dim font-bold">Arc:</span> {story.emotional_arc}</p>
          <p className="text-xs text-dim"><span className="text-dim font-bold">Angle:</span> {story.script_angle}</p>
          {story.caution && <p className="text-xs text-amber-700"><span className="font-bold">Caution:</span> {story.caution}</p>}
        </div>
      )}
    </div>
  );
}

// ---- Story Card ----

function StoryCard({ story, onWriteScript }: { story: Story; onWriteScript: () => void }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="panel overflow-hidden">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full text-left px-4 py-3 hover:bg-soft transition-colors"
      >
        <div className="flex items-start gap-3">
          <span className="text-[13px] font-black text-dim mt-0.5 shrink-0">#{story.rank}</span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded border ${RELEVANCE_STYLE[story.relevance] || RELEVANCE_STYLE.EVERGREEN}`}>
                {story.relevance}
              </span>
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${story.type === 'personal' ? 'bg-violet-100 text-violet-700' : 'bg-blue-100 text-blue-700'}`}>
                {story.type === 'personal' ? 'Personal' : 'Country'}
              </span>
            </div>
            <h3 className="font-bold text-[15px] text-ink mt-1.5 leading-tight">{story.title}</h3>
            <p className="text-[13px] text-dim mt-0.5">{story.player || story.teams} — {story.why_today}</p>
          </div>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
            className="text-dim transition-transform shrink-0 mt-1" style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {open && (
        <div className="border-t border-line px-4 py-3 space-y-3">
          <div>
            <p className="text-xs font-bold text-dim mb-1">Headline / Hook</p>
            <p className="text-sm text-ink font-semibold leading-relaxed">"{story.headline}"</p>
          </div>
          <div>
            <p className="text-xs font-bold text-dim mb-1">Key Facts</p>
            <ul className="space-y-1">
              {story.key_facts.map((f, i) => (
                <li key={i} className="text-[13px] text-dim leading-relaxed flex gap-1.5">
                  <span className="text-dim shrink-0">•</span>{f}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="text-xs font-bold text-dim mb-1">Emotional Arc</p>
            <p className="text-[13px] text-ink leading-relaxed">{story.emotional_arc}</p>
          </div>
          <div>
            <p className="text-xs font-bold text-dim mb-1">Script Angle</p>
            <p className="text-[13px] text-ink leading-relaxed">{story.script_angle}</p>
          </div>
          {story.caution && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
              <p className="text-xs font-bold text-amber-600 mb-0.5">Accuracy / Myth Flag</p>
              <p className="text-[13px] text-amber-800 leading-relaxed">{story.caution}</p>
            </div>
          )}
          <button
            onClick={onWriteScript}
            className="btn-primary"
          >
            Write script
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Trending Players ----

interface TrendingPlayer {
  rank: number;
  player: string;
  club: string | null;
  category: 'personal' | 'controversy' | 'transfer' | 'injury' | 'tragedy' | 'comeback' | 'performance' | 'other';
  heat: 'HOT' | 'RISING';
  emotional: boolean;
  why_trending: string;
  angle: string;
  sources: string[];
}

const CATEGORY_STYLE: Record<string, string> = {
  personal: 'bg-violet-100 text-violet-700',
  controversy: 'bg-rose-100 text-rose-700',
  tragedy: 'bg-red-100 text-red-700',
  injury: 'bg-orange-100 text-orange-700',
  transfer: 'bg-blue-100 text-blue-700',
  comeback: 'bg-emerald-100 text-emerald-700',
  performance: 'bg-sky-100 text-sky-700',
  other: 'bg-soft text-dim',
};

function TrendingCard({ p, onWrite }: { p: TrendingPlayer; onWrite: () => void }) {
  return (
    <div className={`rounded-xl border bg-white overflow-hidden ${p.emotional ? 'border-rose-200' : 'border-line'}`}>
      <div className="px-4 py-3">
        <div className="flex items-start gap-3">
          <span className="text-[15px] font-black text-dim mt-0.5 shrink-0 tabular-nums">#{p.rank}</span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded border ${p.heat === 'HOT' ? 'bg-red-100 text-red-700 border-red-200' : 'bg-amber-100 text-amber-700 border-amber-200'}`}>{p.heat}</span>
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${CATEGORY_STYLE[p.category] || CATEGORY_STYLE.other}`}>{p.category}</span>
              {p.emotional && <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-rose-600 text-white">does best</span>}
            </div>
            <h3 className="font-black text-[15px] text-ink mt-1.5 leading-tight">
              {p.player}{p.club && <span className="font-semibold text-dim text-sm"> · {p.club}</span>}
            </h3>
            <p className="text-[13px] text-dim mt-1 leading-relaxed"><span className="font-bold text-dim">Why now:</span> {p.why_trending}</p>
            <p className="text-[13px] text-dim mt-1 leading-relaxed"><span className="font-bold text-dim">Angle:</span> {p.angle}</p>
            {p.sources?.length > 0 && <p className="text-xs text-dim mt-1 font-semibold">{p.sources.join(' · ')}</p>}
          </div>
        </div>
        <button onClick={onWrite}
          className="btn-ghost mt-4">
          Write script
        </button>
      </div>
    </div>
  );
}

type TrendingPayload = { players: TrendingPlayer[]; date: string | null; cost: number };
let trendingMem: { day: string; p: TrendingPayload } | null = null;

function TrendingPlayers({ onWrite }: { onWrite: (s: Story) => void }) {
  const tmem = trendingMem?.day === DAY() ? trendingMem.p : null;
  const [players, setPlayers] = useState<TrendingPlayer[]>(tmem?.players ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastDate, setLastDate] = useState<string | null>(tmem?.date ?? null);
  const [cost, setCost] = useState(tmem?.cost ?? 0);
  const [cached, setCached] = useState(!!tmem);

  async function safeJson(res: Response) {
    const text = await res.text();
    try { return JSON.parse(text); } catch { return { ok: false, error: `Server returned invalid response (${res.status})` }; }
  }
  const apply = useCallback((data: any) => {
    const p: TrendingPayload = { players: data.players || [], date: data.date ?? null, cost: data.cost || 0 };
    setPlayers(p.players); setLastDate(p.date); setCached(!!data.cached);
    if (data.cost && !data.cached) { setCost(data.cost); addSpend(data.cost); }
    trendingMem = { day: DAY(), p };
    lsSet('diez-trending', p);
  }, []);

  // On mount: prefer the client cache (instant, no flash). Only GET when nothing's
  // cached for today. Never auto-scan — the creator must hit Refresh to spend.
  useEffect(() => {
    if (trendingMem?.day === DAY() && trendingMem.p.players.length) return; // already on-screen
    const ls = lsGet('diez-trending');
    if (ls?.players?.length) { apply({ ...ls, cached: true }); return; }
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch('/api/football/trending-players');
        const d = await safeJson(r);
        if (!cancelled && d.ok && d.players?.length) apply(d);
      } catch { /* empty state will show */ }
    })();
    return () => { cancelled = true; };
  }, [apply]);

  async function refresh() {
    setLoading(true); setError(null);
    try {
      const res = await fetch('/api/football/trending-players', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh: true }),
      });
      const data = await safeJson(res);
      if (!data.ok) throw new Error(data.error || 'Failed');
      if (!data.players?.length) throw new Error('No trending players returned');
      apply(data);
    } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setLoading(false); }
  }

  // Build a custom Story from a trending player → drops into the existing script writer
  // (custom:true so it researches the story first, then drafts + applies viral style).
  function writeStory(p: TrendingPlayer) {
    onWrite({
      rank: 0, type: 'personal', title: `${p.player} — ${p.angle}`.slice(0, 90),
      player: p.player, teams: p.club, relevance: p.heat === 'HOT' ? 'HOT' : 'WARM',
      why_today: p.why_trending, headline: '', key_facts: [], emotional_arc: '',
      script_angle: p.angle, custom: true,
    });
  }

  return (
    <>
      {players.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 mb-5">
          <button onClick={refresh} disabled={loading} className="btn-primary"><Icon name="refresh" className={loading ? 'animate-spin' : ''} />{loading ? 'Looking…' : 'Refresh'}</button>
          {lastDate && <span className="text-sm text-dim">{lastDate}{cached ? ', saved' : ''}</span>}
          {cost > 0 && <span className="text-sm text-dim">{formatCost(cost)}</span>}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 mb-5">
          <p className="text-[13px] text-red-700 font-semibold">{error}</p>
        </div>
      )}

      {players.length > 0 && (
        <div className="space-y-2">
          {players.map(p => <TrendingCard key={p.rank + p.player} p={p} onWrite={() => writeStory(p)} />)}
        </div>
      )}

      {players.length === 0 && (
        <EmptyState icon="chart" title={loading ? 'Finding trending players…' : 'Who is football talking about?'}
          action={<button onClick={refresh} disabled={loading} className="btn-primary">{loading ? 'Looking…' : 'Find trending players'}</button>}>
          Players in the news over the last three days, with the best personal stories first. It takes about 15 seconds.
        </EmptyState>
      )}
    </>
  );
}

// ---- Main ----

type Tab = 'stories' | 'trending';

export function StoryResearch() {
  const mem = storiesMem?.day === DAY() ? storiesMem.p : null;
  const [stories, setStories] = useState<Story[]>(mem?.stories ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [lastDate, setLastDate] = useState<string | null>(mem?.date ?? null);
  const [cost, setCost] = useState(mem?.cost ?? 0);
  const [cached, setCached] = useState(!!mem);
  const [activeStory, setActiveStory] = useState<Story | null>(null);
  const [customTopic, setCustomTopic] = useState('');
  const [tab, setTab] = useState<Tab>('stories');

  function scriptCustom() {
    const t = customTopic.trim();
    if (!t) return;
    setActiveStory({
      rank: 0, type: 'personal', title: t, player: t, teams: null,
      relevance: 'EVERGREEN', why_today: 'Your request', headline: '',
      key_facts: [], emotional_arc: '', script_angle: '', custom: true,
    });
  }

  const applyData = useCallback((data: any) => {
    const p: StoriesPayload = { stories: data.stories || [], date: data.date ?? null, cost: data.cost || 0 };
    setStories(p.stories);
    setLastDate(p.date);
    setCached(!!data.cached);
    if (data.cost && !data.cached) { setCost(data.cost); addSpend(data.cost); }
    // Persist for instant restore on remount (no reload/flash).
    storiesMem = { day: DAY(), p };
    lsSet('diez-stories', p);
  }, []);

  async function safeJson(res: Response) {
    const text = await res.text();
    try { return JSON.parse(text); }
    catch { return { ok: false, error: `Server returned invalid response (${res.status})` }; }
  }

  // On mount: prefer the client cache (instant, no network, no flash). Only when
  // nothing is cached for today do we hit the free server GET. Never auto-generate.
  useEffect(() => {
    if (storiesMem?.day === DAY() && storiesMem.p.stories.length) return; // already on-screen
    const ls = lsGet('diez-stories');
    if (ls?.stories?.length) { applyData({ ...ls, cached: true }); return; }
    let cancelled = false;
    (async () => {
      try {
        const cachedRes = await fetch('/api/football/stories');
        const cachedData = await safeJson(cachedRes);
        if (cancelled) return;
        if (cachedData.ok && cachedData.stories?.length > 0) applyData(cachedData);
      } catch { /* ignore — empty state will show */ }
    })();
    return () => { cancelled = true; };
  }, [applyData]);

  async function refreshStories() {
    setLoading(true); setError(null);
    try {
      const res = await fetch('/api/football/stories', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh: true }),
      });
      const data = await safeJson(res);
      if (!data.ok) throw new Error(data.error || 'Failed');
      if (!data.stories?.length) throw new Error('No stories returned');
      applyData(data);
    } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setLoading(false); }
  }

  // Script writer view
  if (activeStory) {
    return <ScriptWriter story={activeStory} onBack={() => setActiveStory(null)} />;
  }

  const filtered = stories.filter(s => filter === 'all' ? true : s.type === filter);
  const personalCount = stories.filter(s => s.type === 'personal').length;
  const countryCount = stories.filter(s => s.type === 'country').length;

  return (
    <div className="flex flex-col h-full">
      <PageHeader title="Story Research" sub="Find an emotional football story and turn it into a script">
        <Spend today={getDailySpend()} format={formatCost} />
        <Segmented label="Show" value={tab} onChange={setTab} options={[{ value: 'stories', label: "Today's stories" }, { value: 'trending', label: 'Trending players' }]} />
      </PageHeader>
      <div className="flex-1 min-h-0 overflow-y-auto"><div className="max-w-4xl mx-auto px-5 sm:px-7 py-6">
        {tab === 'trending' && <TrendingPlayers onWrite={setActiveStory} />}

        {tab === 'stories' && (<>
        {/* Custom topic — type a story, it researches + scripts it */}
        <form className="panel p-5 mb-6" onSubmit={e => { e.preventDefault(); scriptCustom(); }}>
          <label htmlFor="own-story" className="block font-bold text-ink mb-2">Already have a story?</label>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input id="own-story" value={customTopic} onChange={e => setCustomTopic(e.target.value)} placeholder="Sergio Agüero's heart forcing him to retire" className="field flex-1" />
            <button disabled={!customTopic.trim()} className="btn-primary">Write the script</button>
          </div>
          <p className="text-sm text-dim mt-2">It gets researched first, so this takes one to two minutes.</p>
        </form>

        {stories.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 mb-5">
            <Segmented label="Kind of story" value={filter} onChange={setFilter} options={[
              { value: 'all', label: `All (${stories.length})` }, { value: 'personal', label: `Personal (${personalCount})` }, { value: 'country', label: `Country (${countryCount})` },
            ]} />
            <button onClick={refreshStories} disabled={loading} className="btn-ghost"><Icon name="refresh" className={loading ? 'animate-spin' : ''} />{loading ? 'Researching…' : 'Refresh'}</button>
            {lastDate && <span className="text-sm text-dim">{lastDate}{cached ? ', saved' : ''}</span>}
            {cost > 0 && <span className="text-sm text-dim">{formatCost(cost)}</span>}
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 mb-5">
            <p className="text-[13px] text-red-700 font-semibold">{error}</p>
          </div>
        )}

        {stories.length > 0 && <div className="space-y-3">{filtered.map(s => <StoryCard key={s.rank} story={s} onWriteScript={() => setActiveStory(s)} />)}</div>}

        {stories.length === 0 && (
          <EmptyState icon="book" title={loading ? "Researching today's stories…" : "Get today's stories"}
            action={<button onClick={refreshStories} disabled={loading} className="btn-primary">{loading ? 'Researching…' : 'Find stories'}</button>}>
            Checks live football news and picks the most emotional stories. It takes about 15 seconds.
          </EmptyState>
        )}
        </>)}
      </div></div>
    </div>
  );
}
