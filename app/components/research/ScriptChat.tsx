'use client';

import { Icon } from '@/app/components/ui/icons';

import { useState, useRef, useEffect, useCallback } from 'react';

interface Attachment {
  name: string;
  type: string;   // 'image' | 'document' | 'text'
  mediaType: string;
  data: string;   // base64
  preview?: string;
  size: string;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  attachments?: Attachment[];
}

function formatBytes(b: number) {
  return b < 1024 ? `${b}B` : b < 1048576 ? `${(b/1024).toFixed(0)}KB` : `${(b/1048576).toFixed(1)}MB`;
}

// Lightweight markdown renderer
function Markdown({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5">
      {lines.map((line, i) => {
        if (line.startsWith('**') && line.endsWith('**') && line.length > 4) {
          return <p key={i} className="font-black text-ink text-sm mt-2">{line.slice(2,-2)}</p>;
        }
        if (line.startsWith('## ')) return <p key={i} className="font-black text-ink text-[15px] mt-3">{line.slice(3)}</p>;
        if (line.startsWith('# '))  return <p key={i} className="font-black text-ink text-[14px] mt-3">{line.slice(2)}</p>;
        if (line.startsWith('- ') || line.startsWith('• ')) {
          return <p key={i} className="text-[13px] text-ink leading-relaxed pl-3">• {line.slice(2)}</p>;
        }
        if (/^\d+\.\s/.test(line)) return <p key={i} className="text-[13px] text-ink leading-relaxed pl-3">{line}</p>;
        if (line.trim() === '') return <div key={i} className="h-1" />;
        // Inline bold
        const parts = line.split(/(\*\*[^*]+\*\*)/g);
        return (
          <p key={i} className="text-[13px] text-ink leading-relaxed">
            {parts.map((p, j) => p.startsWith('**') && p.endsWith('**')
              ? <strong key={j} className="font-bold text-ink">{p.slice(2,-2)}</strong>
              : p
            )}
          </p>
        );
      })}
    </div>
  );
}

export function ScriptChat({ onCost, styles = ['pechefootball', 'fiagoball', '5.at.the.back'] }: { onCost: (c: number) => void; styles?: string[] }) {
  const [messages, setMessages] = useState<Message[]>([{
    id: 'welcome', role: 'assistant',
    text: "Tell me what video you want to make: a topic, a take, a player or a moment. I'll research it and write the full script.\n\nYou can attach images, articles or PDFs too.",
  }]);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(false);
  const [useThinking, setUseThinking] = useState(false);
  const [expandedThinking, setExpandedThinking] = useState<Set<string>>(new Set());
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, loading]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = Math.floor(window.innerHeight * 0.5);
    el.style.height = Math.min(el.scrollHeight, maxH) + 'px';
  }, [input]);

  const handleFiles = useCallback(async (files: FileList | null) => {
    if (!files?.length) return;
    const newAtts: Attachment[] = [];
    for (const file of Array.from(files)) {
      const data = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res((r.result as string).split(',')[1]);
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      const isImage = file.type.startsWith('image/');
      const isPDF = file.type === 'application/pdf';
      newAtts.push({
        name: file.name,
        type: isImage ? 'image' : isPDF ? 'document' : 'text',
        mediaType: file.type || 'text/plain',
        data,
        preview: isImage ? `data:${file.type};base64,${data}` : undefined,
        size: formatBytes(file.size),
      });
    }
    setAttachments(p => [...p, ...newAtts]);
  }, []);

  const send = async () => {
    const text = input.trim();
    if (!text && !attachments.length) return;
    if (loading) return;

    // Build user content blocks
    const contentBlocks: any[] = [];
    for (const att of attachments) {
      if (att.type === 'image') {
        contentBlocks.push({ type: 'image', source: { type: 'base64', media_type: att.mediaType, data: att.data } });
      } else if (att.type === 'document') {
        contentBlocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: att.data } });
      } else {
        contentBlocks.push({ type: 'text', text: `[Attached file: ${att.name}]\n${atob(att.data)}` });
      }
    }
    if (text) contentBlocks.push({ type: 'text', text });

    const userMsg: Message = { id: `u${Date.now()}`, role: 'user', text, attachments: [...attachments] };
    setMessages(p => [...p, userMsg]);
    setInput(''); setAttachments([]);
    setLoading(true);

    // Build API messages (exclude welcome, format for Anthropic)
    const apiMessages = [...messages.filter(m => m.id !== 'welcome'), userMsg].map(m => ({
      role: m.role,
      content: m.role === 'user' && m.id === userMsg.id
        ? contentBlocks
        : m.text,
    }));

    try {
      const res = await fetch('/api/football/scriptchat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: apiMessages, useThinking, styles }),
      });
      const data = await res.json();
      if (data.cost) onCost(data.cost);
      setMessages(p => [...p, {
        id: `a${Date.now()}`,
        role: 'assistant',
        text: data.ok ? data.message : `Error: ${data.error}`,
        thinking: data.thinking || undefined,
      }]);
    } catch (e: any) {
      setMessages(p => [...p, { id: `e${Date.now()}`, role: 'assistant', text: 'Network error — try again.' }]);
    } finally { setLoading(false); }
  };

  const toggleThinking = (id: string) => {
    setExpandedThinking(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">

      {/* Messages */}
      <div className="flex-1 overflow-y-auto min-h-0"><div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {messages.map(msg => (
          <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} items-end gap-2`}>

            <div className={`max-w-[92%] space-y-2 ${msg.role === 'user' ? 'items-end' : 'items-start'} flex flex-col`}>

              {/* Attachments preview */}
              {msg.attachments?.length ? (
                <div className="flex flex-wrap gap-1.5 justify-end">
                  {msg.attachments.map((att, i) => (
                    <div key={i} className="flex items-center gap-1.5 bg-white border border-line rounded-xl px-2.5 py-1.5 shadow-sm">
                      {att.preview
                        ? <img src={att.preview} className="w-8 h-8 rounded-lg object-cover" />
                        : <span className="text-[14px]">{att.type === 'document' ? '📄' : '📎'}</span>}
                      <div>
                        <p className="text-xs font-semibold text-ink max-w-[100px] truncate">{att.name}</p>
                        <p className="text-xs text-dim">{att.size}</p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Thinking block */}
              {msg.thinking && (
                <div className="w-full">
                  <button onClick={() => toggleThinking(msg.id)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-violet-400 hover:text-accent transition-colors">
                    {expandedThinking.has(msg.id) ? 'Hide thinking' : 'Show thinking'}
                    <span className="text-xs">{expandedThinking.has(msg.id) ? '▲' : '▼'}</span>
                  </button>
                  {expandedThinking.has(msg.id) && (
                    <div className="mt-1.5 bg-violet-50 border border-violet-200 rounded-xl p-3 text-xs text-violet-700 leading-relaxed whitespace-pre-wrap font-mono">
                      {msg.thinking}
                    </div>
                  )}
                </div>
              )}

              {/* Message bubble */}
              {msg.text && (
                <div className={`rounded-2xl px-4 py-3 shadow-sm ${
                  msg.role === 'user'
                    ? 'bg-accent text-white rounded-br-sm'
                    : 'bg-white border border-line rounded-bl-sm'
                }`}>
                  {msg.role === 'user'
                    ? <p className="text-[15px] leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                    : <Markdown text={msg.text} />
                  }
                </div>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex items-end gap-2">
            <div className="bg-white border border-line rounded-2xl rounded-bl-sm px-4 py-3 shadow-sm">
              <div className="flex items-center gap-2">
                <span className="animate-spin inline-block w-3 h-3 border-2 border-violet-500 border-t-transparent rounded-full" />
                <span className="text-xs text-dim">
                  {useThinking ? 'Thinking deeply…' : 'Researching + writing…'}
                </span>
              </div>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div></div>

      {/* Attachment previews */}
      {attachments.length > 0 && (
        <div className="px-4 py-2 flex flex-wrap gap-2 border-t border-line bg-white shrink-0">
          {attachments.map((att, i) => (
            <div key={i} className="flex items-center gap-1.5 bg-soft border border-line rounded-xl px-2.5 py-1.5">
              {att.preview
                ? <img src={att.preview} className="w-6 h-6 rounded-lg object-cover" />
                : <span className="text-sm">{att.type === 'document' ? '📄' : '📝'}</span>}
              <span className="text-xs font-semibold text-dim max-w-[80px] truncate">{att.name}</span>
              <button onClick={() => setAttachments(p => p.filter((_,j) => j !== i))}
                className="text-dim hover:text-red-400 text-[13px] ml-0.5">×</button>
            </div>
          ))}
        </div>
      )}

      {/* Input area */}
      <div className="border-t border-line bg-white px-4 py-3 shrink-0">
        <div className="flex gap-2.5 items-end max-w-3xl mx-auto">
          <div className="flex-1 bg-soft border border-line rounded-2xl flex flex-col overflow-hidden focus-within:border-violet-400 focus-within:ring-2 focus-within:ring-violet-100 transition-all">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              placeholder="What video do you want to make?" aria-label="Message"
              rows={1}
              className="w-full text-sm bg-transparent px-4 pt-3 pb-1 resize-none overflow-y-auto focus:outline-none placeholder:text-[#746e87] text-ink leading-relaxed"
              style={{ minHeight: 44, maxHeight: '50vh' }}
            />
            <div className="flex items-center justify-between px-3 pb-2">
              <div className="flex items-center gap-1">
                <button onClick={() => fileRef.current?.click()}
                  title="Attach file"
                  className="min-h-[32px] px-2 gap-1.5 rounded-lg flex items-center justify-center text-dim hover:text-accent hover:bg-violet-50 transition-all text-[14px]">
                  <Icon name="folder" size={16} /><span className="text-[13px] font-semibold">Attach</span>
                </button>
                <button
                  onClick={() => setUseThinking(t => !t)}
                  title={useThinking ? 'Extended thinking ON — deep reasoning, slower' : 'Enable extended thinking'}
                  className={`flex items-center gap-1 px-2.5 min-h-[32px] rounded-lg text-[13px] font-semibold transition-all ${useThinking ? 'bg-violet-100 text-violet-700 border border-violet-300' : 'text-dim hover:text-violet-500'}`}>
                  {useThinking ? 'Thinking longer' : 'Think longer'}
                </button>
              </div>
              
            </div>
          </div>
          <button onClick={send} disabled={loading || (!input.trim() && !attachments.length)}
            className="btn-primary !min-h-[48px]" aria-label="Send">
            <Icon name="up" />
          </button>
        </div>
        <input ref={fileRef} type="file" className="hidden" multiple
          accept="image/*,application/pdf,text/plain,text/markdown,.md,.txt,.csv"
          onChange={e => handleFiles(e.target.files)} />
      </div>
    </div>
  );
}
