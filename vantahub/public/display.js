'use strict';
/* VantaHub wall display */

let S = null;                       // latest state from the server
let stats = null;                   // latest system sample
const hist = { cpu: [], gpu: [], ram: [] };
const loadedAt = Date.now();
const stage = $('#stage');

/* ───────── fit 1920×1080 stage to any screen ───────── */
function fit() { stage.style.setProperty('--s', Math.min(innerWidth / 1920, innerHeight / 1080)); }
stage.style.transition = 'none'; fit();
addEventListener('resize', fit);
setTimeout(() => { stage.style.transition = ''; }, 300);

/* ───────── small helpers ───────── */
const NS = 'http://www.w3.org/2000/svg';
function svg(inner, cls = 'ic', vb = '0 0 24 24') {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', vb); s.setAttribute('class', cls);
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = inner; return s;
}
const ICON = {
  cal: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17v4M17 19h4"/>',
  chart: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
  doc: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
};
const bi = () => !S || S.settings.bilingual !== false;
function head(icon, jp, en, right) {
  return h('div.ph', svg(ICON[icon]), h('span.t1', bi() ? jp : en), bi() ? h('span.t2', en) : null, h('span.sp'), right ? h('span.meta', right) : null);
}
function mount(el, sig, build) { if (el._sig === sig) return false; el._sig = sig; el.replaceChildren(...[].concat(build()).flat(Infinity)); return true; }
function tween(el, to, fmt = v => Math.round(v), ms = 1300) {
  const from = el._v ?? 0; el._v = to; cancelAnimationFrame(el._raf);
  if (from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = t => { const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(from + (to - from) * e); if (k < 1) el._raf = requestAnimationFrame(step); };
  el._raf = requestAnimationFrame(step);
}
const visible = () => S.trackers.filter(t => t.show !== false);

/* ───────── clock, date, greeting ───────── */
function tick() {
  const n = new Date(), s = S ? S.settings : {};
  const H = n.getHours(), h12 = s.clock24 === false;
  $('#hh').textContent = h12 ? pad2(H % 12 || 12) : pad2(H);
  $('#mm').textContent = pad2(n.getMinutes());
  $('#ss').textContent = s.showSeconds ? ':' + pad2(n.getSeconds()) : (h12 ? (H < 12 ? 'AM' : 'PM') : '');
  const jp = bi();
  $('#wdjp').textContent = jp ? DAYS_JP[n.getDay()] : DAYS[n.getDay()];
  $('#wden').textContent = jp ? DAYS[n.getDay()] : '';
  const en = n.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  $('#dateline').replaceChildren(...(jp ? [h('b', `${n.getFullYear()}年${n.getMonth() + 1}月${n.getDate()}日`), h('i'), h('span', en)] : [h('b', en)]));
  const name = s.name ? (jp ? `, ${s.name}` : `, ${s.name}`) : '';
  const g = H >= 5 && H < 11 ? ['おはよう', 'Good morning'] : H >= 11 && H < 18 ? ['こんにちは', 'Good afternoon'] : H >= 18 && H < 23 ? ['こんばんは', 'Good evening'] : ['おつかれさま', 'Still up'];
  $('#greet').textContent = (jp ? g[0] : g[1]) + name;
}
function renderProgs() {
  const n = new Date(), dayF = (n - startOfDay(n)) / 864e5, idx = (n.getDay() + 6) % 7;
  const y0 = new Date(n.getFullYear(), 0, 1), y1 = new Date(n.getFullYear() + 1, 0, 1);
  const items = [[bi() ? '今日' : 'DAY', dayF], [bi() ? '今週' : 'WEEK', (idx + dayF) / 7], [bi() ? '今年' : 'YEAR', (n - y0) / (y1 - y0)]];
  const box = $('#progs');
  if (!box.children.length) items.forEach(() => box.append(h('div.prog', h('div.row', h('span'), h('b')), h('div.bar', h('i')))));
  items.forEach(([l, v], i) => { const e = box.children[i]; e.firstChild.firstChild.textContent = l; e.firstChild.lastChild.textContent = Math.round(v * 100) + '%'; e.lastChild.firstChild.style.width = (v * 100).toFixed(1) + '%'; });
}

/* ───────── quotes ───────── */
let qi = -1, qTimer = null, qEvery = 0;
function showQuote(first) {
  const q = S.quotes; if (!q || !q.length) return;
  const box = $('#quote'), next = () => {
    qi = (qi + 1 + (first ? Math.floor(Math.random() * q.length) : 0)) % q.length; const it = q[qi];
    const jp = bi() && it.jp;
    box.classList.toggle('noJp', !jp);
    box.firstChild.textContent = it.jp || it.en; box.lastChild.textContent = jp ? it.en : (it.en || it.jp);
    box.classList.remove('out');
  };
  if (first) next(); else { box.classList.add('out'); setTimeout(next, 1300); }
}
function setupQuotes() {
  const every = Math.max(10, S.settings.quoteInterval || 40) * 1000;
  if (every !== qEvery) { qEvery = every; clearInterval(qTimer); qTimer = setInterval(() => showQuote(false), every); }
}

/* ───────── heatmap trackers ───────── */
let panels = {};
function buildTracker(t, i, weeks) {
  const grid = buildGrid(S, t.id, weeks);
  const cells = [], cellEls = [];
  grid.cols.forEach((col, w) => col.forEach((c, d) => { const el = h('div.cell', { style: { '--col': w, '--row': d } }); cellEls.push(el); }));
  // month labels
  const months = h('div.months', { style: { '--w': weeks } });
  let last = -9;
  grid.cols.forEach((col, w) => {
    const first = col[0].date, prev = w ? grid.cols[w - 1][0].date : null;
    if ((!prev || prev.getMonth() !== first.getMonth()) && w - last >= 3 && w <= weeks - 3) { last = w; months.append(h('span', { style: { gridColumn: `${w + 1} / span 3` } }, MONTHS[first.getMonth()])); }
  });
    const refs = {
    streak: h('span.chip'), today: h('span.chip'), total: h('b'), active: h('b'), week: h('b'), delta: h('span'), meta: h('span'),
  };
  const el = h('section.panel.tracker', { style: { '--c': t.color, animationDelay: `${120 + i * 110}ms`, '--d': `${300 + i * 110}ms` } },
    h('div.th',
      h('div.ticon', t.icon || t.name[0]),
      h('div.tname', h('div.t1', bi() && t.jp ? t.jp : t.name), bi() && t.jp ? h('div.t2', t.name) : null),
      h('span.sp'), refs.today, refs.streak),
    months,
    h('div.hmbody',
      h('div.dl', h('span', 'Mon'), h('span'), h('span', 'Wed'), h('span'), h('span', 'Fri'), h('span'), h('span', 'Sun')),
      h('div.cells', { style: { '--w': weeks } }, cellEls)),
    h('div.tf',
      h('span', 'Total ', refs.total),
      h('span', 'Active ', refs.active, ' d'),
      h('span', 'Week ', refs.week, ' ', refs.delta),
      h('span.sp'), refs.meta));
  return { el, cellEls, refs, vals: [] };
}
function updateTracker(p, t, weeks, intro) {
  const now = new Date(), grid = buildGrid(S, t.id, weeks, now);
  let i = 0;
  grid.cols.forEach(col => col.forEach(c => {
    const el = p.cellEls[i], prev = p.vals[i]; i++;
    const lv = String(c.l);
    if (el.dataset.l !== lv) el.dataset.l = lv;
    el.classList.toggle('f', c.future); el.classList.toggle('t', c.today);
    el.title = c.future ? '' : `${DAYS_S[c.date.getDay()]} ${c.date.getDate()} ${MONTHS[c.date.getMonth()]} — ${fmtUnit(c.v, t.unit)}`;
    if (prev !== undefined && c.v > prev && !intro) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
    p.vals[i - 1] = c.v;
  }));
  const r = p.refs, st = streakOf(S, t.id, now), ws = weekStats(S, t.id, now), todayV = valueOn(S, t.id, ymd(now));
  r.streak.textContent = st >= 3 ? `🔥 ${st} day streak` : st ? `${st} day streak` : 'no streak'; r.streak.className = 'chip' + (st >= 7 ? ' hot' : '');
  r.today.textContent = `Today ${fmtUnit(todayV, t.unit)}`; r.today.className = 'chip'; r.today.style.opacity = todayV ? 1 : .55;
  const tot = totalLastYear(S, t.id, now);
  r.total.textContent = t.unit === 'min' ? fmtUnit(tot, 'min') : fmtNum(tot);
  r.active.textContent = activeDaysLastYear(S, t.id, now);
  r.week.textContent = fmtUnit(ws.cur, t.unit);
  const d = deltaInfo(ws.pct); r.delta.textContent = d.txt; r.delta.className = d.cls === 'up' ? 'up' : d.cls === 'down' ? 'down' : '';
  const m = S.syncMeta && S.syncMeta[t.source];
  if (t.source !== 'manual' && m) { r.meta.textContent = m.ok ? (m.meta || '') : `sync: ${m.error || 'failed'}`; r.meta.style.color = m.ok ? '' : 'var(--warn)'; } else r.meta.textContent = '';
}
function deltaInfo(pct) {
  if (pct === null) return { txt: '↑ new', cls: 'up' };
  if (pct > 0) return { txt: `↑ ${pct}%`, cls: 'up' };
  if (pct < 0) return { txt: `↓ ${Math.abs(pct)}%`, cls: 'down' };
  return { txt: '—', cls: 'flat' };
}
function renderTrackers() {
  const box = $('#trackers'), list = visible(), weeks = S.settings.weeks || 53;
  const sig = JSON.stringify([list.map(t => [t.id, t.name, t.jp, t.color, t.icon, t.unit, t.source]), weeks, S.settings.bilingual, weekKey()]);
  box.classList.toggle('dense', list.length > 4);
  let intro = false;
  if (box._sig !== sig) {
    intro = true; box._sig = sig; panels = {}; box.replaceChildren();
    if (!list.length) box.append(h('section.panel', { style: { gridColumn: '1/-1' } }, h('div.empty', 'No trackers visible — add one in Settings on your phone.')));
    list.forEach((t, i) => { panels[t.id] = buildTracker(t, i, weeks); box.append(panels[t.id].el); });
    box.classList.add('intro'); clearTimeout(box._it); box._it = setTimeout(() => box.classList.remove('intro'), 4500);
  }
  list.forEach(t => updateTracker(panels[t.id], t, weeks, intro || box.classList.contains('intro')));
}

/* ───────── weekly goals + ring ───────── */
let ringRef = null;
function renderGoals() {
  const el = $('#goals'), now = new Date();
  if (!ringRef) {
    const C = 2 * Math.PI * 70;
    const val = document.createElementNS(NS, 'circle'); val.setAttribute('class', 'val'); val.setAttribute('cx', 80); val.setAttribute('cy', 80); val.setAttribute('r', 70); val.setAttribute('stroke-dasharray', C); val.setAttribute('stroke-dashoffset', C);
    const trk = document.createElementNS(NS, 'circle'); trk.setAttribute('class', 'trk'); trk.setAttribute('cx', 80); trk.setAttribute('cy', 80); trk.setAttribute('r', 70);
    const sv = document.createElementNS(NS, 'svg'); sv.setAttribute('viewBox', '0 0 160 160');
    sv.innerHTML = '<defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--a)"/><stop offset="1" style="stop-color:var(--a2)"/></linearGradient></defs>';
    sv.append(trk, val);
    ringRef = { C, val, num: h('span', '0'), list: h('div.glist'), head: h('div'), };
    ringRef.pct = h('div.pct', h('div', ringRef.num, h('span', '%')), h('small', 'DONE'));
    el.append(ringRef.head, h('div.body', h('div.ring', sv, ringRef.pct), ringRef.list));
  }
  mount(ringRef.head, 'h' + S.settings.bilingual, () => head('spark', '今週の進捗', 'This Week'));
  const gs = S.goals.slice(0, 6), pr = gs.map(g => goalProgress(S, g, now));
  const avg = gs.length ? pr.reduce((a, x) => a + x.p, 0) / gs.length : 0;
  ringRef.val.setAttribute('stroke-dashoffset', ringRef.C * (1 - avg));
  tween(ringRef.num, Math.round(avg * 100));
  mount(ringRef.list, JSON.stringify([gs.map((g, i) => [g.id, g.text, g.jp, pr[i].done, pr[i].label]), S.settings.bilingual]), () => gs.length
    ? gs.map((g, i) => h('div.g' + (pr[i].done ? '.done' : ''), h('div.bx', svg('<path d="M5 12.5l4.5 4.5L19 7.5" pathLength="22"/>', '')), h('div.tx', bi() && g.jp ? g.jp : g.text), h('div.pr', pr[i].label)))
    : h('div.empty', 'No weekly goals yet — add some from your phone.'));
}

/* ───────── weekly summary ───────── */
function renderSummary() {
  const el = $('#summary'), now = new Date(), list = visible().slice(0, 5);
  const rows = list.map(t => ({ t, ws: weekStats(S, t.id, now) }));
  mount(el, JSON.stringify([rows.map(r => [r.t.id, r.t.name, r.ws.cur, r.ws.pct, r.ws.bars]), S.settings.bilingual]), () => [
    head('chart', '統計サマリー', 'Weekly Summary', 'vs last week'),
    h('div.rows', rows.map(({ t, ws }) => {
      const max = Math.max(1, ...ws.bars.map(b => b || 0)), d = deltaInfo(ws.pct);
      return h('div.srow', { style: { '--c': t.color } }, h('i.dot'),
        h('div.nm', bi() && t.jp ? t.jp : t.name, bi() && t.jp ? h('small', t.name) : null),
        h('div.vl', fmtUnit(ws.cur, t.unit)),
        h('div.spark7', ws.bars.map((b, i) => h('i' + (b == null ? '.nil' : ''), { style: { height: b == null ? '3px' : Math.max(12, (b / max) * 100) + '%', '--i': i } }))),
        h('div.delta.' + d.cls, d.txt));
    })),
  ]);
}

/* ───────── events ───────── */
function renderEvents() {
  const el = $('#events'), now = new Date(), list = upcoming(S.events, now, 4);
  const rows = list.map(({ ev, start }) => ({ ev, start, r: relLabel(start, !!ev.time, now) }));
  mount(el, JSON.stringify([rows.map(x => [x.ev.id, x.ev.title, x.ev.sub, x.start.getTime(), x.r.tag, x.ev.color]), S.settings.bilingual]), () => [
    head('cal', '今後の予定', 'Upcoming Events'),
    rows.length ? rows.map(({ ev, start, r }) => h('div.ev' + (r.soon ? '.soon' : '') + (r.now ? '.now' : ''), { style: { '--ec': ev.color } },
      h('div.date', h('div.mo', MONTHS[start.getMonth()]), h('div.dy', pad2(start.getDate()))),
      h('div', h('div.evt', ev.title), ev.sub ? h('div.evs', ev.sub) : null),
      h('div.r', h('div.tag', r.tag), r.time ? h('div.tm', r.time) : null)))
      : h('div.empty', 'Nothing scheduled — add events from your phone.'),
  ]);
}

/* ───────── projects + reports ───────── */
function renderProjects() {
  const el = $('#projects');
  const list = S.projects.filter(p => p.status !== 'done').sort((a, b) => (a.status === 'paused') - (b.status === 'paused') || (a.order || 0) - (b.order || 0)).slice(0, 4);
  const sig = JSON.stringify([list.map(p => [p.id, p.name, p.sub, p.icon, p.color, p.status, projectProgress(p), (p.milestones.find(m => !m.done) || {}).text]), S.settings.bilingual]);
  if (mount(el, sig, () => [
    head('layers', '進行中のプロジェクト', 'Active Projects', `${S.projects.filter(p => p.status === 'active').length} active`),
    list.length ? list.map(p => {
      const pr = projectProgress(p), nxt = p.milestones.find(m => !m.done);
      return h('div.proj' + (p.status === 'paused' ? '.paused' : ''), { style: { '--c': p.color } },
        h('div.pic', p.icon || '◆'),
        h('div', h('div.pn', h('b', p.name), p.status === 'paused' ? h('small', 'paused') : null),
          h('div.psub', nxt ? `Next: ${nxt.text}` : (p.sub || ' ')),
          h('div.bar', h('i', { style: { width: '0%' }, 'data-w': pr }))),
        h('div.pp', pr + '%'));
    }) : h('div.empty', 'No active projects — add one from your phone.'),
  ])) requestAnimationFrame(() => requestAnimationFrame(() => $$('.bar > i[data-w]', el).forEach(i => { i.style.width = i.dataset.w + '%'; })));
}
function renderReports() {
  const el = $('#reports'), list = S.reports.slice(0, 3), pj = Object.fromEntries(S.projects.map(p => [p.id, p]));
  el.style.display = list.length ? '' : 'none';
  mount(el, JSON.stringify([list.map(r => [r.id, r.text, r.project]), S.settings.bilingual, Math.floor(Date.now() / 6e5)]), () => [
    head('doc', '進捗レポート', 'Progress Reports'),
    list.map(r => { const p = pj[r.project]; return h('div.rep', p ? h('span.chip', { style: { '--c': p.color } }, p.name) : h('span.chip', 'note'), h('div.tx', r.text), h('div.ag', ago(r.ts))); }),
  ]);
}

/* ───────── system bar ───────── */
let sys = null;
function spark(cv, data, color) {
  const dpr = 2, w = cv.width = 120 * dpr, hh = cv.height = 34 * dpr, c = cv.getContext('2d');
  if (data.length < 2) return;
  const n = 60, step = w / (n - 1), pad = 4 * dpr;
  const pts = data.map((v, i) => [(n - data.length + i) * step, hh - pad - (Math.min(v, 100) / 100) * (hh - pad * 2)]);
  const path = () => { c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length - 1; i++) { const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2; c.quadraticCurveTo(pts[i][0], pts[i][1], mx, my); } c.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]); };
  path(); c.lineTo(pts[pts.length - 1][0], hh); c.lineTo(pts[0][0], hh); c.closePath();
  const g = c.createLinearGradient(0, 0, 0, hh); g.addColorStop(0, color + '55'); g.addColorStop(1, color + '00'); c.fillStyle = g; c.fill();
  path(); c.strokeStyle = color; c.lineWidth = 2 * dpr * .8; c.lineJoin = 'round'; c.shadowColor = color; c.shadowBlur = 8; c.stroke();
}
const level = (v, hot = 70, crit = 88) => v == null ? 'na' : v >= crit ? 'crit' : v >= hot ? 'hot' : '';
function buildSys() {
  const mk = lb => ({ v: h('span.v'), cv: h('canvas') });
  const cpu = mk(), gpu = mk();
  sys = {
    cpu, gpu,
    cpuBlk: h('div.blk', h('span.lb', 'CPU'), cpu.v, cpu.cv),
    gpuBlk: h('div.blk', h('span.lb', 'GPU'), gpu.v, gpu.cv),
    ramTx: h('div.ramtx'), ramBar: h('i'), ramBlk: null,
    cpuT: h('span.v'), gpuT: h('span.v'), tBlk: null,
    dn: h('span.dn'), up: h('span.upc'), up2: h('span'), host: h('small'),
  };
  sys.ramBlk = h('div.blk', h('span.lb', 'RAM'), h('div.ramwrap', sys.ramTx, h('div.bar', sys.ramBar)));
  sys.tBlk = h('div.blk', h('span.lb', 'TEMP'), h('span.lb', 'CPU'), sys.cpuT, h('span.lb', 'GPU'), sys.gpuT);
  $('#sysbar').append(
    h('div.sys', svg(ICON.monitor, ''), h('div.nm', bi() ? 'システム' : 'System', sys.host)),
    sys.cpuBlk, sys.gpuBlk, sys.ramBlk, sys.tBlk,
    h('div.sp'), h('div.blk', h('div.net', sys.dn, sys.up)), h('div.blk', h('span.lb', 'UP'), sys.up2));
  $('#sysbar').firstChild.style.animation = 'none';
}
function renderSys() {
  if (!sys) buildSys();
  const s = stats; if (!s) return;
  const css = getComputedStyle(document.body), A = css.getPropertyValue('--a').trim(), A2 = css.getPropertyValue('--a2').trim();
  sys.host.textContent = (S && S.meta ? S.meta.host : '') || '';
  sys.cpu.v.innerHTML = ''; sys.cpu.v.append(`${s.cpu}`, h('small', '%'));
  sys.cpuBlk.className = 'blk ' + level(s.cpu); spark(sys.cpu.cv, hist.cpu, A);
  if (s.gpu) { sys.gpu.v.innerHTML = ''; sys.gpu.v.append(`${Math.round(s.gpu.util)}`, h('small', '%')); sys.gpuBlk.className = 'blk ' + level(s.gpu.util); spark(sys.gpu.cv, hist.gpu, A2); }
  else { sys.gpu.v.textContent = 'N/A'; sys.gpuBlk.className = 'blk na'; spark(sys.gpu.cv, [], A2); }
  const gb = b => (b / 1073741824).toFixed(1);
  sys.ramTx.textContent = `${gb(s.ram.used)} / ${gb(s.ram.total)} GB (${s.ram.pct}%)`;
  sys.ramBar.style.width = s.ram.pct + '%'; sys.ramBar.parentNode.style.setProperty('--c', s.ram.pct > 88 ? 'var(--bad)' : s.ram.pct > 75 ? 'var(--warn)' : A2);
  const tv = (el, v) => { el.innerHTML = ''; if (v == null) { el.textContent = '—'; el.className = 'v na'; } else { el.append(`${Math.round(v)}`, h('small', '°C')); el.className = 'v ' + level(v, 75, 88); } };
  tv(sys.cpuT, s.cpuTemp); tv(sys.gpuT, s.gpu ? s.gpu.temp : null);
  sys.dn.textContent = '↓ ' + fmtBytes(s.net && s.net.down); sys.up.textContent = '↑ ' + fmtBytes(s.net && s.net.up);
  sys.up2.textContent = fmtUptime(s.uptime);
}

/* ───────── particles ───────── */
const fx = (() => {
  const cv = $('#fx'), ctx = cv.getContext('2d'); let W = 0, H = 0, parts = [], mode = '', last = 0, color = '#ff7eb6', sprite = null, running = true;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rgb = hex => { const n = parseInt(hex.replace('#', ''), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const mkSprite = hex => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); const [r, gg, b] = rgb(hex); const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, `rgba(${r},${gg},${b},1)`); gr.addColorStop(.25, `rgba(${r},${gg},${b},.55)`); gr.addColorStop(1, `rgba(${r},${gg},${b},0)`); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return c; };
  const resize = () => { W = cv.width = innerWidth; H = cv.height = innerHeight; };
  const spawn = init => {
    switch (mode) {
      case 'sakura': return { x: rnd(0, W), y: init ? rnd(0, H) : rnd(-60, -10), s: rnd(5, 11), vy: rnd(16, 34), vx: rnd(-6, 16), r: rnd(0, 6.28), vr: rnd(-1.2, 1.2), ph: rnd(0, 6.28), a: rnd(.35, .85), k: rnd(.5, .9) };
      case 'neon': return { x: rnd(0, W), y: init ? rnd(0, H) : H + 20, s: rnd(1.5, 3.5), vy: -rnd(18, 60), vx: 0, a: rnd(.2, .7), ph: rnd(0, 6.28), sq: Math.random() < .5 };
      case 'aurora': return { x: rnd(0, W), y: rnd(0, H), s: rnd(8, 22), vy: rnd(-8, 8), vx: rnd(-8, 8), ph: rnd(0, 6.28), a: rnd(.3, .9), sp: rnd(.4, 1.2) };
      case 'ember': return { x: rnd(0, W), y: init ? rnd(0, H) : H + 20, s: rnd(5, 14), vy: -rnd(25, 70), vx: rnd(-14, 14), ph: rnd(0, 6.28), a: rnd(.35, .9), life: rnd(.4, 1) };
    }
  };
  const setMode = (m, lite) => {
    if (m === mode && !!lite === !running) return;
    mode = m; running = !lite; color = getComputedStyle(document.body).getPropertyValue('--a').trim(); sprite = mkSprite(color);
    const n = running ? Math.min(46, Math.round((innerWidth * innerHeight) / (m === 'aurora' ? 70000 : 52000))) : 0;
    parts = Array.from({ length: n }, () => spawn(true)); if (!running) ctx.clearRect(0, 0, W, H);
  };
  const frame = t => {
    requestAnimationFrame(frame);
    if (!running || document.hidden || t - last < 33) return;
    const dt = Math.min(.1, (t - last) / 1000); last = t; ctx.clearRect(0, 0, W, H); const sec = t / 1000;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (mode === 'sakura') {
        p.y += p.vy * dt; p.x += (p.vx + Math.sin(sec * .9 + p.ph) * 22) * dt; p.r += p.vr * dt;
        if (p.y > H + 20 || p.x > W + 40) parts[i] = spawn(false);
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.scale(1, Math.abs(Math.cos(sec * .8 + p.ph)) * .5 + .5); ctx.globalAlpha = p.a;
        const g = ctx.createLinearGradient(-p.s, 0, p.s, 0); g.addColorStop(0, '#ffd1e6'); g.addColorStop(1, color); ctx.fillStyle = g;
        ctx.beginPath(); ctx.moveTo(0, -p.s); ctx.bezierCurveTo(p.s * 1.1, -p.s * .6, p.s * .9, p.s * .8, 0, p.s); ctx.bezierCurveTo(-p.s * .9, p.s * .8, -p.s * 1.1, -p.s * .6, 0, -p.s); ctx.fill(); ctx.restore();
      } else if (mode === 'neon') {
        p.y += p.vy * dt; if (p.y < -20) parts[i] = spawn(false);
        ctx.globalAlpha = p.a * (.6 + .4 * Math.sin(sec * 3 + p.ph)); ctx.fillStyle = color; if (p.sq) ctx.fillRect(p.x, p.y, p.s, p.s); else ctx.fillRect(p.x, p.y, 1.2, p.s * 7);
      } else if (mode === 'aurora') {
        p.x += (p.vx + Math.sin(sec * .3 + p.ph) * 6) * dt; p.y += (p.vy + Math.cos(sec * .25 + p.ph) * 6) * dt;
        if (p.x < -30) p.x = W + 20; if (p.x > W + 30) p.x = -20; if (p.y < -30) p.y = H + 20; if (p.y > H + 30) p.y = -20;
        ctx.globalAlpha = p.a * (.35 + .65 * Math.abs(Math.sin(sec * p.sp + p.ph))); ctx.drawImage(sprite, p.x - p.s, p.y - p.s, p.s * 2, p.s * 2);
      } else if (mode === 'ember') {
        p.y += p.vy * dt; p.x += (p.vx + Math.sin(sec * 1.4 + p.ph) * 12) * dt; if (p.y < -30) parts[i] = spawn(false);
        ctx.globalAlpha = p.a * Math.max(0, Math.min(1, p.y / H + .15)); ctx.drawImage(sprite, p.x - p.s, p.y - p.s, p.s * 2, p.s * 2);
      }
    }
    ctx.globalAlpha = 1;
  };
  addEventListener('resize', () => { resize(); const m = mode; mode = ''; setMode(m, !running); });
  resize(); requestAnimationFrame(frame);
  return { setMode };
})();

/* ───────── dim / burn-in / housekeeping ───────── */
function applyDim() {
  if (!S) return; const s = S.settings, n = new Date(), m = n.getHours() * 60 + n.getMinutes();
  const [fh, fm] = s.dimFrom.split(':').map(Number), [th, tm] = s.dimTo.split(':').map(Number), f = fh * 60 + fm, t = th * 60 + tm;
  const inWin = f <= t ? (m >= f && m < t) : (m >= f || m < t);
  $('#dim').style.opacity = s.dimEnabled && inWin ? s.dimLevel : 0;
}
function shift() {
  const on = S && S.settings.burnIn, r = () => Math.round((Math.random() * 2 - 1) * 5);
  stage.style.setProperty('--dx', on ? r() + 'px' : '0px'); stage.style.setProperty('--dy', on ? r() + 'px' : '0px');
}
let idleT; const status = $('#status');
addEventListener('mousemove', () => { document.body.classList.remove('idle'); clearTimeout(idleT); idleT = setTimeout(() => document.body.classList.add('idle'), 3000); });
addEventListener('click', () => { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); });
addEventListener('keydown', e => {
  if (e.key === 'f') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
  if (e.key === 'b' || e.key === 'B') Brief.toggle();            // morning brief
  if (e.key === 'Escape') Brief.stop();
});

/* ───────── wiring ───────── */
let themeApplied = '';
function renderAll() {
  const st = S.settings;
  document.body.dataset.theme = st.theme; document.body.classList.toggle('lite', st.effects === 'lite');
  const fxMode = { sakura: 'sakura', neon: 'neon', aurora: 'aurora', ember: 'ember' }[st.theme] || 'sakura';
  requestAnimationFrame(() => fx.setMode(fxMode, st.effects === 'lite'));
  tick(); renderProgs(); renderTrackers(); renderGoals(); renderSummary(); renderEvents(); renderProjects(); renderReports();
  if (qEvery === 0) showQuote(true); setupQuotes(); applyDim(); shift();
}
connectLive({
  role: 'display', onBrief: m => Brief.command(m),
  onState: s => { S = s; renderAll(); },
  onHello: j => { if (j.history) j.history.forEach(p => { hist.cpu.push(p.cpu); if (p.gpu != null) hist.gpu.push(p.gpu); }); },
  onStats: s => { stats = s; hist.cpu.push(s.cpu); if (s.gpu) hist.gpu.push(s.gpu.util); ['cpu', 'gpu'].forEach(k => { while (hist[k].length > 60) hist[k].shift(); }); renderSys(); },
  onStatus: ok => { status.classList.toggle('show', !ok); status.classList.toggle('ok', ok); status.lastChild.textContent = ok ? 'live' : 'reconnecting…'; },
});
setInterval(() => { if (!S) return; tick(); }, 1000);
setInterval(() => { if (!S) return; renderProgs(); renderTrackers(); renderEvents(); renderGoals(); renderSummary(); renderReports(); }, 20000);
setInterval(() => { if (!S) return; applyDim(); shift(); const n = new Date(); if (n.getHours() === 4 && n.getMinutes() < 2 && Date.now() - loadedAt > 3 * 3600e3 && !Brief.active()) location.reload(); }, 60000);
