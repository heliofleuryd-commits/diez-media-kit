'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { getDailySpend, addSpend, formatCost } from '@/lib/football/costTracker';
import { PageHeader, Segmented, Spend } from '@/app/components/ui';
import { Icon } from '@/app/components/ui/icons';
import { ScriptChat } from './ScriptChat';

interface Script {
  rank: number; title: string; topic: string; search_signal: string;
  virality_score: number; virality_reason: string; hook: string; script: string;
  shot_list: string[]; on_screen_text: string[]; suggested_sound: string;
  caption: string; hashtags: string[];
}
interface ChatMsg { role: 'user' | 'assistant'; content: string; id: string; }
interface YTSearchItem { query: string; suggestions: string[]; }
interface TrendItem { title: string; traffic: string; }
interface NewsItem { title: string; source: string; }

// ── Chat Panel ────────────────────────────────────────────────────────────────
function ChatPanel({ context, onCost }: { context: any; onCost: (c: number) => void }) {
  const [messages, setMessages] = useState<ChatMsg[]>([{
    role: 'assistant', id: 'welcome',
    content: "I have your skills, today's signals, and everything generated this session. Ask me to rewrite a script, give you a stronger hook, suggest what to post today, or anything else.",
  }]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, loading]);

  const send = async () => {
    const text = input.trim();
    if (!text || loading) return;
    const userMsg: ChatMsg = { role: 'user', content: text, id: `u${Date.now()}` };
    setMessages(p => [...p, userMsg]);
    setInput(''); setLoading(true);
    try {
      const apiMessages = [...messages.filter(m => m.id !== 'welcome'), userMsg].map(m => ({ role: m.role, content: m.content }));
      const res = await fetch('/api/football/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: apiMessages, context }),
      });
      const data = await res.json();
      if (data.cost) onCost(data.cost);
      setMessages(p => [...p, { role: 'assistant', content: data.ok ? data.message : `Error: ${data.error}`, id: `a${Date.now()}` }]);
    } catch { setMessages(p => [...p, { role: 'assistant', content: 'Network error.', id: `e${Date.now()}` }]); }
    finally { setLoading(false); }
  };

  return (
    <div className="flex flex-col h-full bg-white">
      <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
        {messages.map(msg => (
          <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} items-end gap-1.5`}>
            <div className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${msg.role === 'user' ? 'bg-accent text-white rounded-br-sm' : 'bg-soft text-ink rounded-bl-sm'}`}>
              {msg.content}
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex items-end gap-1.5">
            <div className="bg-soft rounded-2xl rounded-bl-sm px-3 py-2.5">
              <div className="flex gap-1 items-center h-3">
                {[0,150,300].map(d => <span key={d} className="w-1 h-1 rounded-full bg-gray-400 animate-bounce" style={{ animationDelay:`${d}ms` }} />)}
              </div>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="border-t border-line p-3 shrink-0">
        <div className="flex gap-2 items-end">
          <textarea value={input} onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }}}
            placeholder="Ask for a rewrite, a hook or an idea" aria-label="Message"
            rows={2}
            className="flex-1 text-[13px] bg-soft border border-line rounded-xl px-3 py-2 resize-none focus:outline-none focus:ring-2 focus:ring-violet-400 placeholder:text-[#746e87] text-ink leading-relaxed" />
          <button onClick={send} disabled={loading || !input.trim()}
            aria-label="Send" className="btn-primary !px-3">
            <Icon name="up" />
          </button>
        </div>
        
      </div>
    </div>
  );
}

// ── Signals Sidebar ───────────────────────────────────────────────────────────
function SignalsSidebar({ signals }: { signals: any }) {
  if (!signals) return (
    <div className="flex items-center justify-center h-32">
      <p className="text-xs text-dim animate-pulse">Fetching signals…</p>
    </div>
  );
  return (
    <div className="space-y-4 p-3">
      <div>
        <p className="text-sm font-bold text-ink mb-2">YouTube searches</p>
        <div className="space-y-2">
          {signals.ytSearch?.slice(0,5).map((s: YTSearchItem, i: number) => (
            <div key={i}>
              <p className="text-xs text-dim mb-0.5">"{s.query}"</p>
              <div className="flex flex-wrap gap-1">
                {s.suggestions.slice(0,4).map((sg, j) => (
                  <span key={j} className="text-xs px-1.5 py-0.5 rounded bg-red-50 text-red-500 border border-red-100">{sg}</span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div>
        <p className="text-sm font-bold text-ink mb-2">Google Trends</p>
        <div className="space-y-1">
          {signals.googleTrends?.slice(0,14).map((t: any, i: number) => (
            <div key={i} className="flex items-baseline justify-between gap-1">
              <p className={`text-xs flex-1 leading-snug ${t.type==='football'?'text-green-700 font-semibold':t.type==='trending'?'text-ink':'text-dim'}`}>{t.title}</p>
              {t.traffic && <p className="text-xs text-dim shrink-0">{t.traffic}</p>}
            </div>
          ))}
        </div>
      </div>
      <div>
        <p className="text-sm font-bold text-ink mb-2">TikTok</p>
        {signals.tiktok?.hashtags?.length > 0 ? (
          <div className="space-y-1">
            {signals.tiktok.hashtags.map((h: any, i: number) => (
              <div key={i} className="flex items-baseline justify-between gap-1">
                <p className="text-xs font-semibold text-pink-600">{h.tag}</p>
                {h.views && <p className="text-xs text-dim">{h.views}</p>}
              </div>
            ))}
            {signals.tiktok.videos?.slice(0,3).map((v: any, i: number) => (
              <p key={i} className="text-xs text-dim leading-snug mt-1 truncate">{v.desc}</p>
            ))}
          </div>
        ) : (
          <p className="text-xs text-dim italic">{signals.tiktok?.note || 'Loading…'}</p>
        )}
      </div>
      <div>
        <p className="text-sm font-bold text-ink mb-2">X</p>
        {signals.xTrends?.trends?.length > 0 ? (
          <div className="space-y-1">
            {signals.xTrends.trends.slice(0,10).map((t: any, i: number) => (
              <div key={i} className="flex items-baseline justify-between gap-1">
                <p className="text-xs text-ink leading-snug flex-1">{t.name}</p>
                <p className="text-xs text-dim shrink-0">{t.countries.join(', ')}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-dim italic">{signals.xTrends?.note || 'Loading…'}</p>
        )}
      </div>
      <div>
        <p className="text-sm font-bold text-ink mb-2">World Cup news</p>
        <div className="space-y-1.5">
          {signals.news?.slice(0,7).map((n: NewsItem, i: number) => (
            <div key={i}>
              <p className="text-xs text-dim leading-snug">{n.title}</p>
              <p className="text-xs text-dim">{n.source}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Main Studio Page ──────────────────────────────────────────────────────────
export function StudioPage() {
  const [tab, setTab] = useState<'scripts' | 'news' | 'studio'>('scripts');
  const [panel, setPanel] = useState<'trends' | 'chat' | null>(null);

  // ── Style selector ───────────────────────────────────────────────────────────
  const STYLE_GROUPS = {
    analytical: [
      { id: 'pechefootball', label: 'peche' },
      { id: 'fiagoball',     label: 'fiago' },
      { id: '5.at.the.back', label: '5atb'  },
      { id: 'joeham.1',      label: 'joeham' },
      { id: 'matchday.fc',   label: 'matchday' },
      { id: 'jjcharlton',    label: 'jjcharlton' },
      { id: 'diez',          label: 'diez' },
    ],
    emotional: [
      { id: 'toqueymedio', label: 'toqueymedio' },
      { id: 'elefutbol',   label: 'elefutbol' },
      { id: 'davidkingstories', label: 'davidking' },
    ],
  };
  const [selectedStyles, setSelectedStyles] = useState<Set<string>>(
    new Set(['pechefootball', 'fiagoball', '5.at.the.back'])
  );
  const toggleStyle = (id: string) =>
    setSelectedStyles(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const [signals, setSignals] = useState<any>(null);
  const [signalsAge, setSignalsAge] = useState<string>('');
  const [refreshingSignals, setRefreshingSignals] = useState(false);

  // 3-step script workflow
  type ScriptStep = 'idle' | 'researching' | 'pick' | 'generating' | 'done';
  const [scriptStep, setScriptStep] = useState<ScriptStep>('idle');
  const [topics, setTopics] = useState<any[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [trendsSummary, setTrendsSummary] = useState('');
  const [scripts, setScripts] = useState<Script[]>([]);
  const [expandedScript, setExpandedScript] = useState<number | null>(0);
  const [trendsText, setTrendsText] = useState('');

  const [loadingNews, setLoadingNews] = useState(false);
  const [bullets, setBullets] = useState<string[]>([]);
  const [selectedBullets, setSelectedBullets] = useState<Set<number>>(new Set());
  const [flashDate, setFlashDate] = useState('');
  const [flashScript, setFlashScript] = useState<string | null>(null);
  const [showFlashScript, setShowFlashScript] = useState(false);
  const [generatingFlash, setGeneratingFlash] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [dailySpend, setDailySpend] = useState(0);
  const [spendAlert, setSpendAlert] = useState<{ message: string; onConfirm: () => void } | null>(null);

  useEffect(() => { setDailySpend(getDailySpend()); }, []);

  const trackCost = useCallback((cost: number) => {
    if (!cost) return;
    const total = addSpend(cost);
    setDailySpend(total);
    if (total > 2.00) setSpendAlert(null);
  }, []);

  const guardSpend = useCallback((estimatedCost: number, onConfirm: () => void) => {
    if (getDailySpend() + estimatedCost > 2.00) {
      setSpendAlert({
        message: `Daily spend is ${formatCost(getDailySpend())} — this will push it over $2.00. Continue?`,
        onConfirm: () => { setSpendAlert(null); onConfirm(); },
      });
    } else {
      onConfirm();
    }
  }, []);

  const copy = (text: string, key: string) => { navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(null), 1500); };

  const CACHE_KEY = 'diez_signals_cache';
  const CACHE_TTL = 48 * 60 * 60 * 1000; // 48h — conserves TokAPI World Cup quota
  const todayKey = () => new Date().toISOString().slice(0, 10);

  const formatAge = (ts: number) => {
    const mins = Math.floor((Date.now() - ts) / 60000);
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    return `${Math.floor(mins / 60)}h ago`;
  };

  const loadSignals = async (force = false) => {
    if (!force) {
      try {
        const cached = localStorage.getItem(CACHE_KEY);
        if (cached) {
          const { data, ts } = JSON.parse(cached);
          if (Date.now() - ts < CACHE_TTL) {
            setSignals(data);
            setSignalsAge(formatAge(ts));
            return;
          }
        }
      } catch { /* ignore */ }
    }
    setRefreshingSignals(true);
    try {
      const res = await fetch('/api/football/research');
      const d = await res.json();
      if (d.ok) {
        setSignals(d);
        const ts = Date.now();
        setSignalsAge(formatAge(ts));
        localStorage.setItem(CACHE_KEY, JSON.stringify({ data: d, ts }));
      }
    } catch { /* ignore */ }
    finally { setRefreshingSignals(false); }
  };

  useEffect(() => { loadSignals(); }, []);

  const researchTopics = (force = false) => guardSpend(0.02, () => _researchTopics(force));
  const _researchTopics = async (force = false) => {
    setScriptStep('researching'); setError(null); setSelectedIds(new Set()); setScripts([]);

    const cacheKey = `diez_topics_${todayKey()}`;
    if (!force) try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const { topics: ct, summary, trendsText: tt } = JSON.parse(cached);
        setTopics(ct); setTrendsSummary(summary); setTrendsText(tt);
        setScriptStep('pick');
        return;
      }
    } catch { /* ignore */ }

    try {
      const res = await fetch('/api/football/research', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'topics' }),
      });
      const json = await res.json();
      if (!json.ok) { setError(json.error); setScriptStep('idle'); return; }
      trackCost(json.cost || 0);
      const newTopics = json.data.topics || [];
      const summary = json.data.trends_summary || '';
      const t = json.trends;
      const tt = [
        t.ytSearch?.slice(0,4).map((s: YTSearchItem) => `YouTube: "${s.query}" → ${s.suggestions.slice(0,3).join(', ')}`).join('\n'),
        t.googleTrends?.slice(0,6).map((tr: TrendItem) => `Trends: ${tr.title}`).join('\n'),
        t.news?.slice(0,4).map((n: NewsItem) => `News: ${n.title}`).join('\n'),
      ].filter(Boolean).join('\n');

      setTopics(newTopics); setTrendsSummary(summary); setSignals(t); setTrendsText(tt);
      try { localStorage.setItem(cacheKey, JSON.stringify({ topics: newTopics, summary, trendsText: tt })); } catch { /* ignore */ }
      setScriptStep('pick');
    } catch (e: any) { setError(e.message); setScriptStep('idle'); }
  };

  const toggleTopic = (id: number) => {
    setSelectedIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  };

  const generateScripts = () => guardSpend(selectedIds.size * 0.12, _generateScripts);
  const _generateScripts = async () => {
    const selected = topics.filter(t => selectedIds.has(t.id));
    if (!selected.length) return;

    const scriptCacheKey = `diez_scripts_${todayKey()}_${[...selectedIds].sort().join('_')}`;
    try {
      const cached = localStorage.getItem(scriptCacheKey);
      if (cached) {
        setScripts(JSON.parse(cached));
        setExpandedScript(0);
        setScriptStep('done');
        return;
      }
    } catch { /* ignore */ }

    setScriptStep('generating'); setError(null);
    try {
      const res = await fetch('/api/football/research', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'scripts', topics: selected, styles: [...selectedStyles] }),
      });
      const json = await res.json();
      if (!json.ok) { setError(json.error); setScriptStep('pick'); return; }
      trackCost(json.cost || 0);
      const newScripts = json.data.scripts || [];
      setScripts(newScripts);
      setExpandedScript(0);
      setScriptStep('done');
      try { localStorage.setItem(scriptCacheKey, JSON.stringify(newScripts)); } catch { /* ignore */ }
    } catch (e: any) { setError(e.message); setScriptStep('pick'); }
  };

  const getNews = async () => {
    setLoadingNews(true); setError(null);
    try {
      const res = await fetch('/api/football/news', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generateScript: false }),
      });
      const json = await res.json();
      if (!json.ok) { setError(json.error); return; }
      trackCost(json.cost || 0);
      setBullets(json.bullets || []);
      setSelectedBullets(new Set());
      setFlashDate(json.date || '');
      setFlashScript(null); setShowFlashScript(false);
    } catch (e: any) { setError(e.message); }
    finally { setLoadingNews(false); }
  };

  const generateFlashFromSelected = async () => {
    const chosen = bullets.filter((_, i) => selectedBullets.has(i));
    if (!chosen.length) return;
    setGeneratingFlash(true); setError(null);
    try {
      const res = await fetch('/api/football/news', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generateScript: true, selectedBullets: chosen, date: flashDate }),
      });
      const json = await res.json();
      if (!json.ok) { setError(json.error); return; }
      trackCost(json.cost || 0);
      setFlashScript(json.flash_script);
      setShowFlashScript(true);
    } catch (e: any) { setError(e.message); }
    finally { setGeneratingFlash(false); }
  };

  const chatContext = { trendsText, scripts, bullets, flashScript };

  return (
    <div className="flex flex-col h-full text-ink overflow-hidden">

      <PageHeader title="Content Studio" sub="From today's trends to a finished script">
        <Spend today={dailySpend} format={formatCost} />
        <Segmented label="Tool" value={tab} onChange={setTab} options={[{ value: 'scripts', label: 'Trending scripts' }, { value: 'news', label: 'Flash news' }, { value: 'studio', label: 'Script chat' }]} />
        {tab !== 'studio' && (
          <div className="flex gap-2">
            {([['trends', "Today's trends", 'chart'], ['chat', 'Ask AI', 'spark']] as const).map(([p, label, icon]) => (
              <button key={p} aria-pressed={panel === p} onClick={() => setPanel(panel === p ? null : p)} className={panel === p ? 'btn-primary' : 'btn-ghost'}><Icon name={icon} size={16} />{label}</button>
            ))}
          </div>
        )}
      </PageHeader>
      {error && tab !== 'studio' && <p role="alert" className="shrink-0 bg-red-50 text-red-700 text-sm font-semibold px-7 py-3">{error}</p>}

      {/* ── STUDIO ───────────────────────────────────────────────── */}
      {tab === 'studio' && (
        <div className="flex-1 flex flex-col overflow-hidden">

          {/* Style selector bar */}
          <div className="shrink-0 border-b border-line bg-white px-4 py-2.5 flex items-center gap-3 flex-wrap">
            <span className="text-sm font-bold text-ink">Analytical</span>
            {STYLE_GROUPS.analytical.map(s => (
              <button key={s.id} onClick={() => toggleStyle(s.id)}
                className={`px-3 min-h-[34px] rounded-lg text-[13px] font-semibold transition-colors ${
                  selectedStyles.has(s.id)
                    ? 'bg-violet-100 text-violet-700 border border-violet-300'
                    : 'bg-soft text-dim border border-line hover:border-violet-200 hover:text-violet-500'
                }`}>
                @{s.label}
              </button>
            ))}

            <span className="text-sm font-bold text-ink sm:ml-3">Emotional</span>
            {STYLE_GROUPS.emotional.map(s => (
              <button key={s.id} onClick={() => toggleStyle(s.id)}
                className={`px-3 min-h-[34px] rounded-lg text-[13px] font-semibold transition-colors ${
                  selectedStyles.has(s.id)
                    ? 'bg-violet-100 text-violet-700 border border-violet-300'
                    : 'bg-soft text-dim border border-line hover:border-violet-300 hover:text-violet-700'
                }`}>
                @{s.label}
              </button>
            ))}

          </div>

          <ScriptChat onCost={trackCost} styles={[...selectedStyles]} />
        </div>
      )}

      {/* ── SCRIPTS + NEWS (3-panel layout) ──────────────────────── */}
      {tab !== 'studio' && (
        <div className="flex flex-1 overflow-hidden">

          {/* ── MAIN ──────────────────────────────────────────────── */}
          <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

            {/* Scripts tab — 3-step workflow */}
            {tab === 'scripts' && (
              <div className="flex-1 flex flex-col overflow-hidden">

                {/* Step indicator bar */}
                <div className="px-5 sm:px-7 py-3 border-b border-line bg-white flex flex-wrap gap-3 items-center justify-between shrink-0">
                  <div className="flex items-center gap-3">
                    {[['1','Research','idle researching'],['2','Pick Topics','pick'],['3','Scripts','generating done']].map(([num, label, states], i) => {
                      const active = states.split(' ').some(s => s === scriptStep);
                      const done = (i===0 && ['pick','generating','done'].includes(scriptStep)) || (i===1 && ['generating','done'].includes(scriptStep)) || (i===2 && scriptStep==='done');
                      return (
                        <div key={num} className="flex items-center gap-1.5">
                          <div className={`flex items-center gap-1 px-3 py-1 rounded-lg text-[13px] font-semibold transition-colors ${done ? 'bg-violet-100 text-violet-700' : active ? 'bg-accent text-white' : 'text-dim'}`}>
                            <span>{done ? '✓' : num}</span>
                            <span>{label}</span>
                          </div>
                        </div>
                      );
                    })}
                    {trendsSummary && <p className="text-xs text-dim ml-2 max-w-xs truncate hidden xl:block">{trendsSummary}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    {scriptStep === 'researching' && (
                      <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-soft text-[13px] text-dim font-semibold">
                        <span className="animate-spin inline-block w-3 h-3 border-2 border-violet-500 border-t-transparent rounded-full" />
                        Researching signals…
                      </div>
                    )}
                    {scriptStep === 'pick' && (
                      <div className="flex items-center gap-2">
                        <button onClick={() => {
                            try { localStorage.removeItem(`diez_topics_${todayKey()}`); } catch { /* ignore */ }
                            setScriptStep('idle'); setTopics([]); setSelectedIds(new Set());
                          }}
                          className="text-xs text-dim hover:text-dim font-semibold px-2 py-1">
                          Fresh research
                        </button>
                        <button onClick={generateScripts} disabled={selectedIds.size === 0 || selectedStyles.size === 0}
                          className="flex items-center gap-2 px-4 py-2 rounded-xl text-white text-[13px] font-black disabled:opacity-40 shadow-sm"
                          style={{ background: '#6d28d9' }}>
                          Generate {selectedIds.size > 0 ? selectedIds.size : ''} Script{selectedIds.size !== 1 ? 's' : ''}
                        </button>
                      </div>
                    )}
                    {scriptStep === 'generating' && (
                      <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-soft text-[13px] text-dim font-semibold">
                        <span className="animate-spin inline-block w-3 h-3 border-2 border-violet-500 border-t-transparent rounded-full" />
                        Writing scripts…
                      </div>
                    )}
                    {scriptStep === 'done' && (
                      <div className="flex items-center gap-2">
                        <button onClick={() => setScriptStep('pick')}
                          className="text-xs text-violet-500 hover:text-violet-700 font-semibold px-2 py-1">
                          Back to topics
                        </button>
                        <button onClick={() => researchTopics(true)}
                          className="text-xs text-dim hover:text-dim font-semibold px-2 py-1">
                          Fresh research
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Style selector — visible once research is loaded */}
                {scriptStep !== 'idle' && scriptStep !== 'researching' && (
                  <div className="px-5 py-2 border-b border-line bg-white flex items-center gap-2.5 shrink-0 flex-wrap">
                    <p className="text-xs font-bold text-dim shrink-0">Style</p>

                    {/* Analytical group */}
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-xs font-bold text-dim mr-0.5">Analytical</span>
                      {STYLE_GROUPS.analytical.map(s => (
                        <button key={s.id} onClick={() => toggleStyle(s.id)}
                          className={`px-3 min-h-[34px] rounded-lg text-[13px] font-semibold transition-colors border ${
                            selectedStyles.has(s.id)
                              ? 'bg-accent text-white border-violet-600'
                              : 'bg-white text-dim border-line hover:border-violet-300 hover:text-violet-500'
                          }`}>
                          {s.label}
                        </button>
                      ))}
                    </div>

                    <span className="text-gray-200 text-xs">|</span>

                    {/* Emotional group */}
                    <div className="flex items-center gap-1">
                      <span className="text-xs font-bold text-dim mr-0.5">Emotional</span>
                      {STYLE_GROUPS.emotional.map(s => (
                        <button key={s.id} onClick={() => toggleStyle(s.id)}
                          className={`px-3 min-h-[34px] rounded-lg text-[13px] font-semibold transition-colors border ${
                            selectedStyles.has(s.id)
                              ? 'bg-accent text-white border-violet-600'
                              : 'bg-white text-dim border-line hover:border-violet-300 hover:text-violet-700'
                          }`}>
                          {s.label}
                        </button>
                      ))}
                    </div>

                    {selectedStyles.size === 0 && (
                      <span className="text-xs text-red-400 font-semibold">Pick at least one style</span>
                    )}
                  </div>
                )}

                {/* Step 1: idle */}
                {scriptStep === 'idle' && (
                  <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center p-8">
                    <Icon name="search" size={40} className="text-accent" />
                    <div>
                      <h2 className="text-2xl font-extrabold tracking-tight">What should you post today?</h2>
                      <p className="text-dim text-[15px] mt-2 max-w-lg">Checks YouTube, Google Trends, TikTok and the news, then ranks 10 topics. You pick the ones to turn into scripts.</p>
                    </div>
                    <button onClick={() => researchTopics()} className="btn-primary !min-h-[48px] !px-6">Find today's topics</button>
                  </div>
                )}

                {/* Step 2: pick topics */}
                {scriptStep === 'pick' && (
                  <div className="flex-1 overflow-y-auto w-full max-w-4xl mx-auto px-5 sm:px-7 py-5">
                    <div className="mb-3 flex items-center justify-between">
                      <p className="text-xs font-bold text-dim">
                        Pick the topics you want scripts for
                      </p>
                      <div className="flex gap-2">
                        <button onClick={() => setSelectedIds(new Set(topics.map(t=>t.id)))} className="text-sm text-accent font-semibold min-h-[32px]">Select all</button>
                        <button onClick={() => setSelectedIds(new Set())} className="text-xs text-dim font-semibold">Clear</button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      {topics.map((t, i) => {
                        const sel = selectedIds.has(t.id);
                        return (
                          <button key={t.id} onClick={() => toggleTopic(t.id)}
                            className={`w-full text-left rounded-2xl border p-4 transition-all ${sel ? 'border-violet-400 bg-violet-50 shadow-md shadow-violet-100' : 'border-line bg-white hover:border-violet-200 shadow-sm'}`}>
                            <div className="flex items-start gap-3">
                              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 mt-0.5 transition-all ${sel ? 'bg-accent text-white' : 'bg-soft text-dim'}`}>
                                {sel ? '✓' : i+1}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-start justify-between gap-2">
                                  <p className={`text-sm font-black leading-tight ${sel ? 'text-violet-900' : 'text-ink'}`}>{t.title}</p>
                                  <span className={`text-xs font-black shrink-0 ${t.virality_score >= 90 ? 'text-green-600' : t.virality_score >= 75 ? 'text-accent' : 'text-dim'}`}>{t.virality_score}/100</span>
                                </div>
                                <p className="text-xs text-dim mt-1 leading-snug">{t.angle}</p>
                                <div className="flex items-center gap-2 mt-2 flex-wrap">
                                  <span className="text-xs px-2 py-0.5 rounded-full bg-soft text-dim font-semibold">{t.format}</span>
                                  <span className="text-xs text-dim">{t.platform_signal}</span>
                                </div>
                                {t.Spain_Yamal_angle && (
                                  <p className="text-xs text-red-500 mt-1.5">{t.Spain_Yamal_angle}</p>
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Step 2.5: generating */}
                {scriptStep === 'generating' && (
                  <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center p-8">
                    <span className="animate-spin inline-block w-10 h-10 border-4 border-violet-500 border-t-transparent rounded-full" />
                    <div>
                      <p className="text-ink text-sm font-black">Writing {selectedIds.size} script{selectedIds.size!==1?'s':''}…</p>
                      <p className="text-dim text-xs mt-1">This takes about 30 seconds.</p>
                    </div>
                  </div>
                )}

                {/* Step 3: scripts */}
                {scriptStep === 'done' && (
                  <div className="flex-1 overflow-y-auto w-full max-w-4xl mx-auto px-5 sm:px-7 py-5 space-y-3">
                    {scripts.map((s: any, i) => {
                      const open = expandedScript === i;
                      return (
                        <div key={i} className={`rounded-2xl border transition-all bg-white ${open ? 'border-violet-300 shadow-md shadow-violet-100' : 'border-line hover:border-gray-300 shadow-sm'}`}>
                          <button className="w-full flex items-center gap-3 px-4 py-3.5 text-left" onClick={() => setExpandedScript(open ? null : i)}>
                            <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${i===0?'bg-accent text-white':i===1?'bg-accent text-white':i===2?'bg-accent text-white':'bg-gray-200 text-dim'}`}>#{i+1}</div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-black text-ink truncate">{s.title}</p>
                              <p className="text-xs text-dim mt-0.5 truncate">"{s.hook}"</p>
                            </div>
                            <div className="text-right shrink-0 mr-1">
                              <p className="text-[13px] font-black text-accent">{s.virality_score}/100</p>
                            </div>
                            <Icon name="down" className={`text-dim transition-transform ${open ? 'rotate-180' : ''}`} />
                          </button>
                          {open && (
                            <div className="px-4 pb-4 space-y-3 border-t border-line pt-3">
                              <div>
                                <p className="text-xs font-bold text-dim mb-1">Hook</p>
                                <p className="text-[14px] font-black text-ink leading-snug">"{s.hook}"</p>
                              </div>
                              <div>
                                <div className="flex items-center justify-between mb-1.5">
                                  <p className="text-xs font-bold text-dim">Script</p>
                                  <button onClick={() => copy(s.script,`s${i}`)} className="text-sm text-accent font-semibold min-h-[32px]">{copied===`s${i}`?'Copied':'Copy'}</button>
                                </div>
                                <div className="bg-soft rounded-xl p-4 text-sm text-ink leading-relaxed whitespace-pre-wrap border border-line">{s.script}</div>
                              </div>
                              {s.on_screen_text?.length > 0 && (
                                <div>
                                  <p className="text-xs font-bold text-dim mb-1">On-Screen Text</p>
                                  {s.on_screen_text.map((t: string, j: number) => <p key={j} className="text-xs text-dim">▸ {t}</p>)}
                                </div>
                              )}
                              <div>
                                <div className="flex items-center justify-between mb-1">
                                  <p className="text-xs font-bold text-dim">Caption + Hashtags</p>
                                  <button onClick={() => copy(`${s.caption}\n\n${s.hashtags?.join(' ')}`,`cap${i}`)} className="text-sm text-accent font-semibold min-h-[32px]">{copied===`cap${i}`?'Copied':'Copy'}</button>
                                </div>
                                <p className="text-xs text-dim">{s.caption}</p>
                                <div className="flex flex-wrap gap-1 mt-1.5">
                                  {s.hashtags?.map((h: string, j: number) => <span key={j} className="px-2 py-0.5 rounded-full bg-soft text-xs text-dim border border-line">{h}</span>)}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* News tab */}
            {tab === 'news' && (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="px-5 py-3 border-b border-line bg-white flex items-center justify-between shrink-0">
                  <div>
                    <p className="text-xs text-dim">
                      {flashDate ? `World Cup Flash News — ${flashDate}` : 'Every score, injury and talking point from the last 24 hours'}
                    </p>
                    {bullets.length > 0 && (
                      <p className="text-xs text-dim mt-0.5">Select stories → Generate script</p>
                    )}
                  </div>
                  <button onClick={getNews} disabled={loadingNews}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl text-white text-[13px] font-black disabled:opacity-50 shadow-sm"
                    style={{ background: loadingNews ? '#9ca3af' : '#6d28d9' }}>
                    {loadingNews ? <><span className="animate-spin inline-block w-3 h-3 border-2 border-white border-t-transparent rounded-full" />Scanning…</> : <>Get today's news</>}
                  </button>
                </div>

                {bullets.length === 0 && !loadingNews ? (
                  <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center">
                    <Icon name="book" size={40} className="text-accent" />
                    <h2 className="text-2xl font-extrabold tracking-tight">The last 24 hours in football</h2>
                    <p className="text-dim text-[15px] max-w-lg">Get the 20 biggest stories, tick the ones you want and turn them into one news script.</p>
                  </div>
                ) : (
                  <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-5">
                    <div className="max-w-3xl mx-auto">

                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <p className="text-xs font-bold text-dim">{bullets.length} stories</p>
                          {selectedBullets.size > 0 && (
                            <span className="text-xs font-bold text-accent bg-violet-50 px-2 py-0.5 rounded-full border border-violet-200">
                              {selectedBullets.size} selected
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button onClick={() => setSelectedBullets(new Set(bullets.map((_,i)=>i)))} className="text-sm text-accent font-semibold min-h-[32px]">Select all</button>
                          <span className="text-gray-200">·</span>
                          <button onClick={() => setSelectedBullets(new Set())} className="text-xs text-dim font-semibold">Clear</button>
                          <span className="text-gray-200">·</span>
                          <button onClick={() => copy(bullets.map((b,i)=>`${i+1}. ${b}`).join('\n'),'all')} className="text-xs text-dim font-semibold">{copied==='all'?'Copied':'Copy all'}</button>
                        </div>
                      </div>

                      <div className="space-y-1.5 mb-4">
                        {bullets.map((b, i) => {
                          const sel = selectedBullets.has(i);
                          return (
                            <button key={i} onClick={() => setSelectedBullets(prev => { const n = new Set(prev); sel ? n.delete(i) : n.add(i); return n; })}
                              className={`w-full flex gap-2.5 items-start p-3 rounded-xl border text-left transition-all ${sel ? 'bg-violet-50 border-violet-300 shadow-sm' : 'bg-white border-line hover:border-gray-300'}`}>
                              <span className={`shrink-0 w-5 h-5 rounded-full text-xs font-black flex items-center justify-center mt-0.5 transition-all ${sel ? 'bg-accent text-white' : 'bg-soft text-dim'}`}>
                                {sel ? '✓' : i+1}
                              </span>
                              <p className={`text-[13px] leading-relaxed flex-1 ${sel ? 'text-ink font-medium' : 'text-ink'}`}>{b}</p>
                            </button>
                          );
                        })}
                      </div>

                      <div className="border border-line rounded-2xl overflow-hidden bg-white shadow-sm">
                        <div className="px-4 py-3.5 flex items-center justify-between border-b border-line">
                          <div className="flex items-center gap-3">
                            <div>
                              <p className="text-[13px] font-black text-ink">
                                {flashScript ? `World Cup Flash News — ${flashDate}` : 'World Cup Flash News Script'}
                              </p>
                              <p className="text-xs text-dim mt-0.5">
                                {selectedBullets.size === 0
                                  ? 'Select stories above then generate'
                                  : `${selectedBullets.size} stories selected`}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {generatingFlash && <span className="animate-spin inline-block w-3 h-3 border-2 border-violet-500 border-t-transparent rounded-full" />}
                            {!generatingFlash && selectedBullets.size > 0 && (
                              <button onClick={() => flashScript ? setShowFlashScript(s=>!s) : generateFlashFromSelected()}
                                className="text-xs px-3 py-1.5 rounded-xl text-white font-black shadow-sm"
                                style={{ background: '#6d28d9' }}>
                                {flashScript ? (showFlashScript ? 'Hide' : 'Show') : `Generate for ${selectedBullets.size}`}
                              </button>
                            )}
                            {!generatingFlash && flashScript && selectedBullets.size > 0 && (
                              <button onClick={generateFlashFromSelected} className="text-xs text-dim hover:text-dim font-semibold">Redo</button>
                            )}
                          </div>
                        </div>
                        {showFlashScript && flashScript && (
                          <div className="p-4">
                            <div className="flex justify-between items-center mb-3">
                              <p className="text-xs font-bold text-dim">Read straight to camera</p>
                              <button onClick={() => copy(flashScript,'fs')} className="text-sm text-accent font-semibold min-h-[32px]">{copied==='fs'?'Copied':'Copy'}</button>
                            </div>
                            <p className="text-[15px] text-ink leading-[1.9] whitespace-pre-wrap font-medium">{flashScript}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ── SIDE PANEL: trends or chat. Both stay mounted, so the chat is kept ── */}
          <aside hidden={!panel} aria-label={panel === 'chat' ? 'Ask AI' : "Today's trends"} className={`${panel ? 'flex' : 'hidden'} flex-col shrink-0 fixed inset-0 z-40 lg:static lg:w-[340px] bg-white border-l border-line overflow-hidden`}>
            <div className="flex items-center gap-2 px-4 py-3 border-b border-line shrink-0">
              <h2 className="font-bold text-ink mr-auto">{panel === 'chat' ? 'Ask AI' : "Today's trends"}</h2>
              {panel === 'trends' && signalsAge && <span className="text-xs text-dim">{signalsAge}</span>}
              {panel === 'trends' && <button onClick={() => loadSignals(true)} disabled={refreshingSignals} aria-label="Refresh trends" className="btn-ghost !px-2.5"><Icon name="refresh" size={16} className={refreshingSignals ? 'animate-spin' : ''} /></button>}
              <button onClick={() => setPanel(null)} aria-label="Close" className="btn-ghost !px-2.5"><Icon name="close" size={16} /></button>
            </div>
            <div className={panel === 'trends' ? 'flex-1 overflow-y-auto' : 'hidden'}><SignalsSidebar signals={signals} /></div>
            <div className={panel === 'chat' ? 'flex-1 min-h-0' : 'hidden'}><ChatPanel context={chatContext} onCost={trackCost} /></div>
          </aside>
        </div>
      )}

      {/* ── SPEND ALERT MODAL ────────────────────────────────────── */}
      {spendAlert && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl shadow-2xl p-6 mx-4 max-w-sm w-full border border-orange-200">
            <div className="flex items-center gap-3 mb-3">
                            <div>
                <p className="text-sm font-black text-ink">Daily limit reached</p>
                <p className="text-xs text-dim mt-0.5">{spendAlert.message}</p>
              </div>
            </div>
            <div className="flex gap-2 mt-4">
              <button onClick={() => setSpendAlert(null)}
                className="flex-1 py-2 rounded-xl border border-line text-[13px] font-bold text-dim hover:bg-soft">
                Cancel
              </button>
              <button onClick={spendAlert.onConfirm}
                className="flex-1 py-2 rounded-xl text-[13px] font-black text-white"
                style={{ background: '#6d28d9' }}>
                Continue anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
