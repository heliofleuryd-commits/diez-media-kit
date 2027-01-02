// The tools Claude gets through the diez.gg connector: Diez Studio's queue, without opening the page.
// The rules (cover, caption, file checks, 24-hour limits, no doubles) live in posting-engine/, so chat and page behave the same.

import { z } from 'zod';
import { parseSpain, toSpain } from '../posting-engine/src/time';
import { studio, StudioError, type Channel } from './studio';
import { signCover, signPicture } from './mcpAuth';

const MIN = 60_000, DAY = 86_400_000, IG_LIMIT = 50;

const channel = z.enum(['gaming', 'football']).describe('gaming = @diez.gg, YouTube DIEZ, Facebook Page Diez. football = @diezballl, YouTube Diez Ball.');
const when = z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/, 'write times as "2026-12-31 20:00"').describe('Spanish time, "YYYY-MM-DD HH:mm"');
const platform = z.enum(['instagram', 'youtube', 'facebook']);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'write days as "2026-12-31"');
const folderId = z.string().regex(/^[\w-]{1,200}$/).optional().describe('Drive folder ID from list_videos. Leave out for the main folder (GTA6 or DiezBall).');
const postId = z.string().regex(/^[0-9a-f-]{8,36}$/, 'use an id from list_queue').describe('id from list_queue');

interface Post {
  id: string; batch_id: string; platform: string; file_name: string; trial: number; due_at: number | null; status: string;
  permalink: string | null; published_at: number | null; error: string | null; note: string | null; md5: string;
}
interface State {
  now: number; dry: boolean; paused: string | null; driveError: string | null; posts: Post[]; usage: Record<string, [number, number]>;
  youtube: { error: string | null; auto: boolean };
}
interface Video { id: string; md5: string; onYoutube: boolean; name: string; base: string; version: number | null; ownThumb: string | null; ownCaption: string | null; used: { status: string; due_at: number } | null }
interface Folder {
  name: string; folders: { id: string; name: string }[]; videos: Video[];
  kits: Record<string, { thumb: { id: string; errors: string[] } | null; captionId: string | null; facebook?: { why: string; final: boolean } | null }>;
}

const spain = (ms: number) => toSpain(ms).replace('T', ' ');
const ms = (s: string) => {
  try { return parseSpain(s.replace(' ', 'T')); } catch (e) { throw new StudioError((e as Error).message, true); }
};
const stem = (name: string) => name.trim().replace(/\.(mp4|mov)$/i, '').toLowerCase();
const OPEN = ['waiting', 'scheduled', 'preparing', 'ready'];
const isOpen = (p: Post) => OPEN.includes(p.status);
const time = (p: Post) => p.published_at ?? p.due_at;
const line = (p: Post) => [
  p.id.slice(0, 8), time(p) ? spain(time(p)!) : p.platform === 'facebook' ? '1h after the last Instagram post' : 'after Instagram', p.platform, p.status, p.file_name,
  p.trial ? 'trial reel' : '', p.error ?? '', p.status === 'posted' ? p.permalink ?? '' : '',
].filter(Boolean).join(' | ');

/** Only the posts that are needed: the database behind it allows a number of rows a day, and posting stops when they run out. */
const getState = (c: Channel, ask: { ids?: string[]; batches?: string[]; from?: number; to?: number } = {}) =>
  studio<State>(c, `queue?${new URLSearchParams(Object.entries(ask).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`);
const getFolder = async (c: Channel, id?: string) => {
  const at = id ?? (await studio<{ path: { id: string }[] }>(c, 'root')).path.at(-1)!.id;
  return { id: at, ...await studio<Folder>(c, `folder?id=${encodeURIComponent(at)}`) };
};
const has = (f: Folder, v: Video) => ({ cover: Boolean(v.ownThumb || f.kits[v.base]?.thumb), caption: Boolean(v.ownCaption || f.kits[v.base]?.captionId) });

/** The queue shows the first 8 characters of an ID. */
function find(state: State, id: string) {
  const hits = state.posts.filter(p => p.id.startsWith(id));
  if (hits.length !== 1) throw new StudioError(hits.length ? `More than one post starts with ${id}: use the full id.` : `No post ${id} in this channel's queue.`, true);
  return hits[0];
}
function pick(f: Folder, name: string) {
  const hits = f.videos.filter(v => stem(v.name) === stem(name));
  if (hits.length !== 1) throw new StudioError(hits.length ? `"${name}" is in ${f.name} ${hits.length} times. Remove the extra one from Drive first.` : `No video called "${name}" in the Drive folder ${f.name}. See list_videos.`, true);
  return hits[0];
}

const text = (v: unknown, isError = false) => ({ ...(isError ? { isError } : {}), content: [{ type: 'text' as const, text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });

interface Tool {
  name: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown>;
  run: (args: unknown, origin: string) => Promise<ReturnType<typeof text>>;
}
function tool<S extends z.ZodType>(name: string, kind: 'read' | 'write' | 'remove', description: string, schema: S, run: (a: z.output<S>, origin: string) => Promise<unknown>): Tool {
  return {
    name, description, inputSchema: z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>,
    annotations: { readOnlyHint: kind === 'read', destructiveHint: kind === 'remove', openWorldHint: kind !== 'read' },
    run: async (args, origin) => {
      const p = schema.safeParse(args);
      if (!p.success) return text(p.error.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('\n'), true);
      try { return text(await run(p.data, origin)); }
      catch (e) {
        if (e instanceof StudioError) return text(e.message, true);
        console.error('mcp', name, (e as Error)?.message);
        return text('Something broke on diez.gg. Look at the queue before trying again.', true);
      }
    },
  };
}

const GO = 'Posts go out in public: only call this for videos and times the user has asked for or agreed to.';

const scheduleInput = z.object({
  channel, folderId,
  videos: z.array(z.object({
    file: z.string().min(1).max(200).describe('File name as in list_videos, .mp4 optional'),
    caption: z.string().max(2200).optional().describe('First line is the YouTube title. Leave out to use the .txt in Drive.'),
    trial: z.boolean().optional().describe('Instagram trial reel. Never goes to YouTube or Facebook.'),
  }).strict()).min(1).max(50),
  startAt: when.describe('Instagram time of the first video. Spanish time, "YYYY-MM-DD HH:mm", at least 15 minutes ahead (YouTube too).'),
  gapMinutes: z.number().int().min(1).max(1440).describe('Minutes between videos, in the order given'),
  platforms: z.array(platform).min(1).optional().describe('Leave out for the usual: gaming on all three, football on Instagram and YouTube. ["youtube"] alone works too.'),
  youtubeMinutesBefore: z.number().int().min(0).max(1440).optional().describe('How long before Instagram it goes on YouTube. Usual: 5 for football, 0 for gaming.'),
  repost: z.boolean().optional().describe('Post again a version that is already on Instagram. Instagram only.'),
  facebookDifferent: z.boolean().optional().describe('Facebook only takes new videos. Set true only if the user says that more than 30% of this remake or repeated video is different from what the Page has.'),
  overLimit: z.enum(['refuse', 'move']).default('refuse').describe('If Instagram\'s 50 in 24 hours would be passed: refuse, or let the ones over it move to the next free slot'),
  preview: z.boolean().describe('true = check everything and show the plan, queue nothing'),
}).strict();
type ScheduleArgs = z.output<typeof scheduleInput>;

async function schedulePosts(a: ScheduleArgs) {
  const c = a.channel, ball = c === 'football', f = await getFolder(c, a.folderId);
  const videos = a.videos.map(v => ({ ...v, trial: v.trial === true, v: pick(f, v.file) }));
  if (new Set(videos.map(v => v.v.id)).size < videos.length) throw new StudioError('The same video is in the list twice.', true);
  const first = ms(a.startAt), at = videos.map((_, i) => first + i * a.gapMinutes * MIN);
  const wanted = new Set<string>(a.platforms ?? (a.repost ? ['instagram'] : ball ? ['instagram', 'youtube'] : ['instagram', 'youtube', 'facebook']));
  if (ball && a.platforms?.includes('facebook')) throw new StudioError('Football does not go to Facebook from Diez Studio.', true);
  if (!wanted.has('instagram') && (wanted.has('facebook') || !wanted.has('youtube'))) throw new StudioError('Facebook only gets the best version of what goes on Instagram, so include instagram.', true);
  if (a.repost && (wanted.size > 1 || !wanted.has('instagram'))) throw new StudioError('A repost goes to Instagram only.', true);
  if (!wanted.has('instagram') && videos.some(v => v.trial)) throw new StudioError('A trial reel is for Instagram only.', true);
  const early = (a.youtubeMinutesBefore ?? (ball ? 5 : 0)) * MIN, onlyYoutube = !wanted.has('instagram');
  const ytAt = (i: number) => onlyYoutube ? at[i] : at[i] - early;

  if (a.preview) {
    const before = await getState(c, { from: Math.min(...at) - DAY, to: Math.max(...at) + DAY });
    const taken = before.posts.filter(p => p.platform === 'instagram' && (['scheduled', 'preparing', 'ready', 'publishing'].includes(p.status) || p.status === 'posted')).map(p => time(p)!).filter(Boolean);
    const all = [...taken, ...onlyYoutube ? [] : at];
    const peak = Math.max(0, ...all.map(end => at.some(t => t > end - DAY && t <= end) ? all.filter(t => t > end - DAY && t <= end).length : 0));
    const row = async (x: typeof videos[number], i: number) => {
      const kit = has(f, x.v), check = await studio<{ errors: string[]; warnings: string[]; facebook: string[] }>(c, 'check', { fileId: x.v.id });
      const problems = [...check.errors];
      if (!kit.cover) problems.push('no cover: make one and use cover_upload_link');
      if (!kit.caption && !x.caption?.trim()) problems.push('no caption');
      if (x.v.used && !onlyYoutube && !(a.repost && x.v.used.status === 'posted')) problems.push(x.v.used.status === 'posted' ? 'already on Instagram' : `already in the queue for ${spain(x.v.used.due_at)}`);
      if (x.v.onYoutube && wanted.has('youtube') && (early > 0 || onlyYoutube) && !x.trial) problems.push('already on YouTube or in its queue: leave youtube out');
      if (Math.min(onlyYoutube ? Infinity : at[i], wanted.has('youtube') && !x.trial ? ytAt(i) : Infinity) < before.now + 15 * MIN) problems.push('less than 15 minutes from now');
      const seen = f.kits[x.v.base]?.facebook, notFb = [...(seen && (seen.final || !a.facebookDifferent) ? [seen.why] : []), ...check.facebook].join('; ');
      const caption = x.caption?.trim() || (x.v.ownCaption || f.kits[x.v.base]?.captionId ? (await studio<{ caption: string }>(c, `caption?id=${x.v.ownCaption ?? f.kits[x.v.base].captionId}`)).caption : '');
      return {
        file: x.v.name, ...(onlyYoutube ? {} : { instagram: spain(at[i]) }), ...(wanted.has('youtube') && !x.trial ? { youtube: spain(ytAt(i)) } : {}),
        ...(x.trial ? { trial: true } : {}), title: caption.split('\n')[0],
        ...(problems.length ? { problems } : {}), ...(check.warnings.length ? { warnings: check.warnings } : {}),
        ...(wanted.has('facebook') && !x.trial && notFb ? { notForFacebook: notFb } : {}),
      };
    };
    const plan: Awaited<ReturnType<typeof row>>[] = [];
    for (let i = 0; i < videos.length; i += 5) plan.push(...await Promise.all(videos.slice(i, i + 5).map((x, j) => row(x, i + j)))); // The engine reads each new file from Drive
    return {
      nothingQueuedYet: true, plan, ...(wanted.has('facebook') ? { facebook: 'best version, 1 hour after the last Instagram post, unless notForFacebook says why not or the Page has a post with this title' } : {}),
      ...(peak > IG_LIMIT ? { overLimit: `${peak} Instagram posts in one 24-hour stretch, the limit is ${IG_LIMIT}` } : {}), ...(before.paused ? { queueStopped: before.paused } : {}),
    };
  }

  // Football takes one video per call, because each file there is a video of its own. Gaming goes in one piece, all or nothing.
  const groups = ball && !onlyYoutube ? videos.map((_, i) => [i]) : [videos.map((_, i) => i)];
  const done: number[] = [], batches: string[] = [];
  let stopped = '';
  for (const g of groups) {
    let youtubeBatch: string | null = null;
    try {
      const yt = wanted.has('youtube') && (early > 0 || onlyYoutube) ? g.filter(i => !videos[i].trial) : [];
      if (yt.length) {
        youtubeBatch = (await studio<{ batchId: string }>(c, 'youtube-schedule', {
          folderId: f.id, name: ball ? undefined : videos[g[0]].v.base.toUpperCase(),
          items: yt.map(i => ({ fileId: videos[i].v.id, at: toSpain(ytAt(i)), caption: videos[i].caption })),
        })).batchId;
        batches.push(youtubeBatch);
      }
      if (!onlyYoutube) batches.push((await studio<{ batchId: string }>(c, 'schedule', {
        // The engine goes by version number, so a list in another order is sent with the times it asks for below
        folderId: f.id, startAt: toSpain(at[g[0]]), gapMinutes: a.gapMinutes, repost: a.repost, facebookDifferent: a.facebookDifferent, autoShift: a.overLimit === 'move', confirm: a.overLimit === 'move',
        items: g.map(i => ({ fileId: videos[i].v.id, caption: videos[i].caption, trial: videos[i].trial })),
      })).batchId);
      done.push(...g);
    } catch (e) {
      if (!(e instanceof StudioError)) throw e;
      stopped = e.message;
      // Instagram said no after YouTube said yes: take YouTube out again. If the answer got lost, leave it for a look at the queue.
      if (youtubeBatch && e.refused) await studio(c, 'cancel-batch', { id: youtubeBatch }).catch(() => { stopped += '\nIts YouTube post is still in the queue: cancel it.'; });
      break;
    }
  }

  // What actually is in the queue now, read back
  let fresh: Post[];
  try {
    const mine = async () => batches.length ? (await getState(c, { batches })).posts.filter(p => p.status !== 'cancelled') : [];
    fresh = await mine();
    let changed = false;
    // Versions come back in number order. Put them in the order asked for.
    if (!ball && done.length && !onlyYoutube) for (const i of done) for (const p of fresh) {
      if (p.md5 !== videos[i].v.md5 || p.platform === 'facebook' || (p.platform === 'youtube' && early > 0)) continue;
      if (p.due_at !== at[i]) { await studio(c, 'retime', { id: p.id, at: toSpain(at[i]) }); changed = true; }
    }
    for (const p of fresh) if (!wanted.has(p.platform) && isOpen(p)) { await studio(c, 'cancel', { id: p.id }); changed = true; }
    if (changed) fresh = await mine();
  } catch (e) {
    return { warning: `${done.length} of ${videos.length} videos were queued, but the check afterwards failed: ${(e as Error).message} Look at list_queue.`, ...(stopped ? { stopped } : {}) };
  }
  const left = videos.filter((_, i) => !done.includes(i)).map(v => v.v.name);
  if (stopped && !done.length && !fresh.length) throw new StudioError(`Nothing was queued.\n${stopped}`, true);
  return { queued: fresh.map(line), ...(stopped ? { stopped, notQueued: left } : {}) };
}

export const TOOLS: Tool[] = [
  tool('list_queue', 'read', 'What is scheduled in Diez Studio, with anything that failed in the last 3 days and how full the 24-hour limits are. Times are Spanish.',
    z.object({
      channel, search: z.string().max(100).optional().describe('Part of a file name'), platform: platform.optional(), day: day.optional().describe('One Spanish day, "YYYY-MM-DD"'),
      show: z.enum(['upcoming', 'posted', 'all']).default('upcoming').describe('posted and all go back 3 days'), limit: z.number().int().min(1).max(300).default(60),
    }).strict(), async a => {
      const from = a.day ? ms(`${a.day} 00:00`) : undefined;
      const s = await getState(a.channel, { from, to: from && from + 25 * 3_600_000 }); // 25: the day the clocks go back
      const fits = (p: Post) => (!a.search || p.file_name.toLowerCase().includes(a.search.toLowerCase())) && (!a.platform || p.platform === a.platform) && (!a.day || (time(p) !== null && spain(time(p)!).startsWith(a.day)));
      const upcoming = (p: Post) => isOpen(p) || p.status === 'publishing';
      const hits = s.posts.filter(p => fits(p) && (a.show === 'all' || (a.show === 'posted' ? p.status === 'posted' : upcoming(p))));
      const failed = s.posts.filter(p => ['failed', 'blocked'].includes(p.status) && a.show !== 'all');
      return {
        now: spain(s.now), ...(s.dry ? { dryRun: 'nothing is really posted' } : {}), ...(s.paused ? { queueStopped: s.paused } : {}), ...(s.driveError ? { driveError: s.driveError } : {}), ...(s.youtube.error ? { youtubeError: s.youtube.error } : {}),
        last24h: Object.fromEntries(Object.entries(s.usage).map(([k, [n, max]]) => [k, `${n} of ${max}`])),
        posts: hits.slice(0, a.limit).map(line), ...(hits.length > a.limit ? { more: `${hits.length - a.limit} more: narrow it down or raise limit` } : {}),
        ...(failed.length ? { failed: failed.map(line) } : {}),
      };
    }),
  tool('list_videos', 'read', 'Videos in the Drive folder. Without search or folderId: every video that is not live yet, newest first. With one: its versions, each with whether it has a cover and caption and whether it is posted or queued.',
    z.object({ channel, folderId, search: z.string().max(100).optional().describe('Part of the video name') }).strict(), async a => {
      const q = a.search?.trim().toLowerCase();
      if (!q && !a.folderId) {
        const { videos } = await studio<{ videos: { base: string; path: { id: string; name: string }[]; total: number; left: number }[] }>(a.channel, 'bank');
        return videos.slice(0, 80).map(v => ({ video: v.base.toUpperCase(), notScheduled: `${v.left} of ${v.total}`, folder: v.path.at(-1)!.name, folderId: v.path.at(-1)!.id }));
      }
      const show = (f: Folder & { id: string }) => ({
        folder: f.name, folderId: f.id, ...(q ? {} : { folders: f.folders.slice(0, 60) }),
        videos: f.videos.filter(v => !q || v.name.toLowerCase().includes(q)).slice(0, 100).map(v => {
          const kit = has(f, v);
          return [v.name, kit.cover ? 'cover' : 'NO COVER', kit.caption ? 'caption' : 'no caption file', v.used ? v.used.status === 'posted' ? 'on Instagram' : `${v.used.status} ${spain(v.used.due_at)}` : 'free'].join(' | ');
        }),
      });
      const here = show(await getFolder(a.channel, a.folderId));
      if (here.videos.length || a.folderId) return here;
      // Not in the main folder: see where else a video with that name waits
      const { videos } = await studio<{ videos: { base: string; path: { id: string }[] }[] }>(a.channel, 'bank');
      const ids = Array.from(new Set(videos.filter(v => v.base.includes(q!)).map(v => v.path.at(-1)!.id))).slice(0, 3);
      return ids.length ? Promise.all(ids.map(async id => show(await getFolder(a.channel, id)))) : `No video with "${a.search}" in its name.`;
    }),
  tool('get_caption', 'read', 'The full caption of a post in the queue (or recently posted).',
    z.object({ channel, id: postId }).strict(), async a => {
      const p = find(await getState(a.channel, { ids: [a.id] }), a.id);
      return `${p.file_name}, ${p.platform}\n\n${(await studio<{ caption: string }>(a.channel, `post-caption?id=${p.id}`)).caption}`;
    }),
  tool('schedule_posts', 'write', `Queue videos from Drive for Instagram, YouTube and Facebook. Every video needs a cover. Call with preview: true first and fix or mention its problems, then with preview: false. ${GO} Gaming: versions of one video per call. Answers with what is in the queue afterwards.`,
    scheduleInput, schedulePosts),
  tool('move_posts', 'write', `Give queued posts another time, or a failed one another go. ${GO} Instagram and YouTube are separate posts: move both.`,
    z.object({ channel, moves: z.array(z.object({ id: postId, at: when }).strict()).min(1).max(40) }).strict(), async a => {
      const s = await getState(a.channel, { ids: a.moves.map(m => m.id) }), moves = a.moves.map(m => ({ p: find(s, m.id), at: ms(m.at) }));
      const out: string[] = [];
      for (const { p, at } of moves) {
        try { await studio(a.channel, 'retime', { id: p.id, at: toSpain(at) }); out.push(`${p.file_name} (${p.platform}): moved to ${spain(at)}`); }
        catch (e) { out.push(`${p.file_name} (${p.platform}): NOT MOVED. ${(e as Error).message}`); }
      }
      return out.join('\n');
    }),
  tool('cancel_posts', 'remove', 'Take posts out of the queue. Nothing that is live is touched, and files stay in Drive. Only what the user asked to cancel.',
    z.object({ channel, ids: z.array(postId).min(1).max(50) }).strict(), async a => {
      const s = await getState(a.channel, { ids: a.ids }), posts = a.ids.map(id => find(s, id)), out: string[] = [];
      for (const p of posts) {
        try { await studio(a.channel, 'cancel', { id: p.id }); out.push(`${p.file_name} (${p.platform}): cancelled`); }
        catch (e) { out.push(`${p.file_name} (${p.platform}): NOT CANCELLED. ${(e as Error).message}`); }
      }
      const rest = s.posts.filter(p => isOpen(p) && !posts.includes(p) && posts.some(x => x.md5 === p.md5));
      return [...out, ...(rest.length ? ['', 'Still queued for the same videos:', ...rest.map(line)] : [])].join('\n');
    }),
  tool('cover_upload_link', 'write', 'A link to save a cover (JPG, 9:16, under 4 MB) for one video in Drive, valid for 30 minutes. It gets the right name and place by itself, and a newer cover wins. A post that is already queued keeps its old cover: cancel it and schedule again, or use swap_youtube_covers.',
    z.object({ channel, folderId, file: z.string().min(1).max(200).describe('Video file name as in list_videos') }).strict(), async (a, origin) => {
      const v = pick(await getFolder(a.channel, a.folderId), a.file);
      const url = `${origin}/api/studio/cover?t=${await signCover({ channel: a.channel, file: v.id })}`;
      return `For ${v.name}. Send the JPG with:\ncurl -sS --fail-with-body --data-binary @cover.jpg -H 'Content-Type: image/jpeg' '${url}'`;
    }),
  tool('swap_youtube_covers', 'write', 'Give YouTube posts, live or queued, the newest cover from Drive. Instagram covers can only be changed by hand on the phone.',
    z.object({ channel, folderId, ids: z.array(postId).min(1).max(10) }).strict(), async a => {
      const s = await getState(a.channel, { ids: a.ids }), posts = a.ids.map(id => find(s, id));
      const at = a.folderId ?? (await studio<{ path: { id: string }[] }>(a.channel, 'root')).path.at(-1)!.id;
      const { results } = await studio<{ results: { id: string; file?: string; error?: string }[] }>(a.channel, 'youtube-covers', { folderId: at, items: posts.map(p => ({ id: p.id })) });
      return results.map(r => `${posts.find(p => p.id === r.id)?.file_name}: ${r.error ? `NOT CHANGED. ${r.error}` : 'new cover'}`).join('\n');
    }),
  tool('youtube_now', 'write', `Put a version that is already live on Instagram on YouTube as well, straight away. ${GO}`,
    z.object({ channel, id: postId }).strict(), async a => {
      const p = find(await getState(a.channel, { ids: [a.id] }), a.id);
      await studio(a.channel, 'youtube-now', { id: p.id });
      return `${p.file_name} is on its way to YouTube.`;
    }),
  tool('picture_upload_link', 'write', 'A link to save pictures (JPG or PNG, under 4 MB each) in Drive for X posts and Facebook picture sets, valid for 30 minutes and for as many pictures as you like. Each upload answers with the file id that schedule_social needs.',
    z.object({}).strict(), async (_a, origin) => {
      const url = `${origin}/api/studio/picture?t=${await signPicture()}`;
      return `Send each picture with:\ncurl -sS --fail-with-body --data-binary @picture.jpg -H 'Content-Type: image/jpeg' '${url}&name=NAME'`;
    }),
  tool('schedule_social', 'write', `Queue posts on X (@diezDOTgg: words, 1 to 20 pictures, or one video) and picture sets on the Facebook Page (1 to 10 pictures). All or nothing: one problem and none is queued. The same files never go to the same place twice, unless again is true. No links in X texts, they cost 13 times as much. A post goes out within 3 minutes after its time. ${GO}`,
    z.object({ posts: z.array(z.object({
      platform: z.enum(['x', 'facebook']), at: when, text: z.string().max(4000),
      files: z.array(z.string().regex(/^[\w-]{1,200}$/)).max(20).default([]).describe('Drive file ids, in the order they show: from picture_upload_link, or a video from list_videos or Drive'),
      again: z.boolean().optional().describe('Post files again that already went there. Only if the user asked for it.'),
    }).strict()).min(1).max(60) }).strict(), a => studio('gaming', 'social-schedule', { items: a.posts })),
  tool('list_social', 'read', 'What is queued on X and as Facebook picture sets, what went out in the last 3 days, and whether X is connected. Times are Spanish. Videos on Facebook, Instagram and YouTube are in list_queue.',
    z.object({ platform: z.enum(['x', 'facebook']).optional(), day: day.optional().describe('One Spanish day, "YYYY-MM-DD"'), show: z.enum(['upcoming', 'posted', 'failed', 'all']).default('all') }).strict(), async a => {
      const s = await studio<{ now: number; dry: boolean; paused: string | null; x: { ready: boolean; error: string | null }; posts: { id: string; platform: string; text: string; media: string[]; due_at: number; status: string; permalink: string | null; published_at: number | null; error: string | null }[] }>('gaming', 'social');
      const group = (st: string) => st === 'posted' || st === 'failed' ? st : 'upcoming';
      const hits = s.posts.filter(p => (!a.platform || p.platform === a.platform) && (!a.day || spain(p.due_at).startsWith(a.day)) && (a.show === 'all' || group(p.status) === a.show));
      return {
        now: spain(s.now), ...(s.dry ? { dryRun: 'nothing is really posted' } : {}), x: s.x.error ?? (s.x.ready ? 'connected' : 'not connected yet'), ...(s.paused ? { facebookStopped: s.paused } : {}),
        posts: hits.slice(0, 300).map(p => [p.id, spain(p.published_at ?? p.due_at), p.platform, p.status, `${p.media.length} file${p.media.length === 1 ? '' : 's'}`, p.text.split('\n')[0].slice(0, 80), p.error ?? '', p.permalink ?? ''].filter(Boolean).join(' | ')),
        ...(hits.length > 300 ? { more: `${hits.length - 300} more: pick a day` } : {}),
      };
    }),
  tool('move_social', 'write', `Give queued X posts or Facebook picture sets another time, or one that failed without going out another go. ${GO}`,
    z.object({ moves: z.array(z.object({ id: z.string().uuid(), at: when }).strict()).min(1).max(40) }).strict(), async a => {
      const out: string[] = [];
      for (const m of a.moves) {
        try { await studio('gaming', 'social-move', m); out.push(`${m.id}: moved to ${m.at}`); } catch (e) { out.push(`${m.id}: NOT MOVED. ${(e as Error).message}`); }
      }
      return out.join('\n');
    }),
  tool('cancel_social', 'remove', 'Take X posts or Facebook picture sets out of the queue. Nothing that is live is touched. Only what the user asked to cancel.',
    z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).strict(), async a => {
      const { cancelled } = await studio<{ cancelled: string[] }>('gaming', 'social-cancel', { ids: a.ids }), left = a.ids.filter(i => !cancelled.includes(i));
      return { cancelled, ...(left.length ? { notCancelled: left, why: 'already going out, out, or not in the list' } : {}) };
    }),
  tool('check_x', 'read', 'Check that the X sign-in works and is @diezDOTgg. Posts nothing.', z.object({}).strict(), async () => `The X sign-in works, for @${(await studio<{ account: string }>('gaming', 'x-check', {})).account}.`),
  tool('resume_queue', 'write', 'When list_queue says the queue is stopped: check the Meta connection and start it again if all is well.',
    z.object({ channel }).strict(), async a => { await studio(a.channel, 'check-meta', {}); return 'The Meta connection works and the queue is running.'; }),
];
