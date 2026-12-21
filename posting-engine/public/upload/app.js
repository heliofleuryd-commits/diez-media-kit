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

const icon = name => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', `#i-${name}`); s.setAttribute('aria-hidden', 'true'); s.append(u); return s;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let toastTimer;
function toast(text) {
  $('toast').replaceChildren(h('p', {}, text));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').replaceChildren(), 6000);
}

// ---- Dialog ----
/** Runs onOk when confirmed; an error it throws is shown and keeps the dialog open. Without onOk there is just one button. */
function ask({ text, body, ok = 'Close', time, onOk }) {
  const d = $('dialog');
  $('dialog-text').replaceChildren(...(body ?? [text]));
  $('dialog-ok').textContent = ok;
  $('dialog-back').hidden = !onOk;
  $('dialog-error').textContent = '';
  $('dialog-when').hidden = time === undefined;
  if (time !== undefined) $('dialog-time').value = time;
  d.querySelector('form').onsubmit = async e => {
    if (e.submitter?.value !== 'ok' || !onOk) return;
    e.preventDefault();
    $('dialog-ok').disabled = true;
    try { await onOk($('dialog-time').value); d.close(); }
    catch (err) { $('dialog-error').textContent = err.message; }
    finally { $('dialog-ok').disabled = false; }
  };
  if (!d.open) d.showModal();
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

// ---- Tabs ----
const TABS = ['reels', 'queue', 'log'], PANELS = { reels: 'reels', queue: 'queue-panel', log: 'log-panel' };
function showTab(name) {
  for (const t of TABS) {
    $(`tab-${t}`).setAttribute('aria-selected', String(t === name));
    $(`tab-${t}`).tabIndex = t === name ? 0 : -1;
    $(PANELS[t]).hidden = t !== name;
  }
  renderJump();
}
for (const t of TABS) {
  $(`tab-${t}`).onclick = () => showTab(t);
  $(`tab-${t}`).onkeydown = e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { const next = TABS.at((TABS.indexOf(t) + step) % TABS.length); showTab(next); $(`tab-${next}`).focus(); }
  };
}

// ---- Connections ----
let state = null;
let meta = null; // { page, instagram }, { error }, or null while checking
let drive = null; // { at } when the last read worked, or { error }

function connections() {
  const m = !state ? null : !state.meta ? { error: 'Not connected yet. The Meta access key has not been added.' } : meta;
  const d = state && !state.drive ? { error: 'Not connected yet.' } : drive;
  return [
    ['Google Drive', d && (d.error ? { on: false, text: d.error } : { on: true, text: `Connected. Last read ${when(d.at)}.` })],
    ['Instagram', m && (m.error ? { on: false, text: m.error } : { on: true, text: `Connected as @${m.instagram}.` })],
    ['Facebook', m && (m.error ? { on: false, text: m.error } : { on: true, text: `Connected to the ${m.page} Page.` })],
  ];
}
const dot = c => h('span', { class: `dot ${!c ? '' : c.on ? 'on' : 'off'}` });
function renderConns() {
  const list = connections();
  $('conns').replaceChildren(...list.map(([name, c]) => h('span', { class: 'conn' }, dot(c), name)));
  $('conns').setAttribute('aria-label', `Connections: ${list.map(([n, c]) => `${n} ${!c ? 'checking' : c.on ? 'connected' : 'not connected'}`).join(', ')}`);
}
$('conns').onclick = () => ask({ body: [h('h2', {}, 'Connections'), h('ul', { class: 'rows' }, connections().map(([name, c]) => h('li', {}, dot(c),
  h('div', {}, h('h3', {}, name), h('p', {}, c?.text ?? 'Checking…')),
  name === 'Google Drive' && c && !c.on && h('a', { class: 'btn small', href: '/upload/oauth/google/start' }, 'Connect'))))] });

async function checkConns() {
  if (!state?.meta) { meta = null; return renderConns(); }
  meta = await api('meta').catch(e => ({ error: e.message }));
  renderConns();
}
/** After a stopped queue: checks Meta and starts the queue again. */
async function resume() {
  try { await api('check-meta', {}); toast('Meta works. The queue is running again.'); await refresh(); }
  catch (err) { ask({ text: err.message }); }
  checkConns();
}

$('refresh').onclick = async () => {
  const btn = $('refresh');
  btn.disabled = true; btn.classList.add('spin');
  try {
    await refresh();
    await Promise.all([path.length ? open(true) : loadRoot(), checkConns()]);
    if (drive && !drive.error) toast(`Up to date. ${view ? plural(view.videos.length, 'reel') : 'Nothing'} in this folder.`);
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; btn.classList.remove('spin'); }
};

// ---- Reels ----
let path = [];
let view = null;
let picks = new Set(); // Ticked file IDs, always versions of one video
let trials = new Set();
let checks = new Map(); // fileId -> result, or 'loading'
let captions = new Map(); // Drive file ID -> { caption, errors }, or 'loading'
let drafts = new Map(); // video -> caption as edited on the page
let opened = new Set(); // Videos whose versions are showing
let nextStart = null;

// Which uploads to show: a number of days, 'all', or one UK date. Every visit starts with the last 24 hours.
let range = '1';
const RANGES = [['1', '24 hours'], ['3', '3 days'], ['7', '7 days'], ['30', '30 days'], ['all', 'All']];
const inRange = (x, r) => r === 'all' || (r.includes('-') ? toInput(x.uploaded).startsWith(r) : x.uploaded > Date.now() - r * 86_400_000);
const shown = () => view.videos.filter(x => inRange(x, range));
const v1Of = base => view.videos.find(x => x.version === 1 && x.base === base);
const chosen = () => view ? view.videos.filter(x => picks.has(x.id)) : [];
const title = base => base.toUpperCase() || 'UNTITLED';
const broken = x => checks.get(x.id) !== 'loading' && checks.get(x.id)?.errors.length > 0;

function setRange(r) {
  range = r;
  const list = shown();
  picks = new Set(list.filter(x => picks.has(x.id)).map(x => x.id)); // Nothing hidden stays ticked
  opened = new Set(list.length ? [chosen()[0]?.base ?? list[0].base] : []);
  renderFolder();
}
$('on-date').onchange = e => { if (view) setRange(e.target.value || '1'); };

/** Ticks or unticks versions. Only one video can be scheduled at a time, so another one replaces the choice. */
function pick(list, on) {
  const other = chosen().find(x => x.base !== list[0]?.base);
  if (on && other) { picks.clear(); toast(`Switched to ${title(list[0].base)}. One video is scheduled at a time.`); }
  for (const x of list) if (on && !x.used && !broken(x)) picks.add(x.id); else picks.delete(x.id);
  renderPicks();
  runChecks();
}

function crumbs() {
  $('crumbs').replaceChildren(...path.flatMap((p, i) => [
    i ? '/' : '', h('button', { class: 'link', onclick: () => { path = path.slice(0, i + 1); open(); }, 'aria-current': i === path.length - 1 && 'page' }, p.name),
  ]));
}

/** keep: a refresh. Same folder, filter, ticks and open videos. */
async function open(keep = false) {
  const id = path.at(-1).id;
  crumbs();
  if (!keep) {
    view = null; picks.clear(); trials.clear(); drafts.clear(); $('ranges').replaceChildren();
    $('folder').replaceChildren(h('div', { class: 'card empty' }, 'Loading from Google Drive…'));
    renderComposer();
  }
  try {
    const v = await api(`folder?id=${encodeURIComponent(id)}`);
    if (path.at(-1).id !== id) return; // Another folder was opened meanwhile
    view = v; drive = { at: Date.now() };
    checks = new Map(); captions = new Map();
    picks = new Set(v.videos.filter(x => picks.has(x.id) && !x.used).map(x => x.id));
    if (keep) renderFolder(); else setRange(range);
    runChecks();
  } catch (err) {
    drive = { error: err.message };
    if (keep) throw err;
    $('folder').replaceChildren(h('div', { class: 'card empty bad' }, err.message));
  } finally { renderConns(); }
}

/** Checks the ticked videos, and the v1 that would go to Facebook. */
async function runChecks() {
  const v = view, on = chosen();
  const todo = [...new Set([...on, ...on.map(x => v1Of(x.base))])].filter(x => x && !checks.has(x.id));
  if (!todo.length) return;
  for (const x of todo) checks.set(x.id, 'loading');
  renderPicks();
  const worker = async () => {
    for (let x; view === v && (x = todo.shift());) {
      const r = await api('check', { fileId: x.id }).catch(e => ({ errors: [e.message], warnings: [], facebook: [] }));
      if (view !== v) return;
      checks.set(x.id, r);
      if (r.errors.length) picks.delete(x.id);
      renderPicks();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

const mb = n => `${Math.round(n / 1e6)} MB`;
/** A picture that leaves the plain background when there is none. */
const picture = (url, ...kids) => h('span', { class: 'pic' }, icon('film'), h('img', { src: url, alt: '', loading: 'lazy', onerror: e => e.target.remove() }), ...kids);
const previewUrl = x => `/upload/api/preview?id=${encodeURIComponent(x.id)}`;
const thumbUrl = id => `/upload/api/thumb?id=${encodeURIComponent(id)}`;

function renderFolder() {
  const v = view, out = [];
  $('on-date').value = range.includes('-') ? range : '';
  $('ranges').replaceChildren(...(v.videos.length ? RANGES : []).map(([r, label]) => h('button', { type: 'button', 'aria-pressed': String(range === r), onclick: () => setRange(r) },
    label, h('small', { class: 'num' }, String(v.videos.filter(x => inRange(x, r)).length)))));
  if (v.folders.length) out.push(h('div', { class: 'folders' }, v.folders.map(f => h('button', { class: 'btn small', onclick: () => { path.push(f); open(); } }, icon('folder'), f.name))));

  const list = shown();
  if (!v.videos.length) {
    if (!v.folders.length) out.push(h('div', { class: 'card empty' }, icon('film'), h('h2', {}, 'This folder is empty')));
  } else if (!list.length) {
    const last = v.videos[0], span = range.includes('-') ? 'on that day' : range === '1' ? 'in the last 24 hours' : `in the last ${range} days`;
    out.push(h('div', { class: 'card empty' }, icon('film'), h('h2', {}, `No reels uploaded ${span}`),
      h('p', {}, `Your newest is ${last.name.replace(/\.[^.]+$/, '')}, from ${when(last.uploaded)}.`),
      h('button', { class: 'btn primary', onclick: () => setRange(toInput(last.uploaded).slice(0, 10)) }, 'Show that day')));
  } else for (const base of new Set(list.map(x => x.base))) out.push(videoCard(base, list.filter(x => x.base === base)));
  $('folder').replaceChildren(...out);
  renderPicks();
}

function videoCard(base, group) {
  const kit = view.kits[base], isOpen = opened.has(base), left = group.filter(x => !x.used), face = group.find(x => x.version === 1) ?? group[0];
  const tiles = h('ul', { class: 'tiles', id: `tiles-${group[0].id}`, hidden: !isOpen });
  const fill = () => { if (!tiles.childElementCount) tiles.replaceChildren(...group.map(tile)); };
  if (isOpen) fill();
  const toggle = h('button', { class: 'open', 'aria-expanded': String(isOpen), 'aria-controls': tiles.id, onclick: () => {
    const now = !opened.has(base);
    if (now) { opened.add(base); fill(); } else opened.delete(base);
    tiles.hidden = !now;
    toggle.setAttribute('aria-expanded', String(now));
    renderPicks();
  } }, picture(kit.thumb ? thumbUrl(kit.thumb.id) : previewUrl(face)),
  h('div', {}, h('h3', {}, title(base)),
    h('p', { class: 'dim num' }, `${plural(group.length, 'version')}, ${when(group[0].uploaded)}`),
    h('div', { class: 'tags' },
      h('span', { class: 'tag pick', id: `picked-${group[0].id}`, hidden: true }),
      h('span', { class: `tag ${kit.captionId ? 'good' : 'warn'}` }, kit.captionId ? 'Caption ready' : 'No caption'),
      h('span', { class: `tag ${kit.thumb ? 'good' : 'warn'}` }, kit.thumb ? 'Cover ready' : 'No cover'),
      left.length < group.length && h('span', { class: 'tag' }, `${group.length - left.length} posted or queued`))),
  icon('down'));
  return h('article', { class: 'card video' }, h('header', {}, toggle,
    left.length > 0 && h('button', { class: 'btn small', id: `all-${group[0].id}`, onclick: () => {
      const all = left.filter(x => !broken(x)).every(x => picks.has(x.id));
      if (!opened.has(base)) toggle.click();
      pick(left, !all);
    } }, 'Select all')), tiles);
}

function tile(x) {
  const name = x.version ? `Version ${x.version}` : x.name.replace(/\.[^.]+$/, '');
  return h('li', { class: 'tile' },
    h('label', { class: 'pick' },
      h('input', { type: 'checkbox', id: `on-${x.id}`, 'aria-label': x.name, onchange: e => pick([x], e.target.checked) }),
      picture(previewUrl(x), h('span', { class: 'box' }, icon('check')), h('span', { class: 'name' }, name)),
      h('span', { class: 'info num', id: `info-${x.id}` })),
    h('button', { type: 'button', class: 'trial', id: `trial-${x.id}`, title: 'Post as a trial reel: only people who don\'t follow you see it', onclick: () => {
      if (trials.has(x.id)) trials.delete(x.id); else trials.add(x.id);
      renderPicks();
    } }, 'Trial'));
}

/** Everything that depends on the ticks and the checks. */
function renderPicks() {
  if (!view) return;
  const list = shown();
  for (const base of new Set(list.map(x => x.base))) {
    const group = list.filter(x => x.base === base), n = group.filter(x => picks.has(x.id)).length, left = group.filter(x => !x.used && !broken(x));
    const badge = $(`picked-${group[0].id}`), all = $(`all-${group[0].id}`);
    if (badge) { badge.hidden = !n; badge.textContent = `${n} selected`; }
    if (all) all.textContent = n && n === left.length ? 'Clear' : 'Select all';
    for (const x of group) {
      const box = $(`on-${x.id}`), c = checks.get(x.id), info = c?.info;
      if (!box) continue;
      box.checked = picks.has(x.id);
      box.disabled = Boolean(x.used || broken(x));
      $(`trial-${x.id}`).disabled = !box.checked;
      $(`trial-${x.id}`).setAttribute('aria-pressed', String(trials.has(x.id)));
      $(`info-${x.id}`).replaceChildren(
        h('span', {}, c === 'loading' ? 'Checking…' : [info && `${Math.round(info.duration)}s`, mb(x.size), x.ownThumb && 'own cover'].filter(Boolean).join(', ')),
        ...(x.used ? [h('span', {}, x.used.status === 'posted' ? `Posted ${when(x.used.published_at)}` : 'In the queue')] : []),
        ...(broken(x) ? c.errors.map(e => h('span', { class: 'bad' }, e)) : []),
        ...(c && c !== 'loading' && !x.used ? c.warnings.map(e => h('span', { class: 'warn' }, e)) : []));
    }
  }
  renderComposer();
}

// ---- Schedule ----
let composing; // The video the form was last filled for
const timing = () => document.querySelector('[name=timing]:checked').value;

function renderJump() {
  const n = chosen().length;
  $('jump').hidden = !n || $('reels').hidden;
  $('jump').textContent = `${plural(n, 'reel')} selected. Set caption and time`;
}
new IntersectionObserver(([e]) => { $('jump').classList.toggle('there', e.isIntersecting); }, { rootMargin: '0px 0px -35% 0px' }).observe($('composer'));
$('jump').onclick = () => $('composer').scrollIntoView({ behavior: 'smooth' });

function renderComposer() {
  const list = chosen(), base = list[0]?.base;
  renderJump();
  $('composer-empty').hidden = list.length > 0;
  $('form').hidden = !list.length;
  if (!list.length) { composing = undefined; return; }

  const kit = view.kits[base], c = captions.get(kit.captionId), box = $('caption');
  if (kit.captionId && !c) {
    const v = view;
    captions.set(kit.captionId, 'loading');
    api(`caption?id=${encodeURIComponent(kit.captionId)}`).catch(e => ({ caption: '', errors: [e.message] }))
      .then(r => { if (view === v) { captions.set(kit.captionId, r); renderComposer(); } });
  }
  if (composing !== base) {
    composing = base;
    $('result').replaceChildren();
    if (!$('start').value || $('start').value < toInput(Date.now() + 16 * 60_000)) {
      $('start').value = toInput(nextStart && nextStart > Date.now() + 16 * 60_000 ? nextStart : Math.ceil((Date.now() + 30 * 60_000) / 900_000) * 900_000);
    }
  }
  const text = drafts.get(base) ?? c?.caption ?? '';
  if (box.value !== text) box.value = text;
  box.placeholder = c === 'loading' ? 'Loading the caption…' : 'Write the caption here';
  $('cap-count').textContent = `${text.length}/2200`;
  $('cap-count').className = text.length > 2200 ? 'num bad' : 'num';

  $('c-title').textContent = title(base);
  const nTrial = list.filter(x => trials.has(x.id)).length;
  $('c-count').textContent = `${plural(list.length, 'reel')}${nTrial ? `, ${nTrial} as trial` : ''}`;
  const src = kit.thumb && !kit.thumb.errors.length ? thumbUrl(kit.thumb.id) : '';
  if ($('cover').dataset.src !== src) {
    $('cover').dataset.src = src;
    $('cover').replaceChildren(src ? h('img', { src, alt: 'Cover' }) : 'No cover yet');
  }
  $('kit-notes').replaceChildren(...[
    !kit.thumb && h('p', { class: 'warn' }, `Add ${title(base)}.jpg to the Drive folder for a cover. Without one Instagram picks a frame itself.`),
    ...(kit.thumb?.errors ?? []).map(e => h('p', { class: 'warn' }, `${e} It won't be used.`)),
    ...(kit.thumb?.warnings ?? []).map(e => h('p', { class: 'warn' }, e)),
    ...(drafts.has(base) ? [] : c?.errors ?? []).map(e => h('p', { class: 'bad' }, e))].filter(Boolean));

  const peak = timing() === 'peak', gap = Number($('gap').value), first = $('start').value;
  $('gap-box').hidden = peak;
  $('start-label').textContent = peak ? 'Starting from (UK time)' : 'First post (UK time)';
  $('when-note').textContent = peak ? 'Uses the next free slots at 15:00, 17:00, 19:00, 21:00 and 23:00.'
    : list.length > 1 && gap > 0 && first ? `${first.slice(11)} first, then one every ${plural(gap, 'minute')}. All ${list.length} take ${plural((list.length - 1) * gap, 'minute')}.` : '';

  const loading = list.some(x => checks.get(x.id) === 'loading');
  $('go').disabled = loading || !text.trim();
  $('go').textContent = loading ? 'Checking the videos…' : !text.trim() ? 'Add a caption first' : `Schedule ${plural(list.length, 'reel')}${state?.dry ? ' (practice)' : ''}`;
  const v1 = v1Of(base), vc = v1 && checks.get(v1.id), cover = v1 && (v1.ownThumb || src);
  const [fb, bad] = kit.onFacebook ? ['Facebook already has this video.']
    : !v1 ? ['There is no version 1 here, so nothing goes to Facebook.', true]
    : !cover ? ['Not going to Facebook: it needs a cover.', true]
    : vc && vc !== 'loading' && vc.facebook.length ? [`Not going to Facebook: ${vc.facebook.join('; ')}.`, true]
    : ['Version 1 also goes to Facebook, 1 hour after the first Instagram post.'];
  $('summary').textContent = fb;
  $('summary').className = bad ? 'hint warn' : 'hint';
}

$('caption').oninput = e => { drafts.set(composing, e.target.value); renderComposer(); };
$('clear').onclick = () => { picks.clear(); renderPicks(); };
$('gap').value = localStorage.gap ?? '30';
document.querySelector(`[name=timing][value=${localStorage.timing === 'gap' ? 'gap' : 'peak'}]`).checked = true;
for (const el of [$('gap'), $('start'), ...document.querySelectorAll('[name=timing]')]) el.oninput = renderComposer;

$('form').onsubmit = async e => {
  e.preventDefault();
  const body = {
    folderId: path.at(-1).id, startAt: $('start').value, gapMinutes: Number($('gap').value), peak: timing() === 'peak', autoShift: $('shift').checked,
    caption: $('caption').value, items: chosen().map(x => ({ fileId: x.id, trial: trials.has(x.id) })),
  };
  $('result').replaceChildren();
  $('go').disabled = true;
  try { await send(body); }
  catch (err) {
    if (err.confirm) ask({ text: err.message, ok: 'Schedule anyway', onOk: () => send({ ...body, confirm: true }) });
    else $('result').replaceChildren(...err.problems.map(p => h('p', { class: 'bad' }, p)));
  } finally { if (chosen().length) renderComposer(); }
};
async function send(body) {
  const r = await api('schedule', body);
  if (!body.peak) localStorage.gap = body.gapMinutes;
  localStorage.timing = body.peak ? 'peak' : 'gap';
  picks.clear(); trials.clear(); drafts.delete(composing); $('start').value = '';
  toast(`Scheduled ${plural(r.count, 'reel')}: ${when(r.first)}${r.count > 1 ? ` to ${when(r.last)}` : ''}, UK time.${r.facebook ? ` ${r.facebook}` : ''}`);
  await refresh();
  await open(true);
  showTab('queue');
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
  lastState = same; state = s;
  if (s.driveError) drive = { error: s.driveError };
  renderConns();

  $('usage').textContent = `Last 24 hours: Instagram ${s.usage.instagram.join('/')}, Facebook ${s.usage.facebook.join('/')}`;
  $('banners').replaceChildren(...[
    s.paused && h('div', { class: 'banner stop' }, h('p', {}, `The queue is stopped. ${s.paused}`), h('button', { class: 'btn small', onclick: resume }, 'Check and resume')),
    (!s.drive || s.driveError) && h('div', { class: 'banner stop' }, h('p', {}, s.driveError ?? 'Google Drive is not connected.'), h('a', { class: 'btn small', href: '/upload/oauth/google/start' }, 'Connect Google Drive')),
    !s.meta && !s.dry && h('div', { class: 'banner stop' }, h('p', {}, 'Instagram and Facebook are not connected, so nothing can be posted.')),
    s.dry && h('div', { class: 'banner' }, h('p', {}, 'Practice mode: you can schedule, but nothing is sent to Instagram or Facebook.')),
  ].filter(Boolean));

  const groups = new Map();
  for (const p of s.posts) groups.set(p.batch_id, [...(groups.get(p.batch_id) ?? []), p]);
  // Videos with something left to do first, then the finished ones
  const busy = g => g.some(p => OPEN.includes(p.status) || p.status === 'publishing');
  const sorted = [...groups.values()].sort((a, b) => busy(b) - busy(a)), left = s.posts.filter(p => OPEN.includes(p.status)).length;
  $('queue-count').hidden = !left;
  $('queue-count').textContent = left;
  $('queue').replaceChildren(...(sorted.length ? sorted.map(g => h('div', { class: 'group' },
    h('div', { class: 'head' }, h('h2', {}, g[0].video_name),
      g.filter(p => OPEN.includes(p.status)).length > 1 && h('button', { class: 'btn small', onclick: () => ask({
        text: `Cancel everything left for ${g[0].video_name}?`, ok: 'Cancel all',
        onOk: async () => { await api('cancel-batch', { id: g[0].batch_id }); await refresh(); },
      }) }, 'Cancel all')),
    h('ul', {}, g.map(postRow)))) : [h('div', { class: 'empty' }, icon('calendar'), h('h2', {}, 'Nothing scheduled yet'), h('p', {}, 'Tick some reels and set a time. They show up here.'),
      h('button', { class: 'btn primary', onclick: () => showTab('reels') }, 'Pick reels'))]));

  // The next video defaults to starting one gap after the last one in the queue
  const due = s.posts.filter(p => p.platform === 'instagram' && OPEN.includes(p.status)).map(p => p.due_at);
  nextStart = due.length ? Math.max(...due) + Number(localStorage.gap ?? 30) * 60_000 : null;

  $('log').replaceChildren(...(s.events.length ? s.events.map(e => h('li', { class: e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : '' }, h('time', { class: 'dim' }, when(e.at)), h('span', {}, e.message)))
    : [h('li', {}, 'Nothing has happened yet.')]));
}

async function loadRoot() {
  try { path = (await api('root')).path; }
  catch (err) { drive = { error: err.message }; renderConns(); $('folder').replaceChildren(h('div', { class: 'card empty bad' }, err.message)); return; }
  await open();
}
async function start() {
  try { await refresh(); } catch (err) { if (!$('login').hidden) return; $('banners').replaceChildren(h('div', { class: 'banner stop' }, err.message)); }
  $('login').hidden = true;
  $('app').hidden = false;
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 20_000);
  await Promise.all([loadRoot(), checkConns()]);
}
start();
