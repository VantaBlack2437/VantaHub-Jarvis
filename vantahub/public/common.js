/* VantaHub shared client library — used by both the wall display and the control panel. */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/** Tiny safe DOM builder: h('div.cls#id', {attrs, onclick}, child, ...). Text is always textContent (no XSS). */
function h(tag, attrs, ...kids) {
  const m = /^([a-z0-9]+)((?:[.#][\w-]+)*)$/i.exec(tag);
  const el = document.createElement(m ? m[1] : 'div');
  if (m && m[2]) for (const p of m[2].match(/[.#][\w-]+/g)) p[0] === '.' ? el.classList.add(p.slice(1)) : (el.id = p.slice(1));
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
    else if (k === 'class') el.className += ' ' + v;
    else if (k in el && k !== 'list' && k !== 'form') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = k => { if (k == null || k === false) return; if (Array.isArray(k)) k.forEach(add); else el.append(k instanceof Node ? k : document.createTextNode(String(k))); };
  kids.forEach(add);
  return el;
}

/* ───────── dates (always the viewing device's local time) ───────── */
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfWeek = d => addDays(startOfDay(d), -((d.getDay() + 6) % 7)); // Monday
const weekKey = (d = new Date()) => ymd(startOfWeek(d));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_S = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_JP = ['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日'];

/* ───────── numbers ───────── */
const fmtNum = n => (n >= 10000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n)));
function fmtUnit(n, unit) {
  n = Math.round(n);
  if (unit === 'min') { const hh = Math.floor(n / 60), mm = n % 60; return hh ? `${hh}h${mm ? ' ' + mm + 'm' : ''}` : `${mm}m`; }
  return `${fmtNum(n)}${unit && unit !== 'count' ? ' ' + unit : ''}`;
}
function fmtBytes(bps) {
  if (bps == null) return '—';
  if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' MB/s';
  if (bps >= 1e3) return Math.round(bps / 1e3) + ' KB/s';
  return Math.round(bps) + ' B/s';
}
function fmtUptime(sec) {
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600), mm = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${hh}h` : hh ? `${hh}h ${mm}m` : `${mm}m`;
}

/* ───────── activity maths ───────── */
const valueOn = (S, tid, key) => ((S.log[tid] || {})[key] || 0) + ((S.synced[tid] || {})[key] || 0);

/** Grid of weeks → days (Mon..Sun), last column = this week. Future cells have future:true. */
function buildGrid(S, tid, weeks, now = new Date()) {
  const start = addDays(startOfWeek(now), -(weeks - 1) * 7), todayKey = ymd(now);
  const cols = []; const positives = [];
  for (let w = 0; w < weeks; w++) {
    const col = [];
    for (let d = 0; d < 7; d++) {
      const date = addDays(start, w * 7 + d), key = ymd(date), future = key > todayKey;
      const v = future ? 0 : valueOn(S, tid, key);
      if (v > 0) positives.push(v);
      col.push({ key, date, v, future, today: key === todayKey });
    }
    cols.push(col);
  }
  positives.sort((a, b) => a - b);
  const p90 = positives.length ? positives[Math.min(positives.length - 1, Math.floor(positives.length * 0.9))] : 1;
  cols.forEach(c => c.forEach(x => { x.l = x.v <= 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((x.v / p90) * 4 - 0.0001))); }));
  return { cols, start };
}

function streakOf(S, tid, now = new Date()) {
  let d = startOfDay(now), n = 0;
  if (valueOn(S, tid, ymd(d)) === 0) d = addDays(d, -1); // today may still be in progress
  while (n < 1000 && valueOn(S, tid, ymd(d)) > 0) { n++; d = addDays(d, -1); }
  return n;
}
function longestStreak(S, tid, now = new Date()) {
  let best = 0, run = 0;
  for (let i = 365; i >= 0; i--) { if (valueOn(S, tid, ymd(addDays(now, -i))) > 0) { run++; best = Math.max(best, run); } else run = 0; }
  return best;
}
function totalLastYear(S, tid, now = new Date()) { let t = 0; for (let i = 0; i < 365; i++) t += valueOn(S, tid, ymd(addDays(now, -i))); return t; }
function activeDaysLastYear(S, tid, now = new Date()) { let t = 0; for (let i = 0; i < 365; i++) if (valueOn(S, tid, ymd(addDays(now, -i))) > 0) t++; return t; }

/** This week (Mon→today) vs the same span last week. */
function weekStats(S, tid, now = new Date()) {
  const mon = startOfWeek(now), idx = (now.getDay() + 6) % 7;
  let cur = 0, prev = 0, days = 0; const bars = [];
  for (let i = 0; i <= 6; i++) {
    const v = i <= idx ? valueOn(S, tid, ymd(addDays(mon, i))) : null;
    bars.push(v); if (v != null) { cur += v; if (v > 0) days++; }
  }
  for (let i = 0; i <= idx; i++) prev += valueOn(S, tid, ymd(addDays(mon, i - 7)));
  const pct = prev > 0 ? Math.round(((cur - prev) / prev) * 100) : (cur > 0 ? null : 0);
  return { cur, prev, pct, days, bars };
}

/** Progress (0..1) of a weekly goal, plus its label text. */
function goalProgress(S, g, now = new Date()) {
  if (g.type === 'check') { const done = g.doneWeek === weekKey(now); return { p: done ? 1 : 0, done, label: '' }; }
  const t = S.trackers.find(x => x.id === g.tracker); if (!t) return { p: 0, done: false, label: '' };
  const ws = weekStats(S, t.id, now), val = g.mode === 'sum' ? ws.cur : ws.days, shown = Math.min(val, g.target);
  const unit = g.mode === 'sum' ? (t.unit === 'min' ? 'min' : t.unit) : (g.target === 1 ? 'day' : 'days');
  return { p: Math.min(1, val / g.target), done: val >= g.target, label: `${shown}/${g.target} ${unit}` };
}

function projectProgress(p) {
  if (p.milestones && p.milestones.length) return Math.round((p.milestones.filter(m => m.done).length / p.milestones.length) * 100);
  return p.progress || 0;
}

/* ───────── events (with recurrence) ───────── */
function upcoming(events, now = new Date(), limit = 6, horizonDays = 45) {
  const out = [], from = startOfDay(now), to = addDays(from, horizonDays);
  for (const ev of events) {
    const base = parseYmd(ev.date), [hh, mm] = ev.time ? ev.time.split(':').map(Number) : [0, 0];
    const mk = d => new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm);
    const starts = [];
    if (ev.repeat === 'none' || !ev.repeat) starts.push(mk(base));
    else for (let d = new Date(Math.max(base, from)); d <= to; d = addDays(d, 1)) {
      const wd = d.getDay();
      if (ev.repeat === 'daily' || (ev.repeat === 'weekdays' && wd >= 1 && wd <= 5) || (ev.repeat === 'weekly' && wd === base.getDay()) || (ev.repeat === 'monthly' && d.getDate() === base.getDate())) starts.push(mk(d));
    }
    for (const s of starts) {
      const alive = ev.time ? s.getTime() >= now.getTime() - 45 * 60000 : addDays(startOfDay(s), 1) > now;
      if (alive && s <= to) out.push({ ev, start: s });
    }
  }
  return out.sort((a, b) => a.start - b.start).slice(0, limit);
}

function relLabel(start, hasTime, now = new Date()) {
  const dd = Math.round((startOfDay(start) - startOfDay(now)) / 864e5), mins = Math.round((start - now) / 60000);
  const t = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
  if (hasTime && dd === 0) {
    if (mins <= 0) return { tag: 'Now', time: t, soon: true, now: true };
    if (mins < 60) return { tag: `in ${mins}m`, time: t, soon: mins <= 15 };
    if (mins < 360) return { tag: `in ${Math.floor(mins / 60)}h ${mins % 60}m`, time: t };
    return { tag: 'Today', time: t };
  }
  if (dd === 0) return { tag: 'Today', time: hasTime ? t : '' };
  if (dd === 1) return { tag: 'Tomorrow', time: hasTime ? t : '' };
  if (dd < 7) return { tag: DAYS_S[start.getDay()], time: hasTime ? t : '' };
  return { tag: `in ${dd}d`, time: hasTime ? t : '' };
}

function ago(ts, now = Date.now()) {
  const m = Math.round((now - ts) / 60000);
  if (m < 60) return `${Math.max(1, m)}m ago`;
  const hh = Math.round(m / 60); if (hh < 24) return `${hh}h ago`;
  const d = Math.round(hh / 24); return d < 30 ? `${d}d ago` : `${Math.round(d / 30)}mo ago`;
}

/* ───────── network ───────── */
async function api(op, body = {}) {
  const pin = localStorage.getItem('vanta_pin') || '';
  const r = await fetch('/api/op', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pin': pin }, body: JSON.stringify({ op, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { code: r.status });
  return j;
}

/** Live connection with a watchdog: if the server goes quiet we tear down and reconnect. */
function connectLive({ onHello, onState, onStats, onStatus, onBrief, role }) {
  let es = null, lastMsg = Date.now(), alive = false;
  const set = v => { if (v !== alive) { alive = v; onStatus && onStatus(v); } };
  const open = () => {
    try { es && es.close(); } catch { /* noop */ }
    es = new EventSource(role ? `/api/stream?role=${role}` : '/api/stream');
    const touch = () => { lastMsg = Date.now(); set(true); };
    es.addEventListener('hello', e => { touch(); const j = JSON.parse(e.data); onHello && onHello(j); onState && onState(j.state); if (j.stats && onStats) onStats(j.stats); });
    es.addEventListener('state', e => { touch(); onState && onState(JSON.parse(e.data)); });
    es.addEventListener('stats', e => { touch(); onStats && onStats(JSON.parse(e.data)); });
    es.addEventListener('brief', e => { touch(); onBrief && onBrief(JSON.parse(e.data)); });
    es.onerror = () => { set(false); if (es.readyState === 2) setTimeout(open, 3000); };
  };
  open();
  setInterval(() => { if (Date.now() - lastMsg > 12000) { set(false); open(); } }, 4000);
}
