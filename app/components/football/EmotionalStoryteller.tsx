'use client';

import { useState, useEffect } from 'react';
import { PageHeader, Segmented, Spend } from '@/app/components/ui';
import { ChatInput, ChatLog } from '@/app/components/ui/chat';
import { getDailySpend, addSpend, formatCost } from '@/lib/football/costTracker';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

const PASS_LABELS = ['Researching the story…', 'Researching — origin, comeback, the deep story…', 'Drafting in Studio (toqueymedio only)…', 'Applying your viral style — hook, flow, length…'];

// Offline fallback if the intent router call fails: does this read as an edit / narrow
// ask (pasted script, hooks, a section…) rather than "create a new full script"?
function looksLikeEdit(text: string): boolean {
  const t = text.toLowerCase();
  const pasted = text.length > 240 || (text.match(/\n/g)?.length ?? 0) >= 3;
  const narrow = /\b(hook|hooks|alternativ|rephrase|reword|rewrite|shorten|shorter|longer|punch|variati|option|caption|hashtag|title|section|cta|intro|outro|opening|ending|closing|analy|feedback|critique|improve|tweak|only|just)\b/.test(t);
  return pasted || narrow;
}

export function EmotionalStoryteller() {
  const [messages, setMessages] = useState<Message[]>([{
    id: 'welcome', role: 'assistant',
    text: "I'm your Emotional Storyteller. Give me a player and a story — a comeback, a loss, a redemption — and I'll research it, then write you a full toqueymedio-style emotional script, perfected across three passes.\n\nTry: \"Luis Díaz, his father's kidnapping, scoring at the World Cup\" or just \"Raúl Jiménez fractured skull comeback\".",
  }]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0); // 0 = idle, 1-3 = pass number
  const [runKind, setRunKind] = useState<'create' | 'edit' | null>(null); // what the current run is doing
  const [cost, setCost] = useState(0);
  const [dailySpend, setDailySpend] = useState(0);
  const [mode, setMode] = useState<'old' | 'new'>('new'); // OLD = base viral style · NEW = blended with Diez's Notion story format

  useEffect(() => { setDailySpend(getDailySpend()); }, []);

  // Prefill the topic when arriving from a YouTube Lab "Write Script" link (?topic=…)
  useEffect(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('topic');
      if (t) setInput(t);
    } catch { /* ignore */ }
  }, []);

  const track = (c: number) => {
    if (!c) return;
    setCost(x => x + c);
    setDailySpend(addSpend(c));
  };

  async function callStage(payload: any): Promise<{ ok: boolean; message?: string; error?: string; cost?: number }> {
    const res = await fetch('/api/football/emotional-storyteller', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, mode }),
    });
    const text = await res.text();
    try { return JSON.parse(text); }
    catch { return { ok: false, error: `Server returned invalid response (${res.status})` }; }
  }

  async function send() {
    const text = input.trim();
    if (!text || loading) return;

    const userMsg: Message = { id: `u${Date.now()}`, role: 'user', text };
    setMessages(p => [...p, userMsg]);
    setInput('');
    setLoading(true);

    // Has a script already been generated this session? (any prior assistant msg that isn't the welcome)
    const hasScript = messages.some(m => m.role === 'assistant' && m.id !== 'welcome');

    // Decide intent. Follow-ups (a script already exists) are always edits. For a first
    // message, ask the fast router whether this is "create a new full script" or an edit /
    // narrow ask (pasted script, hooks, a section…) — with a heuristic fallback — so a
    // "give me 5 hooks" or a pasted script never triggers the full research pipeline.
    let intent: 'create' | 'edit' = 'edit';
    if (!hasScript) {
      intent = looksLikeEdit(text) ? 'edit' : 'create';
      try {
        const c: any = await callStage({ stage: 'classify', text });
        if (c?.intent === 'create' || c?.intent === 'edit') intent = c.intent;
        track(c?.cost || 0);
      } catch { /* keep heuristic guess */ }
    }
    setRunKind(intent);

    try {
      if (intent === 'create') {
        // ── RESEARCH → STUDIO TOQUEYMEDIO DRAFT → VIRAL POLISH (new full script) ──
        setProgress(1); // research
        const researchRes = await callStage({ stage: 'research', topic: text });
        if (!researchRes.ok) throw new Error(researchRes.error || 'Research failed');
        track(researchRes.cost || 0);

        setProgress(2); // draft (Studio, toqueymedio only)
        const draftRes = await callStage({ stage: 'draft', topic: text, bullets: researchRes.message });
        if (!draftRes.ok) throw new Error(draftRes.error || 'Draft failed');
        track(draftRes.cost || 0);

        setProgress(3); // viral elevation
        const viralRes = await callStage({ stage: 'viral', draft: draftRes.message });
        if (!viralRes.ok) throw new Error(viralRes.error || 'Viral pass failed');
        track(viralRes.cost || 0);

        setMessages(p => [...p, { id: `a${Date.now()}`, role: 'assistant', text: viralRes.message || '' }]);
      } else {
        // ── Single-pass edit: do EXACTLY what's asked (hooks, a section, analysis…) ──
        const apiMessages = [...messages.filter(m => m.id !== 'welcome'), userMsg].map(m => ({ role: m.role, content: m.text }));
        const chatRes = await callStage({ stage: 'chat', messages: apiMessages });
        if (!chatRes.ok) throw new Error(chatRes.error || 'Failed');
        track(chatRes.cost || 0);
        setMessages(p => [...p, { id: `a${Date.now()}`, role: 'assistant', text: chatRes.message || '' }]);
      }
    } catch (e: any) {
      setMessages(p => [...p, { id: `e${Date.now()}`, role: 'assistant', text: `Error: ${e.message || 'Something went wrong'}` }]);
    } finally {
      setLoading(false);
      setProgress(0);
      setRunKind(null);
    }
  }

  const status = runKind === 'edit' ? 'Working on your request…' : runKind === 'create' ? (PASS_LABELS[progress] || 'Writing…') : 'Reading your request…';
  return (
    <div className="flex flex-col h-full">
      <PageHeader title="Emotional Storyteller" sub="Researches a story, then writes the full script">
        <Spend session={cost} today={dailySpend} format={formatCost} />
        <Segmented label="Writing style" value={mode} onChange={setMode} options={[
          { value: 'new', label: 'Diez style', title: 'Half viral style, half your Notion story format' },
          { value: 'old', label: 'Viral style', title: 'The original viral style on its own' },
        ]} />
      </PageHeader>
      <ChatLog messages={messages} loading={loading} status={status} step={runKind === 'create' ? progress : 0} intro={{
        icon: 'heart', title: "Who's the story about?",
        text: 'Name a player and what happened to them. You can also paste a script and ask for new hooks or one better section.',
        ideas: ["Luis Díaz, his father's kidnapping and scoring at the World Cup", 'Raúl Jiménez coming back from a fractured skull', "Iniesta's World Cup goal for Dani Jarque", 'A tribute to Diogo Jota'],
        onPick: setInput,
      }} />
      <ChatInput value={input} onChange={setInput} onSend={send} loading={loading} placeholder="A player and their story" />
    </div>
  );
}
