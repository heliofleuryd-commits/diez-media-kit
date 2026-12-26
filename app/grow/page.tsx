import fs from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';
import GrowClient, { type Result } from './GrowClient';

export const metadata: Metadata = {
  title: 'Diez | Free growth course',
  description: 'I gained 300K followers in 30 days. I\'m putting how into a free course. Get it first.',
  openGraph: { title: 'I gained 300K followers in 30 days. Here\'s how.', description: 'A free course from Diez. Get it before anyone else.', type: 'website' },
};

// Before and after show on a card once both are filled in. A screenshot shows once its file is in public/grow/.
const RESULTS: Result[] = [
  { moment: 'GTA 6 launch', gain: '+300K', time: 'in 30 days' },
  { moment: 'World Cup', gain: '+400K', time: 'in 2 months' },
  { moment: 'Warzone launch', gain: '+1M', time: 'in 7 months' },
];
const has = (file: string | null) => (file && fs.existsSync(path.join(process.cwd(), 'public', file)) ? file : null);

export default function GrowPage() {
  const results = RESULTS.map(r => ({
    ...r,
    before: r.before && { ...r.before, shot: has(r.before.shot) },
    after: r.after && { ...r.after, shot: has(r.after.shot) },
  }));
  return <GrowClient results={results} />;
}
