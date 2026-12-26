import fs from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';
import GrowClient, { type Account, type Result } from './GrowClient';

export const metadata: Metadata = {
  title: 'Diez | Free growth course',
  description: 'I gained 300K followers in 30 days. I\'m putting how into a free course. Get it first.',
  openGraph: { title: 'Grow & monetise social media as a busy creator', description: 'I gained 300K followers in 30 days. It\'s all going in a free course. Get it first.', type: 'website' },
};

const RESULTS: Result[] = [
  { moment: 'GTA 6 launch', gain: '+300K', time: 'in 30 days' },
  { moment: 'World Cup', gain: '+400K', time: 'in 2 months' },
  { moment: 'Warzone launch', gain: '+1M', time: 'in 7 months' },
];
// Screenshots of the public profiles, in public/grow/. One is shown only while its file is there.
const ACCOUNTS: Account[] = [
  {
    name: 'Instagram', label: 'Month 7', count: '325K', gap: '6 months', shot: '/grow/instagram-diez-gg-2.png', alt: 'Instagram profile diez.gg after: 446 posts, 325k followers',
    before: { shot: '/grow/instagram-before.jpg', alt: 'The same Instagram profile before: 85 posts, 15.2K followers', label: 'Month 1', count: '15.2K' },
  },
  {
    name: 'TikTok', label: 'Month 7', count: '1.0M', gap: '6 months', shot: '/grow/tiktok-month7.jpg', alt: 'The TikTok account in month 7, as im.diez: 1.0M followers, 8.3M likes',
    before: { shot: '/grow/tiktok-before.jpg', alt: 'The same TikTok account in month 1, as imdiez_: 1007 followers, 7514 likes', label: 'Month 1', count: '1,007' },
  },
];
const there = (file: string) => fs.existsSync(path.join(process.cwd(), 'public', file));

export default function GrowPage() {
  const accounts = ACCOUNTS.filter(a => there(a.shot)).map(a => ({ ...a, before: a.before && there(a.before.shot) ? a.before : undefined }));
  return <GrowClient results={RESULTS} accounts={accounts} />;
}
