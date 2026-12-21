'use client';

import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/app/components/ui';
import { Icon } from '@/app/components/ui/icons';

// ─── Types (mirror lib/crm) ─────────────────────────────────────────────────
type Stage = 'new' | 'researching' | 'contacts' | 'drafted' | 'sent' | 'replied' | 'won' | 'passed';
interface Contact { id: string; name: string; title: string; email: string; kind: 'named' | 'role'; verified: boolean; region?: string; linkedin?: string; note?: string; }
interface Draft { subject: string; body: string; contactId?: string; updatedAt: number; }
interface Brand { id: string; name: string; domain: string; category: string; tier: 'A' | 'B' | 'C'; region: string; fit: string; stage: Stage; contacts: Contact[]; draft?: Draft; notes?: string; updatedAt: number; }

const STAGES: { key: Stage; label: string; color: string }[] = [
  { key: 'new', label: 'New', color: '#475569' },
  { key: 'researching', label: 'Researching', color: '#0369a1' },
  { key: 'contacts', label: 'Contacts', color: '#4338ca' },
  { key: 'drafted', label: 'Drafted', color: '#7e22ce' },
  { key: 'sent', label: 'Sent', color: '#b45309' },
  { key: 'replied', label: 'Replied', color: '#047857' },
  { key: 'won', label: 'Won', color: '#15803d' },
  { key: 'passed', label: 'Passed', color: '#655f7a' },
];
const stageMeta = (s: Stage) => STAGES.find(x => x.key === s) || STAGES[0];
const TIER_COLOR: Record<string, string> = { A: '#15803d', B: '#b45309', C: '#655f7a' };

// ─── Email link helpers (draft → open in the user's mail client) ─────────────
function gmailUrl(to: string, subject: string, body: string) {
  return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
function mailtoUrl(to: string, subject: string, body: string) {
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export default function OutreachPage() {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [tier, setTier] = useState('all');
  const [stage, setStage] = useState<'all' | Stage>('all');
  const [selId, setSelId] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/admin/outreach')
      .then(r => r.json())
      .then(d => setBrands(d.brands || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const patchBrand = (b: Brand) => setBrands(prev => prev.map(x => (x.id === b.id ? b : x)));

  const categories = useMemo(() => Array.from(new Set(brands.map(b => b.category))).sort(), [brands]);
  const stageCounts = useMemo(() => {
    const m: Record<string, number> = {};
    brands.forEach(b => { m[b.stage] = (m[b.stage] || 0) + 1; });
    return m;
  }, [brands]);

  const filtered = useMemo(() => brands.filter(b =>
    (cat === 'all' || b.category === cat) &&
    (tier === 'all' || b.tier === tier) &&
    (stage === 'all' || b.stage === stage) &&
    (!q || b.name.toLowerCase().includes(q.toLowerCase()) || b.category.toLowerCase().includes(q.toLowerCase()))
  ), [brands, cat, tier, stage, q]);

  const sel = brands.find(b => b.id === selId) || null;

  async function setStageFor(id: string, s: Stage) {
    const r = await fetch('/api/admin/outreach', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'updateStage', id, stage: s }) });
    const d = await r.json(); if (d.brand) patchBrand(d.brand);
  }

  return (
    <>
      <PageHeader title="Brand Outreach" sub={`${brands.length} brands to pitch`}>
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search brands" aria-label="Search brands" className="field sm:!w-64" />
      </PageHeader>
      <div className="max-w-6xl mx-auto px-5 sm:px-7 py-6 space-y-5">

      {/* Pipeline summary */}
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={() => setStage('all')} className={`px-3 min-h-[34px] rounded-lg text-[13px] font-semibold border ${stage === 'all' ? 'bg-ink text-white border-ink' : 'bg-white text-dim border-line hover:border-gray-300'}`}>All {brands.length}</button>
        {STAGES.map(s => (
          <button key={s.key} onClick={() => setStage(stage === s.key ? 'all' : s.key)}
            className={`px-3 min-h-[34px] rounded-lg text-[13px] font-semibold border transition-colors ${stage === s.key ? 'text-white' : 'bg-white hover:border-gray-300'}`}
            style={stage === s.key ? { background: s.color, borderColor: s.color } : { color: s.color, borderColor: '#e5e7eb' }}>
            {s.label} {stageCounts[s.key] || 0}
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap text-sm">
        <select value={cat} onChange={e => setCat(e.target.value)} className="field !w-auto">
          <option value="all">All categories</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={tier} onChange={e => setTier(e.target.value)} className="field !w-auto">
          <option value="all">All tiers</option>
          <option value="A">Tier A — top fit</option>
          <option value="B">Tier B — strong</option>
          <option value="C">Tier C — opportunistic</option>
        </select>
        <span className="text-dim text-xs ml-auto">{filtered.length} shown</span>
      </div>

      {/* Table */}
      {loading ? (
        <div className="text-center text-dim py-20 text-sm">Loading brands…</div>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="text-left text-dim text-xs border-b border-line">
                <th className="px-4 py-3 font-semibold">Brand</th>
                <th className="px-4 py-3 font-semibold">Category</th>
                <th className="px-4 py-3 font-semibold">Tier</th>
                <th className="px-4 py-3 font-semibold">Region</th>
                <th className="px-4 py-3 font-semibold">Contacts</th>
                <th className="px-4 py-3 font-semibold">Stage</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(b => {
                const sm = stageMeta(b.stage);
                return (
                  <tr key={b.id} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') setSelId(b.id); }} onClick={() => setSelId(b.id)} className="border-b border-line last:border-0 hover:bg-[#fbfaff] cursor-pointer">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-ink">{b.name}</div>
                      <div className="text-dim text-xs">{b.domain}</div>
                    </td>
                    <td className="px-4 py-3 text-dim">{b.category}</td>
                    <td className="px-4 py-3"><span className="px-2 py-0.5 rounded text-xs font-bold text-white" style={{ background: TIER_COLOR[b.tier] }}>{b.tier}</span></td>
                    <td className="px-4 py-3 text-dim">{b.region}</td>
                    <td className="px-4 py-3 text-dim">{b.contacts.length || '—'}</td>
                    <td className="px-4 py-3">
                      <span className="px-2.5 py-1 rounded-full text-xs font-semibold text-white" style={{ background: sm.color }}>{sm.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!filtered.length && <div className="text-center text-dim py-16 text-sm">No brands match these filters.</div>}
        </div>
      )}

      {sel && <Drawer brand={sel} onClose={() => setSelId(null)} onPatch={patchBrand} onStage={setStageFor} />}
      </div>
    </>
  );
}

// ─── Detail drawer ───────────────────────────────────────────────────────────
function Drawer({ brand, onClose, onPatch, onStage }: {
  brand: Brand; onClose: () => void; onPatch: (b: Brand) => void; onStage: (id: string, s: Stage) => void;
}) {
  const [finding, setFinding] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [notes, setNotes] = useState(brand.notes || '');
  const [subject, setSubject] = useState(brand.draft?.subject || '');
  const [body, setBody] = useState(brand.draft?.body || '');
  const [activeContact, setActiveContact] = useState<string | undefined>(brand.draft?.contactId || brand.contacts[0]?.id);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setNotes(brand.notes || '');
    setSubject(brand.draft?.subject || '');
    setBody(brand.draft?.body || '');
    setActiveContact(brand.draft?.contactId || brand.contacts[0]?.id);
  }, [brand.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const to = brand.contacts.find(c => c.id === activeContact)?.email || brand.contacts[0]?.email || `partnerships@${brand.domain}`;

  async function findContacts() {
    setFinding(true);
    try {
      const r = await fetch('/api/admin/outreach/contacts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brandId: brand.id }) });
      const d = await r.json();
      if (d.brand) { onPatch(d.brand); setActiveContact(d.brand.contacts[0]?.id); }
    } finally { setFinding(false); }
  }

  async function draftEmail() {
    setDrafting(true);
    try {
      const r = await fetch('/api/admin/outreach/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brandId: brand.id, contactId: activeContact }) });
      const d = await r.json();
      if (d.brand?.draft) { onPatch(d.brand); setSubject(d.brand.draft.subject); setBody(d.brand.draft.body); }
    } finally { setDrafting(false); }
  }

  async function saveNotes() {
    const r = await fetch('/api/admin/outreach', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'updateNotes', id: brand.id, notes }) });
    const d = await r.json(); if (d.brand) onPatch(d.brand);
  }

  const sm = stageMeta(brand.stage);

  return (
    <div className="fixed inset-0 z-[60] flex justify-end">
      <div className="absolute inset-0 bg-[#1e1242]/45" onClick={onClose} />
      <div className="relative w-full max-w-lg h-full bg-white shadow-2xl overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-line px-6 py-4 flex items-start justify-between z-10">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-ink">{brand.name}</h2>
              <span className="px-2 py-0.5 rounded text-xs font-bold text-white" style={{ background: TIER_COLOR[brand.tier] }}>Tier {brand.tier}</span>
            </div>
            <a href={`https://${brand.domain}`} target="_blank" rel="noreferrer" className="text-accent text-xs hover:underline">{brand.domain}</a>
            <span className="text-dim text-xs"> · {brand.category} · {brand.region}</span>
          </div>
          <button onClick={onClose} aria-label="Close" className="btn-ghost !px-2.5"><Icon name="close" /></button>
        </div>

        <div className="px-6 py-5 space-y-6">
          {/* Fit */}
          <div>
            <div className="text-sm font-bold text-ink mb-1">Why this brand fits</div>
            <p className="text-sm text-ink">{brand.fit}</p>
          </div>

          {/* Stage */}
          <div>
            <div className="text-sm font-bold text-ink mb-2">Pipeline stage</div>
            <div className="flex flex-wrap gap-1.5">
              {STAGES.map(s => (
                <button key={s.key} onClick={() => onStage(brand.id, s.key)}
                  className="px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors"
                  style={brand.stage === s.key ? { background: s.color, borderColor: s.color, color: '#fff' } : { color: s.color, borderColor: '#e5e7eb' }}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Contacts */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div className="text-sm font-bold text-ink">Contacts</div>
              <button onClick={findContacts} disabled={finding} className="btn-primary !min-h-[36px] !text-[13px]">
                {finding ? 'Scanning…' : brand.contacts.length ? 'Re-scan contacts' : 'Find contacts'}
              </button>
            </div>
            {!brand.contacts.length ? (
              <p className="text-sm text-dim">No contacts yet. Scan to surface partnership contacts + role inboxes.</p>
            ) : (
              <div className="space-y-2">
                {brand.contacts.map(c => (
                  <div key={c.id} onClick={() => setActiveContact(c.id)}
                    className={`p-3 rounded-lg border cursor-pointer ${activeContact === c.id ? 'border-violet-400 bg-violet-50/50' : 'border-line hover:border-gray-300'}`}>
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-sm text-ink">{c.name}</div>
                      <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${c.kind === 'named' ? 'bg-emerald-100 text-emerald-700' : 'bg-soft text-dim'}`}>{c.kind === 'named' ? 'NAMED' : 'ROLE'}</span>
                    </div>
                    <div className="text-xs text-dim">{c.title}{c.region ? ` · ${c.region}` : ''}</div>
                    <div className="text-xs text-accent mt-0.5">{c.email}</div>
                    {c.linkedin && <a href={c.linkedin} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} className="text-[13px] text-blue-600 hover:underline">LinkedIn</a>}
                    {c.note && <div className="text-[13px] text-amber-600 mt-0.5">{c.note}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Draft email */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div className="text-sm font-bold text-ink">Outreach email</div>
              <button onClick={draftEmail} disabled={drafting} className="btn-primary !min-h-[36px] !text-[13px]">
                {drafting ? 'Writing…' : brand.draft ? 'Re-draft' : 'Draft email'}
              </button>
            </div>
            {(subject || body) ? (
              <div className="space-y-2">
                <input value={subject} onChange={e => setSubject(e.target.value)} placeholder="Subject" className="field font-medium" />
                <textarea value={body} onChange={e => setBody(e.target.value)} rows={12} className="field leading-relaxed resize-y" />
                <div className="flex items-center gap-2 flex-wrap">
                  <a href={gmailUrl(to, subject, body)} target="_blank" rel="noreferrer" onClick={() => onStage(brand.id, 'sent')} className="btn-primary">Open in Gmail</a>
                  <a href={mailtoUrl(to, subject, body)} onClick={() => onStage(brand.id, 'sent')} className="btn-ghost">Open in Mail app</a>
                  <button onClick={() => { navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="btn-ghost">{copied ? 'Copied' : 'Copy'}</button>
                  <span className="text-[13px] text-dim">→ {to}</span>
                </div>
              </div>
            ) : (
              <p className="text-sm text-dim">No draft yet. {brand.contacts.length ? 'Draft a personalised pitch using your media-kit stats + past brand work.' : 'Find a contact first, then draft.'}</p>
            )}
          </div>

          {/* Notes */}
          <div>
            <div className="text-sm font-bold text-ink mb-2">Notes</div>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} onBlur={saveNotes} rows={3} placeholder="Deal terms, follow-up dates, who replied…" className="field resize-y" />
          </div>
        </div>
      </div>
    </div>
  );
}
