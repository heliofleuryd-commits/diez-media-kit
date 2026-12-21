'use client';

import { useState, useEffect, useMemo } from 'react';
import { CopyButton, PageHeader } from '@/app/components/ui';
import { Icon } from '@/app/components/ui/icons';

interface SkillMeta {
  id: string;
  name: string;
  description: string;
  category: string;
  size: number;
  updatedAt: string;
}

const MASTER_PROMPT = `You are an elite TikTok football scriptwriter. I'm attaching a "Channel Profile" — a deep structural analysis of a creator's voice, hooks, narrative beats, and storytelling techniques, built from studying dozens of their highest-performing videos.

Study it closely, then write me a complete, ready-to-record script in their exact style for this topic: [YOUR TOPIC HERE]

Requirements:
- Match their voice, persona, and relationship with the viewer
- Open with one of their signature hook formulas — don't invent a generic one
- Follow their narrative structure beat-by-beat, in order — don't skip steps
- Weave in real, specific facts (matches, minutes, players, score progressions) — emotion is the DELIVERY, facts are the CONTENT. Emotion alone is empty poetry.
- Clean spoken words only — no [CAM], no [BROLL], no camera directions, no brackets
- Target length: 2–2.5 minutes read aloud naturally at a natural pace (roughly 280–350 words)

After the script, give me:
- Hook: (the opening line alone)
- Caption: (under 150 characters)
- Hashtags: (6–8 relevant tags)`;

function formatBytes(b: number) {
  return b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`;
}

function SkillCard({ skill }: { skill: SkillMeta }) {
  return (
    <div className="panel p-5 flex flex-col items-start">
      <h3 className="font-bold text-[15px] text-ink">{skill.name}</h3>
      <p className="text-sm text-dim mt-1.5 line-clamp-3" title={skill.description}>{skill.description}</p>
      <div className="flex items-center justify-between gap-3 w-full mt-auto pt-4">
        <span className="text-xs text-dim">{formatBytes(skill.size)}, {new Date(skill.updatedAt).toLocaleDateString('en-GB', { month: 'short', day: 'numeric' })}</span>
        <a href={`/api/football/skills/${skill.id}`} className="btn-ghost"><Icon name="download" size={16} />Download</a>
      </div>
    </div>
  );
}

export function SkillsLibrary() {
  const [skills, setSkills] = useState<SkillMeta[] | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    fetch('/api/football/skills').then(r => r.json()).then(d => { if (d.ok) setSkills(d.skills); }).catch(() => {});
  }, []);

  const grouped = useMemo(() => {
    if (!skills) return [];
    const byCategory = new Map<string, SkillMeta[]>();
    for (const s of skills) {
      if (!`${s.name} ${s.description} ${s.category}`.toLowerCase().includes(q.trim().toLowerCase())) continue;
      if (!byCategory.has(s.category)) byCategory.set(s.category, []);
      byCategory.get(s.category)!.push(s);
    }
    return Array.from(byCategory.entries());
  }, [skills, q]);

  return (
    <div className="flex flex-col h-full">
      <PageHeader title="Skill Library" sub="Creator styles you can load into Claude">
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search skills" aria-label="Search skills" className="field sm:!w-64" />
      </PageHeader>
      <div className="flex-1 min-h-0 overflow-y-auto"><div className="max-w-6xl mx-auto px-5 sm:px-7 py-6 space-y-8">
        <details className="panel px-5 py-4">
          <summary className="cursor-pointer font-bold text-ink">How to use a skill</summary>
          <ol className="list-decimal list-inside mt-3 space-y-1 text-sm text-dim">
            <li>Download a skill below.</li>
            <li>Attach it to a chat in Claude, or add it to a project.</li>
            <li>Paste this prompt, put in your topic and send.</li>
          </ol>
          <div className="my-3"><CopyButton text={MASTER_PROMPT} label="Copy prompt" /></div>
          <pre className="rounded-xl bg-soft p-4 text-[13px] text-ink whitespace-pre-wrap font-sans">{MASTER_PROMPT}</pre>
        </details>
        {skills === null ? <p className="text-sm text-dim">Loading skills…</p>
          : !grouped.length ? <p className="text-sm text-dim">No skills match "{q}".</p>
          : grouped.map(([category, items]) => (
            <section key={category}>
              <h2 className="text-lg font-bold text-ink mb-3">{category} <span className="font-semibold text-dim">{items.length}</span></h2>
              <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">{items.map(s => <SkillCard key={s.id} skill={s} />)}</div>
            </section>
          ))}
      </div></div>
    </div>
  );
}
