'use strict';
/**
 * VantaHub × Jarvis — plays the morning brief on the wall display, behind a sphere of glowing
 * blue dots that moves with the voice. It fades in when the audio starts and out when it ends.
 *
 *   Brief.play() / Brief.stop() / Brief.toggle() / Brief.active()
 *   Triggered by the control panel through the "brief" server event, or by pressing B on the display.
 *
 * While the audio plays, speak.py's timeline (latest.timeline.json) tells us which part of the brief is
 * being spoken and what the captions are:
 *   • during the weather section the sphere shrinks to the left and a themed weather card fades in on the
 *     right; when the section ends the card fades out and the sphere comes back to the centre;
 *   • captions follow the voice, one short line at a time.
 * Without a timeline the sphere and audio still work, just without captions or the weather scene.
 */
const Brief = (() => {
  const BINS = 40;                          // speech sits in roughly the first 40 FFT bins (~90 Hz – 3.8 kHz)
  const level = new Float32Array(BINS);     // smoothed 0..1 energy per bin
  const SCENES = { main: { x: .5, y: .45, s: 1 }, weather: { x: .21, y: .47, s: .56 } };
  let root, cv, ctx, cap, cueEl, wxEl, tapEl;
  let W = 0, H = 0, dpr = 1, lite = false;
  let state = 'idle';                       // idle | loading | tap | playing | ending
  let audio = null, ac = null, analyser = null, srcNode = null, spec = null, pendingUrl = '';
  let raf = 0, t0 = 0, lastNow = 0, endT = 0, cleanT = 0, env = 0, bassEnv = 0, pts = null, sprites = null;
  let cur = { tl: null, wx: null, wSeg: null }, scene = 'main', view = { ...SCENES.main }, cueI = 0, shownCue = -1;

  /* ───────── geometry ───────── */
  function makePoints(n) {
    const ux = new Float32Array(n), uy = new Float32Array(n), uz = new Float32Array(n);
    const bin = new Uint8Array(n), ph = new Float32Array(n), GA = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {                          // Fibonacci sphere: even spread of n points
      const y = 1 - 2 * (i + .5) / n, r = Math.sqrt(1 - y * y), th = i * GA;
      ux[i] = Math.cos(th) * r; uy[i] = y; uz[i] = Math.sin(th) * r;
      const lon = Math.atan2(uz[i], ux[i]), lat = Math.asin(y);
      let b = Math.floor((Math.sin(lon * 2 + lat * 3) * .5 + .5) * (BINS - 1));   // smooth patches of shared bins
      if (Math.random() < .2) b = Math.max(0, Math.min(BINS - 1, b + (Math.random() < .5 ? -1 : 1)));
      bin[i] = b; ph[i] = Math.random() * 6.2832;
    }
    return { n, ux, uy, uz, bin, ph };
  }
  function glow(r, g, b) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, `rgba(${r},${g},${b},1)`); gr.addColorStop(.22, `rgba(${r},${g},${b},.6)`); gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return c;
  }

  /* ───────── weather card (themed through the dashboard's CSS variables) ───────── */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wxKind = c => (c === 0 || c === 1) ? 'sun' : c === 2 ? 'partly' : c === 3 ? 'cloud' : (c === 45 || c === 48) ? 'fog'
    : ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) ? 'rain' : ((c >= 71 && c <= 77) || c === 85 || c === 86) ? 'snow' : c >= 95 ? 'storm' : 'cloud';
  const WX_JP = { sun: '晴れ', partly: '晴れ時々曇り', cloud: '曇り', fog: '霧', rain: '雨', snow: '雪', storm: '雷雨' };
  const uvWord = u => u < 3 ? 'low' : u < 6 ? 'moderate' : u < 8 ? 'high' : u < 11 ? 'very high' : 'extreme';

  const SHAPES = '<circle cx="42" cy="70" r="15"/><circle cx="62" cy="58" r="22"/><circle cx="84" cy="70" r="14"/><rect x="42" y="70" width="42" height="15"/>';
  const cloud = (dx, dy, sc, extra = '') => `<g transform="translate(${dx} ${dy}) scale(${sc})"><g class="cloud ${extra}"><g class="cl-edge">${SHAPES}</g><g class="cl-fill">${SHAPES}</g></g></g>`;
  const sun = (cx, cy, r, rin, rout) => {
    let rays = '';
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, c = Math.cos(a), s = Math.sin(a); rays += `<line x1="${(cx + c * rin).toFixed(1)}" y1="${(cy + s * rin).toFixed(1)}" x2="${(cx + c * rout).toFixed(1)}" y2="${(cy + s * rout).toFixed(1)}"/>`; }
    return `<g class="sun"><g class="rays">${rays}</g><circle class="disc" cx="${cx}" cy="${cy}" r="${r}"/></g>`;
  };
  const drops = xs => xs.map((x, i) => `<line class="drop" style="animation-delay:${(i * .33).toFixed(2)}s" x1="${x}" y1="80" x2="${x - 4}" y2="93"/>`).join('');
  const ICONS = {
    sun: () => sun(60, 60, 20, 30, 43),
    partly: () => sun(44, 42, 15, 23, 33) + cloud(12, 14, .86),
    cloud: () => cloud(-16, -12, .72, 'back') + cloud(4, 6, 1),
    rain: () => cloud(0, -14, 1) + drops([46, 62, 78]),
    storm: () => cloud(0, -14, 1) + '<polygon class="bolt" points="63,74 51,93 61,93 56,109 76,85 65,85 71,74"/>',
    snow: () => cloud(0, -14, 1) + [46, 62, 78].map((x, i) => `<circle class="flake" style="animation-delay:${(i * .5).toFixed(2)}s" cx="${x}" cy="88" r="3.4"/>`).join(''),
    fog: () => cloud(0, -16, .94) + '<line class="fog f1" x1="36" y1="76" x2="84" y2="76"/><line class="fog f2" x1="30" y1="86" x2="90" y2="86"/><line class="fog f3" x1="42" y1="96" x2="78" y2="96"/>',
  };

  function fillWeather(w) {
    const S_ = (typeof S !== 'undefined' && S && S.settings) || {};
    const bi = S_.bilingual !== false, h24 = S_.clock24 !== false;
    const clock = iso => { const m = /T(\d\d):(\d\d)/.exec(iso || ''); if (!m) return null; const hr = +m[1]; return h24 ? `${m[1]}:${m[2]}` : `${hr % 12 || 12}:${m[2]} ${hr < 12 ? 'AM' : 'PM'}`; };
    const kind = wxKind(w.code), desc = String(w.desc || '').replace(/^./, c => c.toUpperCase());
    const items = [];
    if (w.rain_pct != null) items.push([`${w.rain_pct}%`, 'chance of rain', '降水確率']);
    if (w.feels_hi != null && w.hi != null && Math.abs(w.feels_hi - w.hi) >= 1) items.push([`${w.feels_hi}°`, 'feels like', '体感']);
    if (w.uv != null) items.push([`${Math.round(w.uv)}`, `UV, ${uvWord(w.uv)}`, '紫外線']);
    if (w.wind_max != null) items.push([`${w.wind_max}<small>km/h</small>`, 'wind', '風']);
    if (clock(w.sunrise)) items.push([clock(w.sunrise), 'sunrise', '日の出']);
    if (clock(w.sunset)) items.push([clock(w.sunset), 'sunset', '日没']);
    const date = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    wxEl.innerHTML =
      `<div class="wx-head"><span class="wx-place">${esc(w.place || '')}</span><span class="wx-date">${esc(date)}</span></div>` +
      `<svg class="wx-icon" viewBox="0 0 120 120" aria-hidden="true">${ICONS[kind]()}</svg>` +
      `<div class="wx-temp"><span class="hi">${esc(w.hi)}°</span><span class="lo"><b>${esc(w.lo)}°</b> low</span></div>` +
      `<div class="wx-desc">${esc(desc)}${bi ? `<span class="jp">${WX_JP[kind]}</span>` : ''}</div>` +
      `<div class="wx-grid">${items.map(([v, l, j]) => `<div><div class="v">${v}</div><div class="l">${esc(l)}${bi ? `<span class="jp">${j}</span>` : ''}</div></div>`).join('')}</div>`;
  }

  /* ───────── overlay DOM ───────── */
  function build() {
    if (root) return;
    root = document.createElement('div'); root.id = 'brief';
    cv = document.createElement('canvas'); ctx = cv.getContext('2d');
    wxEl = document.createElement('div'); wxEl.className = 'wx';
    cueEl = document.createElement('div'); cueEl.className = 'cue';
    cap = document.createElement('div'); cap.className = 'cap';
    tapEl = document.createElement('div'); tapEl.className = 'tap'; tapEl.textContent = 'Tap to start your briefing'; tapEl.hidden = true;
    root.append(cv, wxEl, cueEl, cap, tapEl); document.body.append(root);
    sprites = [glow(34, 92, 255), glow(58, 150, 255), glow(165, 220, 255)];    // deep blue → azure → ice (peaks only)
    root.addEventListener('click', () => { state === 'tap' ? tap() : stop(); });
    addEventListener('resize', () => { if (root && state !== 'idle') layout(); });
  }
  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = cv.width = Math.round(innerWidth * dpr); H = cv.height = Math.round(innerHeight * dpr);
  }

  /* ───────── audio analysis ───────── */
  function analyse() {
    if (analyser && spec) {
      analyser.getByteFrequencyData(spec);
      for (let i = 0; i < BINS; i++) {
        const v = Math.min(1, Math.pow(spec[i + 1] / 255, 1.6) * (1 + i * .02));   // compress loudness; tiny tilt (less energy up high)
        level[i] += (v - level[i]) * (v > level[i] ? .6 : .14);                      // quick attack, slower release
      }
    } else {                                                                          // no analyser: calm synthetic motion
      const t = (performance.now() - t0) / 1000, amp = state === 'playing' ? .16 : .03;
      for (let i = 0; i < BINS; i++) level[i] += (amp * (.5 + .5 * Math.sin(t * 2.1 + i * .7)) - level[i]) * .1;
    }
    let sum = 0, bass = 0;
    for (let i = 0; i < BINS; i++) sum += level[i];
    for (let i = 0; i < 4; i++) bass += level[i];
    const lv = sum / BINS, bs = bass / 4;
    env += (lv - env) * (lv > env ? .35 : .07);
    bassEnv += (bs - bassEnv) * (bs > bassEnv ? .45 : .1);
  }

  /* ───────── timeline: scene changes + captions ───────── */
  function followTimeline(t) {
    let want = 'main', card = false;
    const tl = cur.tl;
    if (tl && t >= 0) {
      const seg = cur.wSeg;
      if (seg && cur.wx) {
        if (t >= seg.start + .1 && t < seg.end + .15) want = 'weather';      // sphere moves aside
        card = t >= seg.start + .6 && t < seg.end - .1;                      // card fades in a moment later, out just before the end
      }
      const cues = tl.cues;
      let wantI = -1;
      if (cues.length) {
        if (cueI >= cues.length || t < cues[cueI].start - .5) cueI = 0;      // new play or a seek backwards
        while (cueI + 1 < cues.length && t >= cues[cueI + 1].start) cueI++;
        const c = cues[cueI];
        if (t >= c.start - .05 && t <= c.end + .35) wantI = cueI;
      }
      if (wantI !== shownCue) {
        shownCue = wantI;
        if (wantI < 0) cueEl.classList.remove('on');
        else { cueEl.textContent = cues[wantI].text; cueEl.classList.remove('on'); void cueEl.offsetWidth; cueEl.classList.add('on'); }
      }
    }
    scene = want;
    wxEl.classList.toggle('on', card);
  }

  /* ───────── drawing ───────── */
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const t = (now - t0) / 1000, dt = Math.min(.1, (now - lastNow) / 1000 || .016); lastNow = now;
    if (state !== 'ending') followTimeline(audio && state === 'playing' ? audio.currentTime : -1);
    analyse();
    const tg = SCENES[scene], kf = 1 - Math.exp(-dt * 3);                      // ease toward the current scene's position
    view.x += (tg.x - view.x) * kf; view.y += (tg.y - view.y) * kf; view.s += (tg.s - view.s) * kf;
    const cx = W * view.x, cy = H * view.y, k = Math.min(W, H) / 1080 * Math.pow(view.s, .75);
    const R = Math.min(W, H) * .215 * view.s * (1 + .1 * bassEnv + .02 * Math.sin(t * 1.1));
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    if (!lite) {                                                               // soft core glow, brighter when louder
      const g = ctx.createRadialGradient(cx, cy, R * .1, cx, cy, R * 2.4);
      g.addColorStop(0, `rgba(40,110,255,${.09 + .26 * env})`); g.addColorStop(1, 'rgba(40,110,255,0)');
      ctx.fillStyle = g; ctx.fillRect(cx - R * 2.4, cy - R * 2.4, R * 4.8, R * 4.8);
    }
    const rotY = t * .28, rotX = -.38 + .07 * Math.sin(t * .37);
    const cY = Math.cos(rotY), sY = Math.sin(rotY), cX = Math.cos(rotX), sX = Math.sin(rotX);
    const { n, ux, uy, uz, bin, ph } = pts;
    for (let i = 0; i < n; i++) {
      const a = level[bin[i]];
      const d = 1 + a * .46 * (.65 + .35 * Math.sin(t * 3.2 + ph[i])) + .014 * Math.sin(t * 1.6 + ph[i] * 3) + .03 * env;
      const x = ux[i] * d, y = uy[i] * d, z = uz[i] * d;
      const x1 = x * cY + z * sY, z1 = -x * sY + z * cY;                       // spin around Y, tilt around X
      const y2 = y * cX - z1 * sX, z2 = y * sX + z1 * cX;
      const pr = 1 / (1 - z2 * .22);                                           // gentle perspective: near dots bigger
      const front = Math.max(0, Math.min(1, z2 * .5 + .5));
      const rad = (.95 + 2.3 * a + .7 * env) * pr * k * dpr, s = rad * 3.1;
      ctx.globalAlpha = Math.min(1, (.3 + .55 * front) * (.4 + .95 * a + .35 * env));
      ctx.drawImage(sprites[a > .8 ? 2 : a > .34 ? 1 : 0], cx + x1 * R * pr - s, cy + y2 * R * pr - s, s * 2, s * 2);
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }

  /* ───────── lifecycle ───────── */
  function show(text) {
    build(); lite = document.body.classList.contains('lite');
    layout(); pts = makePoints(lite ? 650 : 1400); level.fill(0); env = bassEnv = 0;
    scene = 'main'; view = { ...SCENES.main }; cueI = 0; shownCue = -1;
    cueEl.classList.remove('on'); cueEl.textContent = ''; wxEl.classList.remove('on');
    cap.hidden = !!cur.tl;                                                      // with captions the date line is not needed
    cap.textContent = text || new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    if (cur.tl && cur.wx) fillWeather(cur.wx);
    clearTimeout(cleanT); clearTimeout(endT);
    t0 = lastNow = performance.now(); cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
    requestAnimationFrame(() => root.classList.add('on'));
  }
  function finish(fast) {
    if (state === 'idle' || state === 'ending') return;
    clearTimeout(endT); state = 'ending'; tapEl.hidden = true;
    scene = 'main'; wxEl.classList.remove('on'); cueEl.classList.remove('on');   // card and captions go with the overlay
    root.classList.remove('on');
    cleanT = setTimeout(cleanup, fast ? 300 : 950);                             // after the fade-out
  }
  function cleanup() {
    cancelAnimationFrame(raf); raf = 0;
    if (audio) { audio.onended = audio.onerror = null; audio.pause(); audio.src = ''; audio = null; }
    try { srcNode && srcNode.disconnect(); analyser && analyser.disconnect(); } catch { /* already gone */ }
    srcNode = analyser = spec = null; pendingUrl = ''; state = 'idle'; cur = { tl: null, wx: null, wSeg: null };
    ctx && ctx.clearRect(0, 0, W, H);
  }
  function notice(msg, ms = 2600) {
    cur = { tl: null, wx: null, wSeg: null }; show(msg); state = 'ending';
    cleanT = setTimeout(() => { root.classList.remove('on'); cleanT = setTimeout(cleanup, 950); }, ms);
  }

  async function begin(url) {
    audio = new Audio(url); audio.preload = 'auto';
    audio.onended = () => { endT = setTimeout(() => finish(false), 1200); };   // let the sphere settle first
    audio.onerror = () => { audio = null; notice('Could not play the briefing'); };
    try {
      if (ac) {
        srcNode = ac.createMediaElementSource(audio);
        analyser = ac.createAnalyser(); analyser.fftSize = 512; analyser.smoothingTimeConstant = .55;
        srcNode.connect(analyser); analyser.connect(ac.destination);
        spec = new Uint8Array(analyser.frequencyBinCount);
      }
    } catch { analyser = spec = null; }
    try { await audio.play(); state = 'playing'; tapEl.hidden = true; }
    catch { pendingUrl = url; state = 'tap'; tapEl.hidden = false; }          // browser blocked autoplay: wait for a tap
  }
  async function tap() {
    try { ac && await ac.resume(); } catch { /* ignore */ }
    if (audio) { try { await audio.play(); state = 'playing'; tapEl.hidden = true; } catch { /* still blocked */ } }
    else if (pendingUrl) await begin(pendingUrl);
  }

  async function play() {
    if (state !== 'idle') return;
    state = 'loading';
    let info = null;
    try { info = await (await fetch('/api/brief', { cache: 'no-store' })).json(); } catch { /* server unreachable */ }
    if (!info || !info.audio) { state = 'idle'; return notice('No briefing to play yet'); }
    const tl = info.timeline && Array.isArray(info.timeline.cues) && Array.isArray(info.timeline.segments) ? info.timeline : null;
    cur = { tl, wx: info.weather || null, wSeg: tl ? tl.segments.find(s => s.kind === 'weather') || null : null };
    state = 'loading'; show();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) { try { ac = ac || new AC(); await ac.resume(); } catch { /* handled below */ } }
    if (ac && ac.state !== 'running') { pendingUrl = info.audio.url; state = 'tap'; tapEl.hidden = false; return; }
    await begin(info.audio.url);
  }
  function stop() { if (state === 'idle') return; if (state === 'ending') return; finish(true); }

  return {
    play, stop, active: () => state !== 'idle',
    toggle: () => (state === 'idle' ? play() : stop()),
    command: m => { if (m && m.cmd === 'play') play(); else if (m && m.cmd === 'stop') stop(); },
  };
})();
