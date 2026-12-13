'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { upload } from '@vercel/blob/client';
import { formatLondon, parseLondon, toLondonInput } from '@/lib/time';

// ─── Types (mirror lib/batches) ─────────────────────────────────────────────
type Mode = 'feed' | 'trial';
type ItemStatus = 'draft' | 'scheduled' | 'published' | 'failed' | 'cancelled';
interface ServerItem { id: string; fileName: string; size: number; blobUrl: string; description: string; mode: Mode; status: ItemStatus; scheduledAt?: number; permalink?: string; error?: string; }
interface ServerBatch { id: string; name: string; presetId?: string; tags: string; items: ServerItem[]; createdAt: number; }
interface Preset { id: string; name: string; tags: string; }

interface Row {
  key: string;
  id?: string;
  file?: File;
  fileName: string;
  size: number;
  blobUrl?: string;
  progress: number;
  upload: 'uploading' | 'ready' | 'error';
  uploadError?: string;
  description: string;
  mode: Mode;
  status: ItemStatus;
  scheduledAt?: number;
  permalink?: string;
  error?: string;
}

const MAX_BYTES = 300 * 1024 * 1024;
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(0)} MB`;
const uid = () => Math.random().toString(36).slice(2, 10);

const rowFromItem = (i: ServerItem): Row => ({
  key: i.id, id: i.id, fileName: i.fileName, size: i.size, blobUrl: i.blobUrl, progress: 100, upload: 'ready',
  description: i.description, mode: i.mode, status: i.status, scheduledAt: i.scheduledAt, permalink: i.permalink, error: i.error,
});

const STATUS_STYLE: Record<ItemStatus, string> = {
  draft: 'bg-gray-100 text-gray-600',
  scheduled: 'bg-amber-100 text-amber-700',
  published: 'bg-green-100 text-green-700',
  failed: 'bg-red-100 text-red-700',
  cancelled: 'bg-gray-100 text-gray-500',
};

export default function UploadPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [batchId, setBatchId] = useState<string | undefined>();
  const [name, setName] = useState('');
  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetId, setPresetId] = useState('');
  const [tags, setTags] = useState('');
  const [startAt, setStartAt] = useState(() => toLondonInput(Math.ceil((Date.now() + 30 * 60_000) / 3_600_000) * 3_600_000));
  const [gap, setGap] = useState(2);
  const [firstMode, setFirstMode] = useState<Mode>('feed');
  const [restMode, setRestMode] = useState<Mode>('trial');
  const [batches, setBatches] = useState<ServerBatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const locked = rows.some(r => r.status === 'scheduled' || r.status === 'published');
  const uploading = rows.some(r => r.upload === 'uploading');
  const hasErrors = rows.some(r => r.upload === 'error');
  const anyScheduled = rows.some(r => r.status === 'scheduled');

  const patchRow = useCallback((key: string, p: Partial<Row>) => setRows(prev => prev.map(r => (r.key === key ? { ...r, ...p } : r))), []);

  const loadBatches = useCallback(() =>
    fetch('/api/admin/ig/batches').then(r => r.json()).then(d => setBatches(d.batches || [])).catch(() => {}), []);

  useEffect(() => {
    loadBatches();
    fetch('/api/admin/ig/tag-presets').then(r => r.json()).then(d => setPresets(d.presets || [])).catch(() => {});
  }, [loadBatches]);

  // Poll while something is scheduled so statuses/permalinks update.
  useEffect(() => {
    if (!anyScheduled || !batchId) return;
    const t = setInterval(() => {
      fetch(`/api/admin/ig/batches/${batchId}`).then(r => r.json()).then(d => {
        if (!d.batch) return;
        setRows(prev => prev.map(r => {
          const s = (d.batch as ServerBatch).items.find(i => i.id === r.id);
          return s ? { ...r, status: s.status, permalink: s.permalink, error: s.error, scheduledAt: s.scheduledAt } : r;
        }));
        loadBatches();
      }).catch(() => {});
    }, 15_000);
    return () => clearInterval(t);
  }, [anyScheduled, batchId, loadBatches]);

  // ── Adding + uploading files ──────────────────────────────────────────────
  async function startUpload(row: Row) {
    if (!row.file) return;
    try {
      const blob = await upload(row.file.name, row.file, {
        access: 'public',
        handleUploadUrl: '/api/admin/ig/upload',
        multipart: true,
        onUploadProgress: ({ percentage }) => patchRow(row.key, { progress: Math.round(percentage) }),
      });
      patchRow(row.key, { blobUrl: blob.url, progress: 100, upload: 'ready', file: undefined });
    } catch (e: any) {
      patchRow(row.key, { upload: 'error', uploadError: e?.message || 'Upload failed' });
    }
  }

  async function addFiles(list: FileList | File[]) {
    setMsg(null);
    const files = Array.from(list).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const rejected: string[] = [];
    const fresh: Row[] = [];
    const existing = rows.length;
    for (const f of files) {
      if (!/^video\/(mp4|quicktime)$/.test(f.type) && !/\.(mp4|mov)$/i.test(f.name)) { rejected.push(`${f.name} (not an MP4/MOV)`); continue; }
      if (f.size > MAX_BYTES) { rejected.push(`${f.name} (${mb(f.size)} — Instagram's limit is 300 MB; re-export at 12–15 Mbps)`); continue; }
      fresh.push({
        key: uid(), file: f, fileName: f.name, size: f.size, progress: 0, upload: 'uploading',
        description: '', mode: existing + fresh.length === 0 ? firstMode : restMode, status: 'draft',
      });
    }
    if (rejected.length) setMsg({ kind: 'err', text: `Skipped: ${rejected.join('; ')}` });
    if (!fresh.length) return;
    setRows(prev => [...prev, ...fresh]);
    // Upload 3 at a time.
    const queue = [...fresh];
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) await startUpload(queue.shift()!);
    }));
  }

  // ── Presets ───────────────────────────────────────────────────────────────
  function pickPreset(id: string) {
    setPresetId(id);
    const p = presets.find(x => x.id === id);
    if (p) setTags(p.tags);
  }

  async function savePreset() {
    const current = presets.find(p => p.id === presetId);
    const presetName = window.prompt('Name for this tag set (e.g. GTA, Call of Duty):', current?.name || '');
    if (!presetName?.trim()) return;
    const r = await fetch('/api/admin/ig/tag-presets', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: current?.name.toLowerCase() === presetName.trim().toLowerCase() ? current.id : undefined, name: presetName, tags }),
    }).then(r => r.json());
    if (r.presets) {
      setPresets(r.presets);
      const saved = (r.presets as Preset[]).find(p => p.name.toLowerCase() === presetName.trim().toLowerCase());
      if (saved) setPresetId(saved.id);
      setMsg({ kind: 'ok', text: `Saved tag set "${presetName.trim()}"` });
    }
  }

  async function deletePreset() {
    if (!presetId || !window.confirm('Delete this tag set?')) return;
    const r = await fetch('/api/admin/ig/tag-presets', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: presetId }),
    }).then(r => r.json());
    if (r.presets) { setPresets(r.presets); setPresetId(''); }
  }

  // ── Batch actions ─────────────────────────────────────────────────────────
  function applyBatch(b: ServerBatch) {
    setBatchId(b.id);
    setName(b.name);
    setPresetId(b.presetId || '');
    setTags(b.tags);
    setRows(b.items.map(rowFromItem));
  }

  async function save(): Promise<ServerBatch | null> {
    const res = await fetch('/api/admin/ig/batches', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: batchId, name: name || undefined, presetId: presetId || undefined, tags,
        items: rows.map(r => ({ id: r.id, fileName: r.fileName, size: r.size, blobUrl: r.blobUrl, description: r.description, mode: r.mode })),
      }),
    }).then(r => r.json());
    if (res.error) { setMsg({ kind: 'err', text: res.error }); return null; }
    applyBatch(res.batch);
    loadBatches();
    return res.batch;
  }

  async function onSaveDraft() {
    setBusy(true); setMsg(null);
    const b = await save();
    if (b) setMsg({ kind: 'ok', text: 'Saved. You can now ask Claude (in chat) to write captions or schedule this batch.' });
    setBusy(false);
  }

  async function onSchedule() {
    if (rows.some(r => !r.description.trim())) { setMsg({ kind: 'err', text: 'Every video needs a caption.' }); return; }
    setBusy(true); setMsg(null);
    const b = await save();
    if (b) {
      const res = await fetch('/api/admin/ig/schedule', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'schedule', batchId: b.id, startAt, gapMinutes: gap, firstMode, restMode }),
      }).then(r => r.json());
      if (res.error) setMsg({ kind: 'err', text: res.error });
      else { applyBatch(res.batch); loadBatches(); setMsg({ kind: 'ok', text: `Scheduled ${res.batch.items.length} videos.` }); }
    }
    setBusy(false);
  }

  async function onCancel() {
    if (!batchId) return;
    setBusy(true);
    const res = await fetch('/api/admin/ig/schedule', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', batchId }),
    }).then(r => r.json());
    if (res.error) setMsg({ kind: 'err', text: res.error });
    else { applyBatch(res.batch); loadBatches(); setMsg({ kind: 'ok', text: 'Schedule cancelled — videos are back to drafts.' }); }
    setBusy(false);
  }

  async function onDeleteBatch(id: string) {
    if (!window.confirm('Delete this batch and its uploaded videos?')) return;
    const res = await fetch(`/api/admin/ig/batches/${id}`, { method: 'DELETE' }).then(r => r.json());
    if (res.error) { setMsg({ kind: 'err', text: res.error }); return; }
    if (id === batchId) reset();
    loadBatches();
  }

  function reset() { setBatchId(undefined); setName(''); setRows([]); setMsg(null); }

  const preview = useMemo(() => {
    const t = tags.trim();
    return (d: string) => [d.trim(), t].filter(Boolean).join('\n\n');
  }, [tags]);

  const input = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-cyan-400/50 disabled:bg-gray-50 disabled:text-gray-500';

  return (
    <div className="max-w-4xl mx-auto pb-24">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-black text-gray-900">Post Reels to Instagram</h1>
          <p className="text-sm text-gray-500 mt-1">Drop your videos, add a caption to each, pick when the first one goes live. Times are UK time.</p>
        </div>
        {(batchId || rows.length > 0) && (
          <button onClick={reset} className="shrink-0 text-xs font-semibold text-gray-500 hover:text-gray-900 border border-gray-200 rounded-lg px-3 py-2">New batch</button>
        )}
      </div>

      {msg && (
        <div className={`mb-4 rounded-lg px-4 py-3 text-sm ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{msg.text}</div>
      )}

      {/* Drop zone */}
      <div
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); if (!locked) addFiles(e.dataTransfer.files); }}
        onClick={() => !locked && fileInput.current?.click()}
        className={`rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${locked ? 'opacity-50 cursor-not-allowed border-gray-200' : 'cursor-pointer'} ${drag ? 'border-cyan-400 bg-cyan-50' : 'border-gray-300 bg-white hover:border-gray-400'}`}
      >
        <p className="font-semibold text-gray-800">Drag & drop videos here</p>
        <p className="text-xs text-gray-500 mt-1">or tap to choose · MP4/MOV · max 300 MB each · 9:16</p>
        <input ref={fileInput} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" multiple hidden
          onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
      </div>

      {rows.length > 0 && (
        <>
          {/* Tags */}
          <section className="mt-6 rounded-2xl bg-white border border-gray-200 p-5">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <h2 className="text-sm font-bold text-gray-900 mr-auto">Tags added to every caption</h2>
              <select value={presetId} onChange={e => pickPreset(e.target.value)} disabled={locked} className="rounded-lg border border-gray-200 px-3 py-2 text-sm bg-white">
                <option value="">No tag set</option>
                {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button onClick={savePreset} disabled={!tags.trim()} className="text-xs font-semibold border border-gray-200 rounded-lg px-3 py-2 hover:bg-gray-50 disabled:opacity-40">Save as tag set</button>
              {presetId && <button onClick={deletePreset} className="text-xs font-semibold text-red-600 border border-red-100 rounded-lg px-3 py-2 hover:bg-red-50">Delete</button>}
            </div>
            <textarea value={tags} onChange={e => setTags(e.target.value)} disabled={locked} rows={3} placeholder="#gta6 #gta6money #gtaonline #fyp" className={input} />
          </section>

          {/* Videos */}
          <section className="mt-4 space-y-3">
            {rows.map((r, i) => (
              <div key={r.key} className="rounded-2xl bg-white border border-gray-200 p-4">
                <div className="flex items-center gap-3 mb-2">
                  <span className="shrink-0 w-7 h-7 rounded-full bg-gray-900 text-white text-xs font-bold flex items-center justify-center">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-gray-900 truncate">{r.fileName}</p>
                    <p className="text-xs text-gray-500">
                      {mb(r.size)}
                      {r.scheduledAt && <> · {formatLondon(r.scheduledAt)}</>}
                      {r.upload === 'error' && <span className="text-red-600"> · {r.uploadError}</span>}
                    </p>
                  </div>
                  <span className={`text-[10px] font-bold uppercase tracking-wide rounded-full px-2.5 py-1 ${STATUS_STYLE[r.status]}`}>{r.status}</span>
                  {!locked && (
                    <button onClick={() => setRows(prev => prev.filter(x => x.key !== r.key))} className="text-gray-400 hover:text-red-600 text-lg leading-none px-1" aria-label="Remove">×</button>
                  )}
                </div>

                {r.upload === 'uploading' && (
                  <div className="h-1.5 rounded-full bg-gray-100 overflow-hidden mb-2"><div className="h-full bg-cyan-400 transition-all" style={{ width: `${r.progress}%` }} /></div>
                )}

                <textarea
                  value={r.description}
                  onChange={e => patchRow(r.key, { description: e.target.value })}
                  disabled={r.status === 'scheduled' || r.status === 'published'}
                  rows={2}
                  placeholder="Caption — a line or two describing this video"
                  className={input}
                />
                <div className="flex flex-wrap items-center gap-3 mt-2">
                  <select value={r.mode} onChange={e => patchRow(r.key, { mode: e.target.value as Mode })} disabled={locked}
                    className="rounded-lg border border-gray-200 px-2 py-1 text-xs bg-white">
                    <option value="feed">Main feed</option>
                    <option value="trial">Trial Reel</option>
                  </select>
                  {r.permalink && <a href={r.permalink} target="_blank" rel="noreferrer" className="text-xs font-semibold text-cyan-600 hover:underline">View on Instagram ↗</a>}
                  {r.error && <span className="text-xs text-red-600">{r.error}</span>}
                  {r.description && tags && r.status === 'draft' && (
                    <details className="text-xs text-gray-500"><summary className="cursor-pointer">Full caption</summary><pre className="whitespace-pre-wrap font-sans mt-1">{preview(r.description)}</pre></details>
                  )}
                </div>
              </div>
            ))}
          </section>

          {/* Schedule */}
          <section className="mt-4 rounded-2xl bg-white border border-gray-200 p-5">
            <h2 className="text-sm font-bold text-gray-900 mb-3">When to post</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs font-semibold text-gray-600">First video (UK time)
                <input type="datetime-local" value={startAt} onChange={e => setStartAt(e.target.value)} disabled={locked} className={`${input} mt-1`} />
              </label>
              <label className="text-xs font-semibold text-gray-600">Gap between videos (minutes)
                <input type="number" min={0} max={1440} value={gap} onChange={e => setGap(Math.max(0, Number(e.target.value) || 0))} disabled={locked} className={`${input} mt-1`} />
              </label>
              <div className="text-xs font-semibold text-gray-600">Video 1 / the rest
                <div className="flex gap-2 mt-1">
                  <select value={firstMode} onChange={e => { const m = e.target.value as Mode; setFirstMode(m); setRows(p => p.map((r, i) => i === 0 && !locked ? { ...r, mode: m } : r)); }} disabled={locked} className={input}><option value="feed">Main feed</option><option value="trial">Trial</option></select>
                  <select value={restMode} onChange={e => { const m = e.target.value as Mode; setRestMode(m); setRows(p => p.map((r, i) => i > 0 && !locked ? { ...r, mode: m } : r)); }} disabled={locked} className={input}><option value="trial">Trial</option><option value="feed">Main feed</option></select>
                </div>
              </div>
            </div>
            {rows.length > 1 && !locked && (
              <p className="text-xs text-gray-500 mt-3">
                {(() => { try { return `Video 1 at ${formatLondon(parseLondon(startAt))} · video ${rows.length} at ${formatLondon(parseLondon(startAt) + gap * (rows.length - 1) * 60_000)}`; } catch { return ''; } })()}
              </p>
            )}

            <div className="flex flex-wrap gap-2 mt-4">
              {!anyScheduled && (
                <>
                  <button onClick={onSchedule} disabled={busy || uploading || hasErrors || locked}
                    className="rounded-lg bg-gray-900 text-white text-sm font-bold px-5 py-2.5 disabled:opacity-40">
                    {busy ? 'Working…' : `Schedule ${rows.length} video${rows.length === 1 ? '' : 's'}`}
                  </button>
                  <button onClick={onSaveDraft} disabled={busy || uploading || hasErrors || locked}
                    className="rounded-lg border border-gray-300 text-sm font-semibold px-5 py-2.5 disabled:opacity-40">Save as draft</button>
                </>
              )}
              {anyScheduled && (
                <button onClick={onCancel} disabled={busy} className="rounded-lg border border-red-200 text-red-600 text-sm font-bold px-5 py-2.5 hover:bg-red-50 disabled:opacity-40">Cancel schedule</button>
              )}
              {uploading && <span className="text-xs text-gray-500 self-center">Uploading… keep this tab open</span>}
            </div>
          </section>
        </>
      )}

      {/* Recent batches */}
      {batches.length > 0 && (
        <section className="mt-10">
          <h2 className="text-sm font-bold text-gray-900 mb-3">Recent batches</h2>
          <div className="space-y-2">
            {batches.map(b => {
              const counts = b.items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.status]: (m[i.status] || 0) + 1 }), {});
              return (
                <div key={b.id} className={`flex items-center gap-3 rounded-xl border px-4 py-3 bg-white ${b.id === batchId ? 'border-cyan-400' : 'border-gray-200'}`}>
                  <button onClick={() => applyBatch(b)} className="min-w-0 flex-1 text-left">
                    <p className="text-sm font-semibold text-gray-900 truncate">{b.name}</p>
                    <p className="text-xs text-gray-500">{b.items.length} videos · {Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(' · ')}</p>
                  </button>
                  <button onClick={() => onDeleteBatch(b.id)} className="text-xs text-gray-400 hover:text-red-600">Delete</button>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
