'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { CONSENT_TEXT } from '@/lib/growConsent';

export interface Result { moment: string; gain: string; time: string }
export interface Account { name: string; label: string; count: string; shot: string; alt: string; gap?: string; before?: { shot: string; alt: string; label: string; count: string } }

const LEARN = [
  ['Spot it', 'How to spot a big moment before everyone else'],
  ['Hook it', 'How to write hooks that stop the scroll'],
  ['Keep it', 'How to turn views into followers'],
];
const field = 'w-full h-12 bg-white border border-[#bdbdbd] px-4 text-base font-medium text-black placeholder:text-[#767676] outline-none focus:border-black';
const button = 'w-full h-14 bg-[#222] text-white font-bold uppercase tracking-wide text-base disabled:opacity-60';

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
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/grow', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName, email, website, source: trafficSource() }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setError(j.error || 'Something went wrong. Try again.'); return; }
      onDone({ id: j.id, email });
    } catch { setError('No connection. Try again.'); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 text-left">
      <label htmlFor={`${uid}-name`} className="sr-only">First name</label>
      <input id={`${uid}-name`} className={field} placeholder="First name" autoComplete="given-name" required maxLength={60}
        value={firstName} onChange={e => setFirstName(e.target.value)} />
      <label htmlFor={`${uid}-email`} className="sr-only">Email</label>
      <input id={`${uid}-email`} className={field} type="email" inputMode="email" placeholder="Email" autoComplete="email" required maxLength={200}
        value={email} onChange={e => setEmail(e.target.value)} />
      {/* People never see this field. Bots fill it in. */}
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={website} onChange={e => setWebsite(e.target.value)} />
      <button type="submit" disabled={busy} className={button}>{busy ? 'One second…' : 'Get it first'}</button>
      {error && <p role="alert" className="text-sm font-semibold text-[#b00020] text-center">{error}</p>}
      <p className="text-xs text-[#555] text-center leading-relaxed">
        Free. Unsubscribe any time.<br />
        {CONSENT_TEXT} <Link href="/grow/privacy" className="underline whitespace-nowrap">Privacy policy</Link>
      </p>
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
    <div className="flex flex-col gap-4 text-left" role="status">
      <div className="text-center">
        <p className="font-black uppercase text-2xl">You&apos;re in.</p>
        <p className="mt-1 text-[#333] font-medium">I&apos;ll email you the moment it drops.</p>
      </div>
      {state === 'sent' ? (
        <p className="font-semibold text-center">Got it. Thanks.</p>
      ) : (
        <form onSubmit={send} className="flex flex-col gap-3">
          <label htmlFor="grow-answer" className="font-bold">
            What&apos;s stopping you growing right now? <span className="font-medium text-[#666] text-sm">(optional)</span>
          </label>
          <textarea id="grow-answer" rows={3} maxLength={1000} value={answer} onChange={e => setAnswer(e.target.value)}
            className="w-full bg-white border border-[#bdbdbd] px-4 py-3 text-base font-medium text-black placeholder:text-[#767676] outline-none focus:border-black"
            placeholder="One line is plenty." />
          <button type="submit" disabled={!answer.trim() || state === 'busy'} className={button}>{state === 'busy' ? 'Sending…' : 'Send'}</button>
          {state === 'error' && <p role="alert" className="text-sm font-semibold text-[#b00020]">That didn&apos;t save. Try again.</p>}
        </form>
      )}
    </div>
  );
}

const Title = ({ children }: { children: React.ReactNode }) => (
  <h2 className="font-black uppercase text-[1.7rem] sm:text-4xl leading-tight">{children}</h2>
);
/** One profile screenshot in a fixed frame, so a pair lines up: same size, pinned to the top. */
const Shot = ({ title, count, src, alt }: { title: string; count: string; src: string; alt: string }) => (
  <figure>
    <figcaption>
      <span className="block font-black uppercase text-lg sm:text-2xl leading-none">{title}</span>
      <span className="block mt-1 font-black text-[2.1rem] sm:text-6xl leading-none">{count}</span>
      <span className="block text-xs sm:text-sm font-bold uppercase">followers</span>
    </figcaption>
    <img src={src} alt={alt} loading="lazy" className="mt-2 w-full h-auto" />
  </figure>
);
const Divider = () => <hr className="my-9 sm:my-12 border-0 border-t border-dashed border-[#9a9a9a]" />;

export default function GrowClient({ results, accounts }: { results: Result[]; accounts: Account[] }) {
  const [done, setDone] = useState<Done | null>(null);
  // Count the visit once, with where it came from. No cookies, nothing kept on the phone.
  useEffect(() => {
    fetch('/api/grow/visit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: trafficSource() }), keepalive: true }).catch(() => {});
  }, []);
  // The thank-you replaces the form the visitor used, so bring it into view
  useEffect(() => { if (done) document.getElementById('grow-top')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [done]);

  return (
    <main className="min-h-screen font-montserrat text-black text-center px-5 pb-14">
      <div className="mx-auto w-full max-w-md sm:max-w-2xl">
        {/* First screen */}
        <section id="grow-top" className="pt-6 sm:pt-14">
          <h1 className="font-black uppercase text-[1.7rem] sm:text-5xl leading-[1.1]">
            Grow &amp; monetise social media <span className="block">as a busy creator</span>
          </h1>
          <p className="mt-3 text-base sm:text-lg font-medium text-[#333]">
            I gained 300K followers in 30 days. It&apos;s all going in a free course. Get it first.
          </p>
          <div className="mt-5 mx-auto max-w-md">
            {done ? <Thanks done={done} /> : <SignupForm onDone={setDone} />}
          </div>
        </section>

        {/* Results: one light blue band, edge to edge */}
        <section className="mt-8 py-8 sm:mt-12 sm:py-12 bg-[#e6f1fb] shadow-[0_0_0_100vmax_#e6f1fb] [clip-path:inset(0_-100vmax)]">
          <Title>Why it works</Title>
          <p className="mt-2 font-medium text-[#333]">Three big moments. One way of working.</p>
          <div className="mt-6 grid grid-cols-3 gap-3 sm:gap-8">
            {results.map(r => (
              <div key={r.moment}>
                <p className="font-black text-[1.75rem] sm:text-5xl leading-none">{r.gain}</p>
                <p className="mt-1.5 text-xs sm:text-base font-bold uppercase leading-tight">{r.moment}</p>
                <p className="text-[11px] sm:text-sm font-medium text-[#555]">{r.time}</p>
              </div>
            ))}
          </div>
          {accounts.length > 0 && (
            <div className="mt-8 flex flex-col gap-8 sm:mt-12 sm:gap-12">
              {accounts.map(a => (
                <div key={a.shot}>
                  <p className="font-black uppercase text-lg">{a.name}</p>
                  {a.before ? (
                    <div className="mt-3 grid grid-cols-[1fr_auto_1fr] gap-2 sm:gap-4 items-start">
                      <Shot title="Before" count={a.before.count} src={a.before.shot} alt={a.before.alt} />
                      <div className="flex flex-col items-center justify-center self-center font-black uppercase" aria-label={a.gap ? `${a.gap} later` : 'later'}>
                        {a.gap && <span className="text-[10px] sm:text-sm leading-tight max-w-[3.5rem] sm:max-w-none">{a.gap}</span>}
                        <span className="text-2xl sm:text-4xl leading-none" aria-hidden="true">→</span>
                      </div>
                      <Shot title="After" count={a.count} src={a.shot} alt={a.alt} />
                    </div>
                  ) : (
                    <div className="mt-4 mx-auto max-w-md"><Shot title="Today" count={a.count} src={a.shot} alt={a.alt} /></div>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="mt-6 text-xs font-medium text-[#666]">My results, on my accounts. Yours will depend on your niche, your timing and the work you put in.</p>
        </section>

        {/* What's in it */}
        <section className="mt-10 sm:mt-12">
          <Title>What you&apos;ll learn</Title>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-8">
            {LEARN.map(([name, text], i) => (
              <div key={name}>
                <p className="font-black uppercase text-lg sm:text-xl leading-tight">#{i + 1}. {name}</p>
                <p className="font-medium text-[#333]">{text}</p>
              </div>
            ))}
          </div>
        </section>

        <Divider />

        {/* Second form */}
        <section>
          <Title>Get it first</Title>
          <p className="mt-2 font-medium text-[#333]">It isn&apos;t out yet. Leave your email and you&apos;ll have it the day it is.</p>
          <div className="mt-6 mx-auto max-w-md">
            {done ? <p className="font-bold">You&apos;re in. I&apos;ll email you the moment it drops.</p> : <SignupForm onDone={setDone} />}
          </div>
        </section>

        <footer className="mt-10 text-xs font-medium text-[#666]">
          © Diez · <Link href="/grow/privacy" className="underline whitespace-nowrap">Privacy policy</Link>
        </footer>
      </div>
    </main>
  );
}
