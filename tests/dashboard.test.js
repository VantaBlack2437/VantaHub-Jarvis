'use strict';
// Dashboard API: brief info, audio range requests, PIN-protected play/stop, SSE delivery to wall displays,
// and timeline safety checks. Runs the real server from a temporary copy so your data/ folder is never touched.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const hubSrc = path.join(__dirname, '..', 'vantahub');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

function wav(seconds = 1, rate = 8000) {              // a small valid 16-bit mono PCM wav
  const n = seconds * rate, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(8000 * Math.sin(i / 7)), 44 + i * 2);
  return buf;
}

function sse(base, role) {                            // minimal Server-Sent-Events client
  const events = [];
  const req = http.get(`${base}/api/stream${role ? '?role=' + role : ''}`, res => {
    let buf = '';
    res.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /event: (\w+)/.exec(block), data = /data: (.*)/.exec(block);
        if (ev) events.push({ ev: ev[1], data: data ? data[1] : '' });
      }
    });
  });
  return { events, close: () => req.destroy() };
}

test('dashboard brief API', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vantahub-test-'));
  const hub = path.join(tmp, 'hub'), briefs = path.join(tmp, 'briefs');
  fs.cpSync(hubSrc, hub, { recursive: true, filter: s => !s.includes(`${path.sep}data`) });
  fs.mkdirSync(briefs);
  const audio = wav(), size = audio.length;
  fs.writeFileSync(path.join(briefs, 'latest.wav'), audio);
  fs.writeFileSync(path.join(briefs, 'latest.json'), JSON.stringify({
    date: '2026-12-12', sections: {
      weather: { text: 'Today in Hyderabad, expect clear skies.', data: { place: 'Hyderabad', desc: 'clear skies', code: 0, hi: 29, lo: 17, uv: 7.2, sunrise: '2026-12-12T06:32' } },
      hyderabad_events: { events: [], events_text: 'No events found.' } } }));
  const timeline = { version: 1, wavBytes: size, segments: [{ kind: 'weather', start: 0, end: 1 }], cues: [{ start: 0, end: 1, text: 'Hello.' }] };
  fs.writeFileSync(path.join(briefs, 'latest.timeline.json'), JSON.stringify(timeline));

  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const srv = spawn('node', ['server.js'], { cwd: hub, stdio: 'ignore',
    env: { ...process.env, BRIEF_DIR: briefs, VANTA_PIN: '4321', FAKE_STATS: '1', PORT: String(port), HOST: '127.0.0.1' } });
  t.after(() => { srv.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
  for (let i = 0; i < 50; i++) { try { await fetch(`${base}/api/state`); break; } catch { await sleep(100); } }
  const op = (name, pin = '4321') => fetch(`${base}/api/op`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pin': pin }, body: JSON.stringify({ op: name }) })
    .then(async r => ({ status: r.status, body: await r.json() }));

  await t.test('brief info: audio, weather, sections in order, timeline, no path leaks', async () => {
    const r = await (await fetch(`${base}/api/brief`)).json();
    assert.ok(r.available && r.audio && r.audio.url.startsWith('/brief/latest.wav'));
    assert.deepStrictEqual(r.sections.map(s => s.title), ['Weather', 'Events in Hyderabad']);
    assert.strictEqual(r.weather.code, 0);
    assert.strictEqual(r.timeline.cues.length, 1);
    assert.ok(!JSON.stringify(r).includes(tmp));
  });

  await t.test('audio: full file and byte ranges', async () => {
    const full = Buffer.from(await (await fetch(`${base}/brief/latest.wav`)).arrayBuffer());
    assert.strictEqual(full.length, size);
    const part = await fetch(`${base}/brief/latest.wav`, { headers: { range: 'bytes=100-199' } });
    assert.strictEqual(part.status, 206);
    assert.ok(Buffer.from(await part.arrayBuffer()).equals(full.subarray(100, 200)));
    assert.strictEqual((await fetch(`${base}/brief/latest.wav`, { headers: { range: 'bytes=99999999-' } })).status, 416);
  });

  await t.test('play needs the PIN and reaches only the wall displays that are connected', async () => {
    assert.strictEqual((await op('brief.play', 'wrong')).status, 401);
    const display = sse(base, 'display'), phone = sse(base);
    await sleep(300);
    const r = await op('brief.play');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.result.displays, 1);
    await sleep(300);
    assert.deepStrictEqual(display.events.filter(e => e.ev === 'brief').map(e => JSON.parse(e.data).cmd), ['play']);
    await op('brief.stop'); await sleep(200);
    assert.deepStrictEqual(display.events.filter(e => e.ev === 'brief').map(e => JSON.parse(e.data).cmd), ['play', 'stop']);
    display.close(); phone.close(); await sleep(300);
    assert.strictEqual((await op('brief.play')).body.result.displays, 0);
  });

  await t.test('a timeline that belongs to different audio, or is corrupt, is ignored', async () => {
    const f = path.join(briefs, 'latest.timeline.json');
    fs.writeFileSync(f, JSON.stringify({ ...timeline, wavBytes: size + 1 }));
    assert.strictEqual((await (await fetch(`${base}/api/brief`)).json()).timeline, null);
    fs.writeFileSync(f, '{ not json');
    const r = await (await fetch(`${base}/api/brief`)).json();
    assert.strictEqual(r.timeline, null); assert.ok(r.audio);
  });

  await t.test('without audio: info still works, play fails clearly', async () => {
    fs.renameSync(path.join(briefs, 'latest.wav'), path.join(briefs, 'held.wav'));
    const r = await (await fetch(`${base}/api/brief`)).json();
    assert.strictEqual(r.audio, null); assert.ok(r.sections.length > 0);
    const p = await op('brief.play'); assert.strictEqual(p.status, 404);
  });

  await t.test('pages are served', async () => {
    for (const p of ['/', '/display', '/brief.js', '/brief.css']) assert.strictEqual((await fetch(base + p)).status, 200, p);
  });
});
