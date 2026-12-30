// The thumbnail maker: frames from the video, two lines of words and an arrow in one of six styles, drawn in the browser and saved to Drive.
// Same look as cover.py in the gta6-versions skill.
const $ = id => document.getElementById(id);
const W = 1080, H = 1920, FRAMES = 24;
const WHITE = ['#ffffff', '#e6e9ee'], BLACK = '#0a0a0a';
// Top word, bottom word, outline and how deep it goes down, arrow colours, edge, shape and the side it comes from. The outline is always dark
const STYLES = {
  classic: { label: 'White + blue', top: ['#ffffff', '#d6dce4'], bottom: ['#96e4ff', '#28b0ff'], line: '#0e141e', deep: 0, arrow: ['#ec1c24', '#ec1c24'], edge: '#fff', shape: 'curve', side: 1 },
  pink: { label: 'White + pink', top: WHITE, bottom: ['#ff8ad0', '#ff1f9c'], line: BLACK, deep: 14, arrow: ['#3fd0ff', '#0a8cff'], edge: '#fff', shape: 'fat', side: 1 },
  gold: { label: 'White + gold', top: WHITE, bottom: ['#fff06a', '#ffb400'], line: BLACK, deep: 18, arrow: ['#ff5145', '#d90f16'], edge: '#fff', shape: 'fat', side: -1 },
  bluetop: { label: 'Blue + white', top: ['#6edbff', '#1595ff'], bottom: WHITE, line: BLACK, deep: 14, arrow: ['#fff06a', '#ffb400'], edge: BLACK, shape: 'swoop', side: 1 },
  red: { label: 'White + red', top: WHITE, bottom: ['#ff6a5c', '#e3101c'], line: BLACK, deep: 14, arrow: ['#3e8bff', '#0b3fe0'], edge: '#fff', shape: 'block', side: 1 },
  pinktop: { label: 'Pink + white', top: ['#ff8ad0', '#ff1f9c'], bottom: WHITE, line: BLACK, deep: 16, arrow: ['#ff7ccb', '#ff1493'], edge: '#fff', shape: 'swoop', side: -1 },
};
const IDEAS = ['HIDDEN|FEATURE', 'SECRET|TRICK', 'TRY|THIS', 'HIDDEN|DETAIL', 'PRO|TRICK', 'SECRET|METHOD', 'DO THIS|FIRST', 'EASY|METHOD', 'BEST|TRICK', 'HIDDEN|SECRET', 'USE|THIS'];
const font = size => `900 ${size}px Montserrat`;

let s; // The covers being made. Stays when the window is closed, so reopening the same videos carries on.

// ---- Drawing ----
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

function drawPicture(g, frame, d) {
  const { bitmap } = frame, top = bitmap.height * .05, w = bitmap.width, h = bitmap.height - top; // Without the game's top strip
  const k = Math.max(W / w, H / h) * d.zoom, x = Math.min(Math.max(w * k * d.cx - W / 2, 0), w * k - W);
  g.filter = `brightness(${frame.lift}) contrast(1.08) saturate(1.15)`;
  g.drawImage(bitmap, 0, top, w, h, -x, 0, w * k, h * k); // Zoom keeps the top, so the subject moves down from under the words
  g.filter = 'none';
}

const fit = (g, text) => { g.font = font(236); return Math.min(236, 236 * W * .8 / (g.measureText(text).width || 1)); };
function drawWord(g, text, cy, colours, look) {
  const size = fit(g, text);
  g.font = font(size);
  const m = g.measureText(text), tall = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const x = (W - m.actualBoundingBoxRight + m.actualBoundingBoxLeft) / 2, y = cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  g.save();
  g.lineJoin = 'round'; g.lineWidth = 2 * Math.max(14, size / 13); g.strokeStyle = look.line;
  g.shadowColor = 'rgb(0 0 0 / .85)'; g.shadowBlur = 32; g.shadowOffsetY = 12;
  g.strokeText(text, x, y + look.deep);
  g.shadowColor = 'transparent';
  for (let i = look.deep - 1; i >= 0; i--) g.strokeText(text, x, y + i);
  g.restore();
  const fill = g.createLinearGradient(0, cy - tall / 2, 0, cy + tall / 2);
  fill.addColorStop(0, colours[0]); fill.addColorStop(1, colours[1]);
  g.fillStyle = fill; g.fillText(text, x, y);
  return { tall, low: cy + tall / 2 + g.lineWidth / 2 + look.deep };
}

/** low: where the words end, the arrow starts under them. */
function drawArrow(g, to, y, low, look) {
  const side = look.shape === 'curve' ? (to[0] < W * .72 ? 1 : -1) : to[0] > W * .66 ? -1 : to[0] < W * .34 ? 1 : look.side; // Stays inside the picture
  const start = { curve: [side > 0 ? W * .8 : W * .3, y + 290], fat: [to[0] + side * 235, low + 22], block: [to[0] + side * 250, to[1] - 250], swoop: [W / 2 + side * W * .36, low + 44] }[look.shape];
  const c = { curve: [start[0] + (to[0] - start[0]) * .02, start[1] + (to[1] - start[1]) * .86], fat: [start[0] + side * 50, to[1] - 60], block: [(start[0] + to[0]) / 2, (start[1] + to[1]) / 2], swoop: [start[0] + side * 10, to[1] + 40] }[look.shape];
  const at = t => [0, 1].map(i => (1 - t) ** 2 * start[i] + 2 * t * (1 - t) * c[i] + t * t * to[i]);
  const far = p => Math.hypot(p[0] - to[0], p[1] - to[1]), head = { curve: Math.min(118, Math.max(84, far(start) * .3)), fat: 135, block: 120, swoop: 112 }[look.shape];
  const [thin, thick, wide, back] = { curve: [10, 27, .6, 14], fat: [3, 40, .7, 16], block: [30, 30, .72, 0], swoop: [20, 20, .66, 16] }[look.shape];
  let cut = 1;
  while (far(at(cut)) < head * .82 && cut > .3) cut -= .005;
  const left = [], right = [];
  for (let i = 0; i <= 60; i++) {
    const t = cut * i / 60, [x, y] = at(t), u = at(Math.min(t + .01, 1)), v = at(Math.max(t - .01, 0));
    const dx = u[0] - v[0], dy = u[1] - v[1], d = Math.hypot(dx, dy) || 1, w = thin + (thick - thin) * i / 60;
    left.push([x - dy / d * w, y + dx / d * w]); right.unshift([x + dy / d * w, y - dx / d * w]);
  }
  const [bx, by] = at(cut), d = far([bx, by]) || 1, dx = (to[0] - bx) / d, dy = (to[1] - by) / d, hw = head * wide;
  const shape = new Path2D();
  [...left, [bx - dy * hw - dx * back, by + dx * hw - dy * back], to, [bx + dy * hw - dx * back, by - dx * hw - dy * back], ...right].forEach((p, i) => i ? shape.lineTo(...p) : shape.moveTo(...p));
  shape.closePath();
  g.save();
  g.lineJoin = 'round'; g.lineWidth = 20; g.strokeStyle = look.edge;
  g.shadowColor = 'rgb(0 0 0 / .7)'; g.shadowBlur = 28; g.shadowOffsetY = 12;
  g.stroke(shape);
  g.restore();
  const fill = g.createLinearGradient(0, Math.min(start[1], to[1]), 0, Math.max(start[1], to[1]));
  fill.addColorStop(0, look.arrow[0]); fill.addColorStop(1, look.arrow[1]);
  g.fillStyle = fill; g.fill(shape);
}

function draw(target, d) {
  const g = target.getContext('2d');
  g.setTransform(target.width / W, 0, 0, target.height / H, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!d.frame) return;
  drawPicture(g, d.frame, d);
  const look = STYLES[d.style];
  const w1 = d.w1.trim().toUpperCase(), w2 = d.w2.trim().toUpperCase();
  if (w1 && w2) { // The dark plate joins the two lines
    const half = word => { const size = fit(g, word); g.font = font(size); return g.measureText(word).width / 2; };
    const plate = Math.min(half(w1), half(w2)) - 50;
    if (plate > 0) { g.fillStyle = look.line; g.fillRect(W / 2 - plate, d.y + 10, 2 * plate, 120); }
  }
  let end = w1 ? drawWord(g, w1, d.y, look.top, look) : { tall: 0, low: d.y };
  if (w2) end = drawWord(g, w2, d.y + (w1 ? end.tall / 2 + 110 : 0), look.bottom, look);
  const to = [d.tx * W, d.ty * H];
  drawArrow(g, to, d.y, end.low, look);
}

/** The most colourful spot under the words, as a first guess for the arrow. */
function aim(d) {
  const w = 27, h = 48, big = canvas(W, H), c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  drawPicture(big.getContext('2d'), d.frame, d);
  g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const vivid = (x, y) => { const i = 4 * (y * w + x), hi = Math.max(px[i], px[i + 1], px[i + 2]); return hi - Math.min(px[i], px[i + 1], px[i + 2]); };
  let best = -1;
  for (let y = Math.ceil((d.y + 440) / H * h); y < h * .82; y++) for (let x = 5; x < w - 5; x++) {
    let sum = 0;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) sum += vivid(x + i, y + j);
    if (sum > best) { best = sum; d.tx = (x + .5) / w; d.ty = (y + .5) / h; }
  }
}

// ---- Frames ----
async function addFrame(session, source, label) {
  const w = source.videoWidth || source.width, h = source.videoHeight || source.height, k = Math.min(1, 2160 / Math.max(w, h));
  const full = canvas(Math.round(w * k), Math.round(h * k));
  full.getContext('2d').drawImage(source, 0, 0, full.width, full.height);
  const small = canvas(48, 48), g = small.getContext('2d', { willReadFrequently: true });
  g.drawImage(full, 0, 0, 48, 48);
  const px = g.getImageData(0, 0, 48, 48).data;
  let light = 0, colour = 0;
  for (let i = 0; i < px.length; i += 4) {
    light += .299 * px[i] + .587 * px[i + 1] + .114 * px[i + 2];
    colour += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
  }
  light /= 2304; colour /= 2304;
  const blob = await new Promise(r => full.toBlob(r, 'image/jpeg', .9));
  const frame = { label, blob, url: URL.createObjectURL(blob), lift: light < 125 ? Math.min(1.7, 125 / Math.max(light, 1)) : 1, score: light + .8 * colour };
  session.frames.push(frame);
  return frame;
}
/** The decoded picture is only kept while a version uses it. */
async function load(frame) { frame.bitmap ??= await createImageBitmap(frame.blob); return frame; }

const until = (video, event) => new Promise((ok, no) => {
  const stop = new AbortController(), o = { signal: stop.signal }, end = f => x => { clearTimeout(timer); stop.abort(); f(x); };
  const fail = end(() => no(new Error('This video could not be opened here. Press Refresh, or use a file from this computer.')));
  const timer = setTimeout(fail, 45_000);
  video.addEventListener(event, end(ok), o); video.addEventListener('error', fail, o);
});
async function seek(video, t) {
  const done = until(video, 'seeked');
  video.currentTime = t;
  await done;
}
async function openVideo(url) {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous'; video.muted = true; video.preload = 'auto'; video.playsInline = true;
  const ready = until(video, 'loadeddata');
  video.src = url;
  await ready;
  return video;
}

/** Frames spread over the video; every version without one gets the best that is left. */
async function readVideo(session, url, keys = []) {
  const video = await openVideo(url);
  session.video = video;
  $('mk-time').max = video.duration;
  const spots = Array.from({ length: FRAMES }, (_, i) => video.duration * (.01 + .88 * (i + .5) / FRAMES)); // The end is the outro
  // Keyframes show at once; anything between them has to be worked out first, which takes seconds
  const near = [...new Set(spots.map(t => keys.reduce((a, b) => Math.abs(b - t) < Math.abs(a - t) ? b : a, keys[0])))].filter(k => k < video.duration * .92);
  const times = near.length >= Math.min(12, session.designs.length + 4) ? near.map(k => k + .05) : spots;
  for (const [i, t] of times.entries()) {
    if (session !== s) return;
    status(`Reading the video, ${i + 1} of ${times.length}`);
    await seek(video, t);
    await addFrame(session, video, `${t.toFixed(1)}s`);
    if (session !== s) return;
    if (i === 2) { await handOut(session, session.designs.slice(0, 1)); render(); } else renderFrames();
  }
}
async function handOut(session, designs = session.designs) {
  const all = session.frames, used = f => session.designs.some(d => d.frame === f);
  const worth = (f, i) => f.score - 40 * (used(all[i - 1]) + used(all[i + 1])); // Pictures side by side in the video look alike
  for (const d of designs) if (!d.frame) {
    const free = all.map((f, i) => [f, worth(f, i)]).filter(([f]) => !used(f)).sort((a, b) => b[1] - a[1]);
    d.frame = await load(free[0]?.[0] ?? all[0]);
    aim(d);
  }
}

// ---- The window ----
const status = text => { $('mk-status').textContent = text; };
const problem = err => { $('mk-error').textContent = err?.message ?? ''; };
const ready = d => d.frame && (d.w1.trim() || d.w2.trim());

function renderFrames() {
  const now = s.designs[s.at].frame;
  $('mk-frames').replaceChildren(...s.frames.map(f => s.h('li', {}, s.h('button', {
    type: 'button', 'aria-label': `Picture ${f.label}`, title: f.label, 'aria-pressed': String(f === now), class: s.designs.some(d => d.frame === f) && 'taken', onclick: () => choose(f),
  }, s.h('img', { src: f.url, alt: '' })))));
}
async function choose(frame) {
  const d = s.designs[s.at], old = d.frame;
  try { d.frame = await load(frame); } catch (err) { return problem(err); }
  if (old && old !== frame && !s.designs.some(x => x.frame === old)) { old.bitmap?.close(); old.bitmap = null; }
  aim(d); d.saved = false;
  render();
}
function render() {
  const d = s.designs[s.at];
  draw($('mk-canvas'), d);
  draw(d.mini, d);
  for (const [i, x] of s.designs.entries()) { x.button.setAttribute('aria-pressed', String(i === s.at)); x.button.className = x.saved ? 'done' : ''; }
  for (const k of ['w1', 'w2', 'style', 'zoom', 'cx', 'y']) if ($(`mk-${k}`).value !== String(d[k])) $(`mk-${k}`).value = d[k];
  renderFrames();
  buttons();
}
function buttons() {
  const d = s.designs[s.at], left = s.designs.filter(x => !x.saved), can = s.canSave(), many = s.designs.length > 1;
  $('mk-one').hidden = !many || !can;
  $('mk-one').textContent = d.saved ? `${d.label} saved` : `Save ${d.label.toLowerCase()}`;
  $('mk-one').disabled = Boolean(s.busy || d.saved || !ready(d));
  $('mk-all').textContent = !can ? 'Allow saving to Google Drive' : s.busy ? 'Saving…' : !left.length ? 'All saved' : many ? `Save all ${left.length}` : 'Save thumbnail';
  $('mk-all').disabled = can && Boolean(s.busy || !left.length || !left.every(ready));
}

async function save(list) {
  const session = s;
  session.busy = true; problem(); buttons();
  try {
    for (const d of list) {
      const full = canvas(W, H);
      draw(full, d);
      const blob = await new Promise(r => full.toBlob(r, 'image/jpeg', .92));
      const res = await fetch(`/upload/api/cover?id=${encodeURIComponent(d.id)}`, { method: 'POST', headers: { 'X-Diez': '1', 'X-Diez-Space': document.body.classList.contains('football') ? 'football' : 'gaming', 'Content-Type': 'image/jpeg' }, body: blob });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${d.label}: ${j.error ?? `server error (${res.status})`}`);
      d.saved = true;
      session.saved(d.id, j.id);
      status(`${session.designs.filter(x => x.saved).length} of ${session.designs.length} saved to Google Drive`);
      if (session === s) render();
    }
  } catch (err) { problem(err); }
  finally { session.busy = false; if (session === s) buttons(); }
}

function change(key, value) { const d = s.designs[s.at]; d[key] = value; d.saved = false; render(); }
$('mk-style').replaceChildren(...Object.entries(STYLES).map(([k, x]) => new Option(x.label, k)));
for (const k of ['w1', 'w2', 'style']) $(`mk-${k}`).oninput = e => change(k, e.target.value);
for (const k of ['zoom', 'cx', 'y']) $(`mk-${k}`).oninput = e => change(k, Number(e.target.value));

const point = e => {
  const box = $('mk-canvas').getBoundingClientRect(), k = Math.min(box.width / W, box.height / H); // The picture is centred in the box
  const at = (v, from, size, full) => Math.min(.97, Math.max(.03, (v - from - (size - full * k) / 2) / (full * k)));
  const d = s.designs[s.at];
  d.tx = at(e.clientX, box.left, box.width, W); d.ty = at(e.clientY, box.top, box.height, H); d.saved = false;
  render();
};
$('mk-canvas').onpointerdown = e => { $('mk-canvas').setPointerCapture(e.pointerId); point(e); };
$('mk-canvas').onpointermove = e => { if (e.buttons) point(e); };
$('mk-canvas').onkeydown = e => {
  const step = { ArrowLeft: ['tx', -.01], ArrowRight: ['tx', .01], ArrowUp: ['ty', -.01], ArrowDown: ['ty', .01] }[e.key];
  if (step) { e.preventDefault(); change(step[0], Math.min(.97, Math.max(.03, s.designs[s.at][step[0]] + step[1]))); }
};

$('mk-time').onchange = async e => {
  const session = s, t = Number(e.target.value);
  if (!session.video || session.reading) return;
  session.reading = true; problem();
  try { await seek(session.video, t); await choose(await addFrame(session, session.video, `${t.toFixed(1)}s`)); }
  catch (err) { problem(err); }
  finally { session.reading = false; }
};
$('mk-file').onchange = async e => {
  const file = e.target.files[0], session = s;
  e.target.value = '';
  if (!file) return;
  problem();
  try {
    if (file.type.startsWith('image/')) return await choose(await addFrame(session, await createImageBitmap(file), file.name));
    if (session.reading) throw new Error('Wait until the video is read, then choose your file.');
    session.reading = true;
    const from = session.frames.length;
    await readVideo(session, URL.createObjectURL(file));
    status('Pictures from your file are at the end of the list.');
    await handOut(session);
    await choose(session.frames.slice(from).sort((a, b) => b.score - a.score)[0]);
  } catch (err) { problem(err); }
  finally { session.reading = false; }
};
$('mk-one').onclick = () => save([s.designs[s.at]]);
$('mk-all').onclick = () => s.canSave() ? save(s.designs.filter(d => !d.saved)) : location.assign('/upload/oauth/google/start');
$('mk-close').onclick = () => $('maker').close();

export async function openMaker(o) {
  const key = o.videos.map(v => v.id).join();
  const again = s?.key === key && s.frames.length > 0 && !s.designs.every(d => d.saved);
  if (again) { Object.assign(s, o); $('maker').showModal(); return render(); }
  for (const f of s?.frames ?? []) { URL.revokeObjectURL(f.url); f.bitmap?.close(); }
  s?.video?.removeAttribute('src');
  const words = o.title.split(/\s+/), half = Math.ceil(words.length / 2);
  const own = `${words.slice(0, half).join(' ')}|${words.slice(half).join(' ')}`;
  const session = s = { ...o, key, at: 0, frames: [], reading: true, designs: o.videos.map((v, i) => {
    const [w1, w2] = [own, ...IDEAS][i % (IDEAS.length + 1)].split('|');
    return { ...v, w1, w2, style: Object.keys(STYLES)[i % 6], zoom: 1, cx: .5, y: 560, tx: .5, ty: .65, mini: canvas(108, 192), saved: false };
  }) };
  $('mk-title').textContent = `Thumbnails for ${o.title}`;
  $('mk-versions').hidden = o.videos.length < 2;
  $('mk-versions').replaceChildren(...session.designs.map((d, i) => {
    d.button = o.h('button', { type: 'button', 'aria-label': d.label, onclick: () => { s.at = i; problem(); render(); } }, d.mini, o.h('span', {}, String(d.version ?? '?')));
    return o.h('li', {}, d.button);
  }));
  problem(); status('Opening the video…');
  $('maker').showModal();
  await document.fonts.load(font(100));
  render();
  try {
    const { url, keys } = await o.api(`watch?id=${encodeURIComponent(o.source)}`);
    await readVideo(session, url, keys);
    if (session !== s) return;
    await handOut(session);
    status(o.videos.length > 1 ? 'Every version has a different picture. Change the words and the arrow on each one.' : 'Change the words, and click where the arrow should point.');
    for (const d of session.designs) draw(d.mini, d);
    render();
  } catch (err) { if (session === s) { status(''); problem(err); } }
  finally { session.reading = false; }
}
