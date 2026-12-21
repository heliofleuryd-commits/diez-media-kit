const $ = id => document.getElementById(id);

/** h('p', { class: 'x', onclick }, ...children). Text is always inserted as text, never as HTML. */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on') || k === 'checked' || k === 'value') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false && k !== ''));
  return el;
}

// ---- Server ----
class ApiError extends Error {
  constructor(data, status) { super(data.error ?? `Server error (${status})`); this.problems = data.problems ?? [this.message]; this.confirm = data.confirm; }
}
async function api(path, body) {
  let res;
  try {
    res = await fetch(`/upload/api/${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Diez': '1' }, body: JSON.stringify(body),
    });
  } catch { throw new ApiError({ error: 'No connection to the server.' }); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) showLogin();
  if (!res.ok) throw new ApiError(data, res.status);
  return data;
}

// ---- UK time ----
const uk = opts => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', ...opts });
const dayTime = uk({ weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const isoParts = uk({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const when = ms => dayTime.format(ms).replace(/,(?=[^,]*$)/, '');
function toInput(ms) {
  const p = Object.fromEntries(isoParts.formatToParts(ms).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// ---- Dialog ----
/** Runs onOk when confirmed; an error it throws is shown and keeps the dialog open. */
function ask({ text, ok, time, onOk }) {
  const d = $('dialog');
  $('dialog-text').textContent = text;
  $('dialog-ok').textContent = ok;
  $('dialog-error').textContent = '';
  $('dialog-when').hidden = time === undefined;
  if (time !== undefined) $('dialog-time').value = time;
  d.querySelector('form').onsubmit = async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    $('dialog-ok').disabled = true;
    try { await onOk($('dialog-time').value); d.close(); }
    catch (err) { $('dialog-error').textContent = err.message; }
    finally { $('dialog-ok').disabled = false; }
  };
  d.showModal();
}

// ---- Login ----
let timer;
function showLogin() {
  clearInterval(timer);
  $('app').hidden = true;
  $('login').hidden = false;
}
$('login').onsubmit = async e => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  $('login-error').textContent = '';
  try { await api('login', { password: e.target.password.value }); e.target.reset(); $('login').hidden = true; start(); }
  catch (err) { $('login-error').textContent = err.message; }
  finally { btn.disabled = false; }
};
$('logout').onclick = async () => { await api('logout', {}).catch(() => {}); showLogin(); };

// ---- Drive folders ----
let path = [];
let view = null;
let picks = new Map(); // fileId -> { on, trial }
let checks = new Map(); // fileId -> result, or 'loading'
let nextStart = null;

// Which uploads to show: a number of days, 'all', or one UK date. Every visit starts with the last 24 hours.
let range = '1';
const RANGES = [['1', 'Last 24 hours'], ['3', '3 days'], ['7', '7 days'], ['30', '30 days'], ['all', 'All']];
const inRange = (x, r) => r === 'all' || (r.includes('-') ? toInput(x.uploaded).startsWith(r) : x.uploaded > Date.now() - r * 86_400_000);
const shown = () => view.videos.filter(x => inRange(x, range));
const v1Of = base => view.videos.find(x => x.version === 1 && x.base === base);

/** Ticks every unused version of one video, and nothing else. */
function pickVideo(base) {
  const show = new Set(shown());
  for (const x of view.videos) picks.get(x.id).on = show.has(x) && x.base === base && !x.used && !(checks.get(x.id)?.errors?.length);
}
function setRange(r) {
  range = r;
  pickVideo((shown().find(x => !x.used) ?? {}).base);
  renderFolder();
  runChecks();
}

function crumbs() {
  $('crumbs').replaceChildren(...path.flatMap((p, i) => [
    i ? '/' : '', h('button', { class: 'link', onclick: () => { path = path.slice(0, i + 1); open(); }, 'aria-current': i === path.length - 1 && 'page' }, p.name),
  ]), h('button', { class: 'link', onclick: () => open() }, 'Reload'));
}

async function open() {
  const id = path.at(-1).id;
  crumbs();
  view = null; picks = new Map(); checks = new Map(); captions = new Map();
  $('folder').replaceChildren(h('p', { class: 'dim' }, 'Loading from Google Drive…'));
  try {
    const v = await api(`folder?id=${encodeURIComponent(id)}`);
    if (path.at(-1).id !== id) return; // Another folder was opened meanwhile
    view = v;
    for (const x of v.videos) picks.set(x.id, { on: false, trial: false });
    setRange(range);
  } catch (err) { $('folder').replaceChildren(h('p', { class: 'bad' }, err.message)); }
}

/** Checks the ticked videos, and the v1 that would go to Facebook. */
async function runChecks() {
  const v = view, on = v.videos.filter(x => picks.get(x.id).on);
  const todo = [...new Set([...on, ...on.map(x => v1Of(x.base))])].filter(x => x && !checks.has(x.id));
  for (const x of todo) checks.set(x.id, 'loading');
  renderChecks();
  const worker = async () => {
    for (let x; view === v && (x = todo.shift());) {
      const r = await api('check', { fileId: x.id }).catch(e => ({ errors: [e.message], warnings: [], facebook: [] }));
      if (view !== v) return;
      checks.set(x.id, r);
      if (r.errors.length) picks.get(x.id).on = false;
      renderChecks();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

const mb = n => `${Math.round(n / 1e6)} MB`;

function renderFolder() {
  const v = view;
  const out = [];
  if (v.folders.length) out.push(h('div', { class: 'folders' }, v.folders.map(f =>
    h('button', { onclick: () => { path.push(f); open(); } }, f.name))));
  if (!v.videos.length) {
    if (!v.folders.length) out.push(h('p', { class: 'dim' }, 'This folder is empty.'));
    return $('folder').replaceChildren(...out);
  }

  const list = shown(), typed = $('start')?.value;
  out.push(h('div', { class: 'range', role: 'group', 'aria-label': 'Uploaded' },
    RANGES.map(([r, label]) => h('button', { type: 'button', 'aria-pressed': String(range === r), onclick: () => setRange(r) },
      label, ' ', h('span', { class: 'num' }, String(v.videos.filter(x => inRange(x, r)).length)))),
    h('label', {}, 'Uploaded on', h('input', { type: 'date', value: range.includes('-') ? range : '', onchange: e => setRange(e.target.value || '1') }))));
  if (!list.length) {
    const day = toInput(v.videos[0].uploaded).slice(0, 10);
    out.push(h('p', {}, `No reels here from ${range.includes('-') ? 'that day' : range === '1' ? 'the last 24 hours' : `the last ${range} days`}. The newest is ${v.videos[0].name}, uploaded ${when(v.videos[0].uploaded)}.`),
      h('button', { type: 'button', onclick: () => setRange(day) }, 'Show that day'));
    return $('folder').replaceChildren(...out);
  }

  out.push(h('div', { class: 'assets', id: 'kit' }));

  // One block per video, the one with the newest upload first
  const bases = [...new Set(list.map(x => x.base))];
  for (const base of bases) {
    const group = list.filter(x => x.base === base);
    if (bases.length > 1) out.push(h('div', { class: 'row head video' }, h('h3', {}, `${base.toUpperCase() || 'Untitled'} (${group.length})`),
      group.some(x => !x.used) && h('button', { type: 'button', class: 'link', onclick: () => { pickVideo(base); renderChecks(); runChecks(); } }, 'Select only this')));
    out.push(h('ul', { class: 'versions' }, group.map(x => h('li', {},
    h('label', { class: 'tick' },
      h('input', { type: 'checkbox', id: `on-${x.id}`, onchange: e => { picks.get(x.id).on = e.target.checked; renderChecks(); runChecks(); } }),
      h('span', {}, x.name, h('small', { id: `info-${x.id}` }))),
    h('label', { class: 'tick' },
      h('input', { type: 'checkbox', id: `trial-${x.id}`, onchange: e => { picks.get(x.id).trial = e.target.checked; } }), h('span', {}, 'Trial'))))));
  }

  const start = nextStart && nextStart > Date.now() + 16 * 60_000 ? nextStart : Math.ceil((Date.now() + 30 * 60_000) / 900_000) * 900_000;
  out.push(h('form', { class: 'form', onsubmit: submit, novalidate: true },
    h('div', { class: 'row' },
      h('label', {}, 'Timing', h('select', { id: 'timing', onchange: summary },
        h('option', { value: 'peak' }, 'Peak times (15, 17, 19, 21, 23)'), h('option', { value: 'gap' }, 'Fixed gap'))),
      h('label', {}, h('span', { id: 'start-label' }, 'First post (UK time)'), h('input', { type: 'datetime-local', id: 'start', value: typed ?? toInput(start), oninput: summary, required: true })),
      h('label', { id: 'gap-box' }, 'Gap (minutes)', h('input', { type: 'number', id: 'gap', min: 1, max: 1440, value: localStorage.gap ?? '30', oninput: summary, required: true })),
      h('button', { class: 'primary', id: 'go' }, 'Schedule')),
    h('label', { class: 'tick' }, h('input', { type: 'checkbox', id: 'shift' }), h('span', {}, 'If the 24-hour limit is hit, move posts to the next free slot')),
    h('p', { class: 'dim', id: 'summary' }),
    h('div', { id: 'result', role: 'alert' })));
  $('folder').replaceChildren(...out);
  $('timing').value = localStorage.timing ?? 'peak';
  renderChecks();
}

/** The cover and caption of the video being scheduled. */
let captions = new Map(); // Drive file ID -> { caption, errors }, or 'loading'
function renderKit(base) {
  const k = view.kits[base], file = base?.toUpperCase();
  if (!k) return $('kit').replaceChildren();
  const c = captions.get(k.captionId);
  if (k.captionId && !c) {
    const v = view;
    captions.set(k.captionId, 'loading');
    api(`caption?id=${encodeURIComponent(k.captionId)}`).catch(e => ({ caption: null, errors: [e.message] })).then(r => { captions.set(k.captionId, r); if (view === v) renderChecks(); });
  }
  $('kit').replaceChildren(...[
    k.thumb && h('img', { src: `/upload/api/thumb?id=${encodeURIComponent(k.thumb.id)}`, alt: 'Cover' }),
    h('div', { class: 'caption', tabindex: 0 },
      !k.captionId ? h('p', { class: 'bad' }, `No caption yet: ${file ? `${file}.txt` : 'caption.txt'} is missing from this folder.`) : c?.caption ?? h('p', { class: 'dim' }, c?.errors ? '' : 'Loading the caption…'),
      !k.thumb && h('p', { class: 'warn' }, `No cover yet: ${file ? `${file}.jpg` : 'thumb.jpg'} is missing. Instagram picks a cover itself; Facebook needs one.`),
      (k.thumb?.errors ?? []).map(e => h('p', { class: 'warn' }, `${e} It won't be used.`)),
      (c?.errors ?? []).map(e => h('p', { class: 'bad' }, e)),
      (k.thumb?.warnings ?? []).map(e => h('p', { class: 'warn' }, e)))].filter(Boolean));
}

function renderChecks() {
  if (!view || !$('go')) return;
  for (const x of shown()) {
    const pick = picks.get(x.id), c = checks.get(x.id), box = $(`on-${x.id}`);
    const bad = c !== 'loading' && c?.errors.length;
    box.checked = pick.on;
    box.disabled = Boolean(x.used || bad);
    $(`trial-${x.id}`).disabled = box.disabled;
    const info = c?.info;
    $(`info-${x.id}`).replaceChildren(
      h('span', { class: 'dim num' }, [`Uploaded ${when(x.uploaded)}`, mb(x.size), info && `${Math.round(info.duration)}s`, c === 'loading' && 'checking…', x.ownThumb && 'own thumbnail'].filter(Boolean).join(', ')),
      x.used ? h('small', { class: 'dim' }, x.used.status === 'posted' ? `Posted ${when(x.used.published_at)}` : 'Already in the queue') : '',
      ...(bad ? c.errors.map(e => h('small', { class: 'bad' }, e)) : []),
      ...(c && c !== 'loading' && !x.used ? c.warnings.map(e => h('small', { class: 'warn' }, e)) : []));
  }
  summary();
}

function summary() {
  const chosen = view.videos.filter(x => picks.get(x.id).on);
  const loading = chosen.some(x => checks.get(x.id) === 'loading');
  const peak = $('timing').value === 'peak';
  $('gap-box').hidden = peak;
  $('start-label').textContent = peak ? 'From (UK time)' : 'First post (UK time)';
  const bases = new Set(chosen.map(x => x.base)), mixed = bases.size > 1;
  $('go').disabled = !chosen.length || mixed || loading || !captions.get(view.kits[chosen[0].base].captionId)?.caption;
  $('go').textContent = chosen.length ? `Schedule ${chosen.length}` : 'Schedule';
  renderKit(chosen.length && !mixed ? chosen[0].base : undefined);
  if (!chosen.length || mixed) {
    $('summary').textContent = mixed ? 'Schedule one video at a time: tick versions of the same video.' : 'Tick the versions to schedule.';
    $('summary').className = mixed ? 'warn' : 'dim';
    return;
  }
  const kit = view.kits[chosen[0].base], v1 = v1Of(chosen[0].base), c = v1 && checks.get(v1.id);
  const v1Thumb = v1 && (v1.ownThumb || (kit.thumb && !kit.thumb.errors.length));
  const fb = kit.onFacebook ? 'Facebook already has this video.'
    : !v1 ? 'There is no v1 here, so nothing goes to Facebook.'
    : c === 'loading' ? ''
    : !v1Thumb ? 'Not going to Facebook: v1 has no usable thumbnail.'
    : c?.facebook.length ? `Not going to Facebook: ${c.facebook.join('; ')}.`
    : 'v1 goes to Facebook 1 hour after the first Instagram post.';
  $('summary').textContent = [loading && 'Checking the videos…', fb].filter(Boolean).join(' ');
  $('summary').className = v1 && (!v1Thumb || c?.facebook?.length) && !kit.onFacebook ? 'warn' : 'dim';
}

async function submit(e) {
  e.preventDefault();
  const body = {
    folderId: path.at(-1).id, startAt: $('start').value, gapMinutes: Number($('gap').value), peak: $('timing').value === 'peak', autoShift: $('shift').checked,
    items: view.videos.filter(x => picks.get(x.id).on).map(x => ({ fileId: x.id, trial: picks.get(x.id).trial })),
  };
  $('result').replaceChildren();
  $('go').disabled = true;
  try {
    await send(body);
  } catch (err) {
    if (err.confirm) ask({ text: err.message, ok: 'Schedule anyway', onOk: () => send({ ...body, confirm: true }) });
    else $('result').replaceChildren(...err.problems.map(p => h('p', { class: 'bad' }, p)));
  } finally { if ($('go')) summary(); }
}
async function send(body) {
  const r = await api('schedule', body);
  if (!body.peak) localStorage.gap = body.gapMinutes;
  localStorage.timing = body.peak ? 'peak' : 'gap';
  await refresh();
  await open();
  $('folder').prepend(h('p', { class: 'good' }, `Scheduled ${r.count}: ${when(r.first)}${r.count > 1 ? ` to ${when(r.last)}` : ''}, UK time.${r.cover ? ` ${r.cover}` : ''}${r.facebook ? ` ${r.facebook}` : ''}`));
}

// ---- Queue ----
const STATUS = {
  waiting: ['Waiting', 'dim'], scheduled: ['Scheduled', ''], preparing: ['Scheduled', ''], ready: ['Scheduled', ''],
  publishing: ['Posting', 'warn'], posted: ['Posted', 'good'], failed: ['Failed', 'bad'], blocked: ['Blocked by limit', 'bad'],
  cancelled: ['Cancelled', 'dim'], skipped: ['Skipped', 'dim'],
};
const OPEN = ['waiting', 'scheduled', 'preparing', 'ready'];

function postRow(p) {
  const [label, tone] = STATUS[p.status];
  const detail = p.status === 'waiting' ? '1 hour after the first Instagram post'
    : p.status === 'preparing' ? 'being processed' : p.status === 'ready' ? 'ready to go' : '';
  const at = p.published_at ?? p.due_at;
  const canMove = ['scheduled', 'preparing', 'ready', 'failed', 'blocked'].includes(p.status);
  return h('li', { class: 'post' },
    h('time', { class: 'num' }, at ? when(at) : ''),
    h('div', {},
      h('span', {}, `${p.platform === 'instagram' ? 'Instagram' : 'Facebook'}: ${p.file_name}${p.trial ? ' (trial)' : ''}`),
      h('small', {}, h('span', { class: `status ${tone}` }, label), detail && `, ${detail}`,
        p.permalink && ' ', p.permalink && h('a', { href: p.permalink, target: '_blank', rel: 'noreferrer' }, 'Open')),
      p.error && p.status !== 'posted' && h('small', { class: 'bad' }, p.error),
      p.note && h('small', { class: 'warn' }, p.note)),
    h('div', { class: 'acts' },
      canMove && h('button', { class: 'link', onclick: () => ask({
        text: p.file_name, ok: ['failed', 'blocked'].includes(p.status) ? 'Try again then' : 'Move', time: toInput(Math.max(p.due_at ?? 0, Date.now() + 20 * 60_000)),
        onOk: async at => { await api('retime', { id: p.id, at }); await refresh(); },
      }) }, ['failed', 'blocked'].includes(p.status) ? 'Retry' : 'Change time'),
      OPEN.includes(p.status) && h('button', { class: 'link', onclick: () => ask({
        text: `Cancel ${p.file_name} on ${p.platform === 'instagram' ? 'Instagram' : 'Facebook'}?`, ok: 'Cancel post',
        onOk: async () => { await api('cancel', { id: p.id }); await refresh(); },
      }) }, 'Cancel')));
}

let lastState = '';
async function refresh() {
  const s = await api('state');
  const same = JSON.stringify({ ...s, now: 0 });
  if (same === lastState) return; // Keeps focus and scroll where they are
  lastState = same;

  $('usage').textContent = `Last 24h: Instagram ${s.usage.instagram.join('/')}, Facebook ${s.usage.facebook.join('/')}`;
  const connect = text => h('a', { href: '/upload/oauth/google/start', target: '_blank' }, text);
  $('banners').replaceChildren(...[
    s.paused && h('div', { class: 'banner stop' }, h('p', {}, `The queue is stopped. ${s.paused}`), h('button', { onclick: checkMeta }, 'Check and resume')),
    (!s.drive || s.driveError) && h('div', { class: 'banner stop' }, h('p', {}, s.driveError ?? 'Google Drive is not connected.'), connect('Connect Google Drive')),
    !s.meta && !s.dry && h('div', { class: 'banner stop' }, h('p', {}, 'The META_TOKEN secret is missing, so nothing can be posted.')),
    s.dry && h('div', { class: 'banner' }, h('p', {}, 'Dry run: the queue runs, but nothing is sent to Instagram or Facebook.')),
  ].filter(Boolean));

  const groups = new Map();
  for (const p of s.posts) groups.set(p.batch_id, [...(groups.get(p.batch_id) ?? []), p]);
  // Videos with something left to do first, then the finished ones
  const open = g => g.some(p => OPEN.includes(p.status) || p.status === 'publishing');
  const sorted = [...groups.values()].sort((a, b) => open(b) - open(a));
  $('queue').replaceChildren(...(sorted.length ? sorted.map(g => h('div', { class: 'group' },
    h('div', { class: 'row head' }, h('h3', {}, g[0].video_name),
      g.filter(p => OPEN.includes(p.status)).length > 1 && h('button', { class: 'link', onclick: () => ask({
        text: `Cancel everything left for ${g[0].video_name}?`, ok: 'Cancel all',
        onOk: async () => { await api('cancel-batch', { id: g[0].batch_id }); await refresh(); },
      }) }, 'Cancel all')),
    h('ul', {}, g.map(postRow)))) : [h('p', { class: 'dim' }, 'Nothing scheduled yet. Pick a folder to start.')]));

  // The next video defaults to starting one gap after the last one in the queue
  const due = s.posts.filter(p => p.platform === 'instagram' && OPEN.includes(p.status)).map(p => p.due_at);
  nextStart = due.length ? Math.max(...due) + Number(localStorage.gap ?? 30) * 60_000 : null;

  $('log').replaceChildren(...s.events.map(e => h('li', { class: e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : 'dim' }, `${when(e.at)}  ${e.message}`)));
}

async function checkMeta() {
  const btn = $('check-meta');
  btn.disabled = true;
  try {
    const r = await api('check-meta', {});
    await refresh();
    ask({ text: `Meta works. Page: ${r.page}. Instagram: @${r.instagram}.`, ok: 'OK', onOk: async () => {} });
  } catch (err) { ask({ text: err.message, ok: 'OK', onOk: async () => {} }); }
  finally { btn.disabled = false; }
}
$('check-meta').onclick = checkMeta;

async function start() {
  try { await refresh(); } catch (err) { if (!$('login').hidden) return; $('banners').replaceChildren(h('div', { class: 'banner stop' }, err.message)); }
  $('login').hidden = true;
  $('app').hidden = false;
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 20_000);
  try { path = (await api('root')).path; await open(); }
  catch (err) { $('folder').replaceChildren(h('p', { class: 'bad' }, err.message)); }
}
start();
