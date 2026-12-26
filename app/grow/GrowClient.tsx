'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { CONSENT_TEXT } from '@/lib/growConsent';

export interface Side { count: string; date: string; shot: string | null }
export interface Result { moment: string; gain: string; time: string; account?: string; before?: Side; after?: Side }

const LEARN = [
  'How to spot a big moment before everyone else',
  'How to write hooks that stop the scroll',
  'How to turn views into followers',
];
const card = 'rounded-2xl border border-white/10 bg-[#141418]';
const input = 'w-full h-12 rounded-xl bg-[#0b0b0e] border border-white/15 text-white placeholder:text-white/40 px-4 text-base font-medium outline-none focus-visible:border-white/60';

/** Where the visitor came from: the link's utm_source, else the site that sent them. */
function trafficSource() {
  const utm = new URLSearchParams(window.location.search).get('utm_source');
  if (utm) return utm;
  try { const h = new URL(document.referrer).hostname; return h && h !== window.location.hostname ? h : 'direct'; } catch { return 'direct'; }
}

interface Done { id: string; email: string }

function SignupForm({ onDone }: { onDone: (d: Done) => void }) {
  const uid = useId();
  const [firstName, setFirstName] = useState('');
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!consent) { setError('Tick the box so I can email you.'); return; }
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/grow', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName, email, consent, website, source: trafficSource() }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setError(j.error || 'Something went wrong. Try again.'); return; }
      onDone({ id: j.id, email });
    } catch { setError('No connection. Try again.'); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className={`${card} p-4 flex flex-col gap-3`}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor={`${uid}-name`} className="sr-only">First name</label>
          <input id={`${uid}-name`} className={input} placeholder="First name" autoComplete="given-name" required maxLength={60}
            value={firstName} onChange={e => setFirstName(e.target.value)} />
        </div>
        <div>
          <label htmlFor={`${uid}-email`} className="sr-only">Email</label>
          <input id={`${uid}-email`} className={input} type="email" inputMode="email" placeholder="Email" autoComplete="email" required maxLength={200}
            value={email} onChange={e => setEmail(e.target.value)} />
        </div>
      </div>
      {/* People never see this field. Bots fill it in. */}
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={website} onChange={e => setWebsite(e.target.value)} />
      <label className="flex items-start gap-3 text-[13px] leading-snug text-white/70 font-medium">
        <input type="checkbox" checked={consent} onChange={e => { setConsent(e.target.checked); setError(''); }}
          className="mt-0.5 h-5 w-5 flex-shrink-0 rounded accent-white" />
        <span>{CONSENT_TEXT} <Link href="/grow/privacy" className="underline underline-offset-2 text-white/90">Privacy policy</Link></span>
      </label>
      <button type="submit" disabled={busy}
        className="min-h-[52px] rounded-xl bg-white text-black font-bold text-base transition-transform active:scale-[0.98] disabled:opacity-60">
        {busy ? 'One second…' : 'Get it first'}
      </button>
      <p role="alert" className={`text-sm font-semibold text-center ${error ? 'text-[#ff9b9b]' : 'hidden'}`}>{error}</p>
      <p className="text-xs text-white/50 text-center font-medium">Free. Unsubscribe any time.</p>
    </form>
  );
}

function Thanks({ done }: { done: Done }) {
  const [answer, setAnswer] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!answer.trim() || state === 'busy') return;
    setState('busy');
    try {
      const res = await fetch('/api/grow', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: done.id, email: done.email, answer }),
      });
      setState(res.ok ? 'sent' : 'error');
    } catch { setState('error'); }
  }

  return (
    <div className={`${card} p-5 flex flex-col gap-4`} role="status">
      <div>
        <h2 className="font-extrabold text-2xl leading-none text-white">You&apos;re in.</h2>
        <p className="mt-2 text-white/70 font-medium">I&apos;ll email you the moment it drops.</p>
      </div>
      {state === 'sent' ? (
        <p className="font-semibold text-white">Got it. Thanks.</p>
      ) : (
        <form onSubmit={send} className="flex flex-col gap-3">
          <label htmlFor="grow-answer" className="font-semibold text-white">
            What&apos;s stopping you growing right now? <span className="font-medium text-white/50 text-sm">(optional)</span>
          </label>
          <textarea id="grow-answer" rows={3} maxLength={1000} value={answer} onChange={e => setAnswer(e.target.value)}
            className="w-full rounded-xl bg-[#0b0b0e] border border-white/15 text-white placeholder:text-white/40 px-4 py-3 text-base font-medium outline-none focus-visible:border-white/60"
            placeholder="One line is plenty." />
          <button type="submit" disabled={!answer.trim() || state === 'busy'}
            className="h-12 rounded-xl font-semibold text-white border border-white/20 bg-white/5 disabled:opacity-45">
            {state === 'busy' ? 'Sending…' : 'Send'}
          </button>
          {state === 'error' && <p role="alert" className="text-sm font-semibold text-[#ff9b9b]">That didn&apos;t save. Try again.</p>}
        </form>
      )}
    </div>
  );
}

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <h2 className="text-xs font-bold uppercase tracking-[0.2em] text-white/50">{children}</h2>
);

export default function GrowClient({ results }: { results: Result[] }) {
  const [done, setDone] = useState<Done | null>(null);
  // The thank-you replaces the form the visitor used, so bring it into view
  useEffect(() => { if (done) document.getElementById('grow-top')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [done]);

  return (
    <main className="min-h-screen font-montserrat text-white px-5 pb-16">
      <div className="mx-auto w-full max-w-xl">
        {/* First screen */}
        <section id="grow-top" className="pt-6 sm:pt-12 flex flex-col gap-4">
          <p className="text-sm font-extrabold tracking-[0.2em] text-white/60">DIEZ</p>
          <h1 className="font-extrabold text-[2rem] sm:text-5xl leading-[1.08] tracking-tight">
            I gained 300K followers in 30 days. <span className="text-white/55">Here&apos;s how.</span>
          </h1>
          <p className="text-base sm:text-lg font-medium text-white/70">
            I&apos;m putting it all in a free course. Get it before anyone else.
          </p>
          {done ? <Thanks done={done} /> : <SignupForm onDone={setDone} />}
        </section>

        {/* Results */}
        <section className="mt-16 flex flex-col gap-4">
          <SectionTitle>Why it works</SectionTitle>
          <p className="text-2xl font-extrabold tracking-tight leading-tight">Three big moments. One way of working.</p>
          <div className="grid grid-cols-1 gap-4">
            {results.map(r => (
              <article key={r.moment} className={`${card} p-5`}>
                <p className="text-xs font-bold uppercase tracking-[0.18em] text-white/50">{r.moment}</p>
                <p className="mt-2 font-extrabold leading-none text-5xl sm:text-6xl tracking-tight">{r.gain}</p>
                <p className="mt-1.5 font-medium text-white/70">followers {r.time}{r.account ? ` · ${r.account}` : ''}</p>
                {r.before && r.after && (
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    {([['Before', r.before], ['After', r.after]] as const).map(([label, side]) => (
                      <figure key={label} className="rounded-xl border border-white/10 bg-[#0b0b0e] p-3">
                        <figcaption className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/45">{label} · {side.date}</figcaption>
                        <p className="mt-1 text-xl font-extrabold">{side.count}</p>
                        {side.shot && <img src={side.shot} alt={`${r.account ?? r.moment} ${label.toLowerCase()}: ${side.count} followers on ${side.date}`} loading="lazy" className="mt-3 w-full rounded-lg border border-white/10" />}
                      </figure>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
          <p className="text-xs font-medium text-white/45">My results, on my accounts. Yours will depend on your niche, your timing and the work you put in.</p>
        </section>

        {/* What's in it */}
        <section className="mt-16 flex flex-col gap-4">
          <SectionTitle>What you&apos;ll learn</SectionTitle>
          <ol className={`${card} divide-y divide-white/10`}>
            {LEARN.map((t, i) => (
              <li key={t} className="p-4 flex items-center gap-4">
                <span className="text-sm font-bold text-white/40 w-5 flex-shrink-0">0{i + 1}</span>
                <span className="font-semibold text-[17px] leading-snug">{t}</span>
              </li>
            ))}
          </ol>
        </section>

        {/* Second form */}
        <section className="mt-16 flex flex-col gap-4">
          <SectionTitle>Get it first</SectionTitle>
          <p className="text-2xl font-extrabold tracking-tight leading-tight">It isn&apos;t out yet. Leave your email and you&apos;ll have it the day it is.</p>
          {done
            ? <p className={`${card} p-5 font-semibold`}>You&apos;re in. I&apos;ll email you the moment it drops.</p>
            : <SignupForm onDone={setDone} />}
        </section>

        <footer className="mt-14 text-center text-xs font-medium text-white/45">
          © Diez · <Link href="/grow/privacy" className="underline underline-offset-2">Privacy policy</Link>
        </footer>
      </div>
    </main>
  );
}
