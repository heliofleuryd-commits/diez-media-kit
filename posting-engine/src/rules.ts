// What Instagram and Facebook accept (Meta docs, checked 19 Dec 2026), and how versions are named.
import { DAY } from './env.ts';
import type { VideoInfo } from './mp4.ts';

export interface Verdict { errors: string[]; warnings: string[] }
const CODECS = ['avc1', 'avc3', 'hvc1', 'hev1'];
const secs = (n: number) => `${Math.round(n * 10) / 10}s`;

export function checkInstagram(size: number, v: VideoInfo): Verdict {
  const errors: string[] = [], warnings: string[] = [];
  const mb = Math.round(size / 1e6);
  const mbps = (size * 8) / v.duration / 1e6;
  if (size > 300 * 1024 * 1024) errors.push(`${mb} MB: Instagram's limit is 300 MB. Export at a lower bitrate.`);
  else if (size > 300e6) warnings.push(`${mb} MB is right at Instagram's 300 MB limit.`);
  if (v.duration < 3) errors.push(`${secs(v.duration)} long: the minimum is 3s.`);
  if (v.duration > 900) errors.push(`${secs(v.duration)} long: Instagram's limit is 15 minutes.`);
  if (!CODECS.includes(v.videoCodec)) errors.push(`Video codec "${v.videoCodec}": export as H.264 or HEVC.`);
  if (v.width > 1920) errors.push(`${v.width}px wide: Instagram's limit is 1920.`);
  if (v.fps < 22.9 || v.fps > 60.5) errors.push(`${v.fps.toFixed(1)} fps: Instagram needs 23 to 60.`);
  if (v.audioCodec && v.audioCodec !== 'mp4a') errors.push(`Audio codec "${v.audioCodec}": export as AAC.`);
  if (v.audioRate && v.audioRate > 48000) errors.push('Audio is above 48 kHz.');
  if (v.audioChannels && v.audioChannels > 2) errors.push('Audio has more than 2 channels.');
  if (!v.audioCodec) warnings.push('No audio track.');
  if (mbps > 25) warnings.push(`${mbps.toFixed(0)} Mbps: Instagram documents 25 Mbps as the maximum.`);
  if (Math.abs(v.width / v.height - 9 / 16) > 0.01) warnings.push(`${v.width}x${v.height} is not 9:16.`);
  if (!v.moovAtFront) warnings.push('Not "fast start" (header at the end). Instagram asks for it at the front; it usually still works.');
  return { errors, warnings };
}

export function checkFacebook(v: VideoInfo): string[] {
  const errors: string[] = [];
  if (v.duration < 3 || v.duration > 90) errors.push(`it is ${secs(v.duration)} long and Facebook Reels must be 3 to 90s`);
  if (v.width < 540 || v.height < 960) errors.push(`it is ${v.width}x${v.height} and Facebook needs at least 540x960`);
  if (v.fps < 23.9 || v.fps > 60.5) errors.push(`it is ${v.fps.toFixed(1)} fps and Facebook needs 24 to 60`);
  if (Math.abs(v.width / v.height - 9 / 16) > 0.01) errors.push('it is not 9:16');
  return errors;
}

/** Longer or wider ones become a normal video instead of a Short. */
export function checkYoutube(v: VideoInfo): string[] {
  const errors: string[] = [];
  if (v.duration > 180) errors.push(`it is ${secs(v.duration)} long and Shorts can be 3 minutes at most`);
  if (v.width > v.height) errors.push(`it is ${v.width}x${v.height} and Shorts can't be wider than tall`);
  return errors;
}

export function checkCaption(c: string): string[] {
  const errors: string[] = [];
  if (!c.trim()) errors.push('caption.txt is empty.');
  if (c.length > 2200) errors.push(`The caption is ${c.length} characters; the limit is 2200.`);
  const tags = (c.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
  if (tags > 30) errors.push(`The caption has ${tags} hashtags; the limit is 30.`);
  const ats = (c.match(/(^|[^\w.])@[\w.]+/g) ?? []).length;
  if (ats > 20) errors.push(`The caption has ${ats} @ mentions; the limit is 20.`);
  return errors;
}

export function checkThumb(f: { size: number; width?: number; height?: number }): Verdict {
  const errors: string[] = [], warnings: string[] = [];
  if (f.size > 8 * 1024 * 1024) errors.push('The thumbnail is over 8 MB.');
  if (f.width && f.height && Math.abs(f.width / f.height - 9 / 16) > 0.01) warnings.push(`The thumbnail is ${f.width}x${f.height}, not 9:16, so it will be cropped.`);
  return { errors, warnings };
}

export const stem = (name: string) => name.replace(/\.[^.]+$/, '');

/** "MONEY GLITCH 12.mp4" -> { base: "money glitch", version: 12 } ("v12", "_12" and "(12)" work too). */
export function parseVersion(name: string): { base: string; version: number | null } {
  const m = stem(name).trim().match(/^(.*?)[\s_\-.(]*v?(\d{1,3})\)?$/i);
  return m ? { base: m[1].trim().toLowerCase(), version: Number(m[2]) } : { base: stem(name).trim().toLowerCase(), version: null };
}

/** "TWO BANKS 3 RE" and "TWO BANKS RE" are remakes of "two banks". */
export const isRemake = (name: string) => /\sre$/i.test(stem(name).trim());
export const original = (name: string) => stem(name).trim().toLowerCase().replace(/(\s+\d{1,3})?\s+re$/, '');
/** A caption's first line, to compare with what is on the Page. */
export const titleOf = (caption: string) => caption.trim().split('\n')[0].slice(0, 120).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Highest number of posts in any rolling 24 hours that includes at least one of the new posts. */
export function peak24h(existing: number[], added: number[]): number {
  const all = [...existing, ...added].sort((a, b) => a - b);
  let max = 0;
  for (const end of all) {
    const start = end - DAY;
    if (added.some(t => t > start && t <= end)) max = Math.max(max, all.filter(t => t > start && t <= end).length);
  }
  return max;
}
