// Контроллер симуляции чёрной дыры на странице game.html.
// Связывает ядро BHSim, рендерер (WebGPU с откатом на WebGL2), звук, HUD,
// настройки/качество, камеру, ввод (мышь/тач: вращение и зум),
// FPS-предупреждение и вспышку квазара.
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const params = new URLSearchParams(location.search);
  const clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  const smoothstep = function (a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const pad2 = function (n) { return n < 10 ? '0' + n : '' + n; };
  const fmtTime = function (sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60);
  };
  const errText = function (e) { return (e && (e.message || e.reason || e)) ? String(e.message || e.reason || e) : 'неизвестная ошибка'; };

  const el = {
    app: $('bh-app'), viewport: $('bh-viewport'),
    phase: $('bh-phase'), renderer: $('bh-renderer'), fps: $('bh-fps'), sound: $('bh-sound'),
    massPct: $('bh-mass-pct'), massBar: $('bh-mass-bar'), hint: $('bh-hint'), time: $('bh-time'), eta: $('bh-eta'),
    warn: $('bh-warn'), warnText: $('bh-warn-text'), warnReduce: $('bh-warn-reduce'), warnClose: $('bh-warn-close'),
    toast: $('bh-toast'),
    start: $('bh-start'), startBtn: $('bh-start-btn'), loadNote: $('bh-load-note'),
    end: $('bh-end'), endStats: $('bh-end-stats'), restartBtn: $('bh-restart-btn'),
    play: $('bh-play'), speed: $('bh-speed'), camReset: $('bh-cam-reset'),
    fullscreen: $('bh-fullscreen'), settingsToggle: $('bh-settings-toggle'), settings: $('bh-settings'),
    quality: $('bh-quality'), qualityNote: $('bh-quality-note'), presets: $('bh-presets'),
    sliders: {}
  };
  let renderCanvas = $('bh-canvas');

  if (!el.app || !el.viewport || !renderCanvas) return;
  if (!window.BHSim || !window.BHAudio || !window.BHWebGPU || !window.BHWebGL) return;

  el.sliders.root = el.settings ? Array.prototype.slice.call(el.settings.querySelectorAll('input[type="range"][data-setting]')) : [];
  el.sliders.items = {};
  el.sliders.root.forEach(function (input) {
    const key = input.dataset.setting;
    el.sliders.items[key] = { input: input, out: $('bh-val-' + key) };
  });

  const audio = window.BHAudio.create();
  const sim = window.BHSim.create({ seed: 20261218 });
  const QUALITY_LABELS = { auto: 'Авто', light: 'Лёгкий', medium: 'Средний', heavy: 'Тяжёлый' };
  const QUALITY_KEYS = ['light', 'medium', 'heavy'];
  const SPEEDS = [1, 2, 4, 8, 16];

  // ---- Состояние контроллера ----
  function isCoarseDevice() {
    const ua = navigator.userAgent || '';
    const coarsePointer = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    return coarsePointer || /Android|iPhone|iPad|Mobile/i.test(ua);
  }
  const CAM_DEFAULT = { theta: 0.42, phi: 0.24, dist: 17 };
  const CAM_PHI_MIN = -0.55, CAM_PHI_MAX = 1.22, CAM_DIST_MIN = 8, CAM_DIST_MAX = 110;
  const CAM_PHI_DEAD = 0.07; // не даём камере останавливаться ровно в плоскости диска
  const TAN_BASE = Math.tan(25 * Math.PI / 180); // вертикальный FOV 50° в альбомной ориентации
  const camT = { theta: CAM_DEFAULT.theta, phi: CAM_DEFAULT.phi, dist: CAM_DEFAULT.dist };
  const cam = { theta: CAM_DEFAULT.theta, phi: CAM_DEFAULT.phi, dist: CAM_DEFAULT.dist };
  const state = {
    renderer: null, rendererKind: '', rendererInfo: null, token: 0, switching: false, fatal: false,
    ready: false, viewW: 2, viewH: 2, desktop: !isCoarseDevice(),
    muted: false,
    qualityMode: 'heavy', resolvedQuality: 'heavy',
    fps: 60, fpsFrames: 0, fpsTime: 0,
    warnVisible: false, lowTime: 0, goodTime: 0, grace: 0, cooldownUntil: 0,
    clock: 0, last: 0, frames: 0,
    lastFrame: null,
    toastTimer: 0, burstNext: false, endShown: false,
    hudAccum: 0, audioAccum: 0,
    fullscreenPseudo: false, homeParent: null, homeNext: null
  };
  const qualityParam = params.get('quality');
  state.qualityMode = Object.prototype.hasOwnProperty.call(QUALITY_LABELS, qualityParam) && qualityParam ? qualityParam : 'heavy';

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Качество рендера ----
  function qualityModule() {
    if (state.rendererKind === 'webgl' && window.BHWebGL) return window.BHWebGL;
    return window.BHWebGPU || null;
  }
  function qualityTable() {
    const mod = qualityModule();
    if (!mod) return {};
    const table = {};
    for (let i = 0; i < QUALITY_KEYS.length; i++) {
      const key = QUALITY_KEYS[i];
      table[key] = typeof mod.profileFor === 'function'
        ? mod.profileFor(key, state.desktop)
        : ((mod.QUALITY && (mod.QUALITY[key] || mod.QUALITY.heavy)) || null);
    }
    return table;
  }
  function resolveQuality(mode) {
    if (mode !== 'auto') return QUALITY_KEYS.indexOf(mode) >= 0 ? mode : 'heavy';
    const coarse = isCoarseDevice();
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    if (cores <= 4 || mem <= 3) return 'light';
    if (state.rendererKind === 'webgl') return coarse ? 'light' : 'medium';
    if (coarse) return 'medium';
    return (cores >= 8 && mem >= 8) ? 'heavy' : 'medium';
  }
  function describeQuality() {
    const table = qualityTable();
    const q = table[state.resolvedQuality] || null;
    const kind = state.rendererKind === 'webgl' ? 'WebGL2' : 'WebGPU';
    const mode = state.qualityMode === 'auto'
      ? 'Авто → «' + QUALITY_LABELS[state.resolvedQuality] + '»'
      : '«' + QUALITY_LABELS[state.resolvedQuality] + '»';
    if (!q) return 'Ожидание рендера…';
    const details = state.rendererKind === 'webgl'
      ? q.steps + ' шагов луча, ' + q.octaves + ' окт. шума, масштаб ' + Math.round(q.scale * 100) + '%'
      : q.steps + ' шагов луча, ' + q.octaves + ' окт. шума, ' + q.bloomIters + ' итер. bloom, масштаб ' + Math.round(q.scale * 100) + '%';
    return kind + ' · ' + mode + ': ' + details + '. Настройки сами не меняются — при просадке FPS появится предупреждение.';
  }
  function syncQualityUI() {
    if (el.quality) {
      Array.prototype.forEach.call(el.quality.querySelectorAll('button[data-quality]'), function (b) {
        const on = b.dataset.quality === state.qualityMode;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    if (el.qualityNote) el.qualityNote.textContent = describeQuality();
  }
  function lowerQualityTarget() {
    if (state.resolvedQuality === 'heavy') return 'medium';
    if (state.resolvedQuality === 'medium') return 'light';
    return '';
  }
  function hideWarn(cooldown) {
    state.warnVisible = false;
    state.lowTime = 0;
    if (el.warn) el.warn.hidden = true;
    if (cooldown) state.cooldownUntil = state.clock + 25;
  }
  function setQuality(mode, opts) {
    opts = opts || {};
    if (!Object.prototype.hasOwnProperty.call(QUALITY_LABELS, mode)) return;
    state.qualityMode = mode;
    state.resolvedQuality = resolveQuality(mode);
    syncQualityUI();
    hideWarn(false);
    state.grace = 0;
    resizeAll();
    if (!opts.silent) {
      toast('Качество: ' + (mode === 'auto' ? 'Авто → ' + QUALITY_LABELS[state.resolvedQuality] : QUALITY_LABELS[state.resolvedQuality]));
    }
  }

  // ---- Размеры ----
  function resizeAll() {
    if (!el.viewport) return;
    const r = el.viewport.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const w = Math.round(r.width), h = Math.round(r.height);
    state.viewW = w; state.viewH = h;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    if (state.renderer) state.renderer.resize(w, h, dpr, state.resolvedQuality, state.desktop ? 1 : 0);
  }
  function freshCanvas() {
    const old = $('bh-canvas') || renderCanvas;
    const fresh = old.cloneNode(false);
    old.replaceWith(fresh);
    renderCanvas = fresh;
    return fresh;
  }
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(function () { resizeAll(); });
    ro.observe(el.viewport);
  }
  window.addEventListener('resize', function () { resizeAll(); });

  // ---- Уведомления ----
  function toast(text, ms) {
    if (!el.toast) return;
    el.toast.textContent = text;
    el.toast.classList.add('is-show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { el.toast.classList.remove('is-show'); }, ms || 2400);
  }

  // ---- Состояние рендера, загрузка и откат WebGPU → WebGL2 ----
  let readyResolve = null;
  const readyPromise = new Promise(function (res) { readyResolve = res; });
  state.readySettled = false;

  function rendererLabel() {
    if (state.rendererKind === 'webgl') return 'WebGL2';
    const info = state.rendererInfo;
    if (info) {
      const parts = [info.vendor, info.architecture].filter(Boolean).join(' ');
      if (parts) return 'WebGPU · ' + parts;
    }
    return 'WebGPU';
  }
  function rendererTitle() {
    if (!state.rendererInfo) return '';
    if (state.rendererKind === 'webgl') return String(state.rendererInfo.renderer || 'WebGL2');
    return [state.rendererInfo.vendor, state.rendererInfo.architecture, state.rendererInfo.device, state.rendererInfo.description]
      .filter(Boolean).join(' · ');
  }
  function setStartMode(mode, btnText, note) {
    if (el.startBtn) { el.startBtn.disabled = mode !== 'ready'; el.startBtn.textContent = btnText; el.startBtn.dataset.state = mode; }
    if (el.loadNote) el.loadNote.textContent = note || '';
  }
  function showFatal(message) {
    state.fatal = true;
    if (state.renderer) { try { state.renderer.dispose(); } catch (e) {} }
    state.renderer = null;
    cancelGesture();
    if (el.end) el.end.hidden = true;
    if (el.start) el.start.hidden = false;
    setStartMode('error', 'Рендер недоступен', message);
    if (el.renderer) el.renderer.textContent = 'рендер остановлен';
    syncControls();
    if (!state.readySettled) { state.readySettled = true; readyResolve(api); }
  }
  function handleLost(r, kind, reason) {
    if (r !== state.renderer || state.switching) return;
    if (window.console && console.warn) console.warn('[BH] renderer lost (' + kind + '):', reason);
    if (kind === 'webgpu') {
      state.switching = true;
      state.renderer = null; state.rendererKind = '';
      cancelGesture();
      syncControls();
      renderCanvas = freshCanvas();
      toast('WebGPU потерял устройство — переключаюсь на WebGL2…', 3200);
      initRenderer({ webglOnly: true, afterLoss: true }).finally(function () { state.switching = false; });
      return;
    }
    state.webglRetries = (state.webglRetries || 0) + 1;
    if (state.webglRetries > 2) { showFatal('Контекст WebGL2 потерян. Обнови страницу, чтобы продолжить.'); return; }
    if (state.renderer) { try { state.renderer.dispose(); } catch (e) {} }
    state.switching = true;
    state.renderer = null; state.rendererKind = '';
    cancelGesture();
    syncControls();
    renderCanvas = freshCanvas();
    toast('Контекст WebGL2 потерян — перезапускаю рендер…', 2800);
    setTimeout(function () {
      initRenderer({ webglOnly: true, afterLoss: true }).finally(function () { state.switching = false; });
    }, 350);
  }

  async function initRenderer(opts) {
    opts = opts || {};
    const token = ++state.token;
    const forceWebgl = !!opts.webglOnly || params.get('renderer') === 'webgl';
    const errors = [];
    state.fatal = false;
    if (sim.phase === 'idle') {
      setStartMode('loading', 'Подготовка GPU…', forceWebgl ? 'Инициализация WebGL2…' : 'Инициализация WebGPU…');
    }
    if (!forceWebgl) {
      try {
        const r = await window.BHWebGPU.create(renderCanvas, {
          onLost: function (reason) { handleLost(r, 'webgpu', reason); }
        });
        if (token !== state.token) { try { r.dispose(); } catch (e) {} return false; }
        state.renderer = r; state.rendererKind = 'webgpu'; state.rendererInfo = r.info || null;
      } catch (err) {
        errors.push('WebGPU: ' + errText(err));
        if (window.console && console.warn) console.warn('[BH] WebGPU init failed:', err);
        renderCanvas = freshCanvas();
      }
    }
    if (!state.renderer) {
      try {
        const r = await window.BHWebGL.create(renderCanvas, {
          onLost: function (reason) { handleLost(r, 'webgl', reason); }
        });
        if (token !== state.token) { try { r.dispose(); } catch (e) {} return false; }
        state.renderer = r; state.rendererKind = 'webgl'; state.rendererInfo = r.info || null;
      } catch (err) {
        errors.push('WebGL2: ' + errText(err));
        if (window.console && console.error) console.error('[BH] WebGL2 init failed:', err);
      }
    }
    if (!state.renderer) {
      if (el.renderer) el.renderer.textContent = 'рендер недоступен';
      showFatal('Не удалось запустить WebGPU и WebGL2. ' + errors.join(' · '));
      syncQualityUI();
      return false;
    }
    state.ready = true;
    state.resolvedQuality = resolveQuality(state.qualityMode);
    if (el.renderer) { el.renderer.textContent = rendererLabel(); el.renderer.title = rendererTitle(); }
    resizeAll();
    syncQualityUI();
    syncControls();
    hideWarn(false);
    state.grace = 0;
    if (sim.phase === 'idle') {
      const note = opts.afterLoss ? 'Продолжаем на WebGL2 · качество «' + QUALITY_LABELS[state.resolvedQuality] + '».'
        : (state.rendererKind === 'webgl' && errors.length) ? 'WebGPU недоступен — используется запасной WebGL2.'
        : (params.get('renderer') === 'webgl') ? 'WebGL2 выбран параметром адреса.'
        : 'Выбери качество в настройках и нажми «Запустить симуляцию».';
      setStartMode('ready', 'Запустить симуляцию', note);
    } else if (opts.afterLoss) {
      toast('Продолжаем на WebGL2 · качество «' + QUALITY_LABELS[state.resolvedQuality] + '»', 3000);
    }
    if (!state.readySettled) { state.readySettled = true; readyResolve(api); }
    return true;
  }

  // ---- HUD и предупреждение о низком FPS ----
  const hudCache = { phase: '', hint: '', fps: -1, time: '', eta: '' };
  function phaseBadge() {
    if (sim.phase === 'quasar') return { tag: 'квазар', dp: 'quasar' };
    if (sim.phase === 'running') return sim.paused ? { tag: 'пауза', dp: 'paused' } : { tag: 'аккреция', dp: 'running' };
    return { tag: 'ожидание', dp: 'idle' };
  }
  function hintText() {
    if (sim.phase === 'idle') return 'Нажми «Запустить симуляцию»';
    if (sim.phase === 'quasar') return 'Квазар родился! Нажми «Запустить снова», чтобы повторить.';
    if (sim.paused) return 'Пауза — нажми «Продолжить» в доке.';
    return 'Тяни — вращение камеры, колесо или щипок — зум.';
  }
  function updateHud(dt) {
    state.hudAccum += dt;
    if (state.hudAccum < 0.12) return;
    state.hudAccum = 0;
    const badge = phaseBadge();
    const pkey = badge.tag + '|' + badge.dp;
    if (hudCache.phase !== pkey) {
      hudCache.phase = pkey;
      el.phase.textContent = badge.tag;
      el.phase.dataset.phase = badge.dp;
    }
    const pct = Math.round(sim.fill * 100);
    el.massPct.textContent = pct + '%';
    el.massBar.style.width = (sim.fill * 100).toFixed(1) + '%';
    el.massBar.classList.toggle('is-full', sim.fill >= 0.995);
    const tText = fmtTime(sim.simTime);
    if (hudCache.time !== tText) { hudCache.time = tText; el.time.textContent = tText; }
    let etaSec = 0;
    if (sim.phase === 'idle') etaSec = (sim.baseDuration / Math.max(0.25, sim.settings.accel)) / Math.max(0.01, sim.timeScale);
    else if (sim.phase === 'running') etaSec = sim.etaRealSeconds();
    const etaText = sim.phase === 'quasar' ? 'квазар родился'
      : 'до вспышки ≈ ' + fmtTime(etaSec) + ((sim.paused && sim.phase === 'running') ? ' (пауза)' : '');
    if (hudCache.eta !== etaText) { hudCache.eta = etaText; el.eta.textContent = etaText; }
    const hint = hintText();
    if (hudCache.hint !== hint) { hudCache.hint = hint; el.hint.textContent = hint; }
    const fpsInt = Math.round(state.fps);
    if (hudCache.fps !== fpsInt) { hudCache.fps = fpsInt; el.fps.textContent = fpsInt + ' fps'; }
  }
  function updateFps(rawDt) {
    if (rawDt > 0.0005 && rawDt < 1.5) {
      state.fps += (1 / rawDt - state.fps) * 0.08;
      state.frames++;
    }
  }
  function showWarn() {
    const target = lowerQualityTarget();
    if (!target) return;
    state.warnVisible = true;
    state.lowTime = 0;
    el.warnText.textContent = 'Низкий FPS: ' + Math.round(state.fps) + ' · ' + QUALITY_LABELS[state.resolvedQuality];
    el.warnReduce.textContent = 'Снизить до «' + QUALITY_LABELS[target] + '»';
    el.warn.hidden = false;
  }
  function updateWarn(dt) {
    if (!el.warn || state.warnVisible) return;
    if (state.cooldownUntil > 0 && state.clock >= state.cooldownUntil) state.cooldownUntil = 0;
    const active = state.ready && sim.phase === 'running' && !sim.paused && !document.hidden && !state.fatal;
    if (!active) { state.lowTime = 0; state.goodTime = 0; return; }
    state.grace += dt;
    if (state.grace < 2.5) { state.lowTime = 0; return; }
    const canWarn = state.resolvedQuality === 'medium' || state.resolvedQuality === 'heavy';
    if (state.fps < 27) {
      state.goodTime = 0;
      if (!canWarn || state.clock < state.cooldownUntil) return;
      state.lowTime += dt;
      if (state.lowTime >= 3) showWarn();
    } else {
      state.lowTime = Math.max(0, state.lowTime - dt * 0.6);
      if (state.fps > 42) {
        state.goodTime += dt;
        if (state.goodTime > 6) { state.cooldownUntil = 0; state.lowTime = 0; state.goodTime = 0; }
      } else {
        state.goodTime = 0;
      }
    }
  }

  // ---- Настройки, пресеты, скорость ----
  function fmtSettingValue(key, v) {
    const n = Number(v);
    if (key === 'spin') return n.toFixed(2);
    return n.toFixed(2) + '×';
  }
  function syncSettingsUI() {
    const s = sim.settings;
    for (const key in el.sliders.items) {
      const it = el.sliders.items[key];
      if (!it.input) continue;
      const val = s[key];
      if (Math.abs(Number(it.input.value) - val) > 0.0001) it.input.value = String(val);
      const min = Number(it.input.min) || 0, max = Number(it.input.max) || 1;
      const pct = clamp((val - min) / Math.max(max - min, 0.0001), 0, 1) * 100;
      it.input.style.setProperty('--p', pct.toFixed(1) + '%');
      if (it.out) it.out.textContent = fmtSettingValue(key, val);
    }
    if (el.presets) {
      Array.prototype.forEach.call(el.presets.querySelectorAll('button[data-preset]'), function (b) {
        const preset = window.BHSim.PRESETS[b.dataset.preset];
        let on = !!preset;
        if (on) {
          for (const k in s) {
            if (Math.abs(Number(preset[k]) - Number(s[k])) > 0.006) { on = false; break; }
          }
        }
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
  }
  function syncControls() {
    if (!el.play) return;
    const q = sim.phase === 'quasar';
    el.play.disabled = sim.phase !== 'running';
    el.play.textContent = sim.paused ? 'Продолжить' : 'Пауза';
    el.play.setAttribute('aria-pressed', sim.paused ? 'true' : 'false');
    if (el.speed) {
      Array.prototype.forEach.call(el.speed.querySelectorAll('button[data-speed]'), function (b) {
        const on = Number(b.dataset.speed) === sim.timeScale;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.disabled = q;
      });
    }
    if (typeof syncCanvasCursor === 'function') syncCanvasCursor();
  }
  function setSetting(key, value) {
    if (!Object.prototype.hasOwnProperty.call(sim.settings, key)) return false;
    const patch = {};
    patch[key] = Number(value);
    sim.applySettings(patch);
    syncSettingsUI();
    state.hudAccum = 1;
    updateHud(0.2);
    return true;
  }
  function applyPreset(name) {
    const preset = window.BHSim.PRESETS[name];
    if (!preset) return false;
    cancelGesture();
    const patch = {};
    for (const k in window.BHSim.DEFAULTS) patch[k] = preset[k];
    sim.applySettings(patch);
    syncSettingsUI();
    state.grace = 0;
    state.lowTime = 0;
    state.hudAccum = 1;
    updateHud(0.2);
    toast('Пресет: ' + preset.label);
    return true;
  }
  function setSpeed(n) {
    const v = Number(n);
    if (SPEEDS.indexOf(v) < 0) return false;
    sim.timeScale = v;
    syncControls();
    state.hudAccum = 1;
    updateHud(0.2);
    return true;
  }
  function pauseGame() {
    if (sim.phase !== 'running' || sim.paused) return false;
    sim.paused = true;
    cancelGesture();
    state.grace = 0; state.lowTime = 0; state.goodTime = 0;
    syncControls();
    state.hudAccum = 1; updateHud(0.2);
    updateAudio(0, true);
    return true;
  }
  function resumeGame() {
    if (sim.phase !== 'running' || !sim.paused) return false;
    sim.paused = false;
    state.grace = 0; state.lowTime = 0; state.goodTime = 0;
    syncControls();
    state.hudAccum = 1; updateHud(0.2);
    updateAudio(0, true);
    return true;
  }
  function togglePause() {
    if (sim.phase !== 'running') return false;
    return sim.paused ? resumeGame() : pauseGame();
  }
  function resetCamera() {
    camT.theta = CAM_DEFAULT.theta; camT.phi = CAM_DEFAULT.phi; camT.dist = CAM_DEFAULT.dist;
    cam.theta = CAM_DEFAULT.theta; cam.phi = CAM_DEFAULT.phi; cam.dist = CAM_DEFAULT.dist;
    toast('Камера сброшена');
  }
  function syncSoundUI() {
    if (!el.sound) return;
    const supported = audio.supported;
    el.sound.disabled = !supported;
    el.sound.textContent = !supported ? 'Звук недоступен' : (state.muted ? 'Звук: выкл' : 'Звук: вкл');
    el.sound.setAttribute('aria-pressed', (!state.muted && supported) ? 'true' : 'false');
    el.sound.classList.toggle('is-off', state.muted || !supported);
  }
  function setMuted(m) {
    state.muted = !!m;
    if (audio.supported) {
      try {
        if (!state.muted && !audio.started && sim.phase !== 'idle') audio.start();
        audio.setMuted(state.muted);
      } catch (e) {}
    }
    syncSoundUI();
    state.audioAccum = 1;
  }

  // ---- Запуск, рестарт, квазар и события симуляции ----
  function startRun(opts) {
    opts = opts || {};
    if (state.fatal || !state.ready || !state.renderer) return false;
    cancelGesture();
    state.endShown = false;
    state.burstNext = false;
    if (el.end) el.end.hidden = true;
    if (el.start) el.start.hidden = true;
    sim.start();
    state.grace = 0; state.lowTime = 0; state.goodTime = 0;
    state.cooldownUntil = 0;
    hideWarn(false);
    if (!state.muted && audio.supported) {
      try { audio.start(); audio.setMuted(false); } catch (e) {}
    }
    syncControls();
    syncSettingsUI();
    state.hudAccum = 1;
    updateHud(0.2);
    updateAudio(0, true);
    toast(opts.restart ? 'Новый запуск — вперёд!' : 'Симуляция запущена · диск набирает массу');
    return true;
  }
  function restartRun() {
    return startRun({ restart: true });
  }
  function triggerQuasar() {
    if (state.fatal || !state.ready || !state.renderer) return false;
    if (sim.phase === 'idle') {
      cancelGesture();
      state.endShown = false;
      state.burstNext = false;
      if (el.start) el.start.hidden = true;
      if (el.end) el.end.hidden = true;
      sim.triggerQuasar();
      state.grace = 0;
    } else {
      sim.triggerQuasar();
    }
    state.hudAccum = 1;
    updateHud(0.2);
    return sim.phase === 'quasar';
  }
  function onQuasarStart() {
    state.burstNext = true;
    state.endShown = false;
    hideWarn(false);
    cancelGesture();
    try { if (audio.started) audio.burst(); } catch (e) {}
    syncControls();
    state.hudAccum = 1;
    state.audioAccum = 1;
    updateHud(0.2);
  }
  function processEvents() {
    const events = sim.drainEvents();
    for (let i = 0; i < events.length; i++) {
      if (events[i].type === 'quasar') onQuasarStart();
    }
  }
  function maybeShowEnd() {
    if (state.endShown || sim.phase !== 'quasar' || sim.quasarT < 2.7) return;
    state.endShown = true;
    if (el.endStats) {
      el.endStats.textContent = 'Квазар вспыхнул на ' + fmtTime(sim.simTime) + '. Аккреционный диск набрал критическую массу и выбросил джеты — вспышка осветила горизонт.';
    }
    if (el.end) el.end.hidden = false;
    if (el.restartBtn) { try { el.restartBtn.focus({ preventScroll: true }); } catch (e) {} }
    toast('Квазар! Нажми «Запустить снова», чтобы повторить.', 3200);
  }
  function updateAudio(dt, force) {
    state.audioAccum += dt;
    if (!force && state.audioAccum < 0.09) return;
    state.audioAccum = 0;
    if (!audio.started) return;
    const s = sim.settings;
    let intensity = 0.08;
    if (sim.phase === 'running') {
      intensity = clamp(0.14 + sim.fill * 0.58 + (s.mass - 0.6) * 0.08 + (s.dust - 0.2) * 0.045 +
        (s.brightness - 0.5) * 0.06 + (s.temperature - 0.5) * 0.03, 0, 1);
    } else if (sim.phase === 'quasar') {
      intensity = clamp(0.26 + 0.4 * Math.exp(-sim.quasarT * 0.45), 0, 1);
    }
    try { audio.update({ intensity: intensity, paused: sim.phase === 'running' && sim.paused }); } catch (e) {}
  }

  // ---- Камера, геодезический кадр и проекция ----
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function norm(a) {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }
  function smoothCamera(dt) {
    if (!(dt > 0)) return;
    const k = 1 - Math.exp(-dt * 9);
    cam.theta += (camT.theta - cam.theta) * k;
    cam.phi += (camT.phi - cam.phi) * k;
    cam.dist += (camT.dist - cam.dist) * k;
  }
  function buildFrame(dt) {
    const s = sim.settings;
    let quasar = 0, flash = 0, explosion = 0;
    if (sim.phase === 'quasar') {
      const qT = sim.quasarT;
      quasar = smoothstep(0, 0.35, qT);
      explosion = clamp(qT / 3.2, 0, 1);
      flash = Math.max(Math.exp(-qT * 4), smoothstep(0, 0.06, qT) * (1 - smoothstep(0.06, 0.45, qT)));
    }
    const cp = Math.cos(cam.phi), sp = Math.sin(cam.phi), ct = Math.cos(cam.theta), st = Math.sin(cam.theta);
    const base = [cam.dist * cp * st, cam.dist * sp, cam.dist * cp * ct];
    let fwd = norm([-base[0], -base[1], -base[2]]);
    let right = norm(cross(fwd, [0, 1, 0]));
    let up = cross(right, fwd);
    let shake = 0;
    if (sim.phase === 'running' && !sim.paused) shake += 0.045 * smoothstep(0.86, 1, sim.fill);
    if (sim.phase === 'quasar') {
      shake += 0.5 * flash + 0.42 * Math.exp(-sim.quasarT * 1.3) * (1 - smoothstep(3.2, 6.0, sim.quasarT));
    }
    const pos = [base[0], base[1], base[2]];
    if (shake > 0.0001 && !reduceMotion) {
      const tc = state.clock;
      const ox = shake * (Math.sin(tc * 37.1) + 0.5 * Math.sin(tc * 59.3 + 1.1));
      const oy = shake * (Math.cos(tc * 41.7) + 0.5 * Math.sin(tc * 67.9 + 2.3));
      for (let i = 0; i < 3; i++) pos[i] += right[i] * ox + up[i] * oy;
    }
    fwd = norm([-pos[0], -pos[1], -pos[2]]);
    right = norm(cross(fwd, [0, 1, 0]));
    up = cross(right, fwd);
    const aspect = state.viewW / Math.max(1, state.viewH);
    const tanH = Math.max(TAN_BASE, 0.60 / Math.max(aspect, 0.5));
    const toOrigin = [-pos[0], -pos[1], -pos[2]];
    const zc = Math.max(dot(toOrigin, fwd), 0.001);
    const shadow = {
      x: dot(toOrigin, right) / (zc * tanH * aspect),
      y: dot(toOrigin, up) / (zc * tanH),
      r: 2.58 / (zc * tanH)
    };
    let dtSim = 0;
    if (sim.phase === 'idle' || sim.phase === 'quasar') dtSim = dt * 0.6;
    else if (!sim.paused) dtSim = dt * sim.timeScale;
    dtSim = clamp(dtSim, 0, 0.4);
    const burst = state.burstNext ? 1.15 : 0;
    state.burstNext = false;
    let exposure = 1.0;
    if (sim.phase === 'quasar') {
      exposure += 0.08 * flash + 0.06 * smoothstep(0.0, 0.5, explosion) * (1 - smoothstep(0.5, 1, explosion));
    } else if (sim.phase === 'running') {
      exposure += 0.06 * smoothstep(0.8, 1, sim.fill);
    }
    // Ближний зум: камера подходит вплотную к диску, гасим экспозицию,
    // чтобы яркая внутренняя часть не выжигала полкадра в белое.
    exposure *= clamp(cam.dist / CAM_DEFAULT.dist, 0.5, 1);
    const frame = {
      time: sim.visualTime, dtSim: dtSim, burst: burst,
      mass: s.mass, spin: s.spin, diskOuter: 9.0 + 2.6 * s.mass,
      diskBright: s.brightness, diskTemp: s.temperature,
      fill: sim.phase === 'idle' ? 0 : sim.fill,
      quasar: quasar, flash: flash, explosion: explosion,
      dust: s.dust, exposure: exposure, shadow: shadow,
      camera: { pos: pos, right: right, up: up, fwd: fwd, tanHalfFov: tanH, aspect: aspect }
    };
    state.lastFrame = frame;
    return frame;
  }
  function projectToScreen(x, y, z, camera, w, h) {
    const dx = x - camera.pos[0], dy = y - camera.pos[1], dz = z - camera.pos[2];
    const zc = dx * camera.fwd[0] + dy * camera.fwd[1] + dz * camera.fwd[2];
    if (zc <= 0.2) return null;
    const nx = dx * camera.right[0] + dy * camera.right[1] + dz * camera.right[2];
    const ny = dx * camera.up[0] + dy * camera.up[1] + dz * camera.up[2];
    const ndcX = nx / (zc * camera.tanHalfFov * camera.aspect);
    const ndcY = ny / (zc * camera.tanHalfFov);
    return {
      x: (ndcX * 0.5 + 0.5) * w, y: (0.5 - ndcY * 0.5) * h,
      ndcX: ndcX, ndcY: ndcY, zc: zc, scale: (h * 0.5) / (zc * camera.tanHalfFov)
    };
  }

  // ---- Ввод: вращение камеры (drag) и зум (колесо/щипок) ----
  const TAU = Math.PI * 2;
  let gesture = null; // { type: 'camera' | 'pinch', ... }
  const pointers = new Map(); // pointerId -> { x, y } (клиентские координаты)

  function shouldIgnorePointer(e) {
    const t = e.target;
    if (!t || !t.closest) return false;
    return !!t.closest('button, a, input, label, select, textarea, .bh-warn, .bh-overlay');
  }
  function syncCanvasCursor() {
    if (el.viewport) el.viewport.classList.toggle('is-dragging', !!gesture);
  }
  function cancelGesture() {
    for (const id of Array.from(pointers.keys())) {
      try { el.viewport.releasePointerCapture(id); } catch (e) {}
    }
    pointers.clear();
    gesture = null;
    syncCanvasCursor();
  }
  function onPointerDown(e) {
    if (state.fatal || shouldIgnorePointer(e)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (audio.started) { try { audio.resume(); } catch (err) {} }
    try { el.viewport.setPointerCapture(e.pointerId); } catch (err) {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      gesture = { type: 'camera', id: e.pointerId, lastX: e.clientX, lastY: e.clientY };
      syncCanvasCursor();
    } else if (pointers.size === 2) {
      const ids = Array.from(pointers.keys());
      const a = pointers.get(ids[0]), b = pointers.get(ids[1]);
      gesture = { type: 'pinch', id: ids[0], d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), dist0: camT.dist };
      syncCanvasCursor();
    }
  }
  function onPointerMove(e) {
    const rec = pointers.get(e.pointerId);
    if (rec) { rec.x = e.clientX; rec.y = e.clientY; }
    if (gesture && gesture.type === 'pinch') {
      if (pointers.size >= 2) {
        const ids = Array.from(pointers.keys());
        const a = pointers.get(ids[0]), b = pointers.get(ids[1]);
        const d = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
        camT.dist = clamp(gesture.dist0 * gesture.d0 / d, CAM_DIST_MIN, CAM_DIST_MAX);
      }
      return;
    }
    if (gesture && gesture.id === e.pointerId && gesture.type === 'camera') {
      const dx = e.clientX - gesture.lastX, dy = e.clientY - gesture.lastY;
      gesture.lastX = e.clientX; gesture.lastY = e.clientY;
      camT.theta -= dx * 0.006;
      {
        const delta = dy * 0.0045;
        const next = clamp(camT.phi + delta, CAM_PHI_MIN, CAM_PHI_MAX);
        if (next > -CAM_PHI_DEAD && next < CAM_PHI_DEAD) {
          // Перескок через плоскость диска: ровно с ребра диск выглядит линией.
          if (delta > 0) camT.phi = CAM_PHI_DEAD;
          else if (delta < 0) camT.phi = -CAM_PHI_DEAD;
          else camT.phi = camT.phi >= 0 ? CAM_PHI_DEAD : -CAM_PHI_DEAD;
        } else {
          camT.phi = next;
        }
      }
      if (Math.abs(camT.theta) > 2000) { camT.theta %= TAU; cam.theta %= TAU; }
    }
  }
  function onPointerUp(e, cancelled) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try { el.viewport.releasePointerCapture(e.pointerId); } catch (err) {}
    if (!gesture) { syncCanvasCursor(); return; }
    if (gesture.type === 'pinch') {
      if (pointers.size === 1) {
        const ids = Array.from(pointers.keys());
        const p = pointers.get(ids[0]);
        gesture = { type: 'camera', id: ids[0], lastX: p.x, lastY: p.y };
      } else if (pointers.size === 0) {
        gesture = null;
      }
      syncCanvasCursor();
      return;
    }
    if (gesture.id === e.pointerId) {
      if (pointers.size === 1) {
        const ids = Array.from(pointers.keys());
        const p = pointers.get(ids[0]);
        gesture = { type: 'camera', id: ids[0], lastX: p.x, lastY: p.y };
      } else {
        gesture = null;
      }
    }
    syncCanvasCursor();
  }
  function onWheel(e) {
    if (state.fatal || shouldIgnorePointer(e)) return;
    e.preventDefault();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 18; else if (e.deltaMode === 2) dy *= 240;
    dy = clamp(dy, -160, 160);
    camT.dist = clamp(camT.dist * Math.exp(dy * 0.0014), CAM_DIST_MIN, CAM_DIST_MAX);
  }
  el.viewport.addEventListener('pointerdown', onPointerDown);
  el.viewport.addEventListener('pointermove', onPointerMove);
  el.viewport.addEventListener('pointerup', function (e) { onPointerUp(e, false); });
  el.viewport.addEventListener('pointercancel', function (e) { onPointerUp(e, true); });
  el.viewport.addEventListener('lostpointercapture', function (e) { if (pointers.has(e.pointerId)) onPointerUp(e, true); });
  el.viewport.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('blur', function () { cancelGesture(); });

  // ---- Полный экран, панель настроек, привязка элементов управления ----
  function setSettingsOpen(open) {
    if (!el.settings) return;
    el.settings.hidden = !open;
    if (el.settingsToggle) {
      el.settingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      el.settingsToggle.classList.toggle('is-active', open);
      el.settingsToggle.textContent = open ? 'Скрыть настройки' : 'Настройки';
    }
    if (open) {
      setTimeout(function () {
        try { el.settings.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' }); } catch (e) {}
      }, 80);
    }
  }
  function isFullscreenActive() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    return fsEl === el.app || state.fullscreenPseudo;
  }
  function updateFullscreenUI() {
    const on = isFullscreenActive();
    if (el.fullscreen) {
      el.fullscreen.textContent = on ? 'Выйти из полного экрана' : 'Во весь экран';
      el.fullscreen.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.fullscreen.classList.toggle('is-active', on);
    }
    requestAnimationFrame(resizeAll);
    setTimeout(resizeAll, 80);
  }
  function setPseudoFull(on) {
    on = !!on;
    if (on === state.fullscreenPseudo) return;
    state.fullscreenPseudo = on;
    if (on) {
      state.homeParent = el.app.parentNode;
      state.homeNext = el.app.nextSibling;
      document.body.appendChild(el.app);
      el.app.classList.add('is-pseudo-full');
      document.body.classList.add('bh-pseudo-lock');
      toast('Полноэкранный режим (запасной): Esc — выйти', 2600);
    } else {
      el.app.classList.remove('is-pseudo-full');
      document.body.classList.remove('bh-pseudo-lock');
      if (state.homeParent) state.homeParent.insertBefore(el.app, state.homeNext || null);
      state.homeParent = null; state.homeNext = null;
    }
    updateFullscreenUI();
  }
  function toggleFullscreen() {
    if (state.fullscreenPseudo) { setPseudoFull(false); return; }
    const d = document;
    const fsEl = d.fullscreenElement || d.webkitFullscreenElement;
    if (fsEl) {
      const exit = d.exitFullscreen || d.webkitExitFullscreen;
      if (exit) {
        try {
          const p = exit.call(d);
          if (p && p.catch) p.catch(function () {});
        } catch (e) {}
      }
      return;
    }
    const req = el.app.requestFullscreen || el.app.webkitRequestFullscreen;
    if (!req) { setPseudoFull(true); return; }
    try {
      const p = req.call(el.app);
      if (p && p.then) p.then(updateFullscreenUI, function () { setPseudoFull(true); });
      else updateFullscreenUI();
    } catch (e) {
      setPseudoFull(true);
    }
  }
  document.addEventListener('fullscreenchange', updateFullscreenUI);
  document.addEventListener('webkitfullscreenchange', updateFullscreenUI);

  if (el.startBtn) el.startBtn.addEventListener('click', function () { startRun(); });
  if (el.restartBtn) el.restartBtn.addEventListener('click', function () { restartRun(); });
  if (el.play) el.play.addEventListener('click', function () { togglePause(); });
  if (el.speed) {
    el.speed.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-speed]') : null;
      if (!b || b.disabled) return;
      setSpeed(b.dataset.speed);
    });
  }
  if (el.camReset) el.camReset.addEventListener('click', resetCamera);
  if (el.fullscreen) el.fullscreen.addEventListener('click', toggleFullscreen);
  if (el.settingsToggle) el.settingsToggle.addEventListener('click', function () { setSettingsOpen(!!(el.settings && el.settings.hidden)); });
  if (el.quality) {
    el.quality.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-quality]') : null;
      if (!b) return;
      setQuality(b.dataset.quality);
    });
  }
  if (el.presets) {
    el.presets.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-preset]') : null;
      if (!b) return;
      applyPreset(b.dataset.preset);
    });
  }
  el.sliders.root.forEach(function (input) {
    input.addEventListener('input', function () {
      setSetting(input.dataset.setting, Number(input.value));
    });
  });
  if (el.sound) el.sound.addEventListener('click', function () { if (audio.supported) setMuted(!state.muted); });
  if (el.warnReduce) {
    el.warnReduce.addEventListener('click', function () {
      const target = lowerQualityTarget();
      if (!target) { hideWarn(true); return; }
      setQuality(target);
    });
  }
  if (el.warnClose) el.warnClose.addEventListener('click', function () { hideWarn(true); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    if (state.fullscreenPseudo) { e.preventDefault(); setPseudoFull(false); return; }
    if (document.fullscreenElement || document.webkitFullscreenElement) { toggleFullscreen(); return; }
    if (el.settings && !el.settings.hidden) setSettingsOpen(false);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (audio.started) { try { audio.suspend(); } catch (e) {} }
    } else {
      state.last = 0;
      if (audio.started && sim.phase !== 'idle') { try { audio.resume(); } catch (e) {} }
    }
  });

  // ---- Публичный API для отладки/тестов ----
  const api = {
    sim: sim,
    audio: audio,
    get renderer() { return state.renderer; },
    get rendererKind() { return state.rendererKind; },
    get ready() { return readyPromise; },
    get state() {
      return {
        phase: sim.phase, paused: sim.paused, fill: sim.fill, simTime: sim.simTime, quasarT: sim.quasarT,
        qualityMode: state.qualityMode, resolvedQuality: state.resolvedQuality,
        muted: state.muted, fps: state.fps, fatal: state.fatal, warnVisible: state.warnVisible,
        endShown: state.endShown, rendererKind: state.rendererKind, ready: state.ready, desktop: state.desktop
      };
    },
    get camera() {
      return {
        theta: cam.theta, phi: cam.phi, dist: cam.dist,
        target: { theta: camT.theta, phi: camT.phi, dist: camT.dist }
      };
    },
    get frame() { return state.lastFrame; },
    start: function () { return startRun(); },
    restart: restartRun,
    pause: pauseGame,
    resume: resumeGame,
    togglePause: togglePause,
    setSpeed: setSpeed,
    setQuality: function (mode) { setQuality(mode); return state.resolvedQuality; },
    setSetting: setSetting,
    applySettings: function (patch) {
      cancelGesture();
      sim.applySettings(patch);
      syncSettingsUI();
      state.hudAccum = 1;
      updateHud(0.2);
      return sim.settings;
    },
    applyPreset: applyPreset,
    triggerQuasar: triggerQuasar,
    resetCamera: resetCamera,
    setMuted: setMuted,
    toggleFullscreen: toggleFullscreen,
    toast: toast,
    resize: resizeAll,
    project: function (x, y, z) {
      return state.lastFrame ? projectToScreen(x, y, z, state.lastFrame.camera, state.viewW, state.viewH) : null;
    }
  };
  window.BHGame = api;

  // ---- Главный цикл ----
  function loop(now) {
    requestAnimationFrame(loop);
    if (!state.last) state.last = now;
    let raw = (now - state.last) / 1000;
    state.last = now;
    if (!(raw > 0)) raw = 0;
    if (raw > 1.5) raw = 1.5;
    if (document.hidden) return;
    updateFps(raw);
    const dt = Math.min(raw, 0.1);
    state.clock += dt;
    if (state.fatal || !state.ready) return;
    if (sim.phase === 'idle' && !gesture && !reduceMotion) {
      camT.theta += dt * 0.03;
      if (camT.theta > TAU) { camT.theta -= TAU; cam.theta -= TAU; }
    }
    sim.update(dt);
    processEvents();
    smoothCamera(dt);
    const frame = buildFrame(dt);
    if (state.renderer && state.viewW > 1 && state.viewH > 1) state.renderer.render(frame);
    maybeShowEnd();
    updateHud(dt);
    updateWarn(dt);
    updateAudio(dt, false);
  }

  // ---- Стартовая синхронизация ----
  state.resolvedQuality = resolveQuality(state.qualityMode);
  state.hudAccum = 1;
  syncSoundUI();
  syncSettingsUI();
  syncControls();
  syncQualityUI();
  resizeAll();
  state.last = 0;
  requestAnimationFrame(loop);
  initRenderer();
})();
