// Ideas: videos shared from Instagram, TikTok or YouTube, and notes.
import { safeEqual, randomToken } from './crypto.ts';
import { DAY, getSetting, type Run } from './env.ts';
import { tellPhones } from './notify.ts';
import { UserError } from './schedule.ts';

const SOURCES: [RegExp, string][] = [
  [/(^|\.)(instagram\.com|instagr\.am)$/, 'Instagram'], [/(^|\.)tiktok\.com$/, 'TikTok'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'],
];
const MAX_COVER = 300_000;

/** The first link in what was shared or typed, without its tracking, so the same video is only saved once. */
export function readIdea(text: string) {
  const found = text.match(/https?:\/\/[^\s<>"]+/)?.[0];
  if (!found || !URL.canParse(found)) return { link: null, source: 'Note', note: text.trim() };
  const u = new URL(found), source = SOURCES.find(([r]) => r.test(u.hostname))?.[1] ?? 'Link', v = u.searchParams.get('v');
  if (source !== 'Link') { u.search = v && source === 'YouTube' ? `?v=${encodeURIComponent(v)}` : ''; u.hash = ''; }
  return { link: u.href, source, note: text.replace(found, ' ').replace(/[ \t]+/g, ' ').trim() };
}

/** The TikTok and Instagram apps share short links. The full one is the same for every share, and TikTok's says who made it. */
async function fullLink(run: Run, link: string) {
  const u = new URL(link), base = run.env.OEMBED_BASE;
  const insta = /(^|\.)instagram\.com$/.test(u.hostname) && u.pathname.startsWith('/share/');
  if (!insta && !/^(vm|vt)\.tiktok\.com$/.test(u.hostname) && !(/(^|\.)tiktok\.com$/.test(u.hostname) && u.pathname.startsWith('/t/'))) return link;
  try {
    const res = await run.fetch(base ? `${new URL(base).origin}/short${insta ? '-ig' : ''}` : link, { redirect: 'manual' }, 5000), to = readIdea(res.headers.get('Location') ?? '');
    return (insta ? to.source === 'Instagram' && /\/(reel|reels|p|tv)\/[\w-]+/.test(to.link!) : to.source === 'TikTok' && to.link!.includes('/video/')) ? to.link! : link;
  } catch { return link; }
}

/** YouTube tells the title and cover to anyone. TikTok sometimes does, Instagram never. */
async function lookUp(run: Run, id: string, link: string, source: string) {
  const base = run.env.OEMBED_BASE, at = { YouTube: base ?? 'https://www.youtube.com/oembed', TikTok: base ?? 'https://www.tiktok.com/oembed' }[source];
  if (!at) return null;
  try {
    const res = await run.fetch(`${at}?format=json&url=${encodeURIComponent(link)}`, {}, 6000);
    if (!res.ok) return null;
    const d = await res.json<{ title?: string; author_name?: string; thumbnail_url?: string }>(), title = d.title?.trim().slice(0, 300) || null;
    await run.exec('UPDATE ideas SET title = ?, author = COALESCE(?, author) WHERE id = ?', title, d.author_name?.slice(0, 100) || null, id);
    if (d.thumbnail_url && (base ? d.thumbnail_url.startsWith(new URL(base).origin) : /^https:\/\/([\w-]+\.)*(ytimg\.com|tiktokcdn(-\w+)?\.com)\//.test(d.thumbnail_url))) {
      const pic = await run.fetch(d.thumbnail_url, {}, 6000), type = pic.headers.get('Content-Type')?.split(';')[0] ?? '';
      const data = pic.ok && /^image\/(jpeg|webp|png)$/.test(type) ? await pic.arrayBuffer() : null; // Kept here: TikTok's own links stop working after a while
      if (data && data.byteLength <= MAX_COVER) await run.exec('UPDATE ideas SET cover = ?, cover_type = ? WHERE id = ?', data, type, id);
    }
    return title;
  } catch (e) { console.error('idea:', (e as Error).message); return null; }
}

export async function addIdea(run: Run, text: unknown, shared = false) {
  const { link: given, source, note } = readIdea(String(text ?? '').slice(0, 5000)), link = given && await fullLink(run, given);
  if (!link && !note) throw new UserError('Write something or paste a link first.');
  const old = link && await run.first<{ id: string; title: string | null }>('SELECT id, title FROM ideas WHERE link = ?', link);
  if (old) { // Shared again: back to the top
    await run.exec("UPDATE ideas SET at = ?, done_at = NULL, shared = MAX(shared, ?), note = CASE WHEN ? = '' THEN note ELSE ? END WHERE id = ?", run.now, Number(shared), note, note, old.id);
    return { id: old.id, source, title: old.title, again: true };
  }
  if ((await run.first<{ n: number }>('SELECT COUNT(*) AS n FROM ideas WHERE at > ?', run.now - DAY))!.n >= 300) throw new UserError('That is 300 ideas in one day. Try again tomorrow.');
  const id = crypto.randomUUID();
  await run.exec('INSERT OR IGNORE INTO ideas (id, at, link, source, note, shared, author) VALUES (?, ?, ?, ?, ?, ?, ?)', id, run.now, link, source, note, Number(shared), source === 'TikTok' ? link!.match(/\/(@[\w.-]+)/)?.[1] ?? null : null);
  return { id, source, title: link ? await lookUp(run, id, link, source) : null, again: false };
}

export async function ideasKey(run: Run) {
  await run.exec("INSERT OR IGNORE INTO settings (key, value) VALUES ('ideas_key', ?)", randomToken());
  return (await getSetting(run, 'ideas_key'))!;
}

/** /upload/save/KEY?link=...: what the iPhone Shortcut opens. The key can only add ideas, nothing else. */
export async function saveShared(req: Request, run: Run, key: string): Promise<Response> {
  const say = (text: string, status = 200) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
  const right = await getSetting(run, 'ideas_key');
  if (!right || !await safeEqual(key, right)) return say('This share link is not right. Copy it again from Ideas in Diez Studio.', 403);
  // Shortcuts pastes the video's link in as it is, so everything after link= belongs to it
  let text = req.method === 'POST' ? await req.text() : req.url.split(/[?&]link=/).slice(1).join('&link=');
  if (req.method !== 'POST') try { text = decodeURIComponent(text); } catch { /* It had a loose % in it: use it as it is */ }
  try {
    const r = await addIdea(run, text, true), what = r.title ?? (r.source === 'Note' ? 'Your note' : `${r.source} video`);
    return say(r.again ? `Already saved: ${what}` : `Saved: ${what}`);
  } catch (e) {
    await tellPhones(run, { kind: 'bad', title: 'Your idea was not saved', body: e instanceof UserError ? e.message : 'Something went wrong. Share it again.', url: '/upload#ideas', tag: 'idea' }).catch(() => {}); // The share sheet shows nothing itself
    if (e instanceof UserError) return say(e.message, 400);
    throw e;
  }
}

export const listIdeas = async (run: Run) => ({
  link: `${run.env.SITE_URL || run.env.WORKER_URL}/upload/save/${await ideasKey(run)}?link=`,
  ideas: await run.all('SELECT id, at, link, source, title, author, note, shared, done_at, topic, points, planned_at, cover IS NOT NULL AS cover FROM ideas ORDER BY at DESC LIMIT 500'),
});
export async function changeIdea(run: Run, b: { id?: unknown; note?: unknown; topic?: unknown; done?: unknown; planned?: unknown }) {
  if (typeof b.topic === 'string') await run.exec('UPDATE ideas SET topic = ? WHERE id = ?', b.topic.trim().slice(0, 120) || null, String(b.id));
  if (typeof b.planned === 'boolean') await run.exec('UPDATE ideas SET planned_at = ? WHERE id = ?', b.planned ? run.now : null, String(b.id));
  if (typeof b.note === 'string') await run.exec('UPDATE ideas SET note = ? WHERE id = ?', b.note.trim().slice(0, 5000), String(b.id));
  if (typeof b.done === 'boolean') await run.exec('UPDATE ideas SET done_at = ? WHERE id = ?', b.done ? run.now : null, String(b.id));
}
export const deleteIdea = (run: Run, id: unknown) => run.exec('DELETE FROM ideas WHERE id = ?', String(id));
export async function ideaCover(run: Run, id: string) {
  const r = await run.first<{ cover: ArrayBuffer | number[] | null; cover_type: string }>('SELECT cover, cover_type FROM ideas WHERE id = ?', id);
  return r?.cover ? new Response(new Uint8Array(r.cover), { headers: { 'Content-Type': r.cover_type, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" } }) : null;
}
