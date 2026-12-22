// Reads a video's properties from its MP4/MOV header, so bad files are caught when scheduling.
export interface VideoInfo {
  duration: number; width: number; height: number; fps: number;
  videoCodec: string; audioCodec: string | null; audioRate: number | null; audioChannels: number | null;
  moovAtFront: boolean;
}
type Read = (offset: number, length: number) => Promise<Uint8Array>;
interface Box { type: string; start: number; end: number }

const str = (v: DataView, o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const u64 = (v: DataView, o: number) => v.getUint32(o) * 2 ** 32 + v.getUint32(o + 4);

function boxes(v: DataView, start: number, end: number): Box[] {
  const out: Box[] = [];
  for (let p = start; p + 8 <= end;) {
    let size = v.getUint32(p), head = 8;
    if (size === 1 && p + 16 <= end) { size = u64(v, p + 8); head = 16; }
    if (size === 0) size = end - p;
    if (size < head) break;
    out.push({ type: str(v, p + 4), start: p + head, end: Math.min(p + size, end) });
    p += size;
  }
  return out;
}

/** keys, when given, gets the seconds of the keyframes: the spots a player can jump to at once. */
export async function probe(size: number, read: Read, keys?: number[]): Promise<VideoInfo> {
  let pos = 0, sawMdat = false;
  // Top-level boxes: usually ftyp, (free), then moov+mdat or mdat+moov.
  for (let hops = 0; hops < 8 && pos + 8 <= size; hops++) {
    const b = await read(pos, Math.min(256 * 1024, size - pos));
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = 0;
    while (p + 16 <= b.length) {
      let len = v.getUint32(p);
      const type = str(v, p + 4);
      if (len === 1) len = u64(v, p + 8);
      if (len === 0) len = size - pos - p;
      if (hops === 0 && p === 0 && type !== 'ftyp' && type !== 'moov' && type !== 'wide') throw new Error('not an MP4 or MOV file');
      if (len < 8) throw new Error('the file header is damaged');
      if (type === 'moov') {
        if (len > 24 * 1024 * 1024) throw new Error('the file header is unusually large');
        const moov = p + len <= b.length ? b.subarray(p, p + len) : await read(pos + p, len);
        return parseMoov(moov, !sawMdat, keys);
      }
      if (type === 'mdat') sawMdat = true;
      p += len;
    }
    pos += p;
  }
  throw new Error('no video header found: the upload to Drive may be incomplete');
}

function parseMoov(buf: Uint8Array, moovAtFront: boolean, keys?: number[]): VideoInfo {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const find = (b: Box | undefined, type: string) => b && boxes(v, b.start, b.end).find(x => x.type === type);
  const moov = boxes(v, 0, buf.length)[0];
  const info: VideoInfo = {
    duration: 0, width: 0, height: 0, fps: 0, videoCodec: '', audioCodec: null, audioRate: null, audioChannels: null, moovAtFront,
  };
  const timing = (b: Box) => v.getUint8(b.start) === 1
    ? { scale: v.getUint32(b.start + 20), dur: u64(v, b.start + 24) }
    : { scale: v.getUint32(b.start + 12), dur: v.getUint32(b.start + 16) };
  const mvhd = find(moov, 'mvhd');
  if (mvhd) { const t = timing(mvhd); info.duration = t.dur / t.scale; }

  for (const trak of boxes(v, moov.start, moov.end).filter(x => x.type === 'trak')) {
    const mdia = find(trak, 'mdia');
    const hdlr = find(mdia, 'hdlr'), mdhd = find(mdia, 'mdhd');
    const stbl = find(find(mdia, 'minf'), 'stbl');
    const stsd = find(stbl, 'stsd');
    if (!hdlr || !mdhd || !stsd) continue;
    const kind = str(v, hdlr.start + 8);
    const entry = stsd.start + 8; // first sample description
    if (kind === 'vide' && !info.videoCodec) {
      info.videoCodec = str(v, entry + 4);
      info.width = v.getUint16(entry + 32);
      info.height = v.getUint16(entry + 34);
      const tkhd = find(trak, 'tkhd');
      if (tkhd) {
        // A 90-degree rotation flag swaps the displayed width and height.
        const m = tkhd.start + (v.getUint8(tkhd.start) === 1 ? 52 : 40);
        if (v.getInt32(m) === 0 && v.getInt32(m + 4) !== 0) [info.width, info.height] = [info.height, info.width];
      }
      const stts = find(stbl, 'stts');
      const t = timing(mdhd);
      if (stts && t.dur) {
        let samples = 0;
        const n = v.getUint32(stts.start + 4);
        for (let i = 0; i < n; i++) samples += v.getUint32(stts.start + 8 + i * 8);
        info.fps = samples / (t.dur / t.scale);
        const stss = find(stbl, 'stss');
        if (stss) for (let i = 0; keys && i < v.getUint32(stss.start + 4); i++) keys.push((v.getUint32(stss.start + 8 + i * 4) - 1) / info.fps);
      }
    } else if (kind === 'soun' && !info.audioCodec) {
      info.audioCodec = str(v, entry + 4);
      info.audioChannels = v.getUint16(entry + 24);
      info.audioRate = v.getUint16(entry + 32);
    }
  }
  if (!info.videoCodec) throw new Error('no video track found');
  return info;
}
