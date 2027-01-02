// Stand-ins for Google Drive and Meta. Meta's fake really downloads the video from the Worker, like the real one.
import { createDecipheriv, createECDH, createHash, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const md5 = (b: Uint8Array) => createHash('md5').update(b).digest('hex');

// ---- A minimal but valid-looking MP4 ----
const u32 = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4)); return b; };
const u16 = (...n: number[]) => { const b = Buffer.alloc(n.length * 2); n.forEach((x, i) => b.writeUInt16BE(x, i * 2)); return b; };
const box = (type: string, ...kids: Uint8Array[]) => {
  const body = Buffer.concat(kids);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]);
};
export function mp4(o: { seconds?: number; size?: number; fps?: number; width?: number; height?: number; codec?: string; moovLast?: boolean; seed?: number } = {}) {
  const { seconds = 60, size = 200_000, fps = 60, width = 1080, height = 1920, codec = 'avc1', moovLast = false, seed = 1 } = o;
  const track = (kind: string, scale: number, entry: Uint8Array, stts: Uint8Array) => box('trak',
    box('tkhd', u32(0, 0, 0, 1, 0, scale * seconds, 0, 0, 0, 0), u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000), u32(width << 16, height << 16)),
    box('mdia', box('mdhd', u32(0, 0, 0, scale, scale * seconds, 0)), box('hdlr', u32(0, 0), Buffer.from(kind), u32(0, 0, 0)),
      box('minf', box('stbl', box('stsd', u32(0, 1), entry), box('stts', u32(0, 1), stts)))));
  const video = box(codec, Buffer.alloc(24), u16(width, height), Buffer.alloc(50));
  const audio = box('mp4a', Buffer.alloc(16), u16(2, 16, 0, 0), u32(48000 << 16), Buffer.alloc(4));
  const moov = box('moov', box('mvhd', u32(0, 0, 0, 1000, seconds * 1000), Buffer.alloc(80)),
    track('vide', 60000, video, u32(seconds * fps, 60000 / fps)), track('soun', 48000, audio, u32(1, 1)));
  const ftyp = box('ftyp', Buffer.from('isom'), u32(512));
  const mdat = box('mdat', Buffer.alloc(Math.max(16, size - moov.length - ftyp.length - 8), seed));
  return new Uint8Array(Buffer.concat(moovLast ? [ftyp, mdat, moov] : [ftyp, moov, mdat]));
}

export interface FakeFile { id: string; parent: string; name: string; mime: string; data: Uint8Array; size?: number; trashed?: boolean; created?: number }
interface Container { id: string; params: Record<string, string>; status: string; polls: number; sha?: string }
interface FbVideo { id: string; status: string; sha?: string; cover: boolean; description?: string }

/** How Meta should misbehave for posts with a given caption. */
export interface Behaviour {
  processingError?: boolean; neverReady?: boolean; slowPolls?: number;
  publish?: ('ok' | 'ok-but-hangs-up' | 'error')[];
  fbFinish?: ('ok' | 'ok-but-hangs-up')[];
}

/** A phone with the app on it: reads its pushes the way iOS does, and refuses any that aren't sealed or signed right. */
export class Phone {
  private ecdh = createECDH('prime256v1');
  private auth = randomBytes(16);
  key = ''; // The server key it signed up with
  answer = 201;
  got: { at: number; kind: string; title: string; body: string; url: string; tag: string }[] = [];
  readonly endpoint: string;
  constructor(url: string, name: string) { this.endpoint = `${url}/push/${name}`; this.ecdh.generateKeys(); }
  get subscription() { return { endpoint: this.endpoint, p256dh: this.ecdh.getPublicKey('base64url'), auth: this.auth.toString('base64url'), name: 'iPhone' }; }
  receive(q: IncomingMessage, body: Buffer, now: number) {
    const [, jwt, k] = q.headers.authorization!.match(/^vapid t=([\w.-]+), k=([\w-]+)$/)!, [h, c, sig] = jwt.split('.');
    const raw = Buffer.from(k, 'base64url'), claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    const pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
    if (k !== this.key || !verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))) throw new Error('push: wrong signature');
    if (claims.aud !== new URL(this.endpoint).origin || claims.exp > Date.now() / 1000 + 86_400 || !/^(https?|mailto):/.test(claims.sub)) throw new Error('push: wrong claims');
    if (q.headers['content-encoding'] !== 'aes128gcm' || !Number(q.headers.ttl)) throw new Error('push: wrong headers');
    const salt = body.subarray(0, 16), theirs = body.subarray(21, 21 + body[20]), box = body.subarray(21 + body[20]);
    const ikm = Buffer.from(hkdfSync('sha256', this.ecdh.computeSecret(theirs), this.auth, Buffer.concat([Buffer.from('WebPush: info\0'), this.ecdh.getPublicKey(), theirs]), 32));
    const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12)));
    d.setAuthTag(box.subarray(-16));
    const text = Buffer.concat([d.update(box.subarray(0, -16)), d.final()]);
    if (text.at(-1) !== 2) throw new Error('push: wrong padding');
    this.got.push({ at: now, ...JSON.parse(text.subarray(0, -1).toString()) });
  }
}

export class Fakes {
  pageMessage = 'Planned in Meta\n\n#gta6';
  phones: Phone[] = [];
  now = Date.now();
  files: FakeFile[] = [];
  containers = new Map<string, Container>();
  media: { id: string; caption: string; container: string; at: number; trial: boolean }[] = [];
  fb = new Map<string, FbVideo>();
  fbPosts: { id: string; at: number; description: string; cover: boolean }[] = [];
  behave: Record<string, Behaviour> = {};
  quota = 0;
  tokenDead = false;
  rateLimited = false;
  /** Views per video (md5), and whether the key may read them. */
  views: Record<string, number> = {};
  canReadViews = true;
  /** YouTube: the channel that signs in, its videos, and how often an upload breaks off halfway. */
  ytChannel = 'YTGAMING';
  yt = new Map<string, { id: string; snippet: any; status: any; size: number; got: Buffer; polls: number; cover: string | null; publicAt: number | null }>();
  ytBreaks = 0;
  ytCoverFails = false;
  ytTokenDead = false;
  metaCalls: string[] = [];
  publishCalls: string[] = [];
  driveRanges = 0;
  driveBreaks = 0;
  errors: string[] = [];
  private n = 1000;
  url = '';
  private server = createServer((q, s) => this.route(q, s).catch(e => { this.errors.push(String(e?.stack ?? e)); s.writeHead(500).end('{}'); }));

  async start() {
    await new Promise<void>(r => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop() { this.server.closeAllConnections(); this.server.close(); }

  folder(name: string, parent: string) { const id = `F${++this.n}`; this.files.push({ id, parent, name, mime: 'application/vnd.google-apps.folder', data: new Uint8Array() }); return id; }
  add(parent: string, name: string, data: Uint8Array | string, mime = 'video/mp4') {
    const f = { id: `D${++this.n}`, parent, name, mime, data: typeof data === 'string' ? new TextEncoder().encode(data) : data };
    this.files.push(f); return f as FakeFile;
  }

  private async route(q: IncomingMessage, s: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of q) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('latin1');
    const url = new URL(q.url!, this.url), path = url.pathname;
    const send = (j: unknown, status = 200) => { s.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(j)); };
    // The diez.gg site
    if (path === '/upload') return send({});
    if (path === '/oembed') {
      const about = new URL(q.url!, this.url).searchParams.get('url')!;
      if (about.includes('gone')) return send({}, 404);
      return send({ title: `About ${about}`, author_name: 'Someone', thumbnail_url: `${this.url}/idea.jpg` });
    }
    if (path === '/short') { s.writeHead(301, { Location: 'https://www.tiktok.com/@maker/video/gone9?_r=1' }); return void s.end(); }
    if (path === '/short-ig') { s.writeHead(302, { Location: 'https://www.instagram.com/reel/ABC/?cnvx=1' }); return void s.end(); }
    if (path === '/idea.jpg') { s.writeHead(200, { 'Content-Type': 'image/jpeg' }); return void s.end(Buffer.from([0xff, 0xd8, 1, 2, 3])); }
    if (path.startsWith('/push/')) {
      const phone = this.phones.find(p => p.endpoint.endsWith(path))!;
      if (phone.answer === 201) phone.receive(q, Buffer.concat(chunks), this.now);
      return send({}, phone.answer);
    }
    if (path === '/api/admin/session') { const ok = q.headers.cookie === 'admin_token=good.admin.token'; return send({ ok }, ok ? 200 : 401); }
    if (path.startsWith('/preview/')) {
      if (q.headers.authorization !== 'Bearer drive-access' || !path.endsWith('=s480')) return send({}, 403);
      s.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(this.picture(path.slice(9, -5))); return;
    }
    if (path === '/token' && body.includes('code=yt')) return send({ access_token: 'yt-access', refresh_token: 'yt-refresh', expires_in: 3600, scope: 'https://www.googleapis.com/auth/youtube' });
    if (path === '/token' && body.includes('refresh_token=yt-refresh')) return this.ytTokenDead ? send({ error: 'invalid_grant' }, 400) : send({ access_token: 'yt-access', expires_in: 3600 });
    if (path === '/analytics/v2/reports') { const p = url.searchParams, ids = (p.get('filters') ?? '').replace('video==', '').split(',');
      return send(p.get('dimensions') === 'video' ? { columnHeaders: ['video', 'views', 'averageViewPercentage'].map(name => ({ name })), rows: ids.map(id => [id, 1234, 71.5]) }
        : { columnHeaders: ['elapsedVideoTimeRatio', 'audienceWatchRatio', 'relativeRetentionPerformance'].map(name => ({ name })), rows: [[0.01, 1.2, 0.6], [0.02, 0.9, 0.5]] }); }
    if (path.includes('/youtube/v3/')) return this.youtube(q, s, url, path, Buffer.concat(chunks), send);
    if (path === '/token') return send({ access_token: 'drive-access', refresh_token: 'drive-refresh', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file' });
    if (path === '/upload/drive/v3/files') {
      const [, meta, data] = body.match(/\r\n\r\n(\{.*?\})\r\n--[\s\S]*?\r\n\r\n([\s\S]*)\r\n--/)!, m = JSON.parse(Buffer.from(meta, 'latin1').toString());
      const f = this.add(m.parents[0], m.name, new Uint8Array(Buffer.from(data, 'latin1')), m.mimeType); f.created = Date.now();
      return send({ id: f.id, name: f.name });
    }
    if (path.startsWith('/drive/v3/')) return this.drive(q, s, url, path.slice(10), send, body);
    if (path.startsWith('/2/')) return this.x(q, s, url, path, Buffer.concat(chunks), send);
    this.metaCalls.push(`${q.method} ${path}`);
    if (path.startsWith('/video-upload/')) return this.fbUpload(q, path, send);
    return this.graph(q, s, url, path.replace('/v27.0/', ''), body, send);
  }

  private meta(f: FakeFile) {
    return { id: f.id, parents: [f.parent], name: f.name, mimeType: f.mime, trashed: Boolean(f.trashed), ...(f.mime.startsWith('video/') ? { thumbnailLink: `${this.url}/preview/${f.id}=s220` } : {}), createdTime: new Date(f.created ?? this.now).toISOString(), ...(f.mime.includes('google-apps') ? {} : { size: String(f.size ?? f.data.length), md5Checksum: md5(f.data) }) };
  }
  private drive(q: IncomingMessage, s: ServerResponse, url: URL, rest: string, send: (j: unknown, st?: number) => void, body: string) {
    if (q.headers.authorization !== 'Bearer drive-access') return send({ error: { message: 'no' } }, 401);
    if (rest === 'files' && q.method === 'POST') { const m = JSON.parse(body); return send({ id: this.folder(m.name, m.parents[0]) }); }
    if (rest === 'files') {
      const query = url.searchParams.get('q')!;
      const parent = query.match(/^'([^']+)' in parents/)![1];
      const name = query.match(/name = '((?:[^'\\]|\\.)*)'/)?.[1].replace(/\\(.)/g, '$1');
      return send({ files: this.files.filter(f => f.parent === parent && !f.trashed && (!name || (f.name === name && f.mime.endsWith('.folder')))).map(f => this.meta(f)) });
    }
    const [, id, exp] = rest.match(/^files\/([^/]+)(\/export)?$/)!;
    const f = this.files.find(x => x.id === id);
    if (!f) return send({ error: { message: 'File not found' } }, 404);
    if (!exp && url.searchParams.get('alt') !== 'media') return send(this.meta(f));
    const m = q.headers.range?.match(/bytes=(\d+)-(\d+)/);
    if (!m) { s.writeHead(200, { 'Content-Type': f.mime, 'Content-Length': f.data.length }).end(f.data); return; }
    this.driveRanges++;
    let part = f.data.subarray(+m[1], +m[2] + 1);
    if (f.size) { const full = new Uint8Array(+m[2] - +m[1] + 1); full.set(part); part = full; } // Pretend the rest is there
    s.writeHead(206, { 'Content-Type': f.mime, 'Content-Length': part.length });
    if (this.driveBreaks > 0 && part.length > 1e6) { this.driveBreaks--; s.write(part.subarray(0, 5e5)); setTimeout(() => s.destroy(), 50); return; }
    s.end(part);
  }

  private youtube(q: IncomingMessage, s: ServerResponse, url: URL, path: string, body: Buffer, send: (j: unknown, st?: number) => void) {
    const session = url.searchParams.get('session');
    if (session) {
      const v = this.yt.get(session)!, range = q.headers['content-range'];
      const done = () => send({ id: v.id, snippet: { channelId: this.ytChannel } });
      const more = () => { s.writeHead(308, v.got.length ? { Range: `bytes=0-${v.got.length - 1}` } : {}).end(); };
      if (body.length > 100e6) return send({}, 413); // Like Cloudflare's own limit
      if (range?.startsWith('bytes */')) return v.got.length === v.size ? done() : more();
      if (range !== `bytes ${v.got.length}-${v.got.length + body.length - 1}/${v.size}`) return send({ error: { message: 'bad range' } }, 400);
      if (this.ytBreaks > 0) { this.ytBreaks--; v.got = Buffer.concat([v.got, body.subarray(0, body.length >> 1)]); return send({ error: { message: 'backend' } }, 503); }
      v.got = Buffer.concat([v.got, body]);
      return v.got.length === v.size ? done() : more();
    }
    if (q.headers.authorization !== 'Bearer yt-access') return send({ error: { message: 'no' } }, 401);
    if (path === '/youtube/v3/channels') return send({ items: [{ id: this.ytChannel, snippet: { title: this.ytChannel, customUrl: '@x' } }] });
    if (path === '/upload/youtube/v3/videos') {
      const j = JSON.parse(body.toString()), id = `Y${++this.n}`;
      this.yt.set(id, { id, ...j, size: Number(q.headers['x-upload-content-length']), got: Buffer.alloc(0), polls: 0, cover: null, publicAt: null });
      s.writeHead(200, { Location: `${this.url}/upload/youtube/v3/videos?session=${id}` }).end(); return;
    }
    if (path === '/upload/youtube/v3/thumbnails/set') {
      if (this.ytCoverFails) return send({ error: { message: 'Not allowed', errors: [{ reason: 'forbidden' }] } }, 403);
      this.yt.get(url.searchParams.get('videoId')!)!.cover = md5(body); return send({});
    }
    if (path === '/youtube/v3/videos' && q.method === 'PUT') {
      const j = JSON.parse(body.toString()), v = this.yt.get(j.id)!;
      v.status = j.status; v.publicAt = this.now; return send({ id: v.id, status: v.status });
    }
    if (path === '/youtube/v3/playlistItems') return send({ items: [] });
    if (path === '/youtube/v3/videos') {
      const v = this.yt.get(url.searchParams.get('id')!);
      return send({ items: v ? [{ status: { uploadStatus: 'uploaded', ...v.status }, processingDetails: { processingStatus: ++v.polls > 2 ? 'succeeded' : 'processing' } }] : [] });
    }
    this.errors.push(`Unexpected YouTube call ${q.method} ${path}`); send({}, 404);
  }

  pagePhotos = new Map<string, string>();
  pageSets: { at: number; text: string; files: string[] }[] = [];
  // ---- X ----
  xPosts: { at: number; text?: string; files: string[] }[] = [];
  xCalls: string[] = [];
  xAnswer: number | 'hang' | null = null; // What the next posts get instead of a yes
  xUser = 'diezDOTgg';
  xAppendFails = 0;
  xTurn = 0;
  xLasts = 7200;
  xChallenge = '';
  private xMedia = new Map<string, { got: Buffer[]; size: number; type: string; sha?: string; polls: number }>();
  private x(q: IncomingMessage, s: ServerResponse, url: URL, path: string, body: Buffer, send: (j: unknown, st?: number) => void) {
    this.xCalls.push(`${q.method} ${path}`);
    if (path === '/2/oauth2/token') {
      const p = Object.fromEntries(new URLSearchParams(body.toString()));
      if (q.headers.authorization !== `Basic ${Buffer.from('x-id:x-secret').toString('base64')}`) return send({ error: 'unauthorized_client' }, 401);
      const good = p.grant_type === 'authorization_code' ? p.code === 'xcode' && createHash('sha256').update(p.code_verifier).digest('base64url') === this.xChallenge && p.redirect_uri.endsWith('/upload/oauth/x/callback')
        : p.refresh_token === `refresh${this.xTurn}`; // Each renewal key works once
      if (!good) return send({ error: 'invalid_grant' }, 400);
      this.xTurn++; return send({ token_type: 'bearer', expires_in: this.xLasts, access_token: `access${this.xTurn}`, refresh_token: `refresh${this.xTurn}`, scope: 'tweet.read tweet.write users.read media.write offline.access' });
    }
    if (q.headers.authorization !== `Bearer access${this.xTurn}`) return send({ title: 'Unauthorized' }, 401);
    if (path === '/2/users/me') return send({ data: { id: '42', username: this.xUser } });
    const part = (name: string) => { const t = body.toString('latin1'), i = t.indexOf(`name="${name}"`), a = t.indexOf('\r\n\r\n', i) + 4; return i < 0 ? null : body.subarray(a, t.indexOf(`\r\n--${q.headers['content-type']!.split('boundary=')[1]}`, a)); };
    if (path === '/2/media/upload' && q.method === 'POST') {
      if (part('media_category')?.toString() !== 'tweet_image') return send({ detail: 'bad category' }, 400);
      const id = `XM${++this.n}`; this.xMedia.set(id, { got: [], size: 0, type: 'image', sha: md5(part('media')!), polls: 9 }); return send({ data: { id } });
    }
    if (path === '/2/media/upload') { const m = this.xMedia.get(url.searchParams.get('media_id')!)!; return send({ data: { processing_info: { state: ++m.polls > 1 ? 'succeeded' : 'in_progress' } } }); }
    if (path === '/2/media/upload/initialize') { const j = JSON.parse(body.toString()), id = `XM${++this.n}`; this.xMedia.set(id, { got: [], size: j.total_bytes, type: j.media_type, polls: 0 }); return send({ data: { id } }); }
    const [, id, what] = path.match(/^\/2\/media\/upload\/(\w+)\/(\w+)$/) ?? [], m = this.xMedia.get(id);
    if (m && what === 'append') {
      if (this.xAppendFails > 0) { this.xAppendFails--; return send({}, 503); }
      const b = Buffer.from(part('media')!); if (b.length > 8 * 1024 * 1024) return send({ detail: 'too big' }, 413);
      m.got[Number(part('segment_index'))] = b; return send({ data: {} });
    }
    if (m && what === 'finalize') { const b = Buffer.concat(m.got); if (b.length !== m.size) return send({ detail: 'incomplete' }, 400); m.sha = md5(b); return send({ data: { id, processing_info: { state: 'pending', check_after_secs: 1 } } }); }
    if (path === '/2/tweets') {
      const j = JSON.parse(body.toString()), ids: string[] = j.media?.media_ids ?? [];
      if (typeof this.xAnswer === 'number') return send({ detail: 'no' }, this.xAnswer);
      if (ids.some(i => !this.xMedia.get(i)?.sha || this.xMedia.get(i)!.polls < 2)) return send({ detail: 'media not ready' }, 400);
      this.xPosts.push({ at: this.now, text: j.text, files: ids.map(i => this.xMedia.get(i)!.sha!) });
      if (this.xAnswer === 'hang') return void s.destroy();
      return send({ data: { id: String(++this.n), text: j.text } }, 201);
    }
    this.errors.push(`Unexpected X call ${q.method} ${path}`); send({}, 404);
  }

  private picture(id: string) {
    const hue = [...id].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) % 360;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="270" height="480"><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue} 80% 65%)"/><stop offset="1" stop-color="hsl(${hue + 60} 75% 40%)"/></linearGradient><rect width="270" height="480" fill="url(#g)"/></svg>`;
  }
  private async sha(url: string) {
    const r = await fetch(url, { headers: { 'User-Agent': 'facebookexternalhit/1.1' } });
    if (!r.ok) throw new Error(`Meta could not fetch ${url}: ${r.status}`);
    return md5(new Uint8Array(await r.arrayBuffer()));
  }
  private async fbUpload(q: IncomingMessage, path: string, send: (j: unknown, st?: number) => void) {
    if (q.headers.authorization !== 'OAuth page-token') return send({ error: { code: 190, message: 'bad token' } }, 400);
    const v = this.fb.get(path.split('/').at(-1)!)!;
    try { v.sha = await this.sha(q.headers.file_url as string); }
    catch { return send({ error: { code: 1, message: 'could not download the file' } }, 400); }
    v.status = 'uploaded';
    send({ success: true });
  }

  private async graph(q: IncomingMessage, s: ServerResponse, url: URL, path: string, body: string, send: (j: unknown, st?: number) => void) {
    const multipart = q.headers['content-type']?.startsWith('multipart/');
    const p = Object.fromEntries(q.method === 'GET' ? url.searchParams : multipart ? [] : new URLSearchParams(body));
    const token = multipart ? body.match(/name="access_token"\r\n\r\n([^\r]+)/)?.[1] : p.access_token;
    if (this.tokenDead) return send({ error: { code: 190, message: 'Error validating access token: Session has expired' } }, 400);
    if (this.rateLimited) return send({ error: { code: 4, message: '(#4) Application request limit reached' } }, 400);
    const needsPage = path.includes('video_reels') || path.includes('published_posts') || path.includes('thumbnails') || path === 'PAGE/photos' || path === 'PAGE/feed' || this.fb.has(path);
    if (token !== (needsPage ? 'page-token' : 'system-token')) return send({ error: { code: 200, message: `wrong token for ${path}` } }, 403);

    if (path === 'PAGE') return send(p.fields === 'access_token' ? { access_token: 'page-token' } : { name: 'Diez', instagram_business_account: { id: 'IGUSER', username: 'diez.gg' } });
    if (path === 'PAGE/photos') {
      if (!/name="published"\r\n\r\nfalse/.test(body)) return send({ error: { code: 100, message: 'would be its own post' } }, 400);
      const i = body.indexOf('name="source"'), a = body.indexOf('\r\n\r\n', i) + 4, id = `P${++this.n}`;
      this.pagePhotos.set(id, md5(Buffer.from(body.slice(a, body.indexOf(`\r\n--${q.headers['content-type']!.split('boundary=')[1]}`, a)), 'latin1')));
      return send({ id });
    }
    if (path === 'PAGE/feed') {
      const ids = Object.keys(p).filter(k => k.startsWith('attached_media')).map(k => JSON.parse(p[k]).media_fbid);
      this.pageSets.push({ at: this.now, text: p.message, files: ids.map(i => this.pagePhotos.get(i)!) }); return send({ id: `PAGE_${++this.n}` });
    }
    if (path === 'PAGE/published_posts') return send({ data: [{ id: 'PAGE_1', message: this.pageMessage, created_time: new Date(this.now - 60_000).toISOString().replace('.000Z', '+0000'), permalink_url: '/reel/1/' }] });
    if (path === 'IGUSER/content_publishing_limit') return send({ data: [{ quota_usage: this.quota, config: { quota_total: 50, quota_duration: 86400 } }] });
    if (path === 'IGUSER/media' && q.method === 'GET' && p.fields.includes('insights') && !this.canReadViews) return send({ error: { code: 10, message: 'Application does not have permission for this action' } }, 400);
    if (path === 'IGUSER/media' && q.method === 'GET') return send({ data: [...this.media].reverse().slice(0, Number(p.limit)).map(m => ({ id: m.id, like_count: Math.round((this.views[this.containers.get(m.container)!.sha!] ?? 0) / 10), comments_count: 0,
      ...(p.fields.includes('insights') ? { insights: { data: [{ name: 'views', values: [{ value: this.views[this.containers.get(m.container)!.sha!] ?? 0 }] }] } } : {}), caption: m.caption, permalink: `https://www.instagram.com/reel/${m.id}/`, timestamp: new Date(m.at).toISOString() })) });
    if (path === 'IGUSER/media') {
      const c: Container = { id: `C${++this.n}`, params: p, status: 'IN_PROGRESS', polls: 0 };
      this.containers.set(c.id, c);
      try { c.sha = await this.sha(p.video_url); if (p.cover_url) await this.sha(p.cover_url); }
      catch { c.status = 'ERROR'; } // Meta answers with an ID anyway and reports the failed download later
      return send({ id: c.id });
    }
    if (path === 'IGUSER/media_publish') {
      const c = this.containers.get(p.creation_id)!, b = this.behave[c.params.caption] ?? {};
      this.publishCalls.push(c.id);
      if (c.status !== 'FINISHED') return send({ error: { code: 9007, error_subcode: 2207027, message: 'Media is not ready' } }, 400);
      const how = b.publish?.shift() ?? 'ok';
      if (how === 'error') return send({ error: { code: -1, error_subcode: 2207001, message: 'Instagram server error' } }, 400);
      c.status = 'PUBLISHED';
      const m = { id: `M${++this.n}`, caption: c.params.caption, container: c.id, at: this.now, trial: Boolean(c.params.trial_params) };
      this.media.push(m);
      if (how === 'ok-but-hangs-up') return void s.destroy();
      return send({ id: m.id });
    }
    if (this.containers.has(path)) {
      const c = this.containers.get(path)!, b = this.behave[c.params.caption] ?? {};
      if (c.status === 'IN_PROGRESS' && ++c.polls > (b.slowPolls ?? 1) && !b.neverReady) c.status = b.processingError ? 'ERROR' : 'FINISHED';
      return send({ id: c.id, status_code: c.status, status: c.status === 'ERROR' ? 'Error: 2207026 unsupported format' : c.status });
    }
    const m = this.media.find(x => x.id === path);
    if (m) return send({ permalink: `https://www.instagram.com/reel/${m.id}/` });

    if (path === 'PAGE/video_reels' && p.upload_phase === 'start') { const id = `V${++this.n}`; this.fb.set(id, { id, status: 'new', cover: false }); return send({ video_id: id, upload_url: 'x' }); }
    if (path === 'PAGE/video_reels') {
      const v = this.fb.get(p.video_id)!;
      if (v.status !== 'uploaded' || p.video_state !== 'PUBLISHED') return send({ error: { code: 100, message: 'bad finish' } }, 400);
      v.status = 'publishing'; v.description = p.description;
      this.fbPosts.push({ id: v.id, at: this.now, description: p.description, cover: v.cover });
      if (this.behave[p.description]?.fbFinish?.shift() === 'ok-but-hangs-up') return void s.destroy();
      return send({ success: true });
    }
    const cover = path.match(/^(V\d+)\/thumbnails$/);
    if (cover) { this.fb.get(cover[1])!.cover = /name="is_preferred"\r\n\r\ntrue/.test(body) && body.includes('name="source"'); return send({ success: true }); }
    if (this.fb.has(path)) {
      const v = this.fb.get(path)!;
      if (p.fields === 'permalink_url') return send({ permalink_url: `/reel/${v.id}/` });
      const live = v.status === 'publishing' && v.description !== undefined;
      const out = { status: { video_status: live ? 'ready' : 'processing', uploading_phase: { status: v.status === 'new' ? 'in_progress' : 'complete' }, processing_phase: { status: live ? 'complete' : 'not_started' }, publishing_phase: live ? { status: 'complete', publish_status: 'published' } : { status: 'not_started' } } };
      return send(out);
    }
    this.errors.push(`Unexpected Graph call ${q.method} ${path}`);
    send({ error: { code: 100, message: 'unknown path' } }, 400);
  }
}
