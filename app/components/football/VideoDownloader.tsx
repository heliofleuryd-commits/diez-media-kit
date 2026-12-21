'use client';

import { useState, useRef } from 'react';
import { PageHeader, Segmented } from '@/app/components/ui';

const HELPER_URL = 'http://localhost:8765';

type Status = 'idle' | 'checking' | 'offline' | 'ready' | 'running' | 'done' | 'error';
type OS = 'mac' | 'windows';

const STEP_BOX = 'mt-1.5 text-[13px] font-mono bg-white border border-line rounded-lg px-2.5 py-1.5 text-ink overflow-x-auto';

function SetupGuide() {
  const [os, setOs] = useState<OS>('windows');

  return (
    <details className="group panel mt-6">
      <summary className="cursor-pointer select-none px-5 py-4 text-sm font-bold text-ink">
        <span>First time on this computer? Set it up in 5 minutes</span>
      </summary>

      <div className="px-5 pb-5">
        <p className="text-[13px] text-dim leading-relaxed mb-3">
          Downloading needs <code className="font-mono text-ink">yt-dlp</code> + <code className="font-mono text-ink">ffmpeg</code> running on
          <em> your</em> computer — that's what avoids upload limits and timeouts on long videos. This page talks to a small
          helper program on <code className="font-mono text-ink">localhost:8765</code>. Set it up once per computer (Mac and PC both supported),
          then just keep the terminal window open whenever you want to download.
        </p>

        <div className="mb-4"><Segmented label="Computer" value={os} onChange={setOs} options={[{ value: 'windows', label: 'Windows' }, { value: 'mac', label: 'Mac' }]} /></div>

        {os === 'mac' ? (
          <ol className="space-y-3 text-[13px] text-dim leading-relaxed list-decimal list-inside">
            <li>
              <span className="font-semibold text-ink">Install Homebrew</span> (skip if you already have it — open Terminal and run):
              <pre className={STEP_BOX}>{'/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'}</pre>
            </li>
            <li>
              <span className="font-semibold text-ink">Install Node, yt-dlp and ffmpeg</span> (one command installs all three):
              <pre className={STEP_BOX}>brew install node yt-dlp ffmpeg</pre>
            </li>
            <li>
              <span className="font-semibold text-ink">Download the helper script</span> — right-click and save, or run:
              <pre className={STEP_BOX}>{'curl -O '}<a href="/video-downloader-server.mjs" download className="underline text-accent hover:text-violet-700">https://diez.gg/video-downloader-server.mjs</a></pre>
            </li>
            <li>
              <span className="font-semibold text-ink">Run it</span> from the folder where you saved it (e.g. your Downloads folder):
              <pre className={STEP_BOX}>cd ~/Downloads && node video-downloader-server.mjs</pre>
              Keep that Terminal window open — that's the “local helper” this page talks to. Downloaded videos land in your <span className="font-semibold">Downloads</span> folder.
            </li>
          </ol>
        ) : (
          <ol className="space-y-3 text-[13px] text-dim leading-relaxed list-decimal list-inside">
            <li>
              <span className="font-semibold text-ink">Install Node.js</span> — download and run the installer from{' '}
              <span className="font-mono text-ink">nodejs.org</span> (choose the LTS version), or via winget in PowerShell:
              <pre className={STEP_BOX}>winget install OpenJS.NodeJS.LTS</pre>
            </li>
            <li>
              <span className="font-semibold text-ink">Install yt-dlp and ffmpeg</span> (PowerShell):
              <pre className={STEP_BOX}>{'winget install yt-dlp.yt-dlp\nwinget install Gyan.FFmpeg'}</pre>
            </li>
            <li>
              <span className="font-semibold text-ink">Download the helper script</span> — right-click{' '}
              <a href="/video-downloader-server.mjs" download className="underline text-accent hover:text-violet-700">this link</a> and “Save link as…” into your Downloads folder.
            </li>
            <li>
              <span className="font-semibold text-ink">Run it</span> — open PowerShell, then:
              <pre className={STEP_BOX}>{'cd $HOME\\Downloads; node video-downloader-server.mjs'}</pre>
              Keep that PowerShell window open — that's the “local helper” this page talks to. Downloaded videos land in your <span className="font-semibold">Downloads</span> folder.
            </li>
          </ol>
        )}

        <p className="text-xs text-dim mt-3">
          You only need to do this once per computer. Next time, just reopen the terminal/PowerShell window, run the same{' '}
          <code className="font-mono">node video-downloader-server.mjs</code> command, and come back to this page.
        </p>
      </div>
    </details>
  );
}

export function VideoDownloader() {
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [log, setLog] = useState('');
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const logRef = useRef<HTMLPreElement>(null);

  async function checkHelper() {
    setStatus('checking');
    try {
      const r = await fetch(`${HELPER_URL}/health`);
      const d = await r.json();
      setStatus(d.ok ? 'ready' : 'offline');
      return d.ok;
    } catch {
      setStatus('offline');
      return false;
    }
  }

  async function start() {
    if (!url.trim()) return;
    setLog('');
    setSavedPath(null);

    const helperUp = status === 'ready' || (await checkHelper());
    if (!helperUp) return;

    setStatus('running');
    try {
      const res = await fetch(`${HELPER_URL}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
      });

      if (!res.body) throw new Error('No response stream');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        buf += chunk;
        setLog(prev => {
          const next = prev + chunk;
          requestAnimationFrame(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; });
          return next;
        });

        const doneMatch = buf.match(/__DONE__:(.+)/);
        const errMatch = buf.match(/__ERROR__:(.+)/);
        if (doneMatch) setSavedPath(doneMatch[1].trim());
        if (errMatch && !doneMatch) setStatus('error');
      }

      setStatus(prev => (prev === 'error' ? 'error' : 'done'));
    } catch (e) {
      setLog(prev => prev + `\n${e instanceof Error ? e.message : 'Download failed'}\n`);
      setStatus('error');
    }
  }

  const isRunning = status === 'running';

  return (
    <div className="flex flex-col h-full">
      <PageHeader title="Video Downloader" sub="Saves YouTube and TikTok videos to your Downloads folder" />
      <div className="flex-1 min-h-0 overflow-y-auto"><div className="max-w-2xl mx-auto px-5 sm:px-7 py-6">
        <div className="flex flex-col sm:flex-row gap-2.5 mb-2">
          <input
            value={url}
            onChange={e => setUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !isRunning) start(); }}
            placeholder="Paste a YouTube or TikTok link" aria-label="Video link"
            className="field flex-1 !min-h-[48px]"
          />
          <button
            onClick={start}
            disabled={isRunning || !url.trim()}
            className="btn-primary !min-h-[48px] !px-6"
          >
            {isRunning ? 'Downloading…' : 'Download'}
          </button>
        </div>

        {status === 'offline' && (
          <p className="text-[13px] text-red-600 font-semibold mb-3">
            The helper isn&apos;t running on this computer. The setup below shows how to start it.
          </p>
        )}

        {(log || isRunning) && (
          <pre
            ref={logRef}
            className="mt-3 text-xs font-mono bg-gray-900 text-gray-200 rounded-xl px-3.5 py-3 leading-relaxed overflow-y-auto whitespace-pre-wrap"
            style={{ maxHeight: 280 }}
          >
            {log
              .replace(/__FILE__:.+\n?/g, '')
              .replace(/__DONE__:.+\n?/g, '')
              .replace(/__ERROR__:.+\n?/g, '')
              || 'Waiting for output…'}
          </pre>
        )}

        {status === 'done' && savedPath && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5">
            <p className="text-[13px] text-emerald-800 font-semibold">Saved to your Downloads folder</p>
            <p className="text-xs text-emerald-700 font-mono mt-0.5 break-all">{savedPath}</p>
          </div>
        )}

        {status === 'error' && (
          <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5">
            <p className="text-[13px] text-red-700 font-semibold">The download failed. The log above says why.</p>
          </div>
        )}

        <SetupGuide />
      </div></div>
    </div>
  );
}
