// YouTube Speed Control v2
// Speed bar at the bottom of watch pages, slide-up settings, movie mode.
// Desktop: S / D keys, bar hidden in movie mode with a small speed badge.
// iPhone: movie mode swaps the bar for a thumb pad.
(() => {
  'use strict';
  if (window.__ytsLoaded) return;
  window.__ytsLoaded = true;

  const api = (typeof chrome !== 'undefined' && chrome.storage) ? chrome
            : (typeof browser !== 'undefined' && browser.storage) ? browser : null;
  const MOBILE = window.matchMedia('(pointer: coarse)').matches;

  const DEFAULTS = {
    maxSpeed: 10, oneXPos: 0.2, snapToOne: true,
    fsMode: 'movie', skipBack: 10, skipFwd: 10, dragMode: 'smooth',
    keySlow: 'S', keyFast: 'D', keyStep: 0.1,
    hideRecs: true,
  };
  const S = { ...DEFAULTS };
  const SNAP_ZONE = 40;           // slider units (out of 1000) either side of 1x
  let speed = 1;

  // ── Small helpers ────────────────────────────────────────────────────────
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const sliderToSpeed = raw => {
    const v = raw / 1000;
    if (v <= S.oneXPos) return S.oneXPos > 0 ? v / S.oneXPos : 0;
    return 1 + (v - S.oneXPos) / (1 - S.oneXPos) * (S.maxSpeed - 1);
  };
  const speedToSlider = sp => sp <= 1
    ? Math.round(sp * S.oneXPos * 1000)
    : Math.round((S.oneXPos + (sp - 1) / (S.maxSpeed - 1) * (1 - S.oneXPos)) * 1000);
  const frac = sp => speedToSlider(sp) / 1000;
  const fmt = sp => sp < 0.05 ? '0x' : sp.toFixed(2).replace(/\.?0+$/, '') + 'x';
  const fmtTime = x => { x = Math.max(0, Math.floor(x || 0)); return Math.floor(x / 60) + ':' + String(x % 60).padStart(2, '0'); };
  const thumbPos = (f, w = '--yts-thumbw') => `calc(var(${w}) / 2 + (100% - var(${w})) * ${f})`;
  const PLAY = '▶︎', PAUSE = '⏸︎';
  // Builds DOM from our own markup without innerHTML (YouTube enforces Trusted Types, which blocks innerHTML).
  const VOID = new Set(['input', 'br', 'img', 'hr']);
  function el(html) {
    const frag = document.createDocumentFragment(), stack = [frag];
    const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g;
    let m;
    while ((m = re.exec(html))) {
      const top = stack[stack.length - 1];
      if (m[3] !== undefined) { if (/\S/.test(m[3])) top.append(m[3].replace(/\s+/g, ' ')); continue; }
      if (m[0][1] === '/') { if (stack.length > 1) stack.pop(); continue; }
      const node = document.createElement(m[1]);
      const ar = /([a-zA-Z:-]+)(?:="([^"]*)")?/g;
      let a;
      while ((a = ar.exec(m[2]))) node.setAttribute(a[1], a[2] === undefined ? '' : a[2]);
      top.append(node);
      if (!VOID.has(m[1].toLowerCase())) stack.push(node);
    }
    return frag.firstElementChild;
  }

  // ── Storage (works with chrome.* callbacks and browser.* promises) ────────
  function storageGet(area, defs) {
    return new Promise(res => {
      if (!api) return res(defs);
      try {
        const r = api.storage[area].get(defs, v => res(v || defs));
        if (r && typeof r.then === 'function') r.then(v => res(v || defs), () => res(defs));
      } catch (e) { res(defs); }
    });
  }
  function storageSet(area, obj) {
    if (!api) return;
    try { const r = api.storage[area].set(obj); if (r && r.catch) r.catch(() => {}); } catch (e) {}
  }
  const saveSettings = () => storageSet('sync', { ...S });
  let speedSaveT = null;
  const rememberSpeed = () => { clearTimeout(speedSaveT); speedSaveT = setTimeout(() => storageSet('local', { lastSpeed: speed }), 600); };

  // ── Video ────────────────────────────────────────────────────────────────
  const getVideo = () => document.querySelector('#movie_player video.html5-main-video')
    || document.querySelector('video.html5-main-video') || document.querySelector('video');
  const getPlayer = () => {
    const v = getVideo();
    return document.querySelector('#movie_player') || (v && v.closest('.html5-video-player')) || (v && v.parentElement);
  };
  // How often the video's speed may change while you drag.
  // Chrome: every 50 ms, so it feels fully live.
  // iPhone / Safari / Orion (WebKit): every speed change freezes the video for ~0.1–0.3 s
  // (WebKit bug 163433, no workaround), so changing it 20x a second keeps the video frozen.
  // There we change it when your thumb rests for a moment, and while you keep sliding
  // at most every 0.6 s (only if the speed is noticeably off), plus once when you let go.
  const UA = navigator.userAgent;
  const WEBKIT_PAUSES = typeof window.GestureEvent !== 'undefined' || /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    || (/AppleWebKit/.test(UA) && !/Chrome|Chromium|CriOS|Edg|Android/.test(UA));
  // iPhone setting "Speed while dragging": [ms between mid-drag changes, smallest change worth a freeze]
  const DRAG_MODES = { smooth: [1000, 0.5], balanced: [600, 0.25], live: [300, 0] };
  const dragTiming = () => WEBKIT_PAUSES ? (DRAG_MODES[S.dragMode] || DRAG_MODES.smooth) : [50, 0];
  const REST_MS = 250;                           // thumb still this long (WebKit) → apply now (slow nudges come ~150 ms apart)
  let holdUntil = 0, applyT = null, lastLiveApply = 0, zeroPaused = false;
  function applySpeed(force) {
    if (!force && Date.now() < holdUntil) return;
    const v = getVideo();
    if (!v) return;
    if (speed < 0.05 && !v.paused) { v.pause(); zeroPaused = true; }
    const rate = clamp(speed, 0.0625, 16);          // browsers only allow 0.0625–16
    if (Math.abs(v.playbackRate - rate) > 0.001) { try { v.playbackRate = rate; } catch (e) {} }
    if (MOBILE) { v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); }
  }
  // Speed at 0x pauses the video; moving back up plays it again (only if 0x was what paused it)
  function setSpeed(sp, live) {
    speed = clamp(Math.round(sp * 100) / 100, 0, S.maxSpeed);
    const v = getVideo();
    if (speed < 0.05) { if (v && !v.paused) { v.pause(); zeroPaused = true; } }
    else if (zeroPaused && !live) resumeFromZero();   // while dragging, it resumes when the thumb rests or lets go
    if (live) {
      const now = Date.now();
      holdUntil = now + 1500;                     // keep the background loop from applying mid-drag
      const cur = v ? v.playbackRate : speed, target = clamp(speed, 0.0625, 16), [every, minStep] = dragTiming();
      if (now - lastLiveApply >= every && Math.abs(cur - target) >= minStep) { lastLiveApply = now; applyLive(); }
      // When the thumb stops moving (or after the last mouse move), apply the exact speed
      clearTimeout(applyT);
      applyT = setTimeout(() => { lastLiveApply = Date.now(); applyLive(); }, WEBKIT_PAUSES ? REST_MS : 50);
    } else { holdUntil = 0; clearTimeout(applyT); applySpeed(true); }
    render(); rememberSpeed();
  }
  // Leaving 0x: set the new speed while still paused (no freeze on iPhone), then play
  function resumeFromZero() {
    zeroPaused = false;
    const v = getVideo();
    lastLiveApply = Date.now(); applySpeed(true);
    if (v && v.paused) { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); }
  }
  const applyLive = () => { if (zeroPaused && speed >= 0.05) resumeFromZero(); else applySpeed(true); };
  const finishDrag = () => { clearTimeout(applyT); holdUntil = 0; applyLive(); };
  function togglePlay() {
    const v = getVideo(); if (!v) return;
    zeroPaused = false;
    if (v.paused) { if (speed < 0.05) setSpeed(1); const p = v.play(); if (p && p.catch) p.catch(() => {}); } else v.pause();
  }
  function skip(sec) {
    const v = getVideo(); if (!v) return;
    v.currentTime = clamp(v.currentTime + sec, 0, (v.duration || 1e9) - 0.5);
  }
  const isWatch = () => location.pathname === '/watch';

  // ── Settings sheet markup ────────────────────────────────────────────────
  const seg = (cls, key, items) => `<div class="yts-seg ${cls}" data-k="${key}">${items.map(([v, t]) => `<button type="button" data-n="${v}">${t}</button>`).join('')}</div>`;
  const toggle = cls => `<label class="yts-toggle"><input type="checkbox" class="${cls}"><span class="yts-toggle-track"></span><span class="yts-toggle-thumb"></span></label>`;
  const row = (name, ctl, extra = '') => `<div class="yts-row ${extra}"><span class="yts-name">${name}</span><div class="yts-ctl">${ctl}</div></div>`;
  const SKIPS = [[5, '5s'], [10, '10s'], [15, '15s'], [30, '30s']];
  const SHEET = `
    <div class="yts-sheet" hidden>
      <div class="yts-sheet-head">Settings</div>
      <div class="yts-group"><h4>Speed</h4><div class="yts-card">
        ${row('Top speed', '<input type="number" class="yts-max" min="2" max="16" step="1" aria-label="Top speed">')}
        ${row('Where 1× sits', '<div class="yts-onex"><div class="yts-onex-track"><i></i></div><div class="yts-onex-mark"><span>1x</span></div></div><span class="yts-onex-pct"></span>')}
        ${row('Snap to 1×', toggle('yts-snap'))}
      </div></div>
      ${MOBILE ? `<div class="yts-group"><h4>Movie mode</h4><div class="yts-card">
        <div class="yts-row yts-row-stack"><span class="yts-name">Fullscreen button opens<span class="yts-sub yts-fs-sub"></span></span>
          <div class="yts-seg yts-fsmode"><button type="button" data-fs="movie">Movie mode</button><button type="button" data-fs="native">iPhone player</button></div></div>
        ${row('Skip back', seg('yts-skip', 'skipBack', SKIPS))}
        ${row('Skip forward', seg('yts-skip', 'skipFwd', SKIPS))}
        <div class="yts-row yts-row-stack"><span class="yts-name">Speed while dragging<span class="yts-sub yts-drag-sub"></span></span>
          <div class="yts-seg yts-dragmode"><button type="button" data-dm="smooth">Smooth</button><button type="button" data-dm="balanced">Balanced</button><button type="button" data-dm="live">Live</button></div></div>
      </div></div>` : `<div class="yts-group"><h4>Keyboard</h4><div class="yts-card">
        ${row('Slow-down key', '<button type="button" class="yts-key" data-k="keySlow"></button>')}
        ${row('Speed-up key', '<button type="button" class="yts-key" data-k="keyFast"></button>')}
        ${row('Each key press', seg('yts-step', 'keyStep', [[0.05, '0.05×'], [0.1, '0.10×'], [0.25, '0.25×'], [0.5, '0.50×']]))}
      </div></div>`}
      <div class="yts-group"><h4>Page</h4><div class="yts-card">
        ${row('Hide recommendations', toggle('yts-recs'))}
      </div></div>
    </div>`;

  // ── Bar ──────────────────────────────────────────────────────────────────
  const root = el(`
    <div id="yts-root" class="yts ${MOBILE ? 'yts-mob' : 'yts-desk'}">
      ${SHEET}
      <div class="yts-bar">
        <div class="yts-playrow">
          <div class="yts-left"><span class="yts-label">1x</span></div>
          <button type="button" class="yts-btn yts-play" aria-label="Play or pause">${PAUSE}</button>
          <div class="yts-right">
            <button type="button" class="yts-btn yts-set" aria-label="Settings">${MOBILE ? '⚙︎' : 'Settings ⚙︎'}</button>
            <button type="button" class="yts-btn yts-fs" aria-label="Movie mode">⤢</button>
          </div>
        </div>
        <div class="yts-trackwrap"><div class="yts-mid"></div><input type="range" class="yts-slider" min="0" max="1000" step="1" aria-label="Playback speed"></div>
        <div class="yts-ends"><span class="yts-z">0x</span><span class="yts-o">1x</span><span class="yts-m"></span></div>
      </div>
    </div>`);
  const q = s => root.querySelector(s);
  const bar = q('.yts-bar'), sheet = q('.yts-sheet'), label = q('.yts-label'), playBtn = q('.yts-play');
  const setBtn = q('.yts-set'), fsBtn = q('.yts-fs'), slider = q('.yts-slider'), mid = q('.yts-mid');

  // Desktop movie-mode extras; iPhone thumb pad
  const badge = el('<div id="yts-badge"><span class="yts-badge-sp"></span><button type="button" class="yts-badge-x" aria-label="Hide speed">✕</button></div>');
  const exitBtn = el('<button type="button" id="yts-exit" aria-label="Exit movie mode">⤡</button>');
  const hint = el('<div id="yts-hint"></div>');
  const pad = el(`
    <div id="yts-pad" class="yts">
      <div class="yts-pad-top">
        <div class="yts-pad-ms"><div class="yts-pad-track"></div><div class="yts-pad-one"></div><div class="yts-pad-thumb"></div></div>
        <div class="yts-pad-lbls"><span class="z">0x</span><span class="o">1x</span><span class="m"></span></div>
      </div>
      <button type="button" class="yts-pad-shrink" aria-label="Make the video smaller">⤡</button>
      <span class="yts-pad-rd"></span>
      <div class="yts-pad-fx back"><span>«</span><b></b></div><div class="yts-pad-fx fwd"><span>»</span><b></b></div>
      <div class="yts-pad-zones"><span class="zs">‹ <i class="sb"></i>s</span><span>Thumb pad</span><span class="zs"><i class="sf"></i>s ›</span></div>
      <div class="yts-pad-line"></div><div class="yts-pad-dot"></div>
    </div>`);
  const pq = s => pad.querySelector(s);
  const strip = el(`
    <div id="yts-strip">
      <button type="button" class="yts-strip-play" aria-label="Play or pause">${PAUSE}</button>
      <span class="yts-strip-t yts-strip-cur">0:00</span>
      <div class="yts-scrub"><div class="yts-scrub-tr"><i></i></div><div class="yts-scrub-kn"></div></div>
      <span class="yts-strip-t yts-strip-dur">0:00</span>
    </div>`);
  const sq = s => strip.querySelector(s);

  // ── Render ───────────────────────────────────────────────────────────────
  let sliderDragging = false;
  function render() {
    const v = getVideo();
    const playing = v && !v.paused;
    label.textContent = fmt(speed);
    if (!sliderDragging) slider.value = speedToSlider(speed);
    playBtn.textContent = playing ? PAUSE : PLAY;
    mid.style.left = thumbPos(S.oneXPos);
    q('.yts-o').style.left = thumbPos(S.oneXPos);
    q('.yts-m').textContent = S.maxSpeed + 'x';
    badge.querySelector('.yts-badge-sp').textContent = fmt(speed);
    renderSheet();
    if (MOBILE) renderPad();
  }
  function renderSheet() {
    const maxIn = q('.yts-max');
    if (document.activeElement !== maxIn) maxIn.value = S.maxSpeed;
    const pc = Math.round(S.oneXPos * 100);
    q('.yts-onex-track i').style.width = pc + '%';
    q('.yts-onex-mark').style.left = pc + '%';
    q('.yts-onex-pct').textContent = pc + '%';
    q('.yts-snap').checked = S.snapToOne;
    q('.yts-recs').checked = S.hideRecs;
    root.querySelectorAll('.yts-seg[data-k]').forEach(sg => sg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', Math.abs(+b.dataset.n - S[sg.dataset.k]) < 1e-6)));
    root.querySelectorAll('.yts-fsmode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.fs === S.fsMode));
    root.querySelectorAll('.yts-dragmode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.dm === S.dragMode));
    const dsub = q('.yts-drag-sub');
    if (dsub) dsub.textContent = { smooth: 'Fewest pauses; catches up when your thumb rests.', balanced: 'Some catching up while you slide.', live: 'Follows your thumb; iPhone pauses the video more.' }[S.dragMode] || '';
    const sub = q('.yts-fs-sub');
    if (sub) sub.textContent = S.fsMode === 'movie' ? 'Fills the screen, thumb pad below.' : 'iPhone’s own player; you can switch apps.';
    root.querySelectorAll('.yts-key').forEach(b => { if (b !== recording) b.textContent = S[b.dataset.k]; });
  }

  // ── Bar interactions ─────────────────────────────────────────────────────
  slider.addEventListener('input', () => {
    sliderDragging = true;
    let val = parseInt(slider.value, 10);
    const oneXVal = Math.round(S.oneXPos * 1000);
    if (S.snapToOne && Math.abs(val - oneXVal) <= SNAP_ZONE) { val = oneXVal; slider.value = String(oneXVal); }
    setSpeed(sliderToSpeed(val), true);
  });
  slider.addEventListener('change', () => { sliderDragging = false; finishDrag(); render(); });
  ['pointerup', 'touchend'].forEach(ev => slider.addEventListener(ev, () => { sliderDragging = false; finishDrag(); }));
  playBtn.addEventListener('click', togglePlay);
  // Double-tap the speed number: back to 1x
  let lastLabelTap = 0;
  label.addEventListener('click', () => { const now = Date.now(); if (now - lastLabelTap < 320) { setSpeed(1); lastLabelTap = 0; } else lastLabelTap = now; });

  function openSheet(open) {
    sheet.hidden = !open;
    setBtn.textContent = MOBILE ? (open ? '✕' : '⚙︎') : (open ? 'Close ✕' : 'Settings ⚙︎');
    root.classList.toggle('yts-sheet-open', open);
  }
  setBtn.addEventListener('click', () => openSheet(sheet.hidden));
  document.addEventListener('pointerdown', e => { if (!sheet.hidden && !root.contains(e.target)) openSheet(false); }, true);

  fsBtn.addEventListener('click', () => {
    if (MOBILE && S.fsMode === 'native') {
      const v = getVideo(); if (!v) return;
      if (v.webkitEnterFullscreen) v.webkitEnterFullscreen();
      else if (v.requestFullscreen) v.requestFullscreen().catch(() => {});
      return;
    }
    setMovie(true);
  });

  // Settings controls
  const applySettings = () => { speed = clamp(speed, 0, S.maxSpeed); saveSettings(); applySpeed(); applyRecs(); render(); };
  q('.yts-max').addEventListener('change', e => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) S.maxSpeed = clamp(Math.round(v), 2, 16);
    applySettings();
  });
  q('.yts-snap').addEventListener('change', e => { S.snapToOne = e.target.checked; applySettings(); });
  q('.yts-recs').addEventListener('change', e => { S.hideRecs = e.target.checked; applySettings(); });
  root.querySelectorAll('.yts-seg[data-k]').forEach(sg => sg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S[sg.dataset.k] = +b.dataset.n; applySettings();
  }));
  root.querySelectorAll('.yts-fsmode button').forEach(b => b.addEventListener('click', () => { S.fsMode = b.dataset.fs; applySettings(); }));
  root.querySelectorAll('.yts-dragmode button').forEach(b => b.addEventListener('click', () => { S.dragMode = b.dataset.dm; applySettings(); }));
  (function oneXDrag() {
    const box = q('.yts-onex');
    let drag = false;
    const mv = e => { const r = box.getBoundingClientRect(); S.oneXPos = clamp(Math.round((e.clientX - r.left) / r.width * 100) / 100, 0.1, 0.9); render(); };
    box.addEventListener('pointerdown', e => { drag = true; box.setPointerCapture(e.pointerId); mv(e); e.preventDefault(); });
    box.addEventListener('pointermove', e => { if (drag) mv(e); });
    const end = () => { if (drag) { drag = false; applySettings(); } };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  })();
  // Changing a shortcut key: click it, then press the new key
  let recording = null;
  root.querySelectorAll('.yts-key').forEach(b => b.addEventListener('click', () => {
    if (recording) recording.classList.remove('rec');
    recording = b; b.classList.add('rec'); b.textContent = 'Press a key…';
  }));

  // ── Keyboard (desktop) ───────────────────────────────────────────────────
  document.addEventListener('keydown', e => {
    if (recording) {
      e.preventDefault(); e.stopPropagation();
      const b = recording; recording = null; b.classList.remove('rec');
      if (e.key !== 'Escape' && e.key.length === 1 && e.key !== ' ') { S[b.dataset.k] = e.key.toUpperCase(); saveSettings(); }
      render(); return;
    }
    if (MOBILE || !isWatch() || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = (e.key || '').toUpperCase();
    if (k === S.keySlow || k === S.keyFast) {
      setSpeed(speed + (k === S.keyFast ? 1 : -1) * S.keyStep);
      flashBadge();
      e.preventDefault(); e.stopPropagation();
    } else if (e.key === 'Escape' && movie) {
      setMovie(false); e.preventDefault();
    }
  }, true);

  // ── Movie mode ───────────────────────────────────────────────────────────
  let movie = false, badgeClosed = false, hintT = null, hotT = null;
  function setMovie(on) {
    movie = on;
    const player = getPlayer();
    document.querySelectorAll('[data-yts-player]').forEach(p => p.removeAttribute('data-yts-player'));
    document.querySelectorAll('[data-yts-anc]').forEach(p => p.removeAttribute('data-yts-anc'));
    if (on && player) {
      player.setAttribute('data-yts-player', '');
      // Ancestors with transforms or stacking contexts would trap the fixed-position player; neutralise them
      for (let a = player.parentElement; a && a !== document.body; a = a.parentElement) a.setAttribute('data-yts-anc', '');
    }
    document.documentElement.classList.toggle('yts-movie', on);
    openSheet(false);
    if (on) {
      badgeClosed = false;
      if (!MOBILE) {
        hint.textContent = `${S.keySlow} slower · ${S.keyFast} faster · Esc to exit`;
        hint.classList.add('on'); clearTimeout(hintT); hintT = setTimeout(() => hint.classList.remove('on'), 2600);
      }
    }
    badge.classList.toggle('on', on && !badgeClosed && !MOBILE);
    // Let YouTube re-measure the player at its new size
    window.dispatchEvent(new Event('resize'));
    setTimeout(() => window.dispatchEvent(new Event('resize')), 300);
    render();
  }
  function flashBadge() {
    if (!movie) return;
    badge.classList.add('hot'); clearTimeout(hotT); hotT = setTimeout(() => badge.classList.remove('hot'), 900);
  }
  badge.querySelector('.yts-badge-x').addEventListener('click', () => { badgeClosed = true; badge.classList.remove('on'); });
  exitBtn.addEventListener('click', () => setMovie(false));
  pq('.yts-pad-shrink').addEventListener('click', () => setMovie(false));

  // ── Thumb pad (iPhone movie mode) ────────────────────────────────────────
  let touchAt = null;
  let scrubbing = false;
  function renderStrip() {
    const v = getVideo();
    const dur = v && isFinite(v.duration) ? v.duration : 0, cur = v ? v.currentTime : 0;
    sq('.yts-strip-play').textContent = v && !v.paused ? PAUSE : PLAY;
    sq('.yts-strip-cur').textContent = fmtTime(cur);
    sq('.yts-strip-dur').textContent = fmtTime(dur);
    const f = dur ? clamp(cur / dur, 0, 1) * 100 : 0;
    sq('.yts-scrub-tr i').style.width = f + '%';
    sq('.yts-scrub-kn').style.left = f + '%';
  }
  sq('.yts-strip-play').addEventListener('click', () => { togglePlay(); setTimeout(render, 50); });
  (function scrubDrag() {
    const box = sq('.yts-scrub');
    let lastSeek = 0;
    const seek = (e, final) => {
      const v = getVideo(); if (!v || !isFinite(v.duration)) return;
      const r = box.getBoundingClientRect(), f = clamp((e.clientX - r.left) / r.width, 0, 0.999);
      sq('.yts-scrub-tr i').style.width = f * 100 + '%'; sq('.yts-scrub-kn').style.left = f * 100 + '%';
      sq('.yts-strip-cur').textContent = fmtTime(f * v.duration);
      const now = Date.now();
      if (final || now - lastSeek > 120) { lastSeek = now; v.currentTime = f * v.duration; }
    };
    box.addEventListener('pointerdown', e => { scrubbing = true; box.classList.add('drag'); box.setPointerCapture(e.pointerId); seek(e); e.preventDefault(); });
    box.addEventListener('pointermove', e => { if (scrubbing) seek(e); });
    const end = e => { if (!scrubbing) return; scrubbing = false; box.classList.remove('drag'); if (e && e.clientX !== undefined) seek(e, true); };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', () => { scrubbing = false; box.classList.remove('drag'); });
  })();
  function renderPad() {
    const v = getVideo();
    if (!scrubbing) renderStrip();
    pq('.yts-pad-rd').textContent = fmt(speed);
    pq('.yts-pad-thumb').style.left = thumbPos(frac(speed), '--tw');
    pq('.yts-pad-one').style.left = thumbPos(S.oneXPos, '--tw');
    pq('.yts-pad-lbls .o').style.left = thumbPos(S.oneXPos, '--tw');
    pq('.yts-pad-lbls .m').textContent = S.maxSpeed + 'x';
    pq('.sb').textContent = S.skipBack; pq('.sf').textContent = S.skipFwd;
    if (touchAt && pad.classList.contains('touching')) {
      // Dashed line from the slider handle down to the thumb
      const ms = pq('.yts-pad-ms').getBoundingClientRect(), pr = pad.getBoundingClientRect(), th = pq('.yts-pad-thumb').getBoundingClientRect();
      const hx = th.left + th.width / 2 - pr.left, hy = ms.bottom - pr.top + 2;
      const dx = touchAt[0] - hx, dy = touchAt[1] - hy - 36;
      const line = pq('.yts-pad-line');
      line.style.left = hx + 'px'; line.style.top = hy + 'px';
      line.style.width = Math.max(0, Math.hypot(dx, dy)) + 'px';
      line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    }
  }
  (function padGestures() {
    const dot = pq('.yts-pad-dot'), ms = pq('.yts-pad-ms');
    let down = null, moved = false, f0 = 0, knob = false, travel = 1;
    let tapTimer = null, lastTap = 0, lastZone = null, streakUntil = 0;
    const fx = { back: [0, 0, null], fwd: [0, 0, null] };
    const local = e => { const r = pad.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const place = p => {
      touchAt = p;
      dot.style.left = p[0] + 'px'; dot.style.top = p[1] + 'px';
    };
    const knobTo = e => {
      const r = ms.getBoundingClientRect(), tw = pq('.yts-pad-thumb').getBoundingClientRect().width;
      let f = clamp((e.clientX - r.left - tw / 2) / (r.width - tw), 0, 1);
      if (S.snapToOne && Math.abs(f - S.oneXPos) < 0.03) f = S.oneXPos;
      setSpeed(sliderToSpeed(f * 1000), true);
    };
    const doSkip = zone => {
      const n = zone === 'back' ? S.skipBack : S.skipFwd;
      skip(zone === 'back' ? -n : n);
      const st = fx[zone], now = Date.now();
      st[0] = now - st[1] < 900 ? st[0] + n : n; st[1] = now;
      const f = pq('.yts-pad-fx.' + zone);
      f.querySelector('b').textContent = st[0] + ' s';
      f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
      clearTimeout(st[2]); st[2] = setTimeout(() => f.classList.remove('on'), 800);
    };
    pad.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      pad.setPointerCapture(e.pointerId); down = local(e); moved = false; e.preventDefault();
      knob = !!e.target.closest('.yts-pad-top');
      if (knob) { pad.classList.add('grabbing'); knobTo(e); return; }
      f0 = frac(speed); place(down);
      // The knob's travel in screen pixels, so one finger-pixel moves the knob one pixel
      travel = ms.getBoundingClientRect().width - pq('.yts-pad-thumb').getBoundingClientRect().width;
    });
    pad.addEventListener('pointermove', e => {
      if (!down) return;
      if (knob) { knobTo(e); return; }
      const p = local(e), dx = p[0] - down[0], dy = p[1] - down[1];
      if (!moved && Math.hypot(dx, dy) > 6) { moved = true; clearTimeout(tapTimer); lastTap = 0; }
      if (!moved) return;
      place(p); pad.classList.add('touching');
      let f = clamp(f0 + dx / Math.max(1, travel), 0, 1);
      if (S.snapToOne && Math.abs(f - S.oneXPos) < 0.04) f = S.oneXPos;
      setSpeed(sliderToSpeed(f * 1000), true);
    });
    pad.addEventListener('pointerup', () => {
      if (!down) return;
      if (knob) { knob = false; pad.classList.remove('grabbing'); down = null; finishDrag(); return; }
      if (!moved) {
        const w = pad.offsetWidth, x = down[0];
        const zone = x < w / 3 ? 'back' : x > w * 2 / 3 ? 'fwd' : 'reset';
        const side = zone !== 'reset', now = Date.now();
        if (side && zone === lastZone && now < streakUntil) { doSkip(zone); streakUntil = now + 700; }
        else if (now - lastTap < 300) {
          clearTimeout(tapTimer); lastTap = 0;
          if (side) { doSkip(zone); lastZone = zone; streakUntil = now + 700; } else setSpeed(1);
        } else { lastTap = now; lastZone = null; tapTimer = setTimeout(() => { togglePlay(); render(); }, 300); }
      }
      if (moved) finishDrag();
      pad.classList.remove('touching'); down = null;
    });
    pad.addEventListener('pointercancel', () => { knob = false; pad.classList.remove('touching', 'grabbing'); down = null; });
  })();

  // ── Hide recommendations (watch pages) ───────────────────────────────────
  function applyRecs() { document.documentElement.classList.toggle('yts-hide-recs', !!S.hideRecs && isWatch()); }

  // ── Mount / unmount on YouTube's in-page navigation ──────────────────────
  let barObserver = null;
  function mount() {
    if (root.isConnected) return;
    document.body.append(root, badge, exitBtn, hint);
    if (MOBILE) document.body.append(pad, strip);
    document.documentElement.classList.add('yts-on', MOBILE ? 'yts-is-mob' : 'yts-is-desk');
    barObserver = new ResizeObserver(() => requestAnimationFrame(() => document.documentElement.style.setProperty('--yts-bar-h', bar.offsetHeight + 'px')));
    barObserver.observe(bar);
    render();
  }
  function unmount() {
    if (!root.isConnected) return;
    if (movie) setMovie(false);
    [root, badge, exitBtn, hint, pad, strip].forEach(n => n.remove());
    document.documentElement.classList.remove('yts-on', 'yts-is-mob', 'yts-is-desk');
    if (barObserver) barObserver.disconnect();
  }
  function tick() {
    if (isWatch() && document.body) mount();
    else unmount();
    applyRecs();
  }

  // Keep the play button, pad time and speed in step with the video
  let lastSrc = '', lastBgApply = 0;
  setInterval(() => {
    tick();
    if (!root.isConnected) return;
    const v = getVideo();
    if (v && v.currentSrc !== lastSrc) { lastSrc = v.currentSrc; applySpeed(); }
    else if (Date.now() - lastBgApply > 2000) { lastBgApply = Date.now(); applySpeed(); }
    render();
  }, 500);
  document.addEventListener('play', () => root.isConnected && render(), true);
  document.addEventListener('pause', () => root.isConnected && render(), true);
  document.addEventListener('loadedmetadata', () => { applySpeed(); }, true);

  // ── Start ────────────────────────────────────────────────────────────────
  Promise.all([storageGet('sync', DEFAULTS), storageGet('local', { lastSpeed: 1 })]).then(([saved, local]) => {
    Object.assign(S, DEFAULTS, saved);
    S.maxSpeed = clamp(+S.maxSpeed || 10, 2, 16);
    S.oneXPos = clamp(+S.oneXPos || 0.2, 0.1, 0.9);
    speed = clamp(+local.lastSpeed || 1, 0, S.maxSpeed);
    tick();
  });
  if (api && api.storage.onChanged) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const k in changes) if (k in DEFAULTS) S[k] = changes[k].newValue;
      if (root.isConnected) { applyRecs(); render(); }
    });
  }
})();
