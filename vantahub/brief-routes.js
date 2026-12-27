'use strict';
/**
 * VantaHub × Jarvis — morning-brief support. Plain Node, no dependencies.
 *
 *   GET  /api/brief           what the overnight job produced (date, weather, text sections, audio url)
 *   GET  /brief/latest.wav    the rendered audio (range requests supported so <audio> can seek)
 *   brief.play / brief.stop   PIN-protected ops (sent through /api/op like every other write);
 *                             they push a "brief" event to the open wall displays.
 *
 * The brief files are written by the Python pipeline into BRIEF_DIR (default ~/briefs):
 * latest.json and latest.wav. Only those two fixed files are ever read or served.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SECTIONS = [
  ['weather', 'Weather'], ['world', 'World'], ['tech', 'Tech'],
  ['hyderabad_events', 'Events in Hyderabad'], ['japan', 'Japan'],
];

module.exports = function createBrief({ config, broadcast, clients, log }) {
  const dir = () => path.resolve(String(process.env.BRIEF_DIR || config.briefDir || path.join(os.homedir(), 'briefs')).replace(/^~(?=$|[\\/])/, os.homedir()));
  const jsonFile = () => path.join(dir(), 'latest.json');
  const wavFile = () => path.join(dir(), 'latest.wav');
  const timelineFile = () => path.join(dir(), 'latest.timeline.json');
  const stat = f => { try { return fs.statSync(f); } catch { return null; } };
  const displays = () => { let n = 0; for (const r of clients) if (r.isDisplay) n++; return n; };

  function info() {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(jsonFile(), 'utf8')); } catch { /* no brief yet */ }
    const w = stat(wavFile());
    const secs = (j && j.sections) || {};
    const sections = SECTIONS.map(([key, title]) => {
      const s = secs[key]; if (!s) return null;
      const text = [s.text, s.events_text].filter(Boolean).join(' ');
      return text ? { title, text } : null;
    }).filter(Boolean);
    const wd = secs.weather && secs.weather.data;
    // captions + weather-scene timing, written by speak.py; ignored if it belongs to a different audio file
    let tl = null;
    try {
      const t = JSON.parse(fs.readFileSync(timelineFile(), 'utf8'));
      if (w && t.wavBytes === w.size && Array.isArray(t.segments) && Array.isArray(t.cues)) tl = { segments: t.segments, cues: t.cues };
    } catch { /* no timeline: the display just plays the audio */ }
    return {
      available: !!(j || w),
      date: j ? j.date : null,
      weather: wd ? { place: wd.place, desc: wd.desc, code: wd.code, hi: wd.hi, lo: wd.lo, feels_hi: wd.feels_hi, rain_pct: wd.rain_pct,
                      rain_mm: wd.rain_mm, uv: wd.uv, wind_max: wd.wind_max, sunrise: wd.sunrise, sunset: wd.sunset } : null,
      timeline: tl,
      sections,
      audio: w ? { bytes: w.size, updated: w.mtimeMs, url: `/brief/latest.wav?v=${Math.round(w.mtimeMs)}` } : null,
    };
  }

  function serveWav(req, res) {
    const f = wavFile(), st = stat(f);
    if (!st) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('no brief audio yet'); }
    const head = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-cache' };
    let start = 0, end = st.size - 1, code = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      if (m[1] === '') start = Math.max(0, st.size - Number(m[2]));      // "last N bytes"
      else { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      code = 206; head['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }
    head['content-length'] = end - start + 1;
    res.writeHead(code, head);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(f, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  return {
    /** Called for every request before static files. Returns true when it handled the request. */
    handle(req, res, p) {
      if (p === '/api/brief' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(info()));
        return true;
      }
      if (p === '/brief/latest.wav' && (req.method === 'GET' || req.method === 'HEAD')) { serveWav(req, res); return true; }
      return false;
    },
    play() {
      if (!info().audio) throw Object.assign(new Error('no brief audio yet — the overnight job has not run'), { code: 404 });
      const n = displays();
      broadcast('brief', { cmd: 'play', t: Date.now() });
      log(`brief: play requested (${n} wall display${n === 1 ? '' : 's'} connected)`);
      return { displays: n };
    },
    stop() {
      broadcast('brief', { cmd: 'stop', t: Date.now() });
      return { displays: displays() };
    },
  };
};
