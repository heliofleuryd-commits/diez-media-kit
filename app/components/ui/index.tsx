'use client';

import { useState } from 'react';
import { Icon, type IconName } from './icons';

/** The title bar every Studio page starts with. */
export function PageHeader({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <header className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-3 bg-white border-b border-line px-5 sm:px-7 py-4">
      <div className="min-w-0 flex-1 basis-48">
        <h1 className="text-xl font-extrabold tracking-tight text-ink">{title}</h1>
        {sub && <p className="text-sm text-dim mt-0.5">{sub}</p>}
      </div>
      {children}
    </header>
  );
}

/** A row of choices where one is on. */
export function Segmented<T extends string>({ value, onChange, options, label }: {
  value: T; onChange: (v: T) => void; label: string; options: readonly { value: T; label: string; title?: string }[];
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-xl bg-[#e8e4f5] p-1">
      {options.map(o => (
        <button key={o.value} type="button" title={o.title} aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={`min-h-[36px] px-3.5 rounded-lg text-[13px] font-semibold whitespace-nowrap transition-colors ${value === o.value ? 'bg-white text-accent shadow-sm' : 'text-[#4d4663] hover:text-ink'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** What the AI tools have cost so far. */
export function Spend({ session, today, format }: { session?: number; today: number; format: (n: number) => string }) {
  return (
    <p className="text-xs text-dim tabular-nums whitespace-nowrap" title="What the AI tools have cost">
      {session ? <>This chat {format(session)}, today </> : 'Spent today '}<span className={today >= 1.8 ? 'text-amber-700 font-bold' : 'font-semibold'}>{format(today)}</span>
    </p>
  );
}

export function EmptyState({ icon, title, children, action }: { icon: IconName; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rounded-2xl bg-white border border-line px-6 py-14 text-center">
      <Icon name={icon} size={36} className="mx-auto mb-3 text-accent" />
      <h2 className="text-lg font-bold text-ink">{title}</h2>
      {children && <div className="text-sm text-dim max-w-md mx-auto mt-1.5">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn-ghost" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1800); } catch { /* clipboard blocked */ }
    }}>
      <Icon name={done ? 'check' : 'copy'} size={15} />{done ? 'Copied' : label}
    </button>
  );
}
