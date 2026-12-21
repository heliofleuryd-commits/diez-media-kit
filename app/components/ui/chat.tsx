'use client';

import { useEffect, useRef } from 'react';
import { CopyButton } from '.';
import { Icon, type IconName } from './icons';

export interface ChatMessage { id: string; role: 'user' | 'assistant'; text: string }

/** Plain script text: **bold**, and a line that is all bold becomes a heading. */
export function ChatText({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-[15px] leading-relaxed text-ink">
      {text.split('\n').map((line, i) => {
        if (line.length > 4 && line.startsWith('**') && line.endsWith('**')) return <p key={i} className="font-bold text-sm text-accent pt-2">{line.slice(2, -2)}</p>;
        if (!line.trim()) return <div key={i} className="h-1" />;
        return <p key={i}>{line.split(/(\*\*[^*]+\*\*)/g).map((p, j) => p.startsWith('**') && p.endsWith('**') ? <strong key={j}>{p.slice(2, -2)}</strong> : p)}</p>;
      })}
    </div>
  );
}

/** The conversation, or a start screen with ideas to click while it is still empty. */
export function ChatLog({ messages, loading, status, step, steps = 3, intro }: {
  messages: ChatMessage[]; loading: boolean; status: string; step: number; steps?: number;
  intro: { icon: IconName; title: string; text: string; ideas: string[]; onPick: (idea: string) => void; action?: React.ReactNode };
}) {
  const endRef = useRef<HTMLDivElement>(null);
  const list = messages.filter(m => !m.id.startsWith('welcome'));
  useEffect(() => { if (list.length) endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [list.length, loading, step]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {!list.length && !loading && (
          <div className="text-center pt-[6vh]">
            <Icon name={intro.icon} size={38} className="mx-auto mb-4 text-accent" />
            <h2 className="text-2xl font-extrabold tracking-tight text-ink">{intro.title}</h2>
            <p className="text-[15px] text-dim max-w-lg mx-auto mt-2">{intro.text}</p>
            {intro.action && <div className="mt-6">{intro.action}</div>}
            {intro.ideas.length > 0 && (
              <div className="grid sm:grid-cols-2 gap-2.5 mt-7 text-left">
                {intro.ideas.map(idea => (
                  <button key={idea} onClick={() => intro.onPick(idea)} className="panel px-4 py-3.5 text-sm font-semibold text-ink text-left hover:border-[#b9a5f0] hover:bg-[#fbfaff] transition-colors">{idea}</button>
                ))}
              </div>
            )}
          </div>
        )}
        {list.map(m => m.role === 'user' ? (
          <div key={m.id} className="flex justify-end">
            <p className="max-w-[85%] rounded-2xl bg-accent text-white px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap">{m.text}</p>
          </div>
        ) : (
          <div key={m.id} className={`rounded-2xl border px-5 py-4 ${m.text.startsWith('Error:') ? 'bg-red-50 border-red-200' : 'bg-white border-line'}`}>
            <ChatText text={m.text} />
            {!m.text.startsWith('Error:') && <div className="mt-4"><CopyButton text={m.text} /></div>}
          </div>
        ))}
        {loading && (
          <div className="panel px-5 py-4" role="status">
            <p className="flex items-center gap-3 text-sm font-semibold text-ink">
              <span className="animate-spin w-4 h-4 border-2 border-accent border-t-transparent rounded-full" />{status}
            </p>
            {step > 0 && (
              <div className="flex gap-1.5 mt-3" aria-label={`Step ${step} of ${steps}`}>
                {Array.from({ length: steps }, (_, i) => <span key={i} className={`h-1.5 flex-1 rounded-full ${i < step ? 'bg-accent' : 'bg-[#e8e4f5]'}`} />)}
              </div>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}

/** The box you type in. Enter sends, Shift+Enter starts a new line. */
export function ChatInput({ value, onChange, onSend, loading, placeholder, before }: {
  value: string; onChange: (v: string) => void; onSend: () => void; loading: boolean; placeholder: string; before?: React.ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight + 2, Math.floor(window.innerHeight * 0.4)) + 'px';
  }, [value]);
  return (
    <div className="shrink-0 border-t border-line bg-white">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-3.5">
        {before && <div className="mb-3">{before}</div>}
        <div className="flex gap-2.5 items-end">
          <textarea ref={ref} value={value} rows={1} aria-label="Message" placeholder={placeholder} onChange={e => onChange(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); } }}
            className="field flex-1 !min-h-[48px] !py-3 text-[15px] resize-none" />
          <button onClick={onSend} disabled={loading || !value.trim()} className="btn-primary !min-h-[48px]"><Icon name="up" /><span className="hidden sm:inline">Send</span></button>
        </div>
      </div>
    </div>
  );
}
