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

// ---- Spanish time ----
const spain = opts => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hourCycle: 'h23', ...opts });
const dayTime = spain({ weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const isoParts = spain({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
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

// ---- The installed app ----
const inApp = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIphone = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
let state = null;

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
  const { username, password } = e.target;
  try {
    const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: username.value.trim(), password: password.value }) })
      .catch(() => { throw new Error('No connection to the server.'); });
    if (res.status === 404) await api('login', { password: password.value }); // Only on this computer, without the diez.gg site
    else if (!res.ok) throw new Error(res.status === 401 ? 'Wrong username or password.' : 'The login is not working right now. Try again in a minute.');
    e.target.reset(); $('login').hidden = true; await start();
  }
  catch (err) { $('login-error').textContent = err.message; }
  finally { btn.disabled = false; }
};

// ---- Where you are: #home, #reels, #reels=caption, #queue, #log, #video=ID. In the address, so swiping back works. ----
const TABS = ['home', 'reels', 'ideas', 'log'], PANELS = { home: 'home', reels: 'reels', ideas: 'ideas', log: 'log-panel', queue: 'queue-panel' }; // The queue has its own button at the top
const phone = matchMedia('(max-width: 680px)');
const here = () => { const [name, arg] = location.hash.slice(1).split('='); return { name: PANELS[name] || (name === 'video' && arg) ? name : phone.matches || inApp ? 'home' : 'reels', arg }; };
const scrolls = {};
let at = '', from = 'home'; // from: the tab a video was opened from
function showTab(name) { if (location.hash === `#${name}`) route(); else location.hash = name; }
function route() {
  const { name, arg } = here(), step2 = name === 'reels' && arg === 'caption' && phone.matches && chosen().length > 0;
  const key = `${name}=${arg ?? ''}`, moved = key !== at;
  if (moved) scrolls[at] = scrollY;
  if (name !== 'video') from = name;
  for (const t in PANELS) $(PANELS[t]).hidden = t !== name;
  $('tab-queue').setAttribute('aria-pressed', String((name === 'video' ? from : name) === 'queue'));
  for (const t of TABS) {
    const on = t === (name === 'video' ? from : name);
    $(`tab-${t}`).setAttribute('aria-selected', String(on));
    $(`tab-${t}`).tabIndex = on ? 0 : -1;
  }
  $('video').hidden = name !== 'video';
  document.body.classList.toggle('step2', step2);
  if (name === 'video') renderVideo(arg);
  if (name === 'log') seenNews();
  if (name === 'ideas' && moved) loadIdeas();
  renderJump();
  if (moved) { at = key; scrollTo(0, name === 'video' || step2 ? 0 : scrolls[key] ?? 0); }
}
addEventListener('hashchange', route);
$('tab-queue').onclick = openCalendar;
for (const t of TABS) {
  $(`tab-${t}`).onclick = () => showTab(t);
  $(`tab-${t}`).onkeydown = e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { const next = TABS.at((TABS.indexOf(t) + step) % TABS.length); showTab(next); $(`tab-${next}`).focus(); }
  };
}

// ---- Connections ----
let meta = null; // { page, instagram }, { error }, or null while checking
let drive = null; // { at } when the last read worked, or { error }

function connections() {
  const m = !state ? null : !state.meta ? { error: 'Not connected yet. The Meta access key has not been added.' } : meta;
  const d = state && !state.drive ? { error: 'Not connected yet.' } : drive;
  return [
    ['Google Drive', d && (d.error ? { on: false, text: d.error } : { on: true, text: `Connected. Last read ${when(d.at)}.` })],
    ['Instagram', m && (m.error ? { on: false, text: m.error } : { on: true, text: `Connected as @${m.instagram}. ${m.views ? 'Views are tracked.' : 'The Meta key can\'t read views yet, so likes and comments decide which version is the best.'}` })],
    ['Facebook', m && (m.error ? { on: false, text: m.error } : { on: true, text: `Connected to the ${m.page} Page.` })],
    ['YouTube', state && (state.youtube.error ? { on: false, text: state.youtube.error }
      : !state.youtube.channel ? { on: false, text: `Not connected yet. Sign in and pick ${state.youtube.wanted}.` }
      : { on: true, text: `Connected to ${state.youtube.channel}. ${state.youtube.auto ? 'The best version of each new video goes there too.' : 'Automatic posting is off.'}` })],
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
  name === 'Google Drive' && c && !c.on && h('a', { class: 'btn small', href: '/upload/oauth/google/start' }, 'Connect'),
  name === 'YouTube' && c && !c.on && h('a', { class: 'btn small', href: '/upload/oauth/youtube/start' }, 'Connect'),
  name === 'YouTube' && c?.on && h('button', { class: 'btn small', onclick: () => youtubeAuto(!state.youtube.auto) }, state.youtube.auto ? 'Turn off' : 'Turn on'))))] });
async function youtubeAuto(on) {
  try { await api('youtube-auto', { on }); await refresh(); toast(on ? 'The best version of each new video now goes to YouTube too.' : 'New videos no longer go to YouTube.'); $('conns').onclick(); }
  catch (err) { toast(err.message); }
}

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
let drafts = new Map(); // capKey -> caption as edited on the page
let opened = new Set(); // Videos whose versions are showing
let nextStart = null;

// Which uploads to show: a number of days, 'all', or one Spanish date. Every visit starts with the last 24 hours.
let range = '1';
const RANGES = [['1', '24 hours'], ['3', '3 days'], ['7', '7 days'], ['30', '30 days'], ['all', 'All']];
const inRange = (x, r) => r === 'all' || (r.includes('-') ? toInput(x.uploaded).startsWith(r) : x.uploaded > Date.now() - r * 86_400_000);
let query = ''; // Searching looks through every upload in the folder, whatever the dates
const found = name => query.toLowerCase().split(/\s+/).every(word => name.toLowerCase().includes(word));
const shown = () => view.videos.filter(x => query ? found(x.name) : inRange(x, range));
const v1Of = base => view.videos.find(x => x.version === 1 && x.base === base);
const chosen = () => view ? view.videos.filter(x => picks.has(x.id)) : [];
const title = base => base.toUpperCase() || 'UNTITLED';
const broken = x => checks.get(x.id) !== 'loading' && checks.get(x.id)?.errors.length > 0;

function setRange(r) { range = r; query = $('search').value = ''; refilter(); }
$('search').oninput = e => { query = e.target.value.trim(); if (view) refilter(); };
function refilter() {
  const list = shown();
  picks = new Set(list.filter(x => picks.has(x.id)).map(x => x.id)); // Nothing hidden stays ticked
  opened = new Set(list.length && (!query || new Set(list.map(x => x.base)).size === 1) ? [chosen()[0]?.base ?? list[0].base] : []);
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
    query = $('search').value = '';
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
    if (keep || query) renderFolder(); else setRange(range);
    runChecks();
  } catch (err) {
    drive = { error: err.message };
    if (keep) throw err;
    $('folder').replaceChildren(h('div', { class: 'card empty bad' }, err.message));
  } finally { renderConns(); }
}

/** Checks the ticked videos. */
async function runChecks() {
  const v = view, on = chosen();
  const todo = on.filter(x => !checks.has(x.id));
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
  $('on-date').value = !query && range.includes('-') ? range : '';
  $('ranges').replaceChildren(...(v.videos.length ? RANGES : []).map(([r, label]) => h('button', { type: 'button', 'aria-pressed': String(!query && range === r), onclick: () => setRange(r) },
    label, h('small', { class: 'num' }, String(v.videos.filter(x => inRange(x, r)).length)))));
  const folders = v.folders.filter(f => found(f.name));
  if (folders.length) out.push(h('div', { class: 'folders' }, folders.map(f => h('button', { class: 'btn small', onclick: () => { path.push(f); open(); } }, icon('folder'), f.name))));

  const list = shown();
  if (!v.videos.length) {
    if (!v.folders.length) out.push(h('div', { class: 'card empty' }, icon('film'), h('h2', {}, 'This folder is empty')));
  } else if (!list.length && query) {
    out.push(h('div', { class: 'card empty' }, icon('search'), h('h2', {}, `Nothing here called “${query}”`), h('p', {}, 'Search looks at the file names in this folder.'),
      h('button', { class: 'btn', onclick: () => { setRange(range); $('search').focus(); } }, 'Clear search')));
  } else if (!list.length) {
    const last = v.videos[0], span = range.includes('-') ? 'on that day' : range === '1' ? 'in the last 24 hours' : `in the last ${range} days`;
    out.push(h('div', { class: 'card empty' }, icon('film'), h('h2', {}, `No reels uploaded ${span}`),
      h('p', {}, `Your newest is ${last.name.replace(/\.[^.]+$/, '')}, from ${when(last.uploaded)}.`),
      h('button', { class: 'btn primary', onclick: () => setRange(toInput(last.uploaded).slice(0, 10)) }, 'Show that day')));
  } else for (const base of new Set(list.map(x => x.base))) out.push(videoCard(base, list.filter(x => x.base === base)));
  $('folder').replaceChildren(...out);
  renderPicks();
}

/** Every version should have its own cover and caption: says how far this video is. */
function kitTag(group, word, own, shared) {
  const n = group.filter(own).length, Word = word[0].toUpperCase() + word.slice(1);
  const [text, good] = n === group.length ? [n > 1 ? `${n} different ${word}s` : `${Word} ready`, true]
    : n ? [`${n} of ${group.length} have their own ${word}`, false]
    : !shared ? [`No ${word}`, false]
    : group.length > 1 ? [`Same ${word} for all`, false] : [`${Word} ready`, true];
  return h('span', { class: `tag ${good ? 'good' : 'warn'}` }, text);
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
      kitTag(group, 'caption', x => x.ownCaption, kit.captionId),
      kitTag(group, 'cover', x => x.ownThumb, kit.thumb),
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
      picture(x.ownThumb ? thumbUrl(x.ownThumb) : previewUrl(x), h('span', { class: 'box' }, icon('check')), h('span', { class: 'name' }, name)),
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
        h('span', {}, c === 'loading' ? 'Checking…' : [info && `${Math.round(info.duration)}s`, mb(x.size), ].filter(Boolean).join(', ')),
        ...(x.used ? [h('span', {}, x.used.status === 'posted' ? `Posted ${when(x.used.published_at)}` : 'In the queue')] : []),
        ...(broken(x) ? c.errors.map(e => h('span', { class: 'bad' }, e)) : []),
        ...(c && c !== 'loading' && !x.used ? c.warnings.map(e => h('span', { class: 'warn' }, e)) : []));
    }
  }
  renderComposer();
}

// ---- Schedule ----
let composing; // The video the form was last filled for
let looking; // The ticked version whose cover and caption are showing
const capFile = x => x.ownCaption ?? view.kits[x.base].captionId;
const capKey = x => x.ownCaption ? x.id : x.base; // Versions without a caption file of their own share one text
const capText = x => drafts.get(capKey(x)) ?? captions.get(capFile(x))?.caption ?? '';
const coverSrc = x => { const t = view.kits[x.base].thumb; return x.ownThumb ? thumbUrl(x.ownThumb) : t && !t.errors.length ? thumbUrl(t.id) : ''; };
const short = x => x.version ? `Version ${x.version}` : x.name.replace(/\.[^.]+$/, '');
const timing = () => document.querySelector('[name=timing]:checked').value;

function renderJump() {
  const n = chosen().length;
  $('jump').hidden = !n || $('reels').hidden || document.body.classList.contains('step2');
  $('jump').textContent = `${plural(n, 'reel')} selected. Set caption and time`;
}
new IntersectionObserver(([e]) => { $('jump').classList.toggle('there', e.isIntersecting); }, { rootMargin: '0px 0px -35% 0px' }).observe($('composer'));
$('jump').onclick = () => phone.matches ? showTab('reels=caption') : $('composer').scrollIntoView({ behavior: 'smooth' });
$('c-back').onclick = () => showTab('reels');

function renderComposer() {
  const list = chosen(), base = list[0]?.base;
  renderJump();
  $('composer-empty').hidden = list.length > 0;
  $('form').hidden = !list.length;
  if (!list.length) { composing = undefined; if (here().arg === 'caption') showTab('reels'); return; }

  list.sort((a, b) => (a.version ?? 999) - (b.version ?? 999));
  const kit = view.kits[base], box = $('caption');
  for (const id of new Set(list.map(capFile))) if (id && !captions.get(id)) {
    const v = view;
    captions.set(id, 'loading');
    api(`caption?id=${encodeURIComponent(id)}`).catch(e => ({ caption: '', errors: [e.message] }))
      .then(r => { if (view === v) { captions.set(id, r); renderComposer(); } });
  }
  const x = list.find(v => v.id === looking) ?? list[0], c = captions.get(capFile(x));
  looking = x.id;
  if (composing !== base) {
    composing = base;
    $('result').replaceChildren();
    if (!$('start').value || $('start').value < toInput(Date.now() + 16 * 60_000)) {
      $('start').value = toInput(nextStart && nextStart > Date.now() + 16 * 60_000 ? nextStart : Math.ceil((Date.now() + 30 * 60_000) / 900_000) * 900_000);
    }
  }
  const text = capText(x), sharing = list.filter(v => capKey(v) === capKey(x));
  $('cap-label').textContent = list.length === 1 ? 'Caption' : sharing.length === list.length ? 'Caption for all' : sharing.length > 1 ? `Caption for ${sharing.length} versions` : `Caption for ${short(x).toLowerCase()}`;
  const seen = JSON.stringify(list.map(v => [v.id, coverSrc(v)]));
  if ($('strip').dataset.seen !== seen) {
    $('strip').dataset.seen = seen;
    $('strip').replaceChildren(...list.map(v => h('li', {}, h('button', { type: 'button', id: `look-${v.id}`, 'aria-label': short(v), onclick: () => { looking = v.id; renderComposer(); } },
      coverSrc(v) && h('img', { src: coverSrc(v), alt: '' }), h('span', {}, String(v.version ?? '?'))))));
  }
  $('strip').hidden = list.length < 2;
  for (const v of list) $(`look-${v.id}`).setAttribute('aria-pressed', String(v === x));
  if (box.value !== text) box.value = text;
  box.placeholder = c === 'loading' ? 'Loading the caption…' : 'Write the caption here';
  $('cap-count').textContent = `${text.length}/2200`;
  $('cap-count').className = text.length > 2200 ? 'num bad' : 'num';

  $('c-title').textContent = title(base);
  const nTrial = list.filter(x => trials.has(x.id)).length;
  $('c-count').textContent = `${plural(list.length, 'reel')}${nTrial ? `, ${nTrial} as trial` : ''}`;
  const src = coverSrc(x);
  if ($('cover').dataset.src !== src) {
    $('cover').dataset.src = src;
    $('cover').replaceChildren(src ? h('img', { src, alt: 'Cover' }) : 'No cover yet');
  }
  const without = list.filter(v => !v.ownThumb).length;
  $('make').textContent = !without ? (list.length > 1 ? 'Remake thumbnails' : 'Remake thumbnail') : without > 1 ? `Make ${without} thumbnails` : 'Make thumbnail';
  $('kit-notes').replaceChildren(...[
    !src && !kit.thumb && h('p', { class: 'warn' }, 'No thumbnail yet. Make one before you schedule it.'),
    repeats(list, coverSrc, 'cover'), repeats(list, v => capText(v).trim(), 'caption'),
    ...(x.ownThumb ? [] : kit.thumb?.errors ?? []).map(e => h('p', { class: 'warn' }, `${e} It won't be used.`)),
    ...(x.ownThumb ? [] : kit.thumb?.warnings ?? []).map(e => h('p', { class: 'warn' }, e)),
    ...(drafts.has(capKey(x)) ? [] : c?.errors ?? []).map(e => h('p', { class: 'bad' }, e))].filter(Boolean));

  const peak = timing() === 'peak', gap = Number($('gap').value), first = $('start').value;
  $('gap-box').hidden = peak;
  $('start-label').textContent = peak ? 'Starting from (Spanish time)' : 'First post (Spanish time)';
  $('when-note').textContent = peak ? 'Uses the next free slots at 16:00, 18:00, 20:00, 22:00 and 00:00.'
    : list.length > 1 && gap > 0 && first ? `${first.slice(11)} first, then one every ${plural(gap, 'minute')}. All ${list.length} take ${plural((list.length - 1) * gap, 'minute')}.` : '';

  const loading = list.some(v => checks.get(v.id) === 'loading' || captions.get(capFile(v)) === 'loading'), blank = list.find(v => !capText(v).trim());
  $('go').disabled = Boolean(loading || blank);
  $('go').textContent = loading ? 'Checking the videos…' : blank ? (capKey(blank) === base ? 'Add a caption first' : `${short(blank)} needs a caption`) : `Schedule ${plural(list.length, 'reel')}${state?.dry ? ' (practice)' : ''}`;
  const fits = list.filter(v => coverSrc(v) && !checks.get(v.id)?.facebook?.length), long = list.map(v => checks.get(v.id)?.facebook?.[0]).find(Boolean);
  const [fb, bad] = kit.onFacebook ? ['Facebook already has this video.']
    : !fits.length ? [`Not going to Facebook: ${long ?? 'it needs a thumbnail'}.`, true]
    : [list.length > 1 ? '1 hour after the last post, the version with the most views also goes to Facebook.' : 'It also goes to Facebook, 1 hour after Instagram.'];
  $('summary').textContent = state?.youtube.auto ? `${fb} YouTube gets the best version too, at the same time, unless it already has this video.` : fb;
  $('summary').className = bad ? 'hint warn' : 'hint';
}

/** Instagram should never get the same cover or text twice for one video. */
function repeats(list, of, word) {
  const groups = Map.groupBy(list.filter(of), of);
  const same = [...groups.values()].filter(g => g.length > 1).flat();
  return same.length > 0 && h('p', { class: 'warn' }, same.length === list.length ? `All ${list.length} versions have the same ${word}.` : `Same ${word} on versions ${same.map(v => v.version ?? '?').join(', ')}.`);
}
$('caption').oninput = e => { const x = chosen().find(v => v.id === looking); if (x) drafts.set(capKey(x), e.target.value); renderComposer(); };
$('make').onclick = async () => {
  const list = chosen().sort((a, b) => (a.version ?? 999) - (b.version ?? 999)), todo = list.some(x => !x.ownThumb) ? list.filter(x => !x.ownThumb) : list;
  try {
    const { openMaker } = await import('/upload/maker.js');
    openMaker({
      title: title(list[0].base), h, api, canSave: () => state?.canSave, videos: todo.map(x => ({ id: x.id, label: short(x), version: x.version })), source: (v1Of(list[0].base) ?? list[0]).id,
      saved: (id, thumb) => { const x = view?.videos.find(v => v.id === id); if (x) { x.ownThumb = thumb; renderFolder(); } },
    });
  } catch (err) { toast(err.message); }
};
$('clear').onclick = () => { picks.clear(); renderPicks(); };
$('gap').value = 1;
for (const el of [$('gap'), $('start'), ...document.querySelectorAll('[name=timing]')]) el.oninput = renderComposer;

$('form').onsubmit = async e => {
  e.preventDefault();
  const body = {
    folderId: path.at(-1).id, startAt: $('start').value, gapMinutes: Number($('gap').value), peak: timing() === 'peak', autoShift: $('shift').checked,
    items: chosen().map(x => ({ fileId: x.id, trial: trials.has(x.id), caption: capText(x) })),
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
  for (const x of chosen()) drafts.delete(capKey(x));
  picks.clear(); trials.clear(); $('start').value = '';
  toast(`Scheduled ${plural(r.count, 'reel')}: ${when(r.first)}${r.count > 1 ? ` to ${when(r.last)}` : ''}, Spanish time.${r.facebook ? ` ${r.facebook}` : ''}`);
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

const PLATFORM = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' };
function postRow(p) {
  const [label, tone] = STATUS[p.status];
  const detail = p.status === 'waiting' ? '1 hour after the last Instagram post'
    : p.status === 'preparing' ? 'being processed' : p.status === 'ready' ? 'ready to go' : '';
  const at = p.published_at ?? p.due_at;
  const canMove = ['scheduled', 'preparing', 'ready', 'failed', 'blocked'].includes(p.status);
  return h('li', { class: 'post' },
    h('time', { class: 'num' }, at ? when(at) : ''),
    h('div', {},
      h('span', {}, `${PLATFORM[p.platform]}: ${p.status === 'waiting' ? 'the version with the most views' : p.file_name}${p.trial ? ' (trial)' : ''}`),
      h('small', {}, h('span', { class: `status ${tone}` }, label), detail && `, ${detail}`, p.views != null ? `, ${p.views.toLocaleString('en-GB')} views` : p.likes != null && `, ${p.likes.toLocaleString('en-GB')} likes and comments`,
        p.permalink && ' ', p.permalink && h('a', { href: p.permalink, target: '_blank', rel: 'noreferrer' }, 'Open')),
      p.error && p.status !== 'posted' && h('small', { class: 'bad' }, p.error),
      p.note && h('small', { class: 'warn' }, p.note)),
    h('div', { class: 'acts' },
      p.platform !== 'youtube' && p.status === 'posted' && state.youtube.channel && !state.posts.some(x => x.batch_id === p.batch_id && x.platform === 'youtube' && !['failed', 'cancelled', 'skipped', 'blocked'].includes(x.status))
        && h('button', { class: 'link', onclick: () => ask({
          text: `Post ${p.file_name} on YouTube now? It goes public on ${state.youtube.channel}.`, ok: 'Post on YouTube',
          onOk: async () => { await api('youtube-now', { id: p.id }); await refresh(); toast('On its way to YouTube. This takes a few minutes.'); },
        }) }, 'Post on YouTube'),
      canMove && h('button', { class: 'link', onclick: () => ask({
        text: p.file_name, ok: ['failed', 'blocked'].includes(p.status) ? 'Try again then' : 'Move', time: toInput(Math.max(p.due_at ?? 0, Date.now() + 20 * 60_000)),
        onOk: async at => { await api('retime', { id: p.id, at }); await refresh(); },
      }) }, ['failed', 'blocked'].includes(p.status) ? 'Retry' : 'Change time'),
      OPEN.includes(p.status) && h('button', { class: 'link', onclick: () => ask({
        text: `Cancel ${p.file_name} on ${PLATFORM[p.platform]}?`, ok: 'Cancel post',
        onOk: async () => { await api('cancel', { id: p.id }); await refresh(); },
      }) }, 'Cancel')));
}

let lastState = '';
async function refresh() {
  const s = await api('state');
  if (state && s.build !== state.build && !document.hidden && !picks.size && !document.querySelector('dialog[open]')) return location.reload(); // A newer version of the app is out
  tick();
  const same = JSON.stringify({ ...s, now: 0 });
  if (same === lastState) return; // Keeps focus and scroll where they are
  lastState = same; state = s;
  $('loading')?.remove();
  if (s.driveError) drive = { error: s.driveError };
  renderConns();

  $('usage').textContent = `Last 24 hours: Instagram ${s.usage.instagram.join('/')}, Facebook ${s.usage.facebook.join('/')}, YouTube ${s.usage.youtube.join('/')}`;
  $('banners').replaceChildren(...[
    s.paused && h('div', { class: 'banner stop' }, h('p', {}, `The queue is stopped. ${s.paused}`), h('button', { class: 'btn small', onclick: resume }, 'Check and resume')),
    (!s.drive || s.driveError) && h('div', { class: 'banner stop' }, h('p', {}, s.driveError ?? 'Google Drive is not connected.'), h('a', { class: 'btn small', href: '/upload/oauth/google/start' }, 'Connect Google Drive')),
    s.youtube.error && h('div', { class: 'banner stop' }, h('p', {}, s.youtube.error), h('a', { class: 'btn small', href: '/upload/oauth/youtube/start' }, 'Connect YouTube')),
    !s.meta && !s.dry && h('div', { class: 'banner stop' }, h('p', {}, 'Instagram and Facebook are not connected, so nothing can be posted.')),
    s.dry && h('div', { class: 'banner' }, h('p', {}, 'Practice mode: you can schedule, but nothing is sent to Instagram, Facebook or YouTube.')),
  ].filter(Boolean));

  const groups = byVideo();
  renderHome(); renderNews();
  if (here().name === 'video') renderVideo(here().arg);
  // Newest first, for the videos and for the posts inside each one. A post without a time yet (Facebook, YouTube) comes after the rest, so it is the newest.
  const time = p => p.published_at ?? p.due_at ?? Infinity, last = g => Math.max(...g.map(p => p.published_at ?? p.due_at ?? 0));
  const sorted = [...groups.values()].map(g => [...g].reverse().sort((a, b) => (time(a) === time(b) ? 0 : time(b) - time(a)))).sort((a, b) => last(b) - last(a)), left = s.posts.filter(p => OPEN.includes(p.status)).length;
  $('queue-count').hidden = !left;
  $('queue-count').textContent = left;
  $('queue').replaceChildren(...(sorted.length ? sorted.map(g => h('div', { class: 'group' },
    h('div', { class: 'head' }, h('h2', {}, h('a', { href: `#video=${g[0].batch_id}` }, g[0].video_name)),
      g.filter(p => OPEN.includes(p.status)).length > 1 && h('button', { class: 'btn small', onclick: () => ask({
        text: `Cancel everything left for ${g[0].video_name}?`, ok: 'Cancel all',
        onOk: async () => { await api('cancel-batch', { id: g[0].batch_id }); await refresh(); },
      }) }, 'Cancel all')),
    h('ul', {}, g.map(postRow)))) : [h('div', { class: 'empty' }, icon('calendar'), h('h2', {}, 'Nothing scheduled yet'), h('p', {}, 'Tick some reels and set a time. They show up here.'),
      h('button', { class: 'btn primary', onclick: () => showTab('reels') }, 'Pick reels'))]));

  // The next video defaults to starting one gap after the last one in the queue
  const due = s.posts.filter(p => p.platform === 'instagram' && OPEN.includes(p.status)).map(p => p.due_at);
  nextStart = due.length ? Math.max(...due) + 60_000 : null;

  $('log').replaceChildren(...(s.events.length ? s.events.map(e => h('li', { class: e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : '' }, h('time', { class: 'dim' }, when(e.at)), h('span', {}, e.message)))
    : [h('li', {}, 'Nothing has happened yet.')]));
}

/** "AMG 3 RE.mp4" is version 3 of AMG, a repost. Posts are grouped by this and not by batch: one YouTube batch holds many videos. */
function nameOf(p) {
  const file = p.file_name.replace(/\.[^.]+$/, ''), m = file.match(/^(.*\S)\s+(\d+)(?:\s+(\D+))?$/), end = m?.[3]?.trim() ?? '';
  const repost = /^re$/i.test(end);
  return { name: m ? `${m[1]}${end && !repost ? ` ${end}` : ''}` : file, n: m ? Number(m[2]) : null, repost };
}
const byName = () => {
  const m = new Map();
  for (const p of state.posts) { const { name, repost } = nameOf(p), key = encodeURIComponent(`${name}${repost ? ' RE' : ''}`); m.set(key, [...(m.get(key) ?? []), p]); }
  return m;
};
const byVideo = () => { const m = new Map(); for (const p of state.posts) m.set(p.batch_id, [...(m.get(p.batch_id) ?? []), p]); return m; };

// ---- Home: is everything fine, what is next, what needs you ----
const FAILED = ['failed', 'blocked'], ON_WAY = ['scheduled', 'preparing', 'ready', 'publishing'];
const timeOnly = spain({ hour: '2-digit', minute: '2-digit' }), dayOnly = spain({ weekday: 'short', day: 'numeric', month: 'short' });
const soon = ms => toInput(ms).slice(0, 10) === toInput(Date.now()).slice(0, 10) ? timeOnly.format(ms) : `${dayOnly.format(ms)} ${timeOnly.format(ms)}`;
const verNo = p => p.version ?? nameOf(p).n;
const ver = p => verNo(p) != null ? `Version ${verNo(p)}` : p.file_name.replace(/\.[^.]+$/, '');
function until(ms) {
  const m = Math.ceil((ms - Date.now()) / 60_000);
  return m <= 0 ? 'now' : m < 60 ? `in ${m} min` : m < 1440 ? `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `in ${plural(Math.round(m / 1440), 'day')}`;
}
function tick() { for (const el of document.querySelectorAll('[data-until]')) el.textContent = until(Number(el.dataset.until)); }

const hidden = new Set(JSON.parse(localStorage.getItem('dismissed') ?? '[]'));
/** Failed, and nothing took its place since. */
const needsYou = () => state.posts.filter(p => FAILED.includes(p.status) && !hidden.has(`${p.id} ${p.due_at}`)
  && !state.posts.some(o => o !== p && o.platform === p.platform && (p.platform === 'instagram' || !state.posts.some(x => x.batch_id === p.batch_id && x.platform === 'instagram') ? o.file_name === p.file_name : o.batch_id === p.batch_id) && [...ON_WAY, 'posted'].includes(o.status)));

/** One line per platform: "Instagram 5 of 12". */
function platformLine(g, platform) {
  const all = g.filter(p => p.platform === platform && !['cancelled', 'skipped'].includes(p.status));
  if (!all.length) return false;
  const live = all.filter(p => p.status === 'posted').length, bad = all.filter(p => FAILED.includes(p.status)).length;
  const [tone, text] = bad ? ['bad', all.length > 1 ? `${live} of ${all.length}, ${bad} failed` : 'failed'] : live === all.length ? ['good', all.length > 1 ? `${live} live` : 'live'] : ['', all.length > 1 ? `${live} of ${all.length}` : all[0].status === 'waiting' ? 'waits for the best' : all[0].status === 'publishing' ? 'posting' : 'on its way'];
  return h('span', { class: `chip ${tone}` }, h('b', {}, PLATFORM[platform]), ` ${text}`);
}
const order = g => g.filter(p => p.platform === 'instagram' && p.status !== 'cancelled').sort((a, b) => (a.due_at ?? 0) - (b.due_at ?? 0));
function progress(g) {
  const ig = order(g), n = ig.filter(p => p.status === 'posted').length;
  return ig.length > 0 && h('div', { class: 'steps', role: 'img', 'aria-label': `${n} of ${ig.length} live on Instagram` }, ig.map(p => h('i', { class: p.status === 'posted' ? 'good' : FAILED.includes(p.status) ? 'bad' : p.status === 'publishing' ? 'now' : '' })));
}
function headline(g) {
  const next = g.filter(p => ON_WAY.includes(p.status)).sort((a, b) => a.due_at - b.due_at)[0];
  if (next) return next.due_at > Date.now() ? [`${next.platform === 'instagram' ? ver(next) : PLATFORM[next.platform]} at ${soon(next.due_at)}`] : [`${next.platform === 'instagram' ? ver(next) : PLATFORM[next.platform]} is going out now`];
  const last = Math.max(...g.map(p => p.published_at ?? 0));
  if (g.some(p => p.status === 'waiting') && last) return [`The best one goes on at ${soon(last + 3_600_000)}`];
  if (g.some(p => p.status === 'waiting')) return ['Picks the best one after Instagram'];
  return [last ? `Done at ${soon(last)}` : g.every(p => ['cancelled', 'skipped'].includes(p.status)) ? 'Cancelled' : 'Nothing went out'];
}
const face = g => { const t = order(g).find(p => p.thumb)?.thumb ?? g.find(p => p.thumb)?.thumb; return t ? picture(thumbUrl(t)) : h('span', { class: 'pic' }, icon('film')); };
const homeShow = { platform: '', kind: '', day: '' }; // '' is everything, and for the day it is today
const KINDS = { new: 'New', repost: 'Reposts' }, unfolded = new Set();
const dayOf = p => { const t = p.published_at ?? p.due_at; return t ? toInput(t).slice(0, 10) : ''; };
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayName = (day, today) => day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : day === addDays(today, -1) ? 'Yesterday' : dayOnly.format(Date.parse(`${day}T12:00Z`));
const kindOf = p => nameOf(p).repost ? 'repost' : 'new';
function goDay(day) { homeShow.day = day === toInput(Date.now()).slice(0, 10) ? '' : day; renderHome(); scrollTo(0, 0); }
/** The calendar button at the top: Home, with the date picker open. */
function openCalendar() {
  showTab('home'); route();
  const input = $('home-day');
  if (!input) return;
  try { input.showPicker(); } catch { input.focus(); }
}

/** One video on one day: "YouTube 12:20", or "Instagram 3 of 12" when several versions go out. */
function dayCard({ key, all, g }) {
  const next = g.filter(p => ON_WAY.includes(p.status)).sort((a, b) => a.due_at - b.due_at)[0], one = g.length === 1 && ver(g[0]);
  return h('a', { class: 'card vid', href: `#video=${key}` }, face(g.some(p => p.thumb) ? g : all),
    h('div', {}, h('h3', {}, nameOf(g[0]).name), h('p', { class: 'dim num' }, one || plural(g.length, 'post'), next && !one ? `, next ${timeOnly.format(next.due_at)}` : ''),
      h('div', { class: 'chips' }, Object.keys(PLATFORM).map(name => {
        const some = g.filter(p => p.platform === name);
        if (some.length !== 1) return platformLine(g, name);
        const [p] = some, bad = FAILED.includes(p.status);
        return h('span', { class: `chip ${p.status === 'posted' ? 'good' : bad ? 'bad' : ''}` }, h('b', {}, PLATFORM[name]), ` ${bad ? 'failed' : p.status === 'publishing' ? 'posting' : `${p.status === 'posted' ? 'live ' : ''}${timeOnly.format(p.published_at ?? p.due_at)}`}`);
      }))), icon('next'));
}
/** Posts as one card per video: what comes next on top, then what is live, newest first. */
function cards(posts, videos) {
  const m = new Map();
  for (const p of posts) { const { name, repost } = nameOf(p), key = encodeURIComponent(`${name}${repost ? ' RE' : ''}`); m.set(key, [...(m.get(key) ?? []), p]); }
  const due = g => Math.min(...g.filter(p => ON_WAY.includes(p.status)).map(p => p.due_at)), last = g => Math.max(...g.map(p => p.published_at ?? p.due_at));
  return [...m].map(([key, g]) => ({ key, g, all: videos.get(key) })).sort((a, b) => due(a.g) === due(b.g) ? last(b.g) - last(a.g) : due(a.g) - due(b.g));
}
/** Reposts sit in one card that opens, so they never bury the new videos. */
function fold(id, posts, list) {
  const next = posts.filter(p => ON_WAY.includes(p.status)).sort((a, b) => a.due_at - b.due_at)[0], live = posts.filter(p => p.status === 'posted').length;
  return h('details', { class: 'fold', open: unfolded.has(id) || homeShow.kind === 'repost', ontoggle: e => { if (homeShow.kind !== 'repost') unfolded[e.target.open ? 'add' : 'delete'](id); } },
    h('summary', { class: 'card' }, h('div', {}, h('h3', { class: 'num' }, plural(posts.length, 'repost')),
      h('p', { class: 'dim num' }, [`from ${plural(list.length, 'video')}`, live > 0 && `${live} live`, next && `next ${timeOnly.format(next.due_at)}`].filter(Boolean).join(', '))), icon('down')),
    h('div', {}, list.map(dayCard)));
}

function renderHome() {
  const { platform, kind } = homeShow, bad = needsYou(), videos = byName();
  const today = toInput(Date.now()).slice(0, 10), day = homeShow.day || today, isToday = day === today;
  const mine = state.posts.filter(p => (!platform || p.platform === platform) && !['cancelled', 'skipped'].includes(p.status)), shown = mine.filter(p => !kind || kindOf(p) === kind);
  const onDay = mine.filter(p => dayOf(p) === day), next = shown.filter(p => ON_WAY.includes(p.status)).sort((a, b) => a.due_at - b.due_at)[0];
  const live = shown.filter(p => p.status === 'posted' && p.published_at > Date.now() - 86_400_000).length, waits = shown.filter(p => p.status === 'waiting').length;
  const pick = (key, value, ...label) => h('button', { type: 'button', 'aria-pressed': String(homeShow[key] === value), onclick: () => {
    homeShow[key] = value; renderHome();
    $('home').querySelector(`[data-filter=${key}] [aria-pressed=true]`)?.focus({ preventScroll: true });
  } }, label);
  const count = k => h('small', { class: 'num' }, String(onDay.filter(p => !k || kindOf(p) === k).length));
  const split = (id, posts) => ['new', 'repost'].filter(k => !kind || k === kind).flatMap(k => {
    const some = posts.filter(p => kindOf(p) === k), list = cards(some, videos);
    return !some.length ? [] : k === 'repost' ? [fold(id, some, list)] : list.map(dayCard);
  });
  const later = new Map(), first = addDays(today, -3);
  for (const p of shown) { const d = dayOf(p); if (d > day && ON_WAY.includes(p.status)) later.set(d, [...(later.get(d) ?? []), p]); }
  const before = isToday ? shown.filter(p => p.status === 'posted' && dayOf(p) < today && dayOf(p) >= first) : [], list = split('day', onDay);

  const status = state.paused ? h('div', { class: 'hero bad' }, h('p', {}, 'Posting has stopped'), h('h2', {}, 'Nothing goes out until this is fixed'), h('small', {}, state.paused))
    : bad.length ? h('div', { class: 'hero bad' }, h('p', {}, 'Needs you'), h('h2', {}, bad.length === 1 ? '1 post didn\'t go out' : `${bad.length} posts didn't go out`), h('small', {}, 'See why below, and try again with one tap.'))
    : next ? h('p', { class: 'calm num' }, icon('check'), h('span', {}, `Next: ${nameOf(next).name}, ${ver(next).toLowerCase()} on ${PLATFORM[next.platform]}, `, h('b', { 'data-until': next.due_at }, until(next.due_at))))
    : waits ? h('p', { class: 'calm' }, icon('check'), 'Facebook gets the best version once Instagram is done')
    : h('p', { class: 'calm' }, live > 0 && icon('check'), live ? `${plural(live, 'post')} live in the last 24 hours` : 'Nothing is scheduled');
  $('home').replaceChildren(...[
    status, setupCard(),
    bad.length > 0 && h('section', {}, h('h2', { class: 'sub' }, 'Didn\'t go out'), h('ul', { class: 'card fails' }, bad.map(p => h('li', {}, icon('alert'),
      h('div', {}, h('h3', {}, `${nameOf(p).name}, ${ver(p).toLowerCase()}`), h('p', { class: 'dim' }, `${PLATFORM[p.platform]}, ${when(p.due_at)}`), h('p', {}, p.error),
        h('div', { class: 'acts' }, h('button', { class: 'btn small primary', onclick: () => retry(p) }, 'Try again'),
          h('button', { class: 'btn small', onclick: () => { hidden.add(`${p.id} ${p.due_at}`); localStorage.setItem('dismissed', JSON.stringify([...hidden].slice(-200))); renderHome(); } }, 'Dismiss'))))))),
    h('div', { class: 'day' },
      h('button', { class: 'btn', type: 'button', 'aria-label': 'Day before', disabled: day <= first, onclick: () => goDay(addDays(day, -1)) }, icon('back')),
      h('label', {}, h('b', {}, dayName(day, today)), h('span', { class: 'dim num' }, isToday || dayName(day, today) !== dayOnly.format(Date.parse(`${day}T12:00Z`)) ? dayOnly.format(Date.parse(`${day}T12:00Z`)) : plural(onDay.length, 'post')),
        h('input', { type: 'date', id: 'home-day', 'aria-label': 'Go to a day', value: day, min: first, onclick: e => { try { e.target.showPicker(); } catch { /* The browser opens it by itself */ } }, onchange: e => goDay(e.target.value || today) })),
      h('button', { class: 'btn', type: 'button', 'aria-label': 'Day after', onclick: () => goDay(addDays(day, 1)) }, icon('next')),
      !isToday && h('button', { class: 'btn', type: 'button', onclick: () => goDay(today) }, 'Today')),
    h('div', { class: 'filters' },
      h('div', { class: 'seg', 'data-filter': 'platform', role: 'group', 'aria-label': 'Platform' }, pick('platform', '', 'All'), Object.keys(PLATFORM).map(p => pick('platform', p, PLATFORM[p]))),
      h('div', { class: 'idea-filter', 'data-filter': 'kind', role: 'group', 'aria-label': 'New or repost' }, pick('kind', '', 'All posts ', count('')), Object.keys(KINDS).map(k => pick('kind', k, `${KINDS[k]} `, count(k))))),
    h('section', { 'aria-label': dayName(day, today) }, list.length ? list : h('div', { class: 'card empty' }, day < today ? 'Nothing went out this day.' : 'Nothing planned for this day.')),
    later.size > 0 && h('section', {}, h('h2', { class: 'sub' }, 'Coming up'), h('ul', { class: 'card days' }, [...later].sort(([a], [b]) => a < b ? -1 : 1).map(([d, posts]) => {
      const re = posts.filter(p => kindOf(p) === 'repost').length, fresh = posts.length - re;
      return h('li', {}, h('button', { type: 'button', onclick: () => goDay(d) }, h('b', {}, dayName(d, today)), h('span', { class: 'dim num' }, [fresh > 0 && `${fresh} new`, re > 0 && plural(re, 'repost')].filter(Boolean).join(', ')), icon('next')));
    }))),
    waits > 0 && next && (!platform || platform === 'facebook') && h('p', { class: 'dim' }, `${plural(waits, 'video')} will also go on Facebook, once the best version is known.`),
    before.length > 0 && h('section', {}, h('h2', { class: 'sub' }, 'Last 3 days'), split('before', before)),
    state.posts.some(p => OPEN.includes(p.status)) ? h('button', { class: 'btn big', onclick: () => showTab('queue') }, 'See the whole queue') : h('button', { class: 'btn big primary', onclick: () => showTab('reels') }, 'Schedule reels'),
  ].flat().filter(Boolean));
}
const retry = p => ask({
  text: `${p.file_name} on ${PLATFORM[p.platform]}`, ok: 'Try again then', time: toInput(Date.now() + 20 * 60_000),
  onOk: async t => { await api('retime', { id: p.id, at: t }); await refresh(); toast(`Trying again at ${t.slice(11)}.`); },
});

/** The version doing best on Instagram right now. Facebook and YouTube got the best one of an hour after posting, which can be another. */
function best(ig) {
  const live = ig.filter(p => p.status === 'posted'), by = live.some(p => p.views != null) ? 'views' : 'likes';
  const top = [...live].sort((x, y) => (y[by] ?? 0) - (x[by] ?? 0))[0];
  return live.length > 1 && top[by] > 0 ? top : null;
}
const score = p => p.views != null ? `${p.views.toLocaleString('en-GB')} views` : p.likes != null ? `${p.likes.toLocaleString('en-GB')} likes and comments` : '';
/** The Facebook and YouTube posts of this same version. */
const twins = (g, p) => g.filter(o => o !== p && o.platform !== 'instagram' && o.file_name === p.file_name && !['waiting', 'cancelled', 'skipped'].includes(o.status));

const postCaptions = new Map();
async function loadCaption(id) {
  if (!postCaptions.has(id)) postCaptions.set(id, (await api(`post-caption?id=${id}`)).caption);
  return postCaptions.get(id);
}
async function copyCaption(id) {
  try {
    const text = postCaptions.get(id) ?? await loadCaption(id);
    try { await navigator.clipboard.writeText(text); toast('Caption copied.'); }
    catch { ask({ body: [h('p', {}, 'Hold the text to copy it:'), h('p', { class: 'wrap lines' }, text)] }); }
  } catch (err) { toast(err.message); }
}

/** #video=ID: the versions in short. #video=ID/POST: one version. This is what a notification opens. */
function renderVideo(arg) {
  const [id, post] = arg.split('/'), named = state ? byName().get(id) : null, g = named ?? (state ? byVideo().get(id) : null); // A notification names the batch, Home the video
  const back = { home: 'Home', queue: 'Queue', log: 'Updates', reels: 'Reels', ideas: 'Ideas' }[from], name = named ? nameOf(named[0]).name : g?.[0].video_name ?? 'Video';
  const trail = (...steps) => h('nav', { class: 'trail', 'aria-label': 'You are here' }, h('button', { class: 'link', onclick: () => showTab(from) }, back),
    steps.flatMap((t, i) => [icon('next'), i < steps.length - 1 ? h('button', { class: 'link', onclick: () => showTab(`video=${id}`) }, t) : h('span', { 'aria-current': 'page' }, t)]));
  if (!g) return $('video').replaceChildren(trail(name), h('div', { class: 'card empty' }, state ? 'This video is older than 3 days, so it is no longer in the list.' : 'Loading…'));
  const ig = g.filter(p => p.platform === 'instagram').sort((x, y) => (verNo(x) ?? 0) - (verNo(y) ?? 0) || (x.due_at ?? 0) - (y.due_at ?? 0)), top = best(ig);

  const one = g.find(p => p.id === post);
  if (one) {
    loadCaption(one.id).catch(() => {}); // Ready before the tap: an iPhone only lets a page copy right when you tap
    const all = [one, ...twins(g, one)];
    return $('video').replaceChildren(...[
      trail(name, ver(one)),
      h('div', { class: 'card one' }, one.thumb ? picture(thumbUrl(one.thumb)) : h('span', { class: 'pic' }, icon('film')),
        h('h2', {}, ver(one)), one === top && h('span', { class: 'chip best' }, 'Best on Instagram'), score(one) && h('p', { class: 'dim num' }, score(one)),
        all.filter(p => p.permalink).map(p => h('a', { class: `btn big ${p === one ? 'primary' : ''}`, href: p.permalink, target: '_blank', rel: 'noreferrer' }, `Open on ${PLATFORM[p.platform]}`)),
        one.video && h('a', { class: 'btn big', href: `https://drive.google.com/file/d/${encodeURIComponent(one.video)}/view`, target: '_blank', rel: 'noreferrer' }, 'Open in Google Drive'),
        h('button', { class: 'btn big', onclick: () => copyCaption(one.id) }, 'Copy caption')),
      h('ul', { class: 'card list' }, all.map(postRow))].filter(Boolean));
  }

  const row = p => {
    const [label, tone] = STATUS[p.status], went = twins(g, p);
    return h('li', {}, h('a', { class: `ver ${p === top ? 'lead' : ''}`, href: `#video=${id}/${p.id}` }, p.thumb ? picture(thumbUrl(p.thumb)) : h('span', { class: 'pic' }, icon('film')),
      h('div', {}, h('h3', {}, ver(p)), h('p', { class: 'dim num' }, p.status === 'posted' ? score(p) || `Live since ${soon(p.published_at)}` : [h('span', { class: `status ${tone}` }, label), ON_WAY.includes(p.status) && p.due_at ? `, ${soon(p.due_at)}` : ''])),
      h('div', { class: 'chips' }, p === top && h('span', { class: 'chip best' }, 'Best'), went.map(o => h('span', { class: `chip ${o.status === 'posted' ? 'good' : FAILED.includes(o.status) ? 'bad' : ''}` }, PLATFORM[o.platform]))), icon('next')));
  };
  const shown = new Set(ig.flatMap(p => twins(g, p))), rest = g.filter(p => p.platform !== 'instagram' && !shown.has(p) && !['cancelled', 'skipped'].includes(p.status)), left = g.filter(p => OPEN.includes(p.status));
  $('video').replaceChildren(...[
    trail(name),
    h('button', { class: 'card vid open-vid', 'aria-label': `Close ${name}`, onclick: () => showTab(from) }, face(g), h('div', {}, h('h2', {}, name), h('p', { class: 'dim num' }, headline(g)), progress(g)), icon('down')),
    ig.length > 0 && h('ul', { class: 'card vers' }, [top, ...ig.filter(p => p !== top)].filter(Boolean).map(row)),
    rest.length > 0 && h('ul', { class: 'card list' }, rest.map(postRow)),
    left.length > 1 && h('button', { class: 'btn', onclick: () => ask({ text: `Cancel everything left for ${name}?`, ok: 'Cancel all', onOk: async () => {
      if (named) for (const p of left) await api('cancel', { id: p.id }); // Its batches can hold other videos too
      else await api('cancel-batch', { id });
      await refresh();
    } }) }, 'Cancel everything left'),
  ].filter(Boolean));
}

// ---- Ideas ----
let ideas = null, show = 'All'; // ideas: { link, ideas }
async function loadIdeas() {
  try { ideas = await api('ideas'); renderIdeas(); }
  catch (err) { if (!ideas) $('idea-list').replaceChildren(h('li', { class: 'empty' }, err.message)); }
}
const change = async b => { await api('idea-change', b); await loadIdeas(); };
$('idea-form').onsubmit = async e => {
  e.preventDefault();
  const btn = e.submitter ?? e.target.querySelector('.primary');
  btn.disabled = true;
  try {
    const r = await api('idea', { text: $('idea-text').value });
    $('idea-text').value = ''; show = 'All';
    await loadIdeas(); toast(r.again ? 'You already had this one. It is back at the top.' : 'Saved.');
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; }
};
$('idea-paste').onclick = async () => {
  try { $('idea-text').value = await navigator.clipboard.readText(); } catch { $('idea-text').focus(); return toast('Hold in the box and tap Paste.'); }
  if ($('idea-text').value.trim()) $('idea-form').requestSubmit(); else toast('Nothing is copied yet.');
};
const ideaName = i => i.topic ?? i.title ?? (i.link ? (i.source === 'Link' ? new URL(i.link).hostname.replace(/^www\./, '') : `${i.source} video`) : i.note.split('\n')[0]);
function openIdea(i) {
  const topic = h('input', { maxlength: 120, placeholder: 'Like: Top 3 cars with no tracker' }), note = h('textarea', { rows: 3, maxlength: 5000 });
  topic.value = i.topic ?? ''; note.value = i.note;
  ask({ ok: 'Save', onOk: () => change({ id: i.id, note: note.value, topic: topic.value }), body: [h('div', { class: 'idea-open' },
    i.link && h('p', { class: 'dim' }, i.title ?? `${i.source} video`),
    i.link && h('a', { class: 'btn big', href: i.link, target: '_blank', rel: 'noreferrer' }, `Open ${i.source === 'Link' ? 'link' : `on ${i.source}`}`),
    h('label', {}, 'Video to make', topic),
    i.points && h('div', {}, h('b', {}, 'What theirs says'), h('ul', { class: 'points' }, i.points.split('\n').map(p => h('li', {}, p)))),
    h('label', {}, 'Your note', note),
    h('button', { type: 'button', class: 'link bad', onclick: () => ask({ text: 'Delete this idea? It can\'t be brought back.', ok: 'Delete', onOk: async () => { await api('idea-delete', { id: i.id }); await loadIdeas(); toast('Deleted.'); } }) }, 'Delete idea'))] });
}
function ideaRow(i) {
  const name = ideaName(i), note = i.link || i.topic ? i.note : i.note.split('\n').slice(1).join(' ').trim(), planned = Boolean(i.planned_at);
  const act = (b, said) => () => change({ id: i.id, ...b }).then(() => toast(said), err => toast(err.message));
  return h('li', { class: `idea ${i.done_at ? 'done' : ''}` },
    h('button', { class: 'ver', onclick: () => openIdea(i) }, i.cover ? picture(`/upload/api/idea-cover?id=${i.id}`) : h('span', { class: 'pic' }, icon(i.link ? 'film' : 'pen')),
      h('div', {}, h('h3', {}, name), note && h('p', { class: 'idea-note' }, note), h('p', { class: 'dim num' }, [i.source, i.author, dayOnly.format(i.at)].filter(Boolean).join(', ')))),
    !i.done_at && h('button', { class: 'round plan', 'aria-pressed': String(planned), 'aria-label': `On the roadmap: ${name}`, title: 'Roadmap', onclick: act({ planned: !planned }, planned ? 'Off the roadmap.' : 'On your roadmap.') }, icon('flag')),
    h('button', { class: 'round tick', 'aria-pressed': String(Boolean(i.done_at)), 'aria-label': `Done: ${name}`, title: 'Done', onclick: act({ done: !i.done_at }, i.done_at ? 'Back in your ideas.' : 'Done. You find it under Done.') }, icon('check')));
}
function renderIdeas() {
  const all = ideas.ideas, todo = all.filter(i => !i.done_at), road = todo.filter(i => i.planned_at).sort((x, y) => x.planned_at - y.planned_at), done = all.filter(i => i.done_at);
  const lists = { All: todo, Roadmap: road, ...Object.fromEntries([['Instagram', 'Instagram'], ['TikTok', 'TikTok'], ['YouTube', 'YouTube'], ['Links', 'Link'], ['Notes', 'Note']].map(([k, s]) => [k, todo.filter(i => i.source === s)]).filter(([, l]) => l.length)), ...(done.length ? { Done: done } : {}) };
  if (!lists[show]) show = 'All';
  $('idea-filter').replaceChildren(...(all.length ? Object.keys(lists) : []).map(k => h('button', { type: 'button', 'aria-pressed': String(k === show), onclick: () => { show = k; renderIdeas(); } }, k, k === 'Roadmap' && road.length > 0 && h('small', { class: 'num' }, ` ${road.length}`))));
  $('idea-list').replaceChildren(...(lists[show].length ? lists[show].map(ideaRow) : [h('li', { class: 'empty' }, show === 'Roadmap' ? 'Nothing planned yet. Tap the flag on an idea you want to make.' : 'No ideas yet. Share a reel to Diez Studio, or write one above.')]));
  const works = all.some(i => i.shared), steps = $('idea-share').firstChild;
  if (steps?.dataset.works === String(works)) return; // Leave it open while following the steps
  $('idea-share').replaceChildren(h('details', { class: 'card tech', 'data-works': String(works), open: !works && isIphone },
    h('summary', {}, works ? 'Sharing from other apps is on' : 'Share straight from Instagram and TikTok'),
    h('ol', { class: 'how' },
      h('li', {}, h('button', { type: 'button', class: 'btn small primary', onclick: async () => { try { await navigator.clipboard.writeText(ideas.link); toast('Copied. Now open the Shortcuts app.'); } catch { ask({ body: [h('p', {}, 'Copy this link:'), h('p', { class: 'wrap' }, ideas.link)] }); } } }, 'Copy your share link')),
      h('li', {}, 'Open the Shortcuts app and tap +'),
      h('li', {}, 'Search for "Get Contents of URL" and add it'),
      h('li', {}, 'Tap the i at the bottom, turn on "Show in Share Sheet", tap Done'),
      h('li', {}, 'Tap the blue URL box and paste. Right after it, pick "Shortcut Input" above the keyboard'),
      h('li', {}, 'Tap the name at the top, rename it to Diez Studio, tap Done')),
    h('p', { class: 'dim' }, 'Then in Instagram, TikTok or YouTube: Share, More, Diez Studio. Keep the link to yourself: anyone who has it can add ideas.')));
}

// ---- Updates: the same notices the phone gets ----
const lastSeen = () => Number(localStorage.getItem('seen') ?? 0);
function seenNews() {
  if (!state) return;
  localStorage.setItem('seen', String(state.notices[0]?.id ?? 0));
  $('news-count').hidden = true;
  navigator.clearAppBadge?.().catch(() => {});
}
function renderNews() {
  const fresh = state.notices.filter(n => n.id > lastSeen() && n.kind !== 'live').length;
  $('news-count').hidden = !fresh; $('news-count').textContent = fresh;
  $('news').replaceChildren(...(state.notices.length ? state.notices.map(n => h('li', {}, h(n.batch_id ? 'a' : 'div', { class: `note ${n.kind}`, href: n.batch_id && `#video=${n.batch_id}` },
    h('span', { class: 'mark' }, icon(n.kind === 'bad' ? 'alert' : n.kind === 'report' ? 'calendar' : 'check')), h('div', {}, h('h3', {}, n.title), h('p', {}, n.body), h('time', { class: 'dim num' }, when(n.at))))))
    : [h('li', { class: 'empty' }, 'What goes live, what fails and the report of each video show up here.')]));
  if (here().name === 'log') seenNews();
}

// ---- Notifications on this phone ----
let worker = null, sub = null, pushInfo = null; // pushInfo: { key, live, devices }
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const bytes = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const keyOf = s => btoa(String.fromCharCode(...new Uint8Array(s.options.applicationServerKey ?? []))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const pushOn = () => Boolean(sub && pushInfo?.devices.some(d => d.endpoint === sub.endpoint));
async function startPhone() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.onmessage = e => { if (e.data?.go) { showTab(e.data.go.slice(1)); refresh().catch(() => {}); } };
    worker = await navigator.serviceWorker.register('/upload/sw.js', { scope: '/upload' }).catch(() => null);
  }
  if (inApp) api('remember', {}).catch(() => {}); // Stay logged in, counted again from today
  pushInfo = await api('push').catch(() => null);
  if (worker && canPush && pushInfo) {
    sub = await worker.pushManager.getSubscription().catch(() => null);
    if (sub && Notification.permission === 'granted' && (!pushOn() || keyOf(sub) !== pushInfo.key)) await signUp().catch(() => { sub = null; }); // The address or the key changed
  }
  renderPhone(); renderHome();
}
async function signUp() {
  if (sub && keyOf(sub) !== pushInfo.key) { await sub.unsubscribe(); sub = null; }
  sub ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(pushInfo.key) });
  const j = sub.toJSON();
  await api('push-on', { endpoint: j.endpoint, ...j.keys, name: isIphone ? 'iPhone' : 'This computer' });
  pushInfo = await api('push');
}
async function turnOn(e) {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    if (await Notification.requestPermission() !== 'granted') throw new Error(isIphone ? 'Notifications are blocked. Open iPhone Settings, Notifications, Diez Studio, and allow them.' : 'Notifications are blocked for this site in your browser.');
    worker ??= await navigator.serviceWorker.register('/upload/sw.js', { scope: '/upload' });
    await new Promise(ok => { const w = worker.installing ?? worker.waiting; if (worker.active || !w) ok(); else w.onstatechange = () => w.state === 'activated' && ok(); });
    await signUp();
    await api('push-test', { endpoint: sub.endpoint });
    toast('Notifications are on. A test is on its way.');
  } catch (err) { ask({ text: err.message }); }
  finally { btn.disabled = false; renderPhone(); renderHome(); }
}
/** On Home until the phone is set up: first install, then notifications. */
function setupCard() {
  if (!pushInfo || pushOn()) return false;
  if (isIphone && !inApp) return h('div', { class: 'card setup' }, h('h2', {}, 'Put this on your home screen'), h('ol', {},
    h('li', {}, 'Tap ', icon('share'), ' Share in Safari'), h('li', {}, 'Choose "Add to Home Screen", then Add'), h('li', {}, 'Open Diez Studio from your home screen and log in once')));
  if (!canPush || !(inApp || phone.matches)) return false;
  return h('div', { class: 'card setup' }, h('h2', {}, 'Turn on notifications'), h('p', { class: 'dim' }, 'One message when a batch is out, and one when something goes wrong.'), h('button', { class: 'btn primary big', onclick: turnOn }, 'Turn on'));
}
function renderPhone() {
  if (!pushInfo) return $('phone').replaceChildren();
  const on = pushOn();
  $('phone').replaceChildren(...[!on && setupCard(), h('details', { class: 'card tech' }, h('summary', {}, `Notifications ${on ? 'are on' : pushInfo.devices.length ? `are on for ${pushInfo.devices.map(d => d.name).join(', ')}` : 'are off'}`),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: pushInfo.live, onchange: async e => {
      try { await api('push-live', { on: e.target.checked }); pushInfo.live = e.target.checked; toast(pushInfo.live ? 'You hear about every live post.' : 'One message per batch, and problems.'); } catch (err) { e.target.checked = pushInfo.live; toast(err.message); }
    } }), h('span', {}, 'Also tell me about every single post. Off: one message per batch, and problems.')),
    h('div', { class: 'acts' }, on && h('button', { class: 'btn small', onclick: () => api('push-test', { endpoint: sub.endpoint }).then(() => toast('A test is on its way.'), err => toast(err.message)) }, 'Send a test'),
      on ? h('button', { class: 'btn small', onclick: turnOff }, 'Turn off here') : canPush && (!isIphone || inApp) && h('button', { class: 'btn small', onclick: turnOn }, 'Turn on here'),
      h('button', { class: 'btn small', onclick: () => ask({ text: 'Log out here? Notifications on this device stop too.', ok: 'Log out', onOk: async () => { if (on) await turnOff(); await api('logout', {}); await fetch('/api/admin/logout', { method: 'POST' }).catch(() => {}); location.reload(); } }) }, 'Log out')))].filter(Boolean));
}
async function turnOff() {
  try { await api('push-off', { endpoint: sub.endpoint }); await sub.unsubscribe(); sub = null; pushInfo = await api('push'); toast('Notifications are off on this device.'); }
  catch (err) { toast(err.message); }
  renderPhone(); renderHome();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) { refresh().catch(() => {}); if (here().name === 'ideas') loadIdeas(); } });

async function loadRoot() {
  try { path = (await api('root')).path; }
  catch (err) { drive = { error: err.message }; renderConns(); $('folder').replaceChildren(h('div', { class: 'card empty bad' }, err.message)); return; }
  await open();
}
async function start() {
  try { await refresh(); } catch (err) { if (!$('login').hidden) return; $('banners').replaceChildren(h('div', { class: 'banner stop' }, err.message)); }
  $('login').hidden = true;
  $('app').hidden = false;
  route();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 20_000);
  if (inApp) document.body.classList.add('app');
  await Promise.all([loadRoot(), checkConns(), startPhone()]);
}
start();
