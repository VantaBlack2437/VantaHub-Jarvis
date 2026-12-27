'use strict';
/* VantaHub control panel — log activity, plan events/goals, manage projects & settings from any device. */

let S = null, tab = localStorage.getItem('vanta_tab') || 'log', seg = 'events';
let logDate = ymd(new Date()), live = false, locked = false, sheet = null, dirty = false;
const view = $('#view');
const PALETTE = ['#ff7eb6', '#b48cff', '#6aa9ff', '#38e8ff', '#54e39a', '#c6f36b', '#ffb547', '#ff8a4c', '#ff5d73', '#e6e6f0'];
const THEMES = { sakura: ['Sakura', 'linear-gradient(135deg,#ff7eb6,#6a3fd0)'], neon: ['Neon', 'linear-gradient(135deg,#38e8ff,#2a52d0)'], aurora: ['Aurora', 'linear-gradient(135deg,#5cf2b0,#6a50d8)'], ember: ['Ember', 'linear-gradient(135deg,#ff8a4c,#c0305a)'] };
const fmtDate = k => { const d = parseYmd(k); return `${DAYS_S[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const confirmIt = m => window.confirm(m);

/* ───────── feedback ───────── */
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(t._t); t._t = setTimeout(() => { t.className = ''; }, 2600); }
const buzz = () => { try { navigator.vibrate && navigator.vibrate(12); } catch { /* ignore */ } };

/* ───────── sheets ───────── */
function openSheet(title, content, opts = {}) {
  closeSheet(true);
  const el = h('div.sheet', { onclick: e => { if (e.target === el) closeSheet(); } },
    h('div.panel', h('div.grab'), h('div.sh', h('b', title), h('button.x', { onclick: () => closeSheet() }, '✕')), h('div.sb', content)));
  document.body.append(el); requestAnimationFrame(() => el.classList.add('open'));
  sheet = { el, onClose: opts.onClose, refresh: opts.refresh };
}
function closeSheet(silent) {
  if (!sheet) return; const s = sheet; sheet = null; s.el.classList.remove('open'); setTimeout(() => s.el.remove(), 260);
  if (!silent && s.onClose) s.onClose();
}

/* ───────── PIN + API ───────── */
function askPin(wrong) {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const inp = h('input', { type: 'password', inputMode: 'numeric', placeholder: 'PIN', autocomplete: 'off' });
    const msg = h('small', wrong ? 'That PIN did not work — try again.' : 'Enter the PIN printed in the server console (or in data/config.json).');
    const go = async () => {
      const pin = inp.value.trim(); if (!pin) return;
      const r = await fetch('/api/check', { method: 'POST', headers: { 'x-pin': pin } });
      if (r.ok) { localStorage.setItem('vanta_pin', pin); setLocked(false); fin(true); closeSheet(true); }
      else { msg.textContent = r.status === 429 ? 'Too many tries — wait a minute.' : 'Wrong PIN.'; msg.className = 'err'; inp.select(); }
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    openSheet('Unlock editing', h('div.form', msg, inp, h('div.actions', h('button.btn.primary', { onclick: go }, 'Unlock'))), { onClose: () => fin(false) });
    setTimeout(() => inp.focus(), 320);
  });
}
async function act(op, body = {}) {
  for (let i = 0; i < 2; i++) {
    try { const r = await api(op, body); setLocked(false); return r; }
    catch (e) {
      if (e.code === 401) { setLocked(true); if (!(await askPin(i > 0 || !!localStorage.getItem('vanta_pin')))) return null; continue; }
      toast(e.message, true); return null;
    }
  }
  return null;
}
function setLocked(v) {
  locked = v; const el = $('#lock'); el.hidden = !v; el.replaceChildren();
  if (v) el.append(h('span', 'View only — enter the PIN to edit.'), h('button.btn.sm', { onclick: () => askPin(false) }, 'Unlock'));
}
async function checkPin() { const r = await fetch('/api/check', { method: 'POST', headers: { 'x-pin': localStorage.getItem('vanta_pin') || '' } }); setLocked(!r.ok); }
const refetch = () => fetch('/api/state').then(r => r.json()).then(s => { S = s; render(); });

/* ───────── form helpers ───────── */
const mkText = (label, val, a = {}, hint) => { const i = h('input', { type: 'text', value: val || '', ...a }); return { el: h('label.field', h('span', label), i, hint ? h('small', hint) : null), get: () => i.value.trim(), input: i }; };
const mkNum = (label, val, a = {}) => { const i = h('input', { type: 'number', inputMode: 'numeric', value: val ?? '', ...a }); return { el: h('label.field', h('span', label), i), get: () => i.value === '' ? NaN : Number(i.value), input: i }; };
const mkSelect = (label, val, opts) => { const s = h('select', {}, opts.map(([v, l]) => h('option', { value: v, selected: v === val }, l))); return { el: h('label.field', h('span', label), s), get: () => s.value, input: s }; };
const mkArea = (label, val, a = {}) => { const i = h('textarea', { value: val || '', ...a }); return { el: h('label.field', h('span', label), i), get: () => i.value.trim(), input: i }; };
function mkColor(val) {
  let cur = val; const box = h('div.swatches');
  const paint = () => box.replaceChildren(...PALETTE.map(c => h('button.sw' + (c.toLowerCase() === cur.toLowerCase() ? '.on' : ''), { style: { background: c }, onclick: () => { cur = c; paint(); } })));
  paint(); return { el: h('div.field', h('span', 'Colour'), box), get: () => cur };
}
const mkSwitch = (checked, onchange) => h('label.switch', h('input', { type: 'checkbox', checked, onchange: e => onchange(e.target.checked) }), h('i'));

/* ───────── header + tabs ───────── */
const TAB_ICONS = {
  log: '<path d="M12 5v14M5 12h14"/><rect x="3" y="3" width="18" height="18" rx="5"/>',
  plan: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  projects: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
function renderChrome() {
  $('#top').replaceChildren(
    h('div.brand', h('i.logo'), 'VantaHub', S.settings.name ? h('small', ' · ' + S.settings.name) : null),
    h('div.live' + (live ? '.on' : ''), h('i'), live ? 'live' : 'offline'));
  const bar = h('div', ...[['log', 'Log'], ['plan', 'Plan'], ['projects', 'Projects'], ['settings', 'Settings']].map(([k, l]) => {
    const b = h('button.tab' + (tab === k ? '.on' : ''), { onclick: () => { tab = k; localStorage.setItem('vanta_tab', k); window.scrollTo(0, 0); render(); } }, l);
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = TAB_ICONS[k]; b.prepend(s); return b;
  }));
  $('#tabs').replaceChildren(bar);
}

/* ───────── MORNING BRIEF (Jarvis) ───────── */
let briefInfo = null;
const loadBrief = () => fetch('/api/brief', { cache: 'no-store' }).then(r => r.json()).then(j => { briefInfo = j; if (S && tab === 'log' && !typing() && !sheet) render(); }).catch(() => {});
async function playBrief() {
  const r = await act('brief.play'); if (!r) return;
  const n = r.result && r.result.displays; buzz();
  toast(n ? 'Playing on the wall display' : 'No wall display is open right now', !n);
}
async function stopBrief() { const r = await act('brief.stop'); if (r) { buzz(); toast('Stopped'); } }
function briefSheet() {
  openSheet('Morning brief', h('div', (briefInfo.sections || []).map(s =>
    h('div', { style: { marginBottom: '16px' } }, h('div.t', { style: { fontWeight: 600, marginBottom: '4px' } }, s.title), h('div', { style: { lineHeight: 1.55, opacity: .9 } }, s.text)))));
}
function briefCard() {
  const b = briefInfo, w = b && b.weather;
  const meta = !b ? 'Checking…' : !b.available ? 'Nothing yet — the overnight job has not run.'
    : `${b.date === ymd(new Date()) ? 'Today' : fmtDate(b.date)}${b.audio ? ' · audio ready' : ' · text only'}`;
  const wline = w ? `${w.place}: ${w.desc}, ${w.lo}–${w.hi}°C${w.rain_pct != null ? ` · rain ${w.rain_pct}%` : ''}` : '';
  return h('section.card.accent', { style: { '--c': '#5aa9ff' } },
    h('div.set', h('div', h('div.t', 'Morning brief'), h('small', meta), wline ? h('small', wline) : null)),
    h('div.actions',
      h('button.btn.primary', { disabled: !(b && b.audio), onclick: playBrief }, '▶ Play'),
      h('button.btn', { onclick: stopBrief }, 'Stop'),
      b && b.sections && b.sections.length ? h('button.btn', { onclick: briefSheet }, 'Read') : null));
}

/* ───────── LOG tab ───────── */
const unitLabel = (t, q) => t.unit === 'min' ? (q % 60 === 0 ? `+${q / 60}h` : `+${q}m`) : `+${q}`;
async function logDelta(t, delta) {
  const m = (S.log[t.id] ||= {}), nv = Math.max(0, (m[logDate] || 0) + delta);
  if (nv) m[logDate] = nv; else delete m[logDate];
  render(); buzz();
  const r = await act('log', { tracker: t.id, date: logDate, delta });
  if (!r) refetch();
}
function setExact(t) {
  const synced = ((S.synced[t.id] || {})[logDate] || 0), cur = ((S.log[t.id] || {})[logDate] || 0);
  const f = mkNum(`${t.name} on ${fmtDate(logDate)} (${t.unit})`, cur + synced);
  openSheet(`Set ${t.name}`, h('div.form', f.el, synced ? h('small', `Includes ${synced} synced automatically; only the manual part is changed.`) : null,
    h('div.actions', h('button.btn', { onclick: () => closeSheet() }, 'Cancel'), h('button.btn.primary', { onclick: async () => { const v = f.get(); if (!isFinite(v)) return; closeSheet(); await act('log', { tracker: t.id, date: logDate, set: Math.max(0, v - synced) }); } }, 'Save'))));
  setTimeout(() => f.input.select(), 320);
}
function logCard(t) {
  const now = new Date(), v = valueOn(S, t.id, logDate), st = streakOf(S, t.id, now), grid = buildGrid(S, t.id, 18, now), m = S.syncMeta[t.source];
  const isToday = logDate === ymd(now);
  const user = t.source === 'github' ? S.settings.github : t.source === 'leetcode' ? S.settings.leetcode : 'x';
  let note = null;
  if (t.source !== 'manual') {
    note = h('div.syncnote' + (m && !m.ok || !user ? '.bad' : ''),
      h('span', !user ? `Add your ${t.source === 'github' ? 'GitHub' : 'LeetCode'} username in Settings to sync.` : m ? (m.ok ? `Synced ${ago(m.at)}${m.meta ? ' · ' + m.meta : ''}` : `Sync problem: ${m.error}`) : 'Not synced yet'),
      h('span.sp'), user !== 'x' && user ? h('button.btn.sm', { onclick: async e => { e.target.textContent = 'Syncing…'; const r = await act('sync.now'); if (r) toast('Sync finished'); } }, 'Sync now') : null);
  }
  return h('section.card.accent', { style: { '--c': t.color } },
    h('div.lh', h('div.ticon', t.icon), h('div.lt', h('b', t.name), h('small', st ? `${st} day streak` : 'no streak yet')),
      h('div.lv', h('b', fmtUnit(v, t.unit)), h('small', isToday ? 'today' : fmtDate(logDate)))),
    h('div.mini', { style: { '--w': 18 } }, grid.cols.flat().map(c => h('i.mc' + (c.future ? '.f' : '') + (c.key === logDate ? '.sel' : ''), { 'data-l': c.l, title: `${fmtDate(c.key)}: ${fmtUnit(c.v, t.unit)}` }))),
    h('div.quick', h('button.q.minus', { onclick: () => logDelta(t, -t.quick[0]) }, '−'), t.quick.map(q => h('button.q', { onclick: () => logDelta(t, q) }, unitLabel(t, q))), h('button.q.more', { onclick: () => setExact(t) }, '⋯')),
    note);
}
function viewLog() {
  const today = ymd(new Date()), y = ymd(addDays(new Date(), -1));
  const chip = (l, val) => h('button.seg-b' + (logDate === val ? '.on' : ''), { onclick: () => { logDate = val; render(); } }, l);
  const out = [briefCard()];
  if (S.demo) out.push(h('div.banner', h('span', 'You are looking at demo data.'), h('span.sp'), h('button.btn.sm', { onclick: async () => { if (confirmIt('Remove all demo data and start fresh? Your settings stay.')) { await act('demo.clear'); toast('Demo data cleared'); } } }, 'Start fresh')));
  out.push(h('div.datebar', chip('Today', today), chip('Yesterday', y), h('input', { type: 'date', value: logDate, max: today, onchange: e => { logDate = e.target.value || today; render(); } })));
  const list = S.trackers.filter(t => t.show !== false);
  out.push(...(list.length ? list.map(logCard) : [h('div.empty', 'No trackers yet — add one in Settings.')]));
  return out;
}

/* ───────── PLAN tab ───────── */
function eventSheet(ev) {
  const isNew = !ev, e = ev || { title: '', sub: '', date: ymd(new Date()), time: '', repeat: 'none', color: PALETTE[1] };
  const title = mkText('Title', e.title, { maxLength: 80, placeholder: 'e.g. Robotics sync' }), sub = mkText('Details (optional)', e.sub, { maxLength: 120 });
  const date = h('input', { type: 'date', value: e.date }), time = h('input', { type: 'time', value: e.time });
  const rep = mkSelect('Repeats', e.repeat, [['none', 'Does not repeat'], ['daily', 'Every day'], ['weekdays', 'Weekdays'], ['weekly', 'Every week'], ['monthly', 'Every month']]), col = mkColor(e.color);
  const save = async () => { if (!title.get()) return toast('Give it a title', true); closeSheet(); await act('event.save', { id: e.id, title: title.get(), sub: sub.get(), date: date.value, time: time.value, repeat: rep.get(), color: col.get() }); };
  openSheet(isNew ? 'New event' : 'Edit event', h('div.form', title.el, sub.el, h('div.two', h('label.field', h('span', 'Date'), date), h('label.field', h('span', 'Time (optional)'), time)), rep.el, col.el,
    h('div.actions', !isNew ? h('button.btn.danger', { onclick: async () => { if (confirmIt('Delete this event?')) { closeSheet(); await act('event.delete', { id: e.id }); } } }, 'Delete') : null, h('button.btn.primary', { onclick: save }, 'Save'))));
}
function goalSheet(g) {
  const isNew = !g, x = g || { text: '', jp: '', type: 'check', tracker: S.trackers[0] ? S.trackers[0].id : '', target: 5, mode: 'days' };
  const text = mkText('Goal', x.text, { maxLength: 80, placeholder: 'e.g. Study Japanese' }), jp = mkText('Japanese label (optional)', x.jp, { maxLength: 80 });
  const type = mkSelect('Type', x.type, [['check', 'Checkbox — I tick it myself'], ['tracker', 'Automatic — counts a tracker']]);
  const trk = mkSelect('Tracker', x.tracker, S.trackers.map(t => [t.id, t.name])), tgt = mkNum('Target per week', x.target, { min: 1 }), mode = mkSelect('Count', x.mode, [['days', 'Days with activity'], ['sum', 'Total amount']]);
  const auto = h('div', trk.el, h('div.two', tgt.el, mode.el));
  const sync = () => { auto.style.display = type.get() === 'tracker' ? '' : 'none'; }; type.input.addEventListener('change', sync); sync();
  const save = async () => { if (!text.get()) return toast('Give it a name', true); closeSheet(); await act('goal.save', { id: x.id, text: text.get(), jp: jp.get(), type: type.get(), tracker: trk.get(), target: tgt.get() || 1, mode: mode.get() }); };
  openSheet(isNew ? 'New weekly goal' : 'Edit goal', h('div.form', text.el, jp.el, type.el, auto,
    h('div.actions', !isNew ? h('button.btn.danger', { onclick: async () => { closeSheet(); await act('goal.delete', { id: x.id }); } }, 'Delete') : null, h('button.btn.primary', { onclick: save }, 'Save'))));
}
function viewPlan() {
  const now = new Date(), out = [];
  out.push(h('div.seg', ...[['events', 'Events'], ['goals', 'Weekly goals']].map(([k, l]) => h('button.seg-b' + (seg === k ? '.on' : ''), { onclick: () => { seg = k; render(); } }, l))));
  if (seg === 'events') {
    const rows = S.events.map(ev => { const nx = upcoming([ev], now, 1, 400)[0]; return { ev, nx }; }).sort((a, b) => (a.nx ? a.nx.start : 9e15) - (b.nx ? b.nx.start : 9e15) || a.ev.date.localeCompare(b.ev.date));
    out.push(h('section.card', rows.length ? rows.map(({ ev, nx }) => h('div.item', { style: { '--c': ev.color }, onclick: () => eventSheet(ev) }, h('i.dot'),
      h('div', h('div.t', ev.title), h('div.s', (nx ? `${fmtDate(ymd(nx.start))}` : `${fmtDate(ev.date)} (past)`) + (ev.time ? ` · ${ev.time}` : '') + (ev.repeat !== 'none' ? ` · ${ev.repeat}` : ''))), h('span.chev', '›')))
      : h('div.empty', 'No events yet. Tap + to add one.')));
    out.push(h('button.fab', { onclick: () => eventSheet(null) }, '+'));
  } else {
    const pr = S.goals.map(g => ({ g, r: goalProgress(S, g, now) })), avg = pr.length ? Math.round(pr.reduce((a, x) => a + x.r.p, 0) / pr.length * 100) : 0;
    out.push(h('section.card', h('div.ringrow', h('div.mring', { style: { '--p': avg } }, h('span', avg + '%')), h('div', h('b', 'This week'), h('div', h('small', `Week of ${fmtDate(weekKey())} · resets every Monday`))))));
    out.push(h('section.card', pr.length ? pr.map(({ g, r }) => {
      const t = S.trackers.find(x => x.id === g.tracker);
      return h('div.item', { style: { '--c': t ? t.color : 'var(--a)' } },
        g.type === 'check' ? h('button.cb' + (r.done ? '.on' : ''), { onclick: async () => { buzz(); g.doneWeek = r.done ? '' : weekKey(); render(); await act('goal.toggle', { id: g.id, done: !r.done, week: weekKey() }); } }) : h('div.cb' + (r.done ? '.on' : '')),
        h('div.sp', { onclick: () => goalSheet(g) }, h('div.t', g.text), g.type === 'tracker' ? h('div.s', `${r.label}${t ? ' · ' + t.name : ''}`) : null, g.type === 'tracker' ? h('div.bar', { style: { '--c': t ? t.color : '' } }, h('i', { style: { width: r.p * 100 + '%' } })) : null),
        h('span.chev', { onclick: () => goalSheet(g) }, '›'));
    }) : h('div.empty', 'No weekly goals yet. Tap + to add one.')));
    out.push(h('button.fab', { onclick: () => goalSheet(null) }, '+'));
  }
  return out;
}

/* ───────── PROJECTS tab ───────── */
function projectSheet(id) {
  const isNew = !id, base = { name: '', sub: '', icon: '◆', color: PALETTE[2], status: 'active', progress: 0, milestones: [] };
  const p0 = isNew ? base : S.projects.find(x => x.id === id); if (!p0) return;
  const name = mkText('Name', p0.name, { maxLength: 60 }), sub = mkText('Short description', p0.sub, { maxLength: 120 }), icon = mkText('Icon (emoji or letter)', p0.icon, { maxLength: 4 });
  const status = mkSelect('Status', p0.status, [['active', 'Active'], ['paused', 'Paused'], ['done', 'Done (hidden from display)']]), col = mkColor(p0.color);
  const slider = h('input', { type: 'range', min: 0, max: 100, value: p0.progress }), sv = h('b', p0.progress + '%');
  slider.addEventListener('input', () => { sv.textContent = slider.value + '%'; });
  const auto = h('small'); const lists = h('div');
  const save = async () => { if (!name.get()) return toast('Give it a name', true); const body = { id, name: name.get(), sub: sub.get(), icon: icon.get(), color: col.get(), status: status.get(), progress: Number(slider.value) }; closeSheet(); await act('project.save', body); };
  const draw = () => {
    const p = isNew ? p0 : S.projects.find(x => x.id === id); if (!p) return closeSheet();
    const ms = p.milestones || [];
    slider.disabled = ms.length > 0; auto.textContent = ms.length ? `Progress is automatic from milestones (${projectProgress(p)}%).` : 'No milestones — drag to set progress manually.';
    if (isNew) return;
    const nm = h('input', { type: 'text', placeholder: 'Add a milestone…', maxLength: 100 });
    const add = async () => { const t = nm.value.trim(); if (!t) return; nm.value = ''; await act('project.save', { ...p, milestones: [...ms, { text: t, done: false }] }); };
    nm.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
    const rep = h('textarea', { placeholder: 'What happened? What is next?', maxLength: 400 });
    lists.replaceChildren(
      h('h2', 'Milestones'),
      ...ms.map(m => h('div.item', h('button.cb' + (m.done ? '.on' : ''), { onclick: () => { buzz(); act('milestone.toggle', { project: p.id, id: m.id, done: !m.done }); } }), h('div.sp', { style: { textDecoration: m.done ? 'line-through' : '', opacity: m.done ? .6 : 1 } }, m.text),
        h('button.btn.sm', { onclick: () => act('project.save', { ...p, milestones: ms.filter(x => x.id !== m.id) }) }, '✕'))),
      h('div.row', { style: { marginTop: '10px' } }, nm, h('button.btn.sm', { onclick: add }, 'Add')),
      h('h2', 'Progress reports'),
      rep, h('div.actions', h('button.btn.primary', { onclick: async () => { if (!rep.value.trim()) return; const r = await act('report.add', { project: p.id, text: rep.value }); if (r) { rep.value = ''; toast('Report posted'); } } }, 'Post report')),
      ...S.reports.filter(r => r.project === p.id).slice(0, 8).map(r => h('div.item', h('div.sp', h('div.t', { style: { fontWeight: 400 } }, r.text), h('div.s', `${fmtDate(r.date)} · ${ago(r.ts)}`)), h('button.btn.sm', { onclick: () => act('report.delete', { id: r.id }) }, '✕'))));
  };
  draw();
  openSheet(isNew ? 'New project' : p0.name, h('div.form', name.el, sub.el, h('div.two', icon.el, status.el), col.el,
    h('label.field', h('span', 'Progress'), h('div.row', slider, sv), auto),
    h('div.actions', !isNew ? h('button.btn.danger', { onclick: async () => { if (confirmIt('Delete this project and its reports?')) { closeSheet(); await act('project.delete', { id }); } } }, 'Delete') : null, h('button.btn.primary', { onclick: save }, 'Save details')), lists), { refresh: draw });
}
function viewProjects() {
  const list = [...S.projects].sort((a, b) => (a.status === 'done') - (b.status === 'done') || (a.order || 0) - (b.order || 0));
  const out = list.length ? list.map(p => {
    const pr = projectProgress(p), ms = p.milestones || [], last = S.reports.find(r => r.project === p.id);
    return h('section.card.pcard.accent', { style: { '--c': p.color }, onclick: () => projectSheet(p.id) },
      h('div.ph', h('div.pic', p.icon), h('div.sp', h('b', p.name), h('div', h('small', p.sub || ' '))), h('div', h('b', pr + '%'), h('div', h('span.chip', p.status)))),
      h('div.bar', h('i', { style: { width: pr + '%' } })),
      h('div.s', { style: { marginTop: '8px', fontSize: '12.5px', color: 'var(--muted)' } }, ms.length ? `${ms.filter(m => m.done).length}/${ms.length} milestones` : 'No milestones', last ? ` · last report ${ago(last.ts)}` : ''));
  }) : [h('div.empty', 'No projects yet. Tap + to add your first one.')];
  out.push(h('button.fab', { onclick: () => projectSheet(null) }, '+'));
  return out;
}

/* ───────── SETTINGS tab ───────── */
const save = (settings, extra = {}) => act('settings.save', { settings, ...extra });
function trackerSheet(t) {
  const isNew = !t, x = t || { name: '', jp: '', icon: '', unit: 'min', source: 'manual', quick: [15, 30, 60], color: PALETTE[4], show: true };
  const name = mkText('Name', x.name, { maxLength: 40, placeholder: 'e.g. Reading' }), jp = mkText('Japanese label (optional)', x.jp, { maxLength: 40 }), icon = mkText('Icon (1–3 characters)', x.icon, { maxLength: 4 });
  const unit = mkText('Unit', x.unit, { maxLength: 16, placeholder: 'min, pages, commits…' }, 'Use “min” to display hours and minutes.');
  const src = mkSelect('Data source', x.source, [['manual', 'Manual — I log it'], ['github', 'GitHub contributions (auto)'], ['leetcode', 'LeetCode submissions (auto)']]);
  const quick = mkText('Quick-add buttons', x.quick.join(', '), {}, 'Up to 4 numbers, e.g. 15, 30, 60'), col = mkColor(x.color);
  const go = async () => { if (!name.get()) return toast('Give it a name', true); closeSheet(); await act('tracker.save', { id: x.id, name: name.get(), jp: jp.get(), icon: icon.get(), unit: unit.get(), source: src.get(), quick: quick.get().split(/[ ,]+/).map(Number).filter(Boolean), color: col.get(), show: x.show }); };
  openSheet(isNew ? 'New tracker' : `Edit ${x.name}`, h('div.form', name.el, jp.el, h('div.two', icon.el, unit.el), src.el, quick.el, col.el,
    h('div.actions', !isNew ? h('button.btn.danger', { onclick: async () => { if (confirmIt(`Delete “${x.name}” and all its history?`)) { closeSheet(); await act('tracker.delete', { id: x.id }); } } }, 'Delete') : null, h('button.btn.primary', { onclick: go }, 'Save'))));
}
function quotesSheet() {
  const ta = mkArea('One per line:  日本語 | English', S.quotes.map(q => `${q.jp} | ${q.en}`).join('\n'), { rows: 9 });
  openSheet('Display quotes', h('div.form', ta.el, h('div.actions', h('button.btn.primary', { onclick: async () => { const quotes = ta.get().split('\n').map(l => { const [jp, ...en] = l.split('|'); return { jp: (jp || '').trim(), en: en.join('|').trim() }; }).filter(q => q.jp || q.en); closeSheet(); await save({ quotes }); } }, 'Save'))));
}
function pinSheet() {
  const f = mkText('New PIN (4–12 digits)', '', { inputMode: 'numeric', maxLength: 12 });
  openSheet('Change PIN', h('div.form', f.el, h('div.actions', h('button.btn.primary', { onclick: async () => { const v = f.get(); if (!/^\d{4,12}$/.test(v)) return toast('PIN must be 4–12 digits', true); const r = await act('settings.save', { settings: {}, newPin: v }); if (r) { localStorage.setItem('vanta_pin', v); closeSheet(); toast('PIN changed'); } } }, 'Change PIN'))));
}
async function doExport() {
  const r = await fetch('/api/export', { headers: { 'x-pin': localStorage.getItem('vanta_pin') || '' } });
  if (r.status === 401) { await askPin(false); return; }
  const a = h('a', { href: URL.createObjectURL(await r.blob()), download: `vantahub-${ymd(new Date())}.json` }); document.body.append(a); a.click(); a.remove();
}
function doImport() {
  const f = h('input', { type: 'file', accept: 'application/json', onchange: async () => {
    const file = f.files[0]; if (!file) return;
    if (!confirmIt('Replace ALL current data with this file?')) return;
    try {
      const r = await fetch('/api/import', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pin': localStorage.getItem('vanta_pin') || '' }, body: await file.text() });
      const j = await r.json(); if (!r.ok) throw new Error(j.error); toast('Imported');
    } catch (e) { toast(e.message, true); }
  } }); f.click();
}
function viewSettings() {
  const s = S.settings, M = S.meta || {}, out = [];
  const setRow = (title, hint, ctl) => h('div.set', h('div', h('div.t', title), hint ? h('small', hint) : null), ctl);
  const tog = (title, key, hint) => setRow(title, hint, mkSwitch(!!s[key], v => save({ [key]: v })));
  const sel = (key, opts, parse) => { const e = h('select', { style: { width: 'auto' }, onchange: ev => save({ [key]: parse ? parse(ev.target.value) : ev.target.value }) }, opts.map(([v, l]) => h('option', { value: v, selected: String(s[key]) === String(v) }, l))); return e; };
  const txt = (key, ph, a = {}) => h('input', { type: 'text', value: s[key] || '', placeholder: ph, ...a, onchange: e => save({ [key]: e.target.value.trim() }) });
  const time = key => h('input', { type: 'time', value: s[key], style: { width: 'auto' }, onchange: e => save({ [key]: e.target.value }) });

  out.push(h('h2', 'Look'));
  out.push(h('section.card', h('div.t', { style: { fontWeight: 500 } }, 'Theme'),
    h('div.themes', Object.entries(THEMES).map(([k, [l, g]]) => h('button.theme' + (s.theme === k ? '.on' : ''), { style: { background: g }, onclick: () => save({ theme: k }) }, l))),
    setRow('Effects', 'Lite turns off blur and particles — use it on a weak GPU.', sel('effects', [['full', 'Full'], ['lite', 'Lite']])),
    tog('Japanese + English labels', 'bilingual', 'Off = English only'),
    tog('24-hour clock', 'clock24'), tog('Show seconds', 'showSeconds'),
    setRow('Heatmap length', 'Weeks shown per tracker', sel('weeks', [[53, '53 weeks (1 year)'], [40, '40 weeks'], [26, '26 weeks']], Number)),
    setRow('Quote changes every', null, sel('quoteInterval', [[20, '20 s'], [40, '40 s'], [90, '90 s'], [300, '5 min']], Number)),
    h('label.field', { style: { marginTop: '12px' } }, h('span', 'Your name (for the greeting)'), txt('name', 'optional', { maxLength: 30 })),
    h('button.btn.sm', { onclick: quotesSheet }, 'Edit quotes')));

  out.push(h('h2', 'Monitor care'));
  out.push(h('section.card', tog('Dim at night', 'dimEnabled', 'Fades the screen so it does not glare in your room'),
    h('div.set', h('div.t', 'Dim from'), time('dimFrom')), h('div.set', h('div.t', 'until'), time('dimTo')),
    setRow('Dim strength', null, sel('dimLevel', [[0.3, 'Light'], [0.5, 'Medium'], [0.7, 'Strong'], [0.85, 'Very dark']], Number)),
    tog('Burn-in protection', 'burnIn', 'Nudges the layout a few pixels every minute')));

  out.push(h('h2', 'Integrations'));
  const syncLine = k => { const m = S.syncMeta[k]; return m ? (m.ok ? `Last sync ${ago(m.at)}${m.meta ? ' · ' + m.meta : ''}` : `Problem: ${m.error}`) : 'Not synced yet'; };
  const tokenIn = h('input', { type: 'password', placeholder: M.hasGithubToken ? 'Token saved ✓ (paste to replace)' : 'Optional — for exact numbers', autocomplete: 'off', onchange: async e => { const v = e.target.value.trim(); e.target.value = ''; if (v) { await act('settings.save', { settings: {}, githubToken: v }); toast('Token saved'); } } });
  out.push(h('section.card',
    h('label.field', h('span', 'GitHub username'), txt('github', 'octocat'), h('small', syncLine('github'))),
    h('label.field', h('span', 'GitHub token (optional, read-only)'), tokenIn, h('small', 'Without it, the public contribution calendar is read (private contributions are not included). Use a fine-grained token with no extra permissions.')),
    h('label.field', h('span', 'LeetCode username'), txt('leetcode', 'your-handle'), h('small', syncLine('leetcode'))),
    h('button.btn.sm', { onclick: async e => { e.target.textContent = 'Syncing…'; await act('sync.now'); e.target.textContent = 'Sync now'; } }, 'Sync now')));

  out.push(h('h2', 'Trackers (heatmaps)'));
  out.push(h('section.card', S.trackers.map((t, i) => h('div.item', { style: { '--c': t.color } }, h('i.dot'),
    h('div.sp', { onclick: () => trackerSheet(t) }, h('div.t', t.name + (t.jp ? ` · ${t.jp}` : '')), h('div.s', `${t.unit} · ${t.source === 'manual' ? 'manual' : 'auto: ' + t.source}`)),
    h('button.btn.sm', { disabled: i === 0, onclick: () => { const ids = S.trackers.map(x => x.id); [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; act('tracker.order', { ids }); } }, '↑'),
    h('button.btn.sm', { disabled: i === S.trackers.length - 1, onclick: () => { const ids = S.trackers.map(x => x.id); [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; act('tracker.order', { ids }); } }, '↓'),
    mkSwitch(t.show !== false, v => act('tracker.save', { ...t, show: v })))),
    h('div.actions', h('button.btn', { onclick: () => trackerSheet(null) }, '+ Add tracker'))));

  const base = `http://${(M.lan && M.lan[0]) || location.hostname}:${M.port || location.port}`;
  out.push(h('h2', 'Data & access'));
  out.push(h('section.card',
    h('div.set', h('div', h('div.t', 'Wall display address'), h('small', `${base}/display`))),
    h('div.set', h('div', h('div.t', 'Server'), h('small', `${M.host || ''} · v${M.version || ''}`))),
    h('div.actions', h('button.btn', { onclick: doExport }, 'Export backup'), h('button.btn', { onclick: doImport }, 'Import')),
    h('div.actions', h('button.btn', { onclick: pinSheet }, 'Change PIN'), h('button.btn', { onclick: async () => { if (confirmIt('Load demo data? This replaces your activity, events and projects.')) await act('demo.load'); } }, 'Load demo data'))));
  return out;
}

/* ───────── render loop ───────── */
const views = { log: viewLog, plan: viewPlan, projects: viewProjects, settings: viewSettings };
function render() {
  if (!S) return;
  document.body.dataset.theme = S.settings.theme;
  renderChrome();
  view.replaceChildren(...[].concat((views[tab] || viewLog)()).flat(Infinity));
}
const typing = () => { const a = document.activeElement; return a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox'; };
view.addEventListener('focusout', () => { if (dirty) { dirty = false; setTimeout(() => { if (!typing()) render(); }, 80); } });

connectLive({
  onState: s => { S = s; if (typing()) dirty = true; else render(); if (sheet && sheet.refresh) sheet.refresh(); },
  onStatus: ok => { live = ok; if (S) renderChrome(); },
});
checkPin(); loadBrief(); setInterval(loadBrief, 5 * 60 * 1000);
setInterval(() => { const t = ymd(new Date()); if (S && logDate > t) { logDate = t; render(); } }, 60000);
if ('serviceWorker' in navigator) { /* intentionally none: keeps the app always fresh from your server */ }
