'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon, type IconName } from './ui/icons';

// Posting Studio (/upload) is its own page: it links back here and has no copy of this menu.
const NAV: { section: string; closed?: boolean; items: { label: string; href: string; icon: IconName }[] }[] = [
  { section: 'Channel', items: [
    { label: 'Posting Studio', href: '/upload', icon: 'post' },
    { label: 'Analytics', href: '/admin', icon: 'chart' },
    { label: 'Signups', href: '/admin/signups', icon: 'mail' },
  ] },
  { section: 'Football', items: [
    { label: 'Content Studio', href: '/football/research', icon: 'film' },
    { label: 'Emotional Storyteller', href: '/football/emotional-storyteller', icon: 'heart' },
    { label: 'Story Research', href: '/football/stories', icon: 'book' },
    { label: 'YouTube Lab', href: '/football/youtube-lab', icon: 'lab' },
    { label: 'Skill Library', href: '/football/skills', icon: 'folder' },
  ] },
  { section: 'La Fecha', items: [{ label: 'Storyteller', href: '/football/la-fecha', icon: 'calendar' }] },
  // Tucked away by default
  { section: 'Archive', closed: true, items: [
    { label: 'Brand Outreach', href: '/admin/outreach', icon: 'mail' },
    { label: 'Video Downloader', href: '/football/downloader', icon: 'download' },
    { label: 'Tactics Board', href: '/football/tactics', icon: 'board' },
  ] },
];
const STORAGE_KEY = 'diez-nav-collapsed';

/** The frame around every Studio page: menu on the left, or behind a button on phones. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState<Record<string, boolean>>(() => Object.fromEntries(NAV.map(n => [n.section, !!n.closed])));

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (saved && typeof saved === 'object') setClosed(prev => ({ ...prev, ...saved }));
    } catch { /* ignore */ }
  }, []);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function toggle(section: string) {
    const next = { ...closed, [section]: !closed[section] };
    setClosed(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }
  async function logout() {
    await fetch('/api/admin/logout', { method: 'POST' });
    router.push('/admin/login');
  }
  const isActive = (href: string) => href === '/admin' ? pathname === '/admin' : pathname.startsWith(href);
  const row = 'flex items-center gap-3 w-full min-h-[40px] px-3 rounded-xl text-sm font-semibold transition-colors';

  return (
    <div className="studio fixed inset-0 flex flex-col lg:flex-row">
      <div className="lg:hidden shrink-0 flex items-center gap-3 bg-white border-b border-line px-4 h-14">
        <button className="btn-ghost !px-2.5" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}><Icon name="menu" /></button>
        <span className="font-extrabold tracking-tight">diez.gg Studio</span>
      </div>
      {open && <div className="lg:hidden fixed inset-0 z-40 bg-[#1e1242]/45" onClick={() => setOpen(false)} />}

      <aside className={`${open ? 'flex' : 'hidden'} lg:flex fixed lg:static inset-y-0 left-0 z-50 w-64 lg:w-60 shrink-0 flex-col bg-white border-r border-line`}>
        <div className="flex items-center justify-between px-6 h-[72px] shrink-0">
          <span className="text-lg font-black tracking-tight">diez.gg <span className="font-semibold text-dim">Studio</span></span>
          <button className="btn-ghost !px-2 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><Icon name="close" /></button>
        </div>
        <nav aria-label="Studio" className="flex-1 overflow-y-auto px-3 pb-4 space-y-5">
          {NAV.map(({ section, items }) => {
            const shut = closed[section] && !items.some(i => isActive(i.href));
            return (
              <div key={section}>
                <button onClick={() => toggle(section)} aria-expanded={!shut} className="flex items-center justify-between w-full px-3 min-h-[32px] rounded-lg text-[13px] font-semibold text-dim hover:text-ink">
                  {section}<Icon name="down" size={14} className={`transition-transform ${shut ? '-rotate-90' : ''}`} />
                </button>
                {!shut && (
                  <div className="space-y-0.5 mt-1">
                    {items.map(({ label, href, icon }) => {
                      const on = isActive(href), cls = `${row} ${on ? 'bg-accent text-white' : 'text-[#413a57] hover:bg-soft hover:text-ink'}`;
                      const kids = <><Icon name={icon} />{label}</>;
                      // Posting Studio is served by the posting engine, so it needs a full page load
                      return href === '/upload' ? <a key={href} href={href} className={cls}>{kids}</a>
                        : <Link key={href} href={href} aria-current={on ? 'page' : undefined} className={cls}>{kids}</Link>;
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="p-3 border-t border-line shrink-0">
          <button onClick={logout} className={`${row} text-dim hover:bg-soft hover:text-ink`}><Icon name="out" />Sign out</button>
        </div>
      </aside>
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">{children}</div>
    </div>
  );
}
