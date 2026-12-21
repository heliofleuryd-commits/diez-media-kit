'use client';

import { useState, useEffect } from 'react';
import { PageHeader, Segmented, Spend } from '@/app/components/ui';
import { ChatInput, ChatLog } from '@/app/components/ui/chat';
import { Icon } from '@/app/components/ui/icons';
import { getDailySpend, addSpend, formatCost } from '@/lib/football/costTracker';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

type Mode = 'story' | 'videos' | 'trending';

const MODE_META: Record<Mode, { label: string; title: string; welcome: string; placeholder: string }> = {
  story: {
    label: 'My story', title: "Who's the story about?",
    welcome: 'Name a player and their wound, comeback or injustice. The script comes out in the @lafechadeportes style, in English.',
    placeholder: 'A player and their story',
  },
  videos: {
    label: 'His videos', title: "Stories he hasn't told yet",
    welcome: 'Get the strongest untold stories in his lane, then reply with a number to have one written.',
    placeholder: 'Reply with a number, or type your own story',
  },
  trending: {
    label: 'Trending', title: 'What football is talking about now',
    welcome: 'Get the emotional stories doing well right now, then reply with a number to have one written.',
    placeholder: 'Reply with a number, or type your own story',
  },
};

const PASS_LABELS = ['Researching the story…', 'Researching — origin, wound, redemption…', 'Drafting in La Fecha\'s voice…', 'Polishing — hook, flow, English punch…'];

function looksLikeEdit(text: string): boolean {
  const t = text.toLowerCase();
  const pasted = text.length > 240 || (text.match(/\n/g)?.length ?? 0) >= 3;
  const narrow = /\b(hook|hooks|alternativ|rephrase|reword|rewrite|shorten|shorter|longer|punch|variati|option|caption|hashtag|title|section|cta|intro|outro|opening|ending|closing|analy|feedback|critique|improve|tweak|only|just)\b/.test(t);
  return pasted || narrow;
}

// If the user replies with just a number, resolve it to that line from the most
// recent assistant ideas list so we write the idea rather than the bare digit.
function resolveTopic(input: string, messages: Message[]): string {
  const m = input.trim().match(/^(\d{1,2})[.)]?$/);
  if (!m) return input.trim();
  const n = m[1];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'assistant') continue;
    const line = messages[i].text.split('\n').find(l => new RegExp(`^\\s*${n}[.)]`).test(l));
    if (line) return line.replace(/^\s*\d{1,2}[.)]\s*/, '').replace(/\*\*/g, '').trim();
  }
  return input.trim();
}

export function LaFechaStoryteller() {
  const [mode, setMode] = useState<Mode>('story');
  const [messages, setMessages] = useState<Message[]>([{ id: 'welcome', role: 'assistant', text: MODE_META.story.welcome }]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [runKind, setRunKind] = useState<'create' | 'edit' | 'ideas' | null>(null);
  const [cost, setCost] = useState(0);
  const [dailySpend, setDailySpend] = useState(0);

  useEffect(() => { setDailySpend(getDailySpend()); }, []);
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

  // Switching mode resets the thread so each mode starts clean with its own welcome.
  function switchMode(m: Mode) {
    if (m === mode) return;
    setMode(m);
    setMessages([{ id: `welcome-${m}`, role: 'assistant', text: MODE_META[m].welcome }]);
    setInput('');
  }

  async function callStage(payload: any): Promise<any> {
    const res = await fetch('/api/football/la-fecha', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    try { return JSON.parse(text); }
    catch { return { ok: false, error: `Server returned invalid response (${res.status})` }; }
  }

  async function getIdeas() {
    if (loading) return;
    setLoading(true);
    setRunKind('ideas');
    try {
      const r = await callStage({ stage: 'ideas', source: mode === 'trending' ? 'trending' : 'videos' });
      if (!r.ok) throw new Error(r.error || 'Failed to fetch ideas');
      track(r.cost || 0);
      setMessages(p => [...p, { id: `a${Date.now()}`, role: 'assistant', text: r.message || '' }]);
    } catch (e: any) {
      setMessages(p => [...p, { id: `e${Date.now()}`, role: 'assistant', text: `Error: ${e.message || 'Something went wrong'}` }]);
    } finally {
      setLoading(false);
      setRunKind(null);
    }
  }

  async function send() {
    const raw = input.trim();
    if (!raw || loading) return;

    const userMsg: Message = { id: `u${Date.now()}`, role: 'user', text: raw };
    const topic = resolveTopic(raw, messages);
    setMessages(p => [...p, userMsg]);
    setInput('');
    setLoading(true);

    const hasScript = messages.some(m => m.role === 'assistant' && !m.id.startsWith('welcome'));

    // In story mode a first message is classified (create vs edit). In videos/trending
    // mode a first reply (a picked idea or a typed topic) is always a create.
    let intent: 'create' | 'edit' = 'edit';
    if (!hasScript) {
      if (mode !== 'story') {
        intent = 'create';
      } else {
        intent = looksLikeEdit(raw) ? 'edit' : 'create';
        try {
          const c: any = await callStage({ stage: 'classify', text: raw });
          if (c?.intent === 'create' || c?.intent === 'edit') intent = c.intent;
          track(c?.cost || 0);
        } catch { /* keep heuristic guess */ }
      }
    }
    setRunKind(intent);

    try {
      if (intent === 'create') {
        setProgress(1);
        const researchRes = await callStage({ stage: 'research', topic });
        if (!researchRes.ok) throw new Error(researchRes.error || 'Research failed');
        track(researchRes.cost || 0);

        setProgress(2);
        const draftRes = await callStage({ stage: 'draft', topic, bullets: researchRes.message });
        if (!draftRes.ok) throw new Error(draftRes.error || 'Draft failed');
        track(draftRes.cost || 0);

        setProgress(3);
        const viralRes = await callStage({ stage: 'viral', draft: draftRes.message });
        if (!viralRes.ok) throw new Error(viralRes.error || 'Polish pass failed');
        track(viralRes.cost || 0);

        setMessages(p => [...p, { id: `a${Date.now()}`, role: 'assistant', text: viralRes.message || '' }]);
      } else {
        const apiMessages = [...messages.filter(m => !m.id.startsWith('welcome')), userMsg].map(m => ({ role: m.role, content: m.text }));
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

  const status = runKind === 'ideas' ? 'Finding the best stories…' : runKind === 'edit' ? 'Working on your request…' : runKind === 'create' ? (PASS_LABELS[progress] || 'Writing…') : 'Reading your request…';
  const started = messages.some(m => !m.id.startsWith('welcome'));
  const ideasButton = (cls: string) => <button onClick={getIdeas} disabled={loading} className={cls}><Icon name="spark" />{started ? 'More ideas' : 'Get story ideas'}</button>;
  return (
    <div className="flex flex-col h-full">
      <PageHeader title="La Fecha" sub="Scripts in the @lafechadeportes style, in English">
        <Spend session={cost} today={dailySpend} format={formatCost} />
        <Segmented label="Where the story comes from" value={mode} onChange={switchMode} options={(['story', 'videos', 'trending'] as const).map(m => ({ value: m, label: MODE_META[m].label }))} />
      </PageHeader>
      <ChatLog messages={messages} loading={loading} status={status} step={runKind === 'create' ? progress : 0} intro={{
        icon: 'calendar', title: MODE_META[mode].title, text: MODE_META[mode].welcome,
        ideas: mode === 'story' ? ["João Cancelo and his mother's death", 'Vinícius, the man who beat the critics', 'Luva de Pedreiro, from the dirt field to fame'] : [],
        onPick: setInput, action: mode !== 'story' && ideasButton('btn-primary'),
      }} />
      <ChatInput value={input} onChange={setInput} onSend={send} loading={loading} placeholder={MODE_META[mode].placeholder}
        before={mode !== 'story' && started ? ideasButton('btn-ghost') : undefined} />
    </div>
  );
}
