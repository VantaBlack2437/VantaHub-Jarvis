#!/usr/bin/env node
'use strict';
/**
 * VantaHub server — zero dependencies, Node 18+.
 *  - stores all data in data/state.json (atomic writes + daily backups)
 *  - pushes live updates to every open page over Server-Sent Events
 *  - samples CPU / RAM / GPU / temps / network of THIS machine every 2 s
 *  - syncs GitHub + LeetCode activity into heatmaps
 *  - reads are open on your LAN, writes need your PIN
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');

const VERSION = '1.0.0';
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const BACKUPS = path.join(DATA, 'backups');
fs.mkdirSync(BACKUPS, { recursive: true });

/* ───────────────────────── helpers ───────────────────────── */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => ymd(new Date());
const uid = () => crypto.randomBytes(5).toString('hex');
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v, min, max, def) => { v = Number(v); return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def; };
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseYmd(s));
const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const hex = (v, def) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : def);
const readJson = (p, def) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } };
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

/* ───────────────────────── config (secrets live here, never sent to browsers) ───────────────────────── */
const cfgPath = path.join(DATA, 'config.json');
const config = readJson(cfgPath, {});
let firstRun = false;
if (!config.pin) { config.pin = String(crypto.randomInt(100000, 1000000)); firstRun = true; }
const saveConfig = () => fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2), { mode: 0o600 });
saveConfig();
const PORT = Number(process.env.PORT) || config.port || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const getPin = () => String(process.env.VANTA_PIN || config.pin);
const getGithubToken = () => process.env.GITHUB_TOKEN || config.githubToken || '';

/* ───────────────────────── state ───────────────────────── */
const statePath = path.join(DATA, 'state.json');

const DEFAULT_QUOTES = [
  { jp: '継続は力なり。', en: 'Continuing is power.' },
  { jp: '千里の道も一歩から。', en: 'A journey of a thousand miles begins with a single step.' },
  { jp: '塵も積もれば山となる。', en: 'Even dust, piled up, becomes a mountain.' },
  { jp: '七転び八起き。', en: 'Fall seven times, stand up eight.' },
  { jp: '小さな積み重ねが、大きな成果を生む。', en: 'Small, consistent efforts create great results.' },
];

function defaults() {
  return {
    version: 1, rev: 0, demo: false,
    settings: {
      name: '', theme: 'sakura', effects: 'full', bilingual: true,
      clock24: true, showSeconds: false, weeks: 53, quoteInterval: 40,
      dimEnabled: true, dimFrom: '23:30', dimTo: '07:00', dimLevel: 0.5,
      burnIn: true, github: '', leetcode: '',
    },
    trackers: [
      { id: 'japanese', name: 'Japanese', jp: '日本語', color: '#ff7eb6', unit: 'min', icon: '日', source: 'manual', quick: [15, 30, 60], show: true },
      { id: 'projects', name: 'Projects', jp: 'プロジェクト', color: '#6aa9ff', unit: 'min', icon: '⚙', source: 'manual', quick: [30, 60, 120], show: true },
      { id: 'github', name: 'GitHub', jp: '', color: '#43e08a', unit: 'commits', icon: '</>', source: 'github', quick: [1, 2, 5], show: true },
      { id: 'leetcode', name: 'LeetCode', jp: '', color: '#ffb547', unit: 'solves', icon: 'LC', source: 'leetcode', quick: [1, 2, 3], show: true },
    ],
    log: {}, synced: {}, syncMeta: {},
    events: [], projects: [], reports: [], goals: [],
    quotes: DEFAULT_QUOTES,
  };
}

function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function seedDemo(s) {
  const r = rng(20261108);
  const now = new Date();
  const wk = d => { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return ymd(x); };
  const pick = a => a[Math.floor(r() * a.length)];
  s.log = { japanese: {}, projects: {} }; s.synced = { github: {}, leetcode: {} };
  for (let i = 330; i >= 0; i--) {
    const d = addDays(now, -i), k = ymd(d), wd = (d.getDay() + 6) % 7, recent = i < 14;
    const ramp = 0.55 + 0.4 * (1 - i / 330);
    if (recent || r() < (wd < 5 ? 0.8 : 0.6) * ramp + 0.1) s.log.japanese[k] = pick([15, 20, 30, 30, 45, 60]);
    if (recent && r() < 0.8 || r() < (wd < 5 ? 0.62 : 0.78) * ramp) s.log.projects[k] = pick([30, 45, 60, 90, 120, 180]);
    if (r() < 0.72 * ramp + 0.08) s.synced.github[k] = 1 + Math.floor(r() * r() * 14);
    if (r() < 0.45 * ramp) s.synced.leetcode[k] = 1 + Math.floor(r() * 4);
  }
  s.syncMeta = {
    github: { at: Date.now(), ok: true, meta: 'demo data' },
    leetcode: { at: Date.now(), ok: true, meta: 'Solved 142 · Rating 1650' },
  };
  const at = (dd, hh, mm) => { const d = addDays(now, dd); return { date: ymd(d), time: `${pad(hh)}:${pad(mm)}` }; };
  s.events = [
    { id: uid(), title: 'Robotics sync', sub: 'Weekly standup', ...at(0, 23, 59), repeat: 'weekly', color: '#6aa9ff' },
    { id: uid(), title: 'Project progress review', sub: 'Demo event', ...at(1, 10, 0), repeat: 'none', color: '#ff7eb6' },
    { id: uid(), title: 'Japanese revision — N4 grammar', sub: '', ...at(2, 19, 30), repeat: 'none', color: '#b48cff' },
    { id: uid(), title: 'Training run: tuning', sub: 'Check the logs first', ...at(4, 9, 0), repeat: 'none', color: '#43e08a' },
    { id: uid(), title: 'Weekly review', sub: 'Plan next week', ...at(6, 18, 0), repeat: 'weekly', color: '#ffb547' },
  ];
  s.projects = [
    { id: 'p1', name: 'Quadruped Robot', sub: '8-DOF walking prototype', icon: '🦿', color: '#6aa9ff', status: 'active', progress: 68, order: 1, updated: Date.now(),
      milestones: [{ id: uid(), text: 'Leg kinematics', done: true }, { id: uid(), text: 'Gait controller', done: true }, { id: uid(), text: 'IMU balance loop', done: false }, { id: uid(), text: 'Terrain test', done: false }] },
    { id: 'p2', name: 'Plotter Rebuild', sub: 'Salvaged printer → pen plotter', icon: '✒️', color: '#b48cff', status: 'active', progress: 71, order: 2, updated: Date.now(), milestones: [] },
    { id: 'p3', name: 'Racing AI', sub: 'RL agent, reward tuning', icon: '🏎️', color: '#ff7eb6', status: 'active', progress: 34, order: 3, updated: Date.now(), milestones: [] },
    { id: 'p4', name: 'Portfolio Site', sub: 'Redesign + case studies', icon: '🌐', color: '#43e08a', status: 'active', progress: 12, order: 4, updated: Date.now(), milestones: [] },
  ];
  s.reports = [
    { id: uid(), project: 'p1', text: 'Gait now stable at slow speed; next step is feeding IMU into the balance loop.', date: ymd(addDays(now, -1)), ts: Date.now() - 864e5 },
    { id: uid(), project: 'p3', text: 'Reward shaping v3 improved lap time ~8%. Overfits on track B, needs more variety.', date: ymd(addDays(now, -3)), ts: Date.now() - 3 * 864e5 },
    { id: uid(), project: 'p2', text: 'Both axes calibrated. First clean test drawing done.', date: ymd(addDays(now, -5)), ts: Date.now() - 5 * 864e5 },
  ];
  s.goals = [
    { id: uid(), text: 'Study Japanese', jp: '日本語の学習', type: 'tracker', tracker: 'japanese', target: 5, mode: 'days', doneWeek: '' },
    { id: uid(), text: 'LeetCode solves', jp: '', type: 'tracker', tracker: 'leetcode', target: 3, mode: 'sum', doneWeek: '' },
    { id: uid(), text: 'Update robot design doc', jp: '', type: 'check', tracker: '', target: 1, mode: 'days', doneWeek: '' },
    { id: uid(), text: 'Write the weekly report', jp: '', type: 'check', tracker: '', target: 1, mode: 'days', doneWeek: '' },
  ];
  s.demo = true;
  return s;
}

let state;
{
  const loaded = readJson(statePath, null);
  if (loaded && typeof loaded === 'object') {
    const d = defaults();
    state = { ...d, ...loaded, settings: { ...d.settings, ...(loaded.settings || {}) } };
  } else {
    state = seedDemo(defaults());
  }
}

let saveTimer = null;
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  try {
    const tmp = statePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, statePath);
    const b = path.join(BACKUPS, `state-${today()}.json`);
    if (!fs.existsSync(b)) {
      fs.copyFileSync(statePath, b);
      const all = fs.readdirSync(BACKUPS).filter(f => f.startsWith('state-')).sort();
      all.slice(0, Math.max(0, all.length - 21)).forEach(f => fs.unlink(path.join(BACKUPS, f), () => {}));
    }
  } catch (e) { log('save failed:', e.message); }
}
const scheduleSave = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 400); };
saveNow();

/* ───────────────────────── live push (SSE) ───────────────────────── */
const clients = new Set();
const lanAddrs = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
function publicState() {
  return { ...state, meta: { version: VERSION, hasGithubToken: !!getGithubToken(), host: os.hostname(), lan: lanAddrs(), port: PORT } };
}
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) { try { res.write(msg); } catch { clients.delete(res); } }
}
function touch() { state.rev++; scheduleSave(); broadcast('state', publicState()); }
const brief = require('./brief-routes')({ config, broadcast, clients, log });   // morning brief (Jarvis)

/* ───────────────────────── operations (all writes go through here) ───────────────────────── */
const ops = {
  log(b) {
    const t = state.trackers.find(x => x.id === b.tracker);
    if (!t) throw fail('unknown tracker');
    const date = isDate(b.date) ? b.date : today();
    if (date > ymd(addDays(new Date(), 1))) throw fail('date is in the future');
    const m = (state.log[t.id] ||= {});
    const cur = m[date] || 0;
    const v = Math.max(0, Math.round(b.set != null ? num(b.set, 0, 1e6, 0) : cur + num(b.delta ?? 1, -1e6, 1e6, 1)));
    if (v === 0) delete m[date]; else m[date] = v;
  },

  'tracker.save'(b) {
    const old = state.trackers.find(t => t.id === b.id);
    const name = str(b.name, 40); if (!name) throw fail('name required');
    const unit = str(b.unit, 16) || 'count';
    const t = {
      id: old ? old.id : (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tracker') + '-' + uid().slice(0, 4),
      name, jp: str(b.jp, 40), color: hex(b.color, '#9d8cff'), unit,
      icon: str(b.icon, 4) || name.slice(0, 1).toUpperCase(),
      source: ['manual', 'github', 'leetcode'].includes(b.source) ? b.source : 'manual',
      quick: (Array.isArray(b.quick) ? b.quick : [1, 5, 10]).map(n => Math.round(num(n, 1, 9999, 0))).filter(Boolean).slice(0, 4),
      show: b.show !== false,
    };
    if (!t.quick.length) t.quick = [1, 5, 10];
    if (old) Object.assign(old, t); else state.trackers.push(t);
  },
  'tracker.delete'(b) {
    state.trackers = state.trackers.filter(t => t.id !== b.id);
    delete state.log[b.id]; delete state.synced[b.id];
    state.goals = state.goals.filter(g => g.tracker !== b.id);
  },
  'tracker.order'(b) {
    if (!Array.isArray(b.ids)) throw fail('ids required');
    const by = Object.fromEntries(state.trackers.map(t => [t.id, t]));
    const ordered = b.ids.map(i => by[i]).filter(Boolean);
    state.trackers.forEach(t => { if (!ordered.includes(t)) ordered.push(t); });
    state.trackers = ordered;
  },

  'event.save'(b) {
    const title = str(b.title, 80); if (!title) throw fail('title required');
    if (!isDate(b.date)) throw fail('date required');
    const e = {
      id: b.id || uid(), title, sub: str(b.sub, 120), date: b.date,
      time: isTime(b.time) ? b.time : '',
      repeat: ['none', 'daily', 'weekdays', 'weekly', 'monthly'].includes(b.repeat) ? b.repeat : 'none',
      color: hex(b.color, '#9d8cff'),
    };
    const i = state.events.findIndex(x => x.id === e.id);
    if (i >= 0) state.events[i] = e; else state.events.push(e);
  },
  'event.delete'(b) { state.events = state.events.filter(e => e.id !== b.id); },

  'project.save'(b) {
    const name = str(b.name, 60); if (!name) throw fail('name required');
    const old = state.projects.find(p => p.id === b.id);
    const p = {
      id: old ? old.id : uid(), name, sub: str(b.sub, 120), icon: str(b.icon, 4) || '◆',
      color: hex(b.color, '#6aa9ff'),
      status: ['active', 'paused', 'done'].includes(b.status) ? b.status : 'active',
      progress: Math.round(num(b.progress, 0, 100, old ? old.progress : 0)),
      order: old ? old.order : (Math.max(0, ...state.projects.map(x => x.order || 0)) + 1),
      milestones: (Array.isArray(b.milestones) ? b.milestones : (old ? old.milestones : [])).slice(0, 30)
        .map(m => ({ id: m.id || uid(), text: str(m.text, 100), done: !!m.done })).filter(m => m.text),
      updated: Date.now(),
    };
    if (old) Object.assign(old, p); else state.projects.push(p);
  },
  'project.delete'(b) {
    state.projects = state.projects.filter(p => p.id !== b.id);
    state.reports = state.reports.filter(r => r.project !== b.id);
  },
  'milestone.toggle'(b) {
    const p = state.projects.find(x => x.id === b.project); if (!p) throw fail('unknown project');
    const m = p.milestones.find(x => x.id === b.id); if (!m) throw fail('unknown milestone');
    m.done = b.done != null ? !!b.done : !m.done; p.updated = Date.now();
  },

  'report.add'(b) {
    const text = str(b.text, 400); if (!text) throw fail('text required');
    state.reports.unshift({ id: uid(), project: str(b.project, 20), text, date: isDate(b.date) ? b.date : today(), ts: Date.now() });
    state.reports = state.reports.slice(0, 200);
    const p = state.projects.find(x => x.id === b.project); if (p) p.updated = Date.now();
  },
  'report.delete'(b) { state.reports = state.reports.filter(r => r.id !== b.id); },

  'goal.save'(b) {
    const text = str(b.text, 80); if (!text) throw fail('text required');
    const type = b.type === 'tracker' ? 'tracker' : 'check';
    if (type === 'tracker' && !state.trackers.some(t => t.id === b.tracker)) throw fail('pick a tracker');
    const old = state.goals.find(g => g.id === b.id);
    const g = {
      id: old ? old.id : uid(), text, jp: str(b.jp, 80), type,
      tracker: type === 'tracker' ? b.tracker : '',
      target: Math.round(num(b.target, 1, 100000, 1)),
      mode: b.mode === 'sum' ? 'sum' : 'days',
      doneWeek: old ? old.doneWeek : '',
    };
    if (old) Object.assign(old, g); else state.goals.push(g);
  },
  'goal.toggle'(b) {
    const g = state.goals.find(x => x.id === b.id); if (!g) throw fail('unknown goal');
    g.doneWeek = b.done ? (isDate(b.week) ? b.week : '') : '';
  },
  'goal.delete'(b) { state.goals = state.goals.filter(g => g.id !== b.id); },

  'settings.save'(b) {
    const s = state.settings, i = b.settings || {};
    if ('name' in i) s.name = str(i.name, 30);
    if (['sakura', 'neon', 'aurora', 'ember'].includes(i.theme)) s.theme = i.theme;
    if (['full', 'lite'].includes(i.effects)) s.effects = i.effects;
    for (const k of ['bilingual', 'clock24', 'showSeconds', 'dimEnabled', 'burnIn']) if (k in i) s[k] = !!i[k];
    if ('weeks' in i) s.weeks = Math.round(num(i.weeks, 13, 53, 53));
    if ('quoteInterval' in i) s.quoteInterval = Math.round(num(i.quoteInterval, 10, 3600, 40));
    if ('dimLevel' in i) s.dimLevel = num(i.dimLevel, 0, 0.9, 0.5);
    if (isTime(i.dimFrom)) s.dimFrom = i.dimFrom;
    if (isTime(i.dimTo)) s.dimTo = i.dimTo;
    if ('github' in i) s.github = str(i.github, 60).replace(/[^A-Za-z0-9-]/g, '');
    if ('leetcode' in i) s.leetcode = str(i.leetcode, 60).replace(/[^A-Za-z0-9_-]/g, '');
    if (Array.isArray(i.quotes)) {
      state.quotes = i.quotes.slice(0, 50).map(q => ({ jp: str(q.jp, 120), en: str(q.en, 200) })).filter(q => q.jp || q.en);
      if (!state.quotes.length) state.quotes = DEFAULT_QUOTES;
    }
    if (typeof b.githubToken === 'string') { config.githubToken = b.githubToken.trim(); saveConfig(); }
    if (typeof b.newPin === 'string' && b.newPin.trim()) {
      if (!/^\d{4,12}$/.test(b.newPin.trim())) throw fail('PIN must be 4–12 digits');
      config.pin = b.newPin.trim(); saveConfig();
    }
    setTimeout(() => syncAll().catch(() => {}), 200);
  },

  'sync.now'() { return syncAll(true); },
  'brief.play'() { return brief.play(); },
  'brief.stop'() { return brief.stop(); },

  'demo.clear'() {
    state.log = {}; state.synced = {}; state.syncMeta = {};
    state.events = []; state.projects = []; state.reports = []; state.goals = []; state.demo = false;
  },
  'demo.load'() { const keep = state.settings, trk = state.trackers; state = seedDemo({ ...defaults(), settings: keep, trackers: trk }); },
};

/* ───────────────────────── GitHub + LeetCode sync ───────────────────────── */
let syncing = null;
async function fetchJson(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).host} replied ${r.status}`);
  return r.json();
}

async function githubDays(user) {
  const token = getGithubToken();
  const out = {}; let total = 0;
  if (token) { // exact numbers via GraphQL
    const to = new Date(), from = addDays(to, -364);
    const q = `query($l:String!,$f:DateTime!,$t:DateTime!){user(login:$l){contributionsCollection(from:$f,to:$t){contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}`;
    const j = await fetchJson('https://api.github.com/graphql', {
      method: 'POST', headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'VantaHub' },
      body: JSON.stringify({ query: q, variables: { l: user, f: from.toISOString(), t: to.toISOString() } }),
    });
    const cal = j?.data?.user?.contributionsCollection?.contributionCalendar;
    if (!cal) throw new Error(j?.errors?.[0]?.message || 'GitHub user not found');
    total = cal.totalContributions;
    cal.weeks.forEach(w => w.contributionDays.forEach(d => { if (d.contributionCount) out[d.date] = d.contributionCount; }));
  } else { // no token: read the public contribution calendar
    const r = await fetch(`https://github.com/users/${encodeURIComponent(user)}/contributions`, { headers: { 'user-agent': 'Mozilla/5.0 VantaHub' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`github.com replied ${r.status}`);
    const html = await r.text();
    const tips = {};
    for (const m of html.matchAll(/<tool-tip[^>]*\bfor="([^"]+)"[^>]*>\s*([^<]*?)\s*<\/tool-tip>/g)) {
      const n = /^(\d+)\s+contribution/i.exec(m[2]); tips[m[1]] = n ? Number(n[1]) : 0;
    }
    for (const m of html.matchAll(/<td\b[^>]*>/g)) {
      const tag = m[0], date = /data-date="(\d{4}-\d{2}-\d{2})"/.exec(tag), id = /\bid="([^"]+)"/.exec(tag), lvl = /data-level="(\d)"/.exec(tag);
      if (!date) continue;
      const n = id && id[1] in tips ? tips[id[1]] : (lvl ? Number(lvl[1]) * 2 : 0);
      if (n) { out[date[1]] = n; total += n; }
    }
    if (!Object.keys(out).length && !/data-date=/.test(html)) throw new Error('could not read the GitHub calendar (add a token in Settings for exact data)');
  }
  return { days: out, meta: `${total} contributions · last year` };
}

async function leetcodeDays(user) {
  const gql = async (query, variables) => {
    const j = await fetchJson('https://leetcode.com/graphql', {
      method: 'POST', headers: { 'content-type': 'application/json', referer: 'https://leetcode.com', 'user-agent': 'Mozilla/5.0 VantaHub' },
      body: JSON.stringify({ query, variables }),
    });
    if (j.errors && !j.data) throw new Error(j.errors[0].message);
    return j.data;
  };
  const out = {};
  const year = new Date().getFullYear();
  for (const y of [year - 1, year]) {
    const d = await gql(`query($u:String!,$y:Int){matchedUser(username:$u){userCalendar(year:$y){submissionCalendar}}}`, { u: user, y });
    if (!d.matchedUser) throw new Error('LeetCode user not found');
    const cal = JSON.parse(d.matchedUser.userCalendar.submissionCalendar || '{}');
    for (const [ts, n] of Object.entries(cal)) out[new Date(Number(ts) * 1000).toISOString().slice(0, 10)] = n;
  }
  let meta = '';
  try {
    const d = await gql(`query($u:String!){matchedUser(username:$u){submitStatsGlobal{acSubmissionNum{difficulty count}}} userContestRanking(username:$u){rating}}`, { u: user });
    const all = d.matchedUser.submitStatsGlobal.acSubmissionNum.find(x => x.difficulty === 'All');
    const rating = d.userContestRanking?.rating;
    meta = `Solved ${all ? all.count : '?'}` + (rating ? ` · Rating ${Math.round(rating)}` : '');
  } catch { /* stats are optional */ }
  return { days: out, meta };
}

async function syncOne(source) {
  const user = source === 'github' ? state.settings.github : state.settings.leetcode;
  const targets = state.trackers.filter(t => t.source === source);
  if (!targets.length) return;
  if (!user) { if (state.syncMeta[source] && !state.syncMeta[source].ok) delete state.syncMeta[source]; return; }
  try {
    const { days, meta } = await (source === 'github' ? githubDays(user) : leetcodeDays(user));
    const cutoff = ymd(addDays(new Date(), -366));
    for (const t of targets) {
      const keep = Object.fromEntries(Object.entries(state.synced[t.id] || {}).filter(([d]) => d < cutoff));
      state.synced[t.id] = { ...keep, ...days };
    }
    state.syncMeta[source] = { at: Date.now(), ok: true, meta };
    log(`synced ${source}: ${Object.keys(days).length} active days`);
  } catch (e) {
    state.syncMeta[source] = { ...(state.syncMeta[source] || {}), at: Date.now(), ok: false, error: e.message };
    log(`sync ${source} failed: ${e.message}`);
  }
}
function syncAll() {
  if (syncing) return syncing;
  syncing = (async () => { await syncOne('github'); await syncOne('leetcode'); touch(); })().finally(() => { syncing = null; });
  return syncing;
}

/* ───────────────────────── system stats ───────────────────────── */
const FAKE = process.env.FAKE_STATS === '1';
let prevCpu = os.cpus().map(c => c.times);
function cpuPct() {
  const now = os.cpus(); let idle = 0, total = 0;
  now.forEach((c, i) => {
    const p = prevCpu[i]; if (!p) return; const t = c.times;
    const dIdle = t.idle - p.idle;
    idle += dIdle; total += dIdle + (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq);
  });
  prevCpu = now.map(c => c.times);
  return total > 0 ? Math.round((1 - idle / total) * 100) : 0;
}
function ramInfo() {
  let total = os.totalmem(), free = os.freemem();
  if (process.platform === 'linux') {
    try {
      const m = fs.readFileSync('/proc/meminfo', 'utf8');
      total = Number(/MemTotal:\s+(\d+)/.exec(m)[1]) * 1024; free = Number(/MemAvailable:\s+(\d+)/.exec(m)[1]) * 1024;
    } catch { /* fall back to os.* */ }
  }
  const used = total - free;
  return { used, total, pct: Math.round((used / total) * 100) };
}
function run(cmd, args, timeout = 2500) {
  return new Promise(res => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => res(e ? null : String(out))));
}
let gpuRetryAt = 0;
async function gpuInfo() {
  if (Date.now() < gpuRetryAt) return null;
  const out = await run('nvidia-smi', ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits']);
  if (out) {
    const p = out.split('\n')[0].split(',').map(s => s.trim());
    if (p.length >= 5) return { name: p[0], util: +p[1], temp: +p[2], memUsed: +p[3], memTotal: +p[4] };
  }
  if (process.platform === 'linux') { // AMD via sysfs
    try {
      for (const c of fs.readdirSync('/sys/class/drm').filter(n => /^card\d+$/.test(n))) {
        const dev = `/sys/class/drm/${c}/device`;
        if (!fs.existsSync(`${dev}/gpu_busy_percent`)) continue;
        let temp = null;
        try { const h = fs.readdirSync(`${dev}/hwmon`)[0]; temp = Number(fs.readFileSync(`${dev}/hwmon/${h}/temp1_input`, 'utf8')) / 1000; } catch { /* no temp */ }
        return { name: 'AMD GPU', util: Number(fs.readFileSync(`${dev}/gpu_busy_percent`, 'utf8')), temp };
      }
    } catch { /* no drm */ }
  }
  gpuRetryAt = Date.now() + 60000;
  return null;
}
function cpuTemp() {
  if (process.platform !== 'linux') return null;
  try {
    for (const h of fs.readdirSync('/sys/class/hwmon')) {
      const name = fs.readFileSync(`/sys/class/hwmon/${h}/name`, 'utf8').trim();
      if (['coretemp', 'k10temp', 'zenpower', 'cpu_thermal'].includes(name)) return Math.round(Number(fs.readFileSync(`/sys/class/hwmon/${h}/temp1_input`, 'utf8')) / 1000);
    }
    for (const z of fs.readdirSync('/sys/class/thermal').filter(n => n.startsWith('thermal_zone'))) {
      const type = fs.readFileSync(`/sys/class/thermal/${z}/type`, 'utf8').trim();
      if (type === 'x86_pkg_temp') return Math.round(Number(fs.readFileSync(`/sys/class/thermal/${z}/temp`, 'utf8')) / 1000);
    }
  } catch { /* none */ }
  return null;
}
async function netBytes() {
  try {
    if (process.platform === 'linux') {
      let rx = 0, tx = 0;
      for (const l of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
        const [name, rest] = l.split(':'); if (!rest) continue;
        const n = name.trim(); if (n === 'lo' || /^(docker|veth|br-|virbr)/.test(n)) continue;
        const p = rest.trim().split(/\s+/).map(Number); rx += p[0]; tx += p[8];
      }
      return { rx, tx };
    }
    if (process.platform === 'win32') {
      const out = await run('netstat', ['-e'], 3000); if (!out) return null;
      const line = out.split('\n').find(l => /\d+\s+\d+/.test(l) && !/packets/i.test(l)); if (!line) return null;
      const m = line.match(/(\d+)\s+(\d+)/); return { rx: Number(m[1]), tx: Number(m[2]) };
    }
    if (process.platform === 'darwin') {
      const out = await run('netstat', ['-ib'], 3000); if (!out) return null;
      let rx = 0, tx = 0;
      for (const l of out.split('\n')) { const p = l.trim().split(/\s+/); if (/^en\d/.test(p[0]) && /^<Link#/.test(p[2] || '') && p.length >= 10) { rx += Number(p[p.length - 5]) || 0; tx += Number(p[p.length - 2]) || 0; } }
      return { rx, tx };
    }
  } catch { /* ignore */ }
  return null;
}

let prevNet = null, fake = { cpu: 24, gpu: 12, ram: 43, down: 2.4e6, up: 1.8e5 };
const history = [];
async function sample() {
  const t = Date.now();
  let s;
  if (FAKE) {
    const walk = (v, step, lo, hi) => Math.max(lo, Math.min(hi, v + (Math.random() - 0.5) * step));
    fake.cpu = walk(fake.cpu, 14, 4, 92); fake.gpu = walk(fake.gpu, 12, 2, 80); fake.ram = walk(fake.ram, 2, 38, 52);
    fake.down = walk(fake.down, 2e6, 1e4, 9e6); fake.up = walk(fake.up, 3e5, 1e3, 9e5);
    s = {
      t, cpu: Math.round(fake.cpu), cpuTemp: Math.round(38 + fake.cpu * 0.2),
      ram: { used: 12e9 * fake.ram / 100, total: 12e9, pct: Math.round(fake.ram) },
      gpu: { name: 'Demo GPU', util: Math.round(fake.gpu), temp: Math.round(40 + fake.gpu * 0.2), memUsed: 2400, memTotal: 6144 },
      net: { down: fake.down, up: fake.up }, uptime: os.uptime(),
    };
  } else {
    const [gpu, nb] = await Promise.all([gpuInfo(), netBytes()]);
    let net = null;
    if (nb && prevNet) { const dt = (t - prevNet.t) / 1000; net = { down: Math.max(0, (nb.rx - prevNet.rx) / dt), up: Math.max(0, (nb.tx - prevNet.tx) / dt) }; }
    if (nb) prevNet = { ...nb, t };
    s = { t, cpu: cpuPct(), cpuTemp: cpuTemp(), ram: ramInfo(), gpu, net, uptime: os.uptime() };
  }
  latest = s; history.push({ t: s.t, cpu: s.cpu, gpu: s.gpu ? s.gpu.util : null, ram: s.ram.pct });
  if (history.length > 60) history.shift();
  broadcast('stats', s);
}
let latest = null;
(async function loop() { try { await sample(); } catch (e) { log('stats error', e.message); } setTimeout(loop, 2000); })();

/* ───────────────────────── HTTP ───────────────────────── */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const fails = new Map();
function checkPin(req) {
  const ip = req.socket.remoteAddress || '?';
  const f = fails.get(ip);
  if (f && f.n >= 8 && Date.now() < f.until) throw fail('too many wrong PINs — wait a minute', 429);
  const given = String(req.headers['x-pin'] || ''), want = getPin();
  const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(want).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    const n = (f && Date.now() < f.until ? f.n : 0) + 1; fails.set(ip, { n, until: Date.now() + 60000 });
    throw fail('wrong PIN', 401);
  }
  fails.delete(ip);
}
function readBody(req, limit = 2e6) {
  return new Promise((res, rej) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { rej(fail('body too large', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { res(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { rej(fail('invalid JSON')); } });
    req.on('error', rej);
  });
}
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ state: publicState(), stats: latest, history })}\n\n`);
      if (url.searchParams.get('role') === 'display') res.isDisplay = true;
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, publicState());
    if (p === '/api/check' && req.method === 'POST') { checkPin(req); return send(res, 200, { ok: true }); }
    if (p === '/api/op' && req.method === 'POST') {
      checkPin(req);
      const b = await readBody(req);
      const fn = ops[b.op]; if (!fn) throw fail('unknown op');
      const result = await fn(b);
      if (!['sync.now', 'brief.play', 'brief.stop'].includes(b.op)) touch();
      return send(res, 200, { ok: true, rev: state.rev, result: result === undefined ? null : result });
    }
    if (p === '/api/export' && req.method === 'GET') {
      checkPin(req);
      res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="vantahub-${today()}.json"` });
      return res.end(JSON.stringify(state, null, 2));
    }
    if (p === '/api/import' && req.method === 'POST') {
      checkPin(req);
      const b = await readBody(req, 10e6);
      if (!b || !Array.isArray(b.trackers) || typeof b.log !== 'object') throw fail('this does not look like a VantaHub export');
      const d = defaults();
      state = { ...d, ...b, settings: { ...d.settings, ...(b.settings || {}) }, rev: state.rev };
      touch(); return send(res, 200, { ok: true });
    }

    if (brief.handle(req, res, p)) return;

    // static
    let f = p === '/' ? '/control.html' : p === '/display' ? '/display.html' : p;
    const file = path.normalize(path.join(PUB, f));
    if (!file.startsWith(PUB + path.sep) && file !== PUB) { res.writeHead(403); return res.end('forbidden'); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(buf);
    });
  } catch (e) {
    if (!res.headersSent) send(res, e.code || 500, { error: e.message });
  }
});

setInterval(() => { for (const r of clients) { try { r.write(': hb\n\n'); } catch { clients.delete(r); } } }, 15000);
setInterval(() => syncAll().catch(() => {}), 20 * 60 * 1000);
setTimeout(() => syncAll().catch(() => {}), 4000);
process.on('uncaughtException', e => log('uncaught:', e.stack || e.message));
process.on('unhandledRejection', e => log('unhandled:', e && e.stack || e));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { saveNow(); process.exit(0); });

server.listen(PORT, HOST, () => {
  const ips = lanAddrs();
  console.log(`\n  VantaHub ${VERSION}\n  ─────────────────────────────────────────────`);
  console.log(`  Wall display : http://localhost:${PORT}/display`);
  console.log(`  Control panel: ${ips.length ? ips.map(i => `http://${i}:${PORT}/`).join('   ') : `http://localhost:${PORT}/`}   ← open this on your phone`);
  console.log(`  PIN          : ${getPin()}${firstRun ? '   (generated now — saved in data/config.json)' : ''}`);
  if (state.demo) console.log('  Showing demo data — clear it from Settings in the control panel.');
  console.log('');
});
