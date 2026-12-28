// Контроллер симуляции чёрной дыры на странице game.html.
// Связывает ядро BHSim, рендерер (WebGPU с откатом на WebGL2), звук, HUD,
// настройки/качество, камеру, ввод (мышь/тач: вращение и зум),
// FPS-предупреждение и паузу с остановкой рендера.
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const params = new URLSearchParams(location.search);
  const clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  const errText = function (e) { return (e && (e.message || e.reason || e)) ? String(e.message || e.reason || e) : 'неизвестная ошибка'; };

  const el = {
    app: $('bh-app'), viewport: $('bh-viewport'),
    phase: $('bh-phase'), renderer: $('bh-renderer'), fps: $('bh-fps'), sound: $('bh-sound'),
    soundLabel: document.querySelector('#bh-sound .bh-sound-label'),
    island: $('bh-island'), islandLink: $('bh-island-link'),
    islandPrev: $('bh-island-prev'), islandNext: $('bh-island-next'),
    islandTitle: document.querySelector('#bh-island .bh-island-title'),
    islandArtist: document.querySelector('#bh-island .bh-island-artist'),
    warn: $('bh-warn'), warnText: $('bh-warn-text'), warnReduce: $('bh-warn-reduce'), warnClose: $('bh-warn-close'),
    toast: $('bh-toast'),
    start: $('bh-start'), startBtn: $('bh-start-btn'), loadNote: $('bh-load-note'),
    play: $('bh-play'), speed: $('bh-speed'), camReset: $('bh-cam-reset'),
    fullscreen: $('bh-fullscreen'), settingsToggle: $('bh-settings-toggle'), settings: $('bh-settings'),
    quality: $('bh-quality'), qualityNote: $('bh-quality-note'), presets: $('bh-presets'),
    fpsBlock: $('bh-fps-block'), fpsCap: $('bh-fps-cap'), fpsNote: $('bh-fps-note'),
    settingsReset: $('bh-settings-reset'),
    musicVolume: $('bh-set-music'), musicVolumeOut: $('bh-val-music'),
    effectsVolume: $('bh-set-effects'), effectsVolumeOut: $('bh-val-effects'),
    inertia: $('bh-set-inertia'), inertiaOut: $('bh-val-inertia'),
    map: $('bh-map'), mapHint: $('bh-map-open'), mapClose: $('bh-map-close'),
    mapStage: $('bh-map-stage'), mapCanvas: $('bh-map-canvas'),
    mapInfo: $('bh-map-info'), destination: $('bh-destination'),
    destinationView: $('bh-destination-view'), destinationBack: $('bh-destination-back'),
    destinationTitle: $('bh-destination-title'), destinationLabel: $('bh-destination-label'),
    warpCanvas: $('bh-warp-canvas'),
    sliders: {}
  };
  let renderCanvas = $('bh-canvas');
  const speedThumb = el.speed ? el.speed.querySelector('.bh-seg-thumb') : null;

  if (!el.app || !el.viewport || !renderCanvas) return;
  if (!window.BHSim || !window.BHMusic || !window.BHWebGPU || !window.BHWebGL) return;

  el.sliders.root = el.settings ? Array.prototype.slice.call(el.settings.querySelectorAll('input[type="range"][data-setting]')) : [];
  el.sliders.items = {};
  el.sliders.root.forEach(function (input) {
    const key = input.dataset.setting;
    el.sliders.items[key] = { input: input, out: $('bh-val-' + key) };
  });

  const audio = window.BHMusic.create();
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
  // Анимация отъезда уводит камеру дальше ручного максимума: пользователь
  // может приблизиться/отдалиться только до CAM_DIST_MAX, а варп — до 10×.
  const WARP_DEPART_DIST = CAM_DIST_MAX * 10;
  const CAM_PHI_DEAD = 0.07; // не даём камере останавливаться ровно в плоскости диска
  const TAN_BASE = Math.tan(25 * Math.PI / 180); // вертикальный FOV 50° в альбомной ориентации
  // Инерция камеры: после отпускания цель продолжает вращаться с трением, а
  // плавный вид догоняет её с задержкой — камера ощущается тяжёлой и не
  // встаёт колом в момент отпускания.
  const FOLLOW_DIST = 9.0;    // плавность зума, 1/с
  // Общая механика вращения ЧД и карты. Пределы наклона задаёт сама сцена.
  const rotation = {
    yaw: dx => -dx * 0.006,
    pitch: dy => dy * 0.0045,
    follow: dt => 1 - Math.exp(-dt * 17),
    decay: (dt, k) => Math.exp(-dt * (k > 0.001 ? 3.6 / k : 1000)),
    sample(g, t, theta, phi) {
      g.samples.push({ t, theta, phi });
      while (g.samples.length > 2 && t - g.samples[0].t > 140) g.samples.shift();
    },
    // Угловая скорость за последние ~140 мс. Пауза перед отпусканием гасит бросок.
    release(samples, now) {
      if (samples.length < 2) return null;
      const last = samples[samples.length - 1];
      if (now - last.t >= 110) return null;
      const first = samples.find(s => last.t - s.t >= 24) || samples[0];
      const span = (last.t - first.t) / 1000;
      if (span < 0.008) return null;
      return {
        theta: clamp((last.theta - first.theta) / span, -3.2, 3.2),
        phi: clamp((last.phi - first.phi) / span, -2.2, 2.2)
      };
    }
  };
  const camT = { theta: CAM_DEFAULT.theta, phi: CAM_DEFAULT.phi, dist: CAM_DEFAULT.dist };
  const cam = { theta: CAM_DEFAULT.theta, phi: CAM_DEFAULT.phi, dist: CAM_DEFAULT.dist };
  let vTheta = 0, vPhi = 0; // угловая скорость цели камеры после отпускания
  // Производные камеры для звука: вращение вокруг ЧД и приближение/отдаление.
  const audioCam = { theta: cam.theta, phi: cam.phi, dist: cam.dist, orbit: 0, orbitDir: 0, approach: 0 };
  function resetAudioMotion() {
    audioCam.theta = cam.theta; audioCam.phi = cam.phi; audioCam.dist = cam.dist;
    audioCam.orbit = 0; audioCam.orbitDir = 0; audioCam.approach = 0;
  }
  const coarseDevice = isCoarseDevice();
  const state = {
    renderer: null, rendererKind: '', rendererInfo: null, token: 0, switching: false, fatal: false,
    ready: false, starting: false, pendingStart: false, viewW: 2, viewH: 2, desktop: !coarseDevice,
    fpsCap: coarseDevice ? 30 : 120,
    muted: false, musicVolume: 0.8, effectsVolume: 0.8,
    qualityMode: 'heavy', resolvedQuality: 'heavy',
    inertia: 1.0,
    fps: 60, fpsFrames: 0, fpsTime: 0,
    renderScale: 1, dynScaleIdx: 0, dynFrames: 0, dynTime: 0, dynLow: 0, dynGood: 0,
    warnVisible: false, lowTime: 0, goodTime: 0, grace: 0, cooldownUntil: 0,
    clock: 0, last: 0, nextFrameAt: 0, frames: 0,
    renderCount: 0, frameDirty: false, islandOn: false,
    mapOpen: false, mapWarp: '', mapHint: false, mapAutoPaused: false, mapReturnFocus: null, mapSimShot: null,
    warpCamOffset: 0,
    lastFrame: null,
    toastTimer: 0,
    hudAccum: 0, audioAccum: 0,
    manualPaused: false, settingsOpen: false, sceneHidden: false,
    audioSuspended: false, pausedAudioLast: 0,
    fullscreenPseudo: false, homeParent: null, homeNext: null
  };
  let mapCtrl = null;
  let warpCtrl = null;
  // Визит вложен в сеанс карты: снимок ЧД и причина паузы живут до возврата к ЧД.
  let visit = null;
  let mapOrigin = 'bh';
  // Состояние интерактивной локации остаётся в памяти вкладки между визитами.
  const sceneCache = new Map();
  let world = null;
  function activePaused() {
    return world ? world.state.paused || state.settingsOpen || state.sceneHidden : sim.paused;
  }
  function switchWorld(scene) {
    world = scene;
    el.app.classList.toggle('is-solar', !!world);
    el.app.classList.toggle('is-map-open', !world && state.mapOpen);
    el.renderer.textContent = world ? world.mode : rendererLabel();
    el.renderer.title = world ? 'Солнечная система' : rendererTitle();
    syncQualityUI();
    if (el.toast) el.toast.classList.remove('is-show');
    el.speed.querySelectorAll('button[data-speed]').forEach((btn, i) => {
      btn.textContent = world ? world.speedLabels[i] : SPEEDS[i] + '×';
      btn.title = world ? ['Реальное время','Час за секунду','Сутки за секунду','30 суток за секунду','Год за секунду'][i] : '';
    });
    resetFrameClock();
    syncPauseState();
  }
  function setWorldPause(value) {
    const before = activePaused();
    world.state.paused = value;
    if (!value && state.settingsOpen) setSettingsOpen(false);
    else syncPauseState();
    if (before && !activePaused()) relightSpeed();
    return before !== activePaused();
  }
  const qualityParam = params.get('quality');
  state.qualityMode = Object.prototype.hasOwnProperty.call(QUALITY_LABELS, qualityParam) && qualityParam ? qualityParam : 'heavy';
  {
    const inertiaParam = params.get('inertia');
    if (inertiaParam !== null) {
      const iv = parseFloat(inertiaParam);
      state.inertia = isFinite(iv) ? clamp(iv, 0, 2) : 1.0;
    }
  }
  try { audio.setMusicVolume(state.musicVolume); audio.setEffectsVolume(state.effectsVolume); } catch (e) {}

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Качество рендера ----
  // До старта рендера вид выбирается по параметру адреса (WebGL2), иначе WebGPU.
  function effectiveKind() {
    if (state.rendererKind) return state.rendererKind;
    return params.get('renderer') === 'webgl' ? 'webgl' : '';
  }
  function qualityModule() {
    if (effectiveKind() === 'webgl' && window.BHWebGL) return window.BHWebGL;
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
    if (effectiveKind() === 'webgl') return coarse ? 'light' : 'medium';
    if (coarse) return 'medium';
    return (cores >= 8 && mem >= 8) ? 'heavy' : 'medium';
  }
  function describeQuality() {
    if (world) {
      const count = window.BHSolarBelt.count(state.resolvedQuality, !state.desktop || el.viewport.clientWidth<540);
      return world.mode + ' · ' + QUALITY_LABELS[state.resolvedQuality] + ' · до ' + count +
        ' астероидов. На тяжёлом качестве при приближении на компьютере доступны карты 4K и 8K.';
    }
    const table = qualityTable();
    const q = table[state.resolvedQuality] || null;
    const kind = effectiveKind() === 'webgl' ? 'WebGL2' : 'WebGPU';
    const mode = state.qualityMode === 'auto'
      ? 'Авто → «' + QUALITY_LABELS[state.resolvedQuality] + '»'
      : '«' + QUALITY_LABELS[state.resolvedQuality] + '»';
    if (!q) return 'Ожидание рендера…';
    const details = effectiveKind() === 'webgl'
      ? q.steps + ' шагов луча, ' + q.octaves + ' окт. шума, масштаб ' + Math.round(q.scale * 100) + '%'
      : q.steps + ' шагов луча, ' + q.octaves + ' окт. шума, ' + q.bloomIters + ' итер. bloom, масштаб ' + Math.round(q.scale * 100) + '%';
    return kind + ' · ' + mode + ': ' + details + '. Настройки сами не меняются — при просадке FPS появится предупреждение.';
  }
  function syncQualityUI() {
    // Качество рендера на #bh-app: от него зависит число искр у метеорита скорости.
    if (el.app) el.app.dataset.quality = state.resolvedQuality;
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
    resetDynamicScale();
    syncQualityUI();
    hideWarn(false);
    state.grace = 0;
    state.frameDirty = true;
    resizeAll();
    if (mapCtrl && mapCtrl.syncQuality) mapCtrl.syncQuality();
    if (!opts.silent) {
      toast('Качество: ' + (mode === 'auto' ? 'Авто → ' + QUALITY_LABELS[state.resolvedQuality] : QUALITY_LABELS[state.resolvedQuality]));
    }
  }

  // ---- Предел FPS ----
  // На телефонах по умолчанию 30 к/с, переключатель в настройках даёт 60 к/с;
  // на компьютере предел всегда 120 к/с (переключатель скрыт).
  const FRAME_TOL_MS = 1.5;
  function resetFrameClock() {
    state.last = 0;
    state.nextFrameAt = 0;
    state.fpsFrames = 0;
    state.fpsTime = 0;
  }
  function gateFrame(now) {
    const interval = 1000 / state.fpsCap;
    if (!state.nextFrameAt) state.nextFrameAt = now;
    if (now + FRAME_TOL_MS < state.nextFrameAt) return false;
    const nextDue = state.nextFrameAt + interval;
    state.nextFrameAt = nextDue > now ? nextDue : now + interval;
    return true;
  }
  function describeFpsCap() {
    return state.fpsCap >= 60
      ? '60 к/с — плавнее, но расходует батарею быстрее. Если 60 к/с не держатся, выберите 30 к/с.'
      : '30 к/с — экономнее для батареи и нагрева. 60 к/с — плавнее, но расходует батарею быстрее.';
  }
  function syncFpsUI() {
    if (!el.fpsBlock) return;
    el.fpsBlock.hidden = !!state.desktop;
    if (el.fpsCap) {
      Array.prototype.forEach.call(el.fpsCap.querySelectorAll('button[data-fps]'), function (b) {
        const on = Number(b.dataset.fps) === state.fpsCap;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    if (el.fpsNote) el.fpsNote.textContent = describeFpsCap();
  }
  function setFpsCap(cap) {
    if (state.desktop) return false;
    const n = Number(cap);
    if (n !== 30 && n !== 60) return false;
    state.fpsCap = n;
    state.nextFrameAt = 0;
    state.fpsFrames = 0;
    state.fpsTime = 0;
    state.grace = 0;
    state.lowTime = 0;
    state.goodTime = 0;
    forceFullScale();
    syncFpsUI();
    state.hudAccum = 1;
    updateHud(0.2);
    toast('Предел FPS: ' + n + ' к/с');
    return true;
  }

  // ---- Динамическое разрешение (render scale) ----
  // Лимит кадров не задаёт частоту экрана. На ПК и при лимите 60 снижаем
  // разрешение только при устойчивых 30 к/с и ниже. Для штатных 30 на
  // телефоне оставляем запас на дрожание интервалов между кадрами.
  const DYN_SCALES = [1, 0.9, 0.8, 0.7];
  const DYN_WINDOW = 0.5;
  const DYN_DOWN_WINDOWS = 2, DYN_UP_WINDOWS = 9;
  function resetDynWindow() {
    state.dynFrames = 0;
    state.dynTime = 0;
    state.dynLow = 0;
    state.dynGood = 0;
  }
  function resetDynamicScale() {
    state.renderScale = 1;
    state.dynScaleIdx = 0;
    resetDynWindow();
  }
  function forceFullScale() {
    const changed = state.renderScale !== 1 || state.dynScaleIdx !== 0;
    resetDynamicScale();
    if (changed && state.renderer) resizeAll();
  }
  function setDynamicScaleLevel(idx) {
    const i = clamp(idx | 0, 0, DYN_SCALES.length - 1);
    if (i === state.dynScaleIdx && state.renderScale === DYN_SCALES[i]) return;
    state.dynScaleIdx = i;
    state.renderScale = DYN_SCALES[i];
    resetDynWindow();
    if (state.renderer) resizeAll();
  }
  function updateDynamicResolution(raw) {
    if (!(raw > 0.0005)) { resetDynWindow(); return; }
    state.dynFrames++;
    state.dynTime += Math.min(raw, 0.25);
    if (state.dynTime < DYN_WINDOW) return;
    const got = state.dynFrames / state.dynTime;
    state.dynFrames = 0;
    state.dynTime = 0;
    const limited = state.fpsCap <= 30;
    // Допуск 0,05 к/с покрывает округление меток времени rAF на границе 30.
    if (limited ? got < 28.5 : got <= 30.05) {
      state.dynGood = 0;
      state.dynLow++;
      if (state.dynLow >= DYN_DOWN_WINDOWS) {
        state.dynLow = 0;
        if (state.dynScaleIdx < DYN_SCALES.length - 1) setDynamicScaleLevel(state.dynScaleIdx + 1);
      }
      return;
    }
    state.dynLow = 0;
    // Сначала накопить запас на более дорогой кадр, потом подняться на одну ступень.
    if (state.dynScaleIdx > 0 && got >= (limited ? 29.5 : 40)) {
      state.dynGood++;
      if (state.dynGood >= DYN_UP_WINDOWS) {
        state.dynGood = 0;
        setDynamicScaleLevel(state.dynScaleIdx - 1);
      }
    } else {
      state.dynGood = 0;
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
    if (state.renderer) {
      state.renderer.resize(w, h, dpr, state.resolvedQuality, state.desktop ? 1 : 0, state.renderScale);
      state.frameDirty = true;
    }
    if (visit && !state.mapWarp) drawDestination(1);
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
  // Ширина кнопок скорости меняется от шрифтов и брейкпоинтов — подложку
  // переставляем без анимации, чтобы она не «уезжала» при ресайзе.
  if (speedThumb && el.speed) {
    if (typeof ResizeObserver === 'function') {
      const speedRO = new ResizeObserver(function () { placeSpeedThumb(true); });
      speedRO.observe(el.speed);
    }
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(function () { placeSpeedThumb(true); });
    }
  }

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
    state.ready = false;
    if (state.renderer) { try { state.renderer.dispose(); } catch (e) {} }
    state.renderer = null;
    cancelGesture();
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
          // В текущей сцене нет вспышек и джетов. Убираем их ветви из цикла луча.
          transients: false,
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
          transients: false,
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
    resetDynamicScale();
    if (el.renderer) {
      el.renderer.textContent = world ? world.mode : rendererLabel();
      el.renderer.title = world ? 'Солнечная система' : rendererTitle();
    }
    resizeAll();
    syncQualityUI();
    syncControls();
    hideWarn(false);
    state.grace = 0;
    if (token !== state.token) return false;
    startLoop();
    if (sim.phase === 'idle') {
      const note = opts.afterLoss ? 'Продолжаем на WebGL2 · качество «' + QUALITY_LABELS[state.resolvedQuality] + '».'
        : (state.rendererKind === 'webgl' && errors.length) ? 'WebGPU недоступен — используется запасной WebGL2.'
        : (params.get('renderer') === 'webgl') ? 'WebGL2 выбран параметром адреса.'
        : 'Рендер готов — можно запускать симуляцию.';
      setStartMode('ready', 'Запустить симуляцию', note);
    } else if (opts.afterLoss) {
      toast('Продолжаем на WebGL2 · качество «' + QUALITY_LABELS[state.resolvedQuality] + '»', 3000);
    }
    if (!state.readySettled) { state.readySettled = true; readyResolve(api); }
    return true;
  }

  // ---- HUD и предупреждение о низком FPS ----
  const hudCache = { phase: '', fps: -1 };
  function phaseBadge() {
    if (world) return activePaused() ? { tag: 'пауза', dp: 'paused' } : { tag: 'Солнечная система', dp: 'running' };
    if (sim.phase === 'running') {
      if (sim.paused) return { tag: 'пауза', dp: 'paused' };
      return { tag: 'аккреция', dp: 'running' };
    }
    return { tag: 'ожидание', dp: 'idle' };
  }
  // Островок с треком в поле: виден, только когда симуляция идёт, звук включён,
  // громкость музыки больше нуля и трек действительно играет. В паузе, при
  // выключенном звуке или ползунке музыки на минимуме сворачивается — вместе
  // с ним замирает и анимация плеера (пластинка, эквалайзер).
  // Название, ссылка и кнопки ‹ › следуют за текущим треком плейлиста.
  let islandTrackKey = '';
  function syncIslandTrack() {
    const t = audio.track;
    if (!t || !el.island) return;
    const multi = audio.trackCount > 1;
    const key = t.id + '|' + t.title + '|' + t.artist + '|' + t.href + '|' + t.handle + '|' + (multi ? 'multi' : 'single');
    if (key === islandTrackKey) return;
    islandTrackKey = key;
    if (el.islandTitle) el.islandTitle.textContent = t.title || '';
    if (el.islandArtist) el.islandArtist.textContent = t.artist || '';
    if (el.islandLink) {
      if (t.href) el.islandLink.setAttribute('href', t.href);
      else el.islandLink.removeAttribute('href');
      el.islandLink.setAttribute('aria-label',
        'Сейчас играет: ' + t.title + ' — ' + t.artist +
        (t.href ? '. Открыть TikTok автора ' + (t.handle || t.artist) : ''));
    }
    el.island.classList.toggle('is-single', !multi);
    if (el.islandPrev) { el.islandPrev.hidden = !multi; el.islandPrev.disabled = !multi; }
    if (el.islandNext) { el.islandNext.hidden = !multi; el.islandNext.disabled = !multi; }
  }
  function syncIsland() {
    if (!el.island) return;
    syncIslandTrack();
    const on = sim.phase === 'running' && !activePaused() && !state.muted && !state.fatal &&
      state.musicVolume > 0 && audio.started && audio.state === 'running' && !!audio.playing;
    if (on === state.islandOn) return;
    state.islandOn = on;
    el.island.classList.toggle('is-on', on);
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
    const fpsInt = Math.round(state.fps);
    if (hudCache.fps !== fpsInt) { hudCache.fps = fpsInt; el.fps.textContent = fpsInt + ' fps'; }
    syncIsland();
  }
  function updateFps(rawDt) {
    if (rawDt > 0.0005 && rawDt < 1.5) {
      // Средняя частота кадров окном ~0.5 с: мгновенные 1/rawDt на 144/180-Гц
      // экранах при лимите 120 дают завышенные 133–136 вместо реальных 120.
      state.fpsFrames++;
      state.fpsTime += rawDt;
      state.frames++;
      if (state.fpsTime >= 0.5) {
        state.fps = state.fpsFrames / state.fpsTime;
        state.fpsFrames = 0;
        state.fpsTime = 0;
      }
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
    const lowMark = state.fpsCap <= 30 ? state.fpsCap * 0.8 : 27;
    const goodMark = state.fpsCap <= 30 ? Math.min(42, state.fpsCap * 0.9) : 42;
    const canWarn = state.resolvedQuality === 'medium' || state.resolvedQuality === 'heavy';
    if (state.fps < lowMark) {
      state.goodTime = 0;
      if (!canWarn || state.clock < state.cooldownUntil) return;
      state.lowTime += dt;
      if (state.lowTime >= 3) showWarn();
    } else {
      state.lowTime = Math.max(0, state.lowTime - dt * 0.6);
      if (state.fps > goodMark) {
        state.goodTime += dt;
        if (state.goodTime > 6) { state.cooldownUntil = 0; state.lowTime = 0; state.goodTime = 0; }
      } else {
        state.goodTime = 0;
      }
    }
  }

  // ---- Настройки, пресеты и скорость ----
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
  // Подложка активной скорости в #bh-speed («Starship»): ставит метеорит точно
  // под активную кнопку. snap = true — без анимации (первый показ, ресайз,
  // шрифты); fly = true — полёт с вытягиванием хвоста (смена скорости).
  // На паузе и при prefers-reduced-motion метеорит просто переезжает/встаёт.
  // --k (0 у 1× … 1 у 16×) задаёт длину хвоста, размер огня и скорость искр.
  const SPEED_FLIGHT_MS = { 1: 540, 2: 470, 4: 390, 8: 320, 16: 260 };
  const SPEED_RELIGHT_MS = 760;
  let speedCur = { x: 0, w: 0 };
  let speedRelightTimer = 0;
  let speedFlight = null;
  // Отложенное движение метеорита из setSpeed(): 2 — полёт, 1 — плавный
  // переезд без полёта (на паузе), 0 — без изменений (снап).
  let speedMovePending = 0;
  function speedK(n) {
    const i = SPEEDS.indexOf(n);
    return i < 0 ? 0 : i / (SPEEDS.length - 1);
  }
  function stopSpeedRelight() {
    clearTimeout(speedRelightTimer);
    if (speedThumb) speedThumb.classList.remove('is-relight');
  }
  // Снятие паузы: метеорит стоит на месте, огонь возвращается с разгоном —
  // хвост вытягивается, вспыхивает и опадает (0.76 с; при reduce — сразу).
  function relightSpeed() {
    if (!speedThumb) return;
    stopSpeedRelight();
    if (prefersReducedMotion()) return;
    void speedThumb.offsetWidth;
    speedThumb.classList.add('is-relight');
    speedRelightTimer = setTimeout(function () {
      if (speedThumb) speedThumb.classList.remove('is-relight');
    }, SPEED_RELIGHT_MS + 40);
  }
  function applySpeedVars(x, w, k) {
    speedThumb.style.setProperty('--thumb-x', x.toFixed(2) + 'px');
    speedThumb.style.setProperty('--thumb-w', w.toFixed(2) + 'px');
    speedThumb.style.setProperty('--k', k.toFixed(3));
    speedThumb.style.setProperty('--spark-dur', (0.95 - 0.55 * k).toFixed(2) + 's');
  }
  function placeSpeedThumb(snap, fly) {
    if (!speedThumb || !el.speed) return;
    const active = el.speed.querySelector('button[data-speed].is-active');
    if (!active) return;
    const sp = Number(active.dataset.speed) || 1;
    const k = speedK(sp);
    // Хвост старше у высоких скоростей и выступает влево за кнопку: голова
    // метеорита остаётся у правого края активного пункта.
    const extra = Math.round(k * 24);
    const gr = el.speed.getBoundingClientRect();
    const br = active.getBoundingClientRect();
    if (gr.width < 1 || br.width < 1) return;
    const x = br.left - gr.left - el.speed.clientLeft - extra;
    const w = br.width + extra;
    const hasPrev = speedCur.w > 0;
    const prevX = speedCur.x, prevW = speedCur.w;
    const moved = !hasPrev || Math.abs(x - speedCur.x) > 0.01 || Math.abs(w - speedCur.w) > 0.01;
    if (moved || !snap) stopSpeedRelight();
    if (speedFlight) {
      const old = speedFlight;
      speedFlight = null;
      try { if (old.anim) old.anim.cancel(); } catch (e) {}
      speedThumb.classList.remove('is-flying');
      speedThumb.classList.remove('is-snap');
    }
    if (fly && !snap && hasPrev && !prefersReducedMotion()) {
      // Полёт: разгон, вытягивание хвоста (scaleX вокруг головы), лёгкий
      // проскок мимо цели и торможение в выбранном пункте.
      speedThumb.classList.add('is-snap');
      applySpeedVars(x, w, k);
      void speedThumb.offsetWidth;
      const dur = SPEED_FLIGHT_MS[sp] || 380;
      const dir = x >= prevX ? 1 : -1;
      const over = dir * 7;
      const midX = prevX + (x - prevX) * 0.58;
      const midW = prevW + (w - prevW) * 0.6;
      let anim = null;
      speedThumb.classList.add('is-flying');
      try {
        anim = speedThumb.animate([
          { transform: 'translateX(' + prevX.toFixed(2) + 'px) scaleX(1)', width: prevW.toFixed(2) + 'px', offset: 0 },
          { transform: 'translateX(' + midX.toFixed(2) + 'px) scaleX(1.16)', width: midW.toFixed(2) + 'px', offset: 0.5 },
          { transform: 'translateX(' + (x + over).toFixed(2) + 'px) scaleX(1.05)', width: w.toFixed(2) + 'px', offset: 0.82 },
          { transform: 'translateX(' + x.toFixed(2) + 'px) scaleX(1)', width: w.toFixed(2) + 'px', offset: 1 }
        ], { duration: dur, easing: 'cubic-bezier(0.3, 0.7, 0.3, 1)' });
      } catch (e) { anim = null; }
      const token = { anim: anim };
      speedFlight = token;
      const done = function () {
        if (speedFlight !== token) return;
        speedFlight = null;
        speedThumb.classList.remove('is-flying');
        speedThumb.classList.remove('is-snap');
      };
      if (anim) { anim.onfinish = done; anim.oncancel = done; }
      else setTimeout(done, 0);
      setTimeout(done, dur + 80);
    } else if (snap || !hasPrev) {
      speedThumb.classList.add('is-snap');
      applySpeedVars(x, w, k);
      void speedThumb.offsetWidth;
      speedThumb.classList.remove('is-snap');
    } else {
      applySpeedVars(x, w, k);
    }
    speedCur.x = x; speedCur.w = w;
    speedThumb.classList.add('is-ready');
  }
  function syncControls() {
    if (!el.play) return;
    el.play.disabled = sim.phase !== 'running';
    el.play.textContent = activePaused() ? 'Продолжить' : 'Пауза';
    el.play.setAttribute('aria-pressed', activePaused() ? 'true' : 'false');
    // До запуска и на паузе метеорит скорости холодный (не горит): is-paused на #bh-app.
    if (el.app) el.app.classList.toggle('is-paused', sim.phase !== 'running' || activePaused());
    if (el.speed) {
      Array.prototype.forEach.call(el.speed.querySelectorAll('button[data-speed]'), function (b) {
        const on = Number(b.dataset.speed) === (world ? SPEEDS[world.state.speed] : sim.timeScale);
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      const pending = speedMovePending;
      speedMovePending = 0;
      if (pending === 2) placeSpeedThumb(false, true);
      else if (pending === 1) placeSpeedThumb(false, false);
      else placeSpeedThumb(true, false);
    }
    if (typeof syncCanvasCursor === 'function') syncCanvasCursor();
    syncIsland();
  }
  function markDirty() { state.frameDirty = true; }
  function setSetting(key, value) {
    if (!Object.prototype.hasOwnProperty.call(sim.settings, key)) return false;
    const patch = {};
    patch[key] = Number(value);
    sim.applySettings(patch);
    syncSettingsUI();
    state.hudAccum = 1;
    updateHud(0.2);
    markDirty();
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
    markDirty();
    toast('Пресет: ' + preset.label);
    return true;
  }
  function resetSettings() {
    if (world) { world.resetSettings(); return; }
    sim.resetSettings();
    syncSettingsUI();
    state.grace = 0;
    state.lowTime = 0;
    state.hudAccum = 1;
    updateHud(0.2);
    markDirty();
    toast('Настройки сброшены к исходным');
    return sim.settings;
  }
  function setSpeed(n) {
    const v = Number(n);
    if (SPEEDS.indexOf(v) < 0) return false;
    const changed = v !== (world ? SPEEDS[world.state.speed] : sim.timeScale);
    if (world) world.state.speed = SPEEDS.indexOf(v);
    else sim.timeScale = v;
    // До запуска и на паузе метеорит не летит и не горит — просто переезжает к
    // новому пункту; при обычной работе уходит в полёт с вытянутым хвостом.
    if (changed) speedMovePending = (sim.phase !== 'running' || activePaused()) ? 1 : 2;
    syncControls();
    state.hudAccum = 1;
    updateHud(0.2);
    return true;
  }
  // Пауза симуляции складывается из трёх причин: ручная пауза, открытые
  // настройки и скрытая порталом сцена. Музыка при этом подчиняется своим
  // правилам: её глушат ручная пауза, скрытая сцена и фоновая вкладка,
  // а открытые настройки — нет (симуляция стоит, трек продолжает играть).
  function simPauseWanted() {
    return !!(state.manualPaused || state.settingsOpen || state.sceneHidden);
  }
  function audioShouldBeSuspended() {
    return !!((world ? world.state.paused : state.manualPaused) || state.sceneHidden || document.hidden);
  }
  function syncAudioSuspension() {
    const should = !!(audio.started && audioShouldBeSuspended());
    if (should === state.audioSuspended) return;
    state.audioSuspended = should;
    try {
      if (should) audio.suspend(); else audio.resume();
    } catch (e) {}
    state.audioAccum = 1;
    state.pausedAudioLast = 0;
    syncIsland();
  }
  function syncPauseState() {
    if (sim.phase !== 'running') { syncAudioSuspension(); return; }
    const want = simPauseWanted();
    const wasPaused = sim.paused;
    if (sim.paused !== want) {
      sim.paused = want;
      forceFullScale();
      resetAudioMotion();
      state.grace = 0; state.lowTime = 0; state.goodTime = 0;
      if (want) {
        cancelGesture();
      } else {
        state.audioAccum = 1;
      }
      state.pausedAudioLast = 0;
    }
    syncAudioSuspension();
    syncControls();
    // Снятие паузы (кнопка, закрытие настроек, возврат с карты): огонь
    // метеорита возвращается с коротким разгоном. Запускаем после
    // syncControls(), потому что placeSpeedThumb() сбрасывает прошлый relight.
    if (wasPaused && !sim.paused) relightSpeed();
    state.hudAccum = 1;
    updateHud(0.2);
  }
  function pauseGame() {
    if (world) return setWorldPause(true);
    if (sim.phase !== 'running' || state.manualPaused) return false;
    state.manualPaused = true;
    syncPauseState();
    return true;
  }
  function resumeGame() {
    if (world) return setWorldPause(false);
    if (sim.phase !== 'running') return false;
    const was = sim.paused;
    const hadSettings = state.settingsOpen;
    const hadManual = state.manualPaused;
    if (!hadSettings && !hadManual) return false;
    state.manualPaused = false;
    if (hadSettings) setSettingsOpen(false);
    else syncPauseState();
    return sim.paused !== was;
  }
  function togglePause() {
    if (world) return setWorldPause(!activePaused());
    if (sim.phase !== 'running') return false;
    const was = sim.paused;
    if (was) {
      const hadSettings = state.settingsOpen;
      state.manualPaused = false;
      if (hadSettings) setSettingsOpen(false);
      else syncPauseState();
      return sim.paused !== was;
    }
    state.manualPaused = true;
    syncPauseState();
    return sim.paused !== was;
  }
  // Видимость сцены игры: в полноэкранном/псевдополноэкранном режиме она
  // видна всегда; иначе спрашиваем реестр порталов (раскрыта и не накрыта).
  function readSceneVisible() {
    if (isFullscreenActive()) return true;
    const ce = window.CosmicEdge;
    if (ce && typeof ce.isSceneVisible === 'function') {
      try { return ce.isSceneVisible(el.app) !== false; } catch (e) {}
    }
    return true;
  }
  function syncScenePause() {
    const hidden = !readSceneVisible();
    if (hidden === state.sceneHidden) return;
    state.sceneHidden = hidden;
    syncPauseState();
  }
  function resetCamera() {
    if (world) { world.resetCamera(); return; }
    vTheta = 0; vPhi = 0;
    camT.theta = CAM_DEFAULT.theta; camT.phi = CAM_DEFAULT.phi; camT.dist = CAM_DEFAULT.dist;
    cam.theta = CAM_DEFAULT.theta; cam.phi = CAM_DEFAULT.phi; cam.dist = CAM_DEFAULT.dist;
    resetAudioMotion();
    markDirty();
    syncMapHint();
    toast('Камера сброшена');
  }

  // ---- Карта Галактики (этап 3): второй вид в том же окне + варп-переход ----
  const reduceMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function prefersReducedMotion() { return !!(reduceMotionQuery && reduceMotionQuery.matches); }
  function mapAvailable() { return !!mapCtrl && state.ready && !state.fatal; }
  function atZoomLimit() {
    return camT.dist >= CAM_DIST_MAX - 0.01 && cam.dist >= CAM_DIST_MAX - 0.75;
  }
  function syncMapHint() {
    const show = mapAvailable() && !state.mapOpen && atZoomLimit();
    if (show === state.mapHint) return;
    state.mapHint = show;
    if (el.mapHint) el.mapHint.hidden = !show;
  }
  function restoreMapFocus() {
    const back = state.mapReturnFocus;
    state.mapReturnFocus = null;
    if (back && back.focus && back.isConnected && !back.hidden && !back.disabled &&
        back.getClientRects && back.getClientRects().length) {
      try { back.focus({ preventScroll: true }); return; } catch (e) { try { back.focus(); return; } catch (e2) {} }
    }
    if (el.mapHint && !el.mapHint.hidden) {
      try { el.mapHint.focus({ preventScroll: true }); } catch (e) {}
    }
  }
  // Звук варпа: активен только пока идёт переход; при завершении/отмене гасим.
  let warpSfxOn = false;
  function setWarpSfx(st) {
    if (!st) {
      if (!warpSfxOn) return;
      warpSfxOn = false;
      try { audio.sfxWarp(null); } catch (e) {}
      return;
    }
    warpSfxOn = true;
    try {
      audio.sfxWarp({ active: true, dir: st.dir, stage: st.stage, p: st.p });
    } catch (e) {}
  }
  // Завершение возврата из карты: показываем интерфейс симуляции, возвращаем
  // звук (если симуляция шла до открытия карты и ещё стоит на автопаузе) и
  // фокус на кнопку-подсказку.
  function finishMapClose() {
    state.warpCamOffset = 0;
    forceFullScale();
    if (warpCtrl && warpCtrl.isActive && warpCtrl.isActive()) {
      try { warpCtrl.cancel(); } catch (e) {}
    }
    state.mapWarp = '';
    setWarpSfx(null);
    state.mapOpen = false;
    state.mapSimShot = null;
    document.body.classList.remove('bh-map-open');
    if (el.app) el.app.classList.remove('is-map-open');
    const wasPaused = state.mapAutoPaused;
    state.mapAutoPaused = false;
    if (wasPaused && sim.phase === 'running' && sim.paused) resumeGame();
    resetFrameClock();
    const stayPaused = sim.phase === 'running' && sim.paused;
    state.frameDirty = !stayPaused;
    vTheta = 0; vPhi = 0;
    resetAudioMotion();
    syncMapHint();
    syncControls();
    restoreMapFocus();
    // Ручная пауза сохраняется: актуальный кадр симуляции под закрытой картой
    // рисуем сразу, без отложенного одиночного кадра из главного цикла.
    if (stayPaused) renderPausedFrame();
  }
  // Снимок canvas (2D/WebGL) в offscreen 2D-canvas: варп рисует реальные кадры
  // симуляции и карты. drawImage читает canvas синхронно, пока контекст не
  // перерисован (у WebGL preserveDrawingBuffer:false).
  function captureCanvas(source) {
    if (!source || !(source.width > 1) || !(source.height > 1)) return null;
    try {
      const out = document.createElement('canvas');
      out.width = source.width; out.height = source.height;
      const c = out.getContext('2d');
      if (!c) return null;
      c.fillStyle = '#04040b';
      c.fillRect(0, 0, out.width, out.height);
      c.drawImage(source, 0, 0, out.width, out.height);
      return out;
    } catch (e) { return null; }
  }
  // Якорь и координаты точки назначения в текущем виде карты (base=true —
  // покой rot=0, базовый наклон; иначе — текущий поворот/наклон).
  function mapAnchor(ctrl, base, vw, vh, kind = 'bh') {
    let a = null;
    try {
      if (ctrl && typeof ctrl.targetAnchor === 'function') a = ctrl.targetAnchor(kind, base, vw, vh);
      else if (ctrl && typeof ctrl.armAnchor === 'function') a = ctrl.armAnchor(base, vw, vh);
    } catch (e) { a = null; }
    if (a && isFinite(a.x) && isFinite(a.y) && isFinite(a.angle)) return a;
    return {
      x: vw / 2, y: vh / 2, angle: -0.12, ax: 0, ay: 0, rot: 0,
      tilt: (window.BHMap && window.BHMap.TILT) || 0.42
    };
  }
  // Зум-камера варпа: рисует саму карту (renderView) вокруг точки назначения
  // в экранной точке (px, py) при масштабе ×zoom. base=true — вид покоя для
  // открытия карты, иначе — текущий вид карты на момент закрытия.
  function mapView(ctrl, anchor, base, vw, vh) {
    const tilt = isFinite(anchor.tilt) ? anchor.tilt : ((window.BHMap && window.BHMap.TILT) || 0.42);
    const rot = base ? 0 : (isFinite(anchor.rot) ? anchor.rot : 0);
    const ax = isFinite(anchor.ax) ? anchor.ax : 0;
    const ay = isFinite(anchor.ay) ? anchor.ay : 0;
    let w = (vw > 1) ? Math.round(vw) : 0;
    let h = (vh > 1) ? Math.round(vh) : 0;
    return {
      rot: rot, tilt: tilt, ax: ax, ay: ay,
      resize: function (width, height) {
        w = width; h = height;
        return mapAnchor(ctrl, base, w, h, anchor.kind);
      },
      render: function (zoom, px, py) {
        if (!ctrl || typeof ctrl.renderView !== 'function') return null;
        try {
          // Размер кадра — как у вьюпорта карты (stage), чтобы на Z→1 кадр
          // совпал с обычным видом карты.
          const v = { zoom: zoom, ax: ax, ay: ay, tx: px, ty: py, rot: rot, tilt: tilt,
            pitch: anchor.pitch, distance: anchor.distance };
          if (w > 1 && h > 1) { v.w = w; v.h = h; }
          return ctrl.renderView(v);
        } catch (e) { return null; }
      }
    };
  }
  function openMap(trigger) {
    if (world) return backToGalaxy();
    if (!mapAvailable() || state.mapOpen || !mapCtrl) return false;
    mapOrigin = 'bh';
    mapCtrl.setOrigin(mapOrigin);
    try { audio.sfxUnlock(); } catch (e) {}
    forceFullScale();
    const active = document.activeElement;
    state.mapReturnFocus = (trigger && trigger.focus) ? trigger
      : (active && active !== document.body && el.app && el.app.contains(active)) ? active
      : (el.mapHint && !el.mapHint.hidden) ? el.mapHint
      : (el.camReset || null);
    state.mapOpen = true;
    state.mapWarp = '';
    state.warpCamOffset = 0;
    document.body.classList.add('bh-map-open');
    if (el.app) el.app.classList.add('is-map-open');
    state.mapAutoPaused = sim.phase === 'running' && !sim.paused;
    cancelGesture();
    vTheta = 0; vPhi = 0;
    state.frameDirty = false;
    syncMapHint();
    syncControls();
    // Контекст и данные карты готовим до старта варпа, чтобы не было заминки на вспышке.
    try {
      if (mapCtrl.prepare) mapCtrl.prepare(el.viewport ? el.viewport.clientWidth : 0, el.viewport ? el.viewport.clientHeight : 0);
    } catch (e) {}
    const reveal = function (hold) {
      if (!state.mapOpen || !mapCtrl) return;
      try { mapCtrl.open(!!hold); } catch (e) {}
    };
    const useWarp = !prefersReducedMotion() && !!warpCtrl && typeof warpCtrl.play === 'function';
    if (!useWarp) {
      if (state.mapAutoPaused && sim.phase === 'running' && !sim.paused) pauseGame();
      reveal(false);
      return true;
    }
    // Реальные кадры для варпа: текущий кадр симуляции (ЧД) — он же стартует
    // живую фазу отъезда — и зум-камера самой карты (renderView), наведённая
    // на точку назначения в виде покоя (rot=0, базовый наклон). Кадр
    // симуляции дорисовываем синхронно прямо перед снимком: у WebGL2 с
    // preserveDrawingBuffer:false буфер очищается после композитинга, а для
    // WebGPU это безвредно.
    const vw = el.viewport ? el.viewport.clientWidth : 0;
    const vh = el.viewport ? el.viewport.clientHeight : 0;
    try {
      if (state.renderer && state.viewW > 1 && state.viewH > 1) renderFrame(buildFrame(0));
    } catch (e) {}
    const liveShot = captureCanvas(renderCanvas);
    state.mapSimShot = liveShot;
    const anchor = mapAnchor(mapCtrl, true, vw, vh);
    const view = mapView(mapCtrl, anchor, true, vw, vh);
    state.mapWarp = 'in';
    const started = warpCtrl.play('in', {
      live: liveShot,
      view: view,
      anchor: anchor,
      // Симуляция ведёт живой отъезд и встаёт на автопаузу только на чистом
      // варпе, когда кадр ЧД уже растворился.
      onLiveEnd: function () {
        if (state.mapWarp !== 'in') return;
        state.warpCamOffset = 0;
        if (state.mapAutoPaused && sim.phase === 'running' && !sim.paused) pauseGame();
        syncMapHint();
        syncControls();
      },
      onReveal: function () { reveal(true); },
      onDone: function () {
        if (state.mapWarp !== 'in') return;
        state.mapWarp = '';
        setWarpSfx(null);
        resetFrameClock();
        // Карта раскрылась статичной под варпом: синхронно возвращаем её
        // полный вид (после зум-кадров renderView) и запускаем анимацию.
        if (state.mapOpen && mapCtrl) {
          try { if (mapCtrl.redraw) mapCtrl.redraw(); } catch (e) {}
          try { if (mapCtrl.resume) mapCtrl.resume(); } catch (e) {}
        }
        syncControls();
      }
    });
    if (!started) {
      state.mapWarp = '';
      state.warpCamOffset = 0;
      if (state.mapAutoPaused && sim.phase === 'running' && !sim.paused) pauseGame();
      reveal(false);
    }
    return true;
  }
  // Все дополнительные объекты используют один маршрут и один композитор.
  // Рендерер объекта рисует как конечный кадр, так и приближение в варпе.
  function drawDestination(proximity) {
    const scene = visit.scene;
    scene.render(Math.max(2, el.viewport.clientWidth), Math.max(2, el.viewport.clientHeight), proximity);
    return scene.canvas;
  }
  function arriveAtObject() {
    state.mapWarp = '';
    setWarpSfx(null);
    resetFrameClock();
    drawDestination(1);
    el.destination.hidden = false;
    if (visit.scene.tick) switchWorld(visit.scene);
    el.destinationBack.focus({ preventScroll: true });
  }
  function restoreGalaxy() {
    state.mapWarp = '';
    setWarpSfx(null);
    resetFrameClock();
    el.destination.hidden = true;
    el.destinationView.replaceChildren();
    const scene = visit.scene;
    visit = null;
    el.map.inert = false;
    if (!mapCtrl.isOpen()) mapCtrl.open(true, true);
    mapCtrl.redraw();
    mapCtrl.resume();
    mapCtrl.focusSelection();
    // Снимок для варпа уже использован. Сцена остаётся в sceneCache.
    if (scene.tick) scene.suspend?.();
    else scene.destroy?.();
  }
  function flyToObject(returning) {
    const w = el.viewport.clientWidth, h = el.viewport.clientHeight;
    const anchor = mapAnchor(mapCtrl, false, w, h, visit.id);
    const view = mapView(mapCtrl, anchor, false, w, h);
    const done = returning ? restoreGalaxy : arriveAtObject;
    if (returning) el.destination.hidden = true;
    else mapCtrl.close();
    if (!warpCtrl || prefersReducedMotion()) {
      done();
      return;
    }
    try { audio.sfxUnlock(); } catch (e) {}
    state.mapWarp = returning ? 'to-map' : 'to-object';
    const started = warpCtrl.play(returning ? 'in' : 'out', {
      view, anchor, solar: visit.id === 'sun', live: returning ? drawDestination(1) : null,
      onReveal: function () {
        // Карта уже видна под полупрозрачным варпом, но ввод ещё заблокирован.
        el.map.inert = true;
        mapCtrl.open(true, true);
      },
      onDone: done
    });
    if (!started) done();
  }
  function travelTo(id) {
    if (!state.mapOpen || state.mapWarp || visit || !mapCtrl.isOpen()) return false;
    if (id === 'bh') return closeMap('bh');
    const target = window.BHDestinations[id];
    if (!target || typeof target.create !== 'function') return false;
    try {
      const scene = sceneCache.get(id) || target.create({
        rotation, inertia: inertiaK, reduced: prefersReducedMotion, quality: () => state.resolvedQuality,
        device: state.rendererKind === 'webgpu' ? state.renderer.device : null,
        getSkyCube: () => state.renderer?.getSkyCube?.(),
        mobile: () => !state.desktop || el.viewport.clientWidth<540,
        closeSettings: () => setSettingsOpen(false),
        pauseAtEvent: function () {
          setWorldPause(true);
          setSettingsOpen(false);
          el.play.focus({preventScroll:true});
        },
        modeChanged: function () {
          if (world && visit?.id === id) {
            el.renderer.textContent = world.mode;
            syncQualityUI();
          }
        }
      });
      visit = { id, scene };
      drawDestination(0);
      if (scene.tick) sceneCache.set(id, scene);
    } catch (err) {
      console.error('Ошибка инициализации сцены', id, err);
      visit = null;
      el.mapInfo.textContent = 'Не удалось открыть объект. Попробуйте ещё раз.';
      return false;
    }
    el.destinationTitle.textContent = target.title;
    el.destinationLabel.textContent = target.label;
    el.destinationView.replaceChildren(visit.scene.canvas);
    flyToObject(false);
    return true;
  }
  function backToGalaxy() {
    if (!visit || state.mapWarp) return false;
    mapOrigin = visit.id;
    mapCtrl.setOrigin(mapOrigin);
    if (world) {
      if (state.settingsOpen) setSettingsOpen(false);
      world.closeCatalog?.(false);
      world.cancel();
      switchWorld(null);
    }
    flyToObject(true);
    return true;
  }
  function closeMap(source) {
    if (!state.mapOpen || !mapCtrl) return false;
    if (visit) {
      if (state.mapWarp === 'to-object') {
        warpCtrl.cancel();
        restoreGalaxy();
        return true;
      }
      return backToGalaxy();
    }
    if (state.mapWarp === 'out') return false;
    if (source !== 'bh' && mapOrigin !== 'bh') return travelTo(mapOrigin);
    try { audio.sfxUnlock(); } catch (e) {}
    if (state.mapWarp === 'in') {
      // Закрытие во время открытия: варп сворачиваем, карту (если она уже
      // успела проявиться) прячем, автопаузу снимаем.
      if (warpCtrl && warpCtrl.cancel) warpCtrl.cancel();
      if (mapCtrl.isOpen && mapCtrl.isOpen()) mapCtrl.close();
      finishMapClose();
      return true;
    }
    const useWarp = !prefersReducedMotion() && !!warpCtrl && typeof warpCtrl.play === 'function';
    if (!useWarp) {
      mapCtrl.close();
      finishMapClose();
      return true;
    }
    // Наезд идёт из текущего вида карты (с учётом её поворота и наклона) к
    // точке назначения: зум-камеру ведёт renderView самой карты, поэтому
    // крупный план остаётся детализированным. Кадр симуляции — снятый при
    // открытии: живой ЧД появится уже после варпа.
    const vw = el.viewport ? el.viewport.clientWidth : 0;
    const vh = el.viewport ? el.viewport.clientHeight : 0;
    const anchor = mapAnchor(mapCtrl, false, vw, vh);
    const view = mapView(mapCtrl, anchor, false, vw, vh);
    const simShot = state.mapSimShot || null;
    mapCtrl.close();
    state.mapWarp = 'out';
    const started = warpCtrl.play('out', {
      view: view,
      live: simShot,
      anchor: anchor,
      // Обратный путь: наезд на точку назначения → варп → появление ЧД.
      // Симуляция и звук возобновляются в начале фазы появления, только если
      // это была автопауза (ручная пауза сохраняется).
      onSimStart: function () {
        if (state.mapWarp !== 'out') return;
        if (state.mapAutoPaused && sim.phase === 'running' && sim.paused) resumeGame();
        else syncControls();
      },
      onDone: finishMapClose
    });
    if (!started) { state.mapWarp = ''; finishMapClose(); }
    return true;
  }
  function syncSoundUI() {
    if (!el.sound) return;
    const supported = audio.supported;
    const on = !state.muted && supported;
    const label = !supported ? 'Звук недоступен' : (state.muted ? 'Звук: выкл' : 'Звук: вкл');
    el.sound.disabled = !supported;
    // Внутри кнопки — иконки динамика и подпись: пишем только в подпись,
    // иначе textContent стёр бы SVG.
    if (el.soundLabel) el.soundLabel.textContent = label;
    else el.sound.textContent = label;
    el.sound.title = !supported ? 'Звук недоступен' : (state.muted ? 'Включить звук' : 'Выключить звук');
    el.sound.setAttribute('aria-pressed', on ? 'true' : 'false');
    el.sound.classList.toggle('is-off', !on);
    el.sound.classList.toggle('is-active', on);
    syncIsland();
  }
  function setMuted(m) {
    state.muted = !!m;
    if (audio.supported) {
      try {
        if (!state.muted && !audio.started && sim.phase !== 'idle') audio.start();
        audio.setMuted(state.muted);
        syncAudioSuspension();
      } catch (e) {}
    }
    syncSoundUI();
    state.audioAccum = 1;
  }
  function syncVolumeUI() {
    const mPct = Math.round(clamp(state.musicVolume, 0, 1) * 100);
    const ePct = Math.round(clamp(state.effectsVolume, 0, 1) * 100);
    if (el.musicVolume) {
      if (Math.abs(Number(el.musicVolume.value) - mPct) > 0.5) el.musicVolume.value = String(mPct);
      el.musicVolume.style.setProperty('--p', mPct + '%');
    }
    if (el.musicVolumeOut) el.musicVolumeOut.textContent = mPct + '%';
    if (el.effectsVolume) {
      if (Math.abs(Number(el.effectsVolume.value) - ePct) > 0.5) el.effectsVolume.value = String(ePct);
      el.effectsVolume.style.setProperty('--p', ePct + '%');
    }
    if (el.effectsVolumeOut) el.effectsVolumeOut.textContent = ePct + '%';
  }
  function setMusicVolume(v) {
    const n = Number(v);
    if (!isFinite(n)) return false;
    state.musicVolume = clamp(n, 0, 1);
    try { audio.setMusicVolume(state.musicVolume); } catch (e) {}
    syncVolumeUI();
    // Ползунок музыки на минимуме прячет плеер-островок (и его анимацию).
    syncIsland();
    return true;
  }
  function setEffectsVolume(v) {
    const n = Number(v);
    if (!isFinite(n)) return false;
    state.effectsVolume = clamp(n, 0, 1);
    try { audio.setEffectsVolume(state.effectsVolume); } catch (e) {}
    syncVolumeUI();
    return true;
  }

  // ---- Инерция камеры: слайдер 0..2 (0 — без докатывания) ----
  function inertiaK() { return clamp(state.inertia, 0, 2); }
  function syncInertiaUI() {
    const k = inertiaK();
    if (el.inertia) {
      if (Math.abs(Number(el.inertia.value) - state.inertia) > 0.0001) el.inertia.value = String(state.inertia);
      el.inertia.style.setProperty('--p', (k / 2 * 100).toFixed(1) + '%');
    }
    if (el.inertiaOut) el.inertiaOut.textContent = state.inertia.toFixed(2);
  }
  function setInertia(v) {
    const n = Number(v);
    if (!isFinite(n)) return false;
    state.inertia = clamp(n, 0, 2);
    if (state.inertia <= 0.001) { vTheta = 0; vPhi = 0; }
    syncInertiaUI();
    return true;
  }

  // ---- Запуск, события симуляции и звук ----
  // Сам запуск симуляции: выполняется, когда рендерер уже готов.
  function launchSim() {
    if (state.fatal || !state.ready || !state.renderer) return false;
    cancelGesture();
    if (el.start) el.start.hidden = true;
    resetDynamicScale();
    sim.start();
    state.grace = 0; state.lowTime = 0; state.goodTime = 0;
    state.cooldownUntil = 0;
    hideWarn(false);
    if (!state.muted && audio.supported) {
      try { audio.start(); audio.setMuted(false); audio.sfxUnlock(); } catch (e) {}
    }
    syncPauseState();
    syncControls();
    // Из холодного состояния до старта метеорит разгорается так же, как после паузы.
    if (sim.phase === 'running' && !sim.paused) relightSpeed();
    syncSettingsUI();
    state.hudAccum = 1;
    resetAudioMotion();
    updateHud(0.2);
    updateAudio(0, true);
    toast('Симуляция запущена');
    return true;
  }
  // Кнопка старта / BHGame.start(): ленивая инициализация рендера по требованию.
  // До первого вызова GPU-контекст, шейдеры, цикл рендера и звук не создаются.
  function startRun() {
    if (state.fatal) return false;
    if (state.ready && state.renderer) return launchSim();
    if (state.starting) { state.pendingStart = true; return true; }
    if (state.switching || state.renderer) return false;
    state.starting = true;
    state.pendingStart = true;
    initRenderer().then(function (ok) {
      state.starting = false;
      const go = state.pendingStart;
      state.pendingStart = false;
      if (ok && go && !state.fatal && state.ready && state.renderer) launchSim();
    }, function (e) {
      state.starting = false;
      state.pendingStart = false;
      showFatal('Не удалось запустить рендер: ' + errText(e));
    });
    return true;
  }
  function processEvents() {
    sim.drainEvents();
  }
  function updateAudio(dt, force) {
    state.audioAccum += dt;
    if (!force && state.audioAccum < 0.09) return;
    const elapsed = clamp(state.audioAccum, 0.03, 0.25);
    state.audioAccum = 0;
    // Производные камеры (синхронизируем всегда, чтобы старт/пауза не давали всплеск).
    const dTheta = cam.theta - audioCam.theta;
    const dPhi = cam.phi - audioCam.phi;
    const dDist = cam.dist - audioCam.dist;
    audioCam.theta = cam.theta; audioCam.phi = cam.phi; audioCam.dist = cam.dist;
    if (!audio.started) return;
    const s = sim.settings;
    const active = sim.phase === 'running';
    let intensity = 0.08;
    if (active) {
      intensity = clamp(0.42 + (s.mass - 0.6) * 0.10 + (s.dust - 0.2) * 0.07 +
        (s.brightness - 0.5) * 0.06 + (s.temperature - 0.5) * 0.03, 0, 1);
    }
    if (active) {
      // Скорость вращения камеры вокруг ЧД (рад/с) -> орбитальный резонанс.
      const angSpeed = Math.hypot(dTheta, dPhi) / elapsed;
      const angTheta = dTheta / elapsed;
      const orbitTarget = clamp((angSpeed - 0.04) / 1.5, 0, 1);
      audioCam.orbit += (orbitTarget - audioCam.orbit) * (1 - Math.exp(-elapsed * 4.5));
      // Направление вращения: знак dTheta/elapsed -> панорама слоя пространства.
      const dirTarget = clamp(angTheta / 1.2, -1, 1);
      audioCam.orbitDir += (dirTarget - audioCam.orbitDir) * (1 - Math.exp(-elapsed * 5.0));
      // Скорость зума: приближение к ЧД положительно, отдаление отрицательно.
      const zoomTarget = clamp((-dDist / elapsed) / 9, -1, 1);
      audioCam.approach += (zoomTarget - audioCam.approach) * (1 - Math.exp(-elapsed * 4.0));
    } else {
      audioCam.orbit = 0; audioCam.orbitDir = 0; audioCam.approach = 0;
    }
    // Близость к ЧД: 0 на обычной дистанции (17) -> 1 у минимальной (8).
    const prox = clamp((CAM_DEFAULT.dist - cam.dist) / (CAM_DEFAULT.dist - CAM_DIST_MIN), 0, 1);
    const weight = clamp((s.mass - 0.6) / 1.2, 0, 1);
    try {
      audio.update({
        intensity: intensity, paused: active && sim.paused,
        prox: prox, orbit: audioCam.orbit, orbitDir: audioCam.orbitDir,
        approach: audioCam.approach, weight: weight
      });
    } catch (e) {}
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
  // Наклон камеры с мёртвой зоной у плоскости диска: ровно с ребра диск
  // выглядит линией, поэтому перескок через плоскость делаем сразу на DEAD.
  function stepPhi(phi, delta) {
    const next = clamp(phi + delta, CAM_PHI_MIN, CAM_PHI_MAX);
    if (next > -CAM_PHI_DEAD && next < CAM_PHI_DEAD) {
      if (delta > 0) return CAM_PHI_DEAD;
      if (delta < 0) return -CAM_PHI_DEAD;
      return phi >= 0 ? CAM_PHI_DEAD : -CAM_PHI_DEAD;
    }
    return next;
  }
  function smoothCamera(dt) {
    if (!(dt > 0)) return;
    // Свободный полёт после отпускания: цель катится с трением, вид догоняет
    // её с задержкой — поэтому камера не встаёт колом в момент отпускания.
    if (!gesture && (vTheta !== 0 || vPhi !== 0)) {
      camT.theta += vTheta * dt;
      camT.phi = stepPhi(camT.phi, vPhi * dt);
      if (camT.phi <= CAM_PHI_MIN || camT.phi >= CAM_PHI_MAX) vPhi = 0;
      const decay = rotation.decay(dt, inertiaK());
      vTheta *= decay;
      vPhi *= decay;
      if (Math.abs(vTheta) < 0.002) vTheta = 0;
      if (Math.abs(vPhi) < 0.002) vPhi = 0;
      if (Math.abs(camT.theta) > 2000) { camT.theta %= TAU; cam.theta %= TAU; }
    }
    const follow = rotation.follow(dt);
    const followDist = 1 - Math.exp(-dt * FOLLOW_DIST);
    cam.theta += (camT.theta - cam.theta) * follow;
    cam.phi += (camT.phi - cam.phi) * follow;
    cam.dist += (camT.dist - cam.dist) * followDist;
    if (Math.abs(camT.theta - cam.theta) < 1e-4) cam.theta = camT.theta;
    if (Math.abs(camT.phi - cam.phi) < 1e-4) cam.phi = camT.phi;
    if (Math.abs(camT.dist - cam.dist) < 1e-3) cam.dist = camT.dist;
  }
  function buildFrame(dt) {
    const s = sim.settings;
    const cp = Math.cos(cam.phi), sp = Math.sin(cam.phi), ct = Math.cos(cam.theta), st = Math.sin(cam.theta);
    // Анимация отъезда добавляет к дистанции камеры отдельный offset: сам
    // cam/camT не трогаем, поэтому после варпа и при закрытии карты камера
    // остаётся там, где была у пользователя.
    const dist = Math.max(0.001, cam.dist + (state.warpCamOffset || 0));
    const pos = [dist * cp * st, dist * sp, dist * cp * ct];
    const fwd = norm([-pos[0], -pos[1], -pos[2]]);
    const right = norm(cross(fwd, [0, 1, 0]));
    const up = cross(right, fwd);
    const aspect = state.viewW / Math.max(1, state.viewH);
    const tanH = Math.max(TAN_BASE, 0.60 / Math.max(aspect, 0.5));
    const toOrigin = [-pos[0], -pos[1], -pos[2]];
    const zc = Math.max(dot(toOrigin, fwd), 0.001);
    const shadow = {
      x: dot(toOrigin, right) / (zc * tanH * aspect),
      y: dot(toOrigin, up) / (zc * tanH),
      r: window.BHSim.shadowRadius(s.mass, s.spin, zc, tanH)
    };
    let dtSim = 0;
    if (sim.phase === 'idle') dtSim = dt * 0.6;
    else if (!sim.paused) dtSim = dt * sim.timeScale;
    dtSim = clamp(dtSim, 0, 0.4);
    // Ближний зум: камера подходит вплотную к диску, гасим экспозицию,
    // чтобы яркая внутренняя часть не выжигала полкадра в белое.
    const exposure = clamp(dist / (CAM_DEFAULT.dist * s.mass), 0.5, 1);
    const frame = {
      time: sim.visualTime, dtSim: dtSim, burst: 0,
      mass: s.mass, spin: s.spin, diskOuter: window.BHSim.DISK_RADIUS * s.mass,
      diskBright: s.brightness, diskTemp: s.temperature,
      fill: 1.0,
      quasar: 0, flash: 0, explosion: 0,
      dust: s.dust, exposure: exposure, shadow: shadow,
      camera: { pos: pos, right: right, up: up, fwd: fwd, tanHalfFov: tanH, aspect: aspect }
    };
    state.lastFrame = frame;
    return frame;
  }
  function renderFrame(frame) {
    if (!state.renderer || state.viewW <= 1 || state.viewH <= 1) return false;
    state.renderer.render(frame);
    state.renderCount++;
    return true;
  }
  // Одиночный кадр в паузе (только по явному действию): догоняем камеру,
  // чтобы картинка сразу соответствовала настройкам, и снова останавливаем рендер.
  function renderPausedFrame() {
    if (state.fatal || !state.ready || !state.renderer) return;
    vTheta = 0; vPhi = 0;
    cam.theta = camT.theta; cam.phi = camT.phi; cam.dist = camT.dist;
    syncMapHint();
    renderFrame(buildFrame(0));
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
    if (state.mapOpen) return true;
    const t = e.target;
    if (!t || !t.closest) return false;
    return !!t.closest('button, a, input, label, select, textarea, .bh-warn, .bh-overlay, .bh-settings');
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
    vTheta = 0; vPhi = 0;
    syncCanvasCursor();
  }
  // Новая сессия вращения одним указателем: история движения для броска
  // начинается с текущего положения цели, прежний разгон гасится.
  function beginCameraGesture(id, x, y) {
    const now = performance.now();
    vTheta = 0; vPhi = 0;
    gesture = {
      type: 'camera', id: id, lastX: x, lastY: y,
      samples: [{ t: now, theta: camT.theta, phi: camT.phi }]
    };
  }
  // Отпускание: средняя скорость цели за последние ~140 мс раскручивает
  // камеру дальше. Пауза перед отпусканием или отмена жеста — без броска.
  function finishCameraGesture(g, cancelled, now) {
    vTheta = 0; vPhi = 0;
    if (!g || cancelled) return;
    if (sim.phase === 'running' && sim.paused) return;
    if (inertiaK() <= 0.001) return;
    const velocity = rotation.release(g.samples, now);
    if (!velocity) return;
    vTheta = velocity.theta;
    vPhi = velocity.phi;
    if (camT.phi <= CAM_PHI_MIN && vPhi < 0) vPhi = 0;
    if (camT.phi >= CAM_PHI_MAX && vPhi > 0) vPhi = 0;
  }
  function onPointerDown(e) {
    if (state.fatal || shouldIgnorePointer(e)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (audio.started && !state.audioSuspended && !(sim.phase === 'running' && sim.paused)) { try { audio.resume(); } catch (err) {} }
    try { el.viewport.setPointerCapture(e.pointerId); } catch (err) {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      beginCameraGesture(e.pointerId, e.clientX, e.clientY);
      syncCanvasCursor();
    } else if (pointers.size === 2) {
      vTheta = 0; vPhi = 0;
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
        markDirty();
      }
      return;
    }
    if (gesture && gesture.id === e.pointerId && gesture.type === 'camera') {
      const dx = e.clientX - gesture.lastX, dy = e.clientY - gesture.lastY;
      gesture.lastX = e.clientX; gesture.lastY = e.clientY;
      camT.theta += rotation.yaw(dx);
      camT.phi = stepPhi(camT.phi, rotation.pitch(dy));
      const now = performance.now();
      if (Math.abs(camT.theta) > 2000) {
        camT.theta %= TAU; cam.theta %= TAU;
        gesture.samples.length = 0;
      }
      rotation.sample(gesture, now, camT.theta, camT.phi);
      markDirty();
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
        beginCameraGesture(ids[0], p.x, p.y);
      } else if (pointers.size === 0) {
        gesture = null;
        vTheta = 0; vPhi = 0;
      }
      syncCanvasCursor();
      return;
    }
    if (gesture.id === e.pointerId) {
      if (pointers.size === 1) {
        const ids = Array.from(pointers.keys());
        const p = pointers.get(ids[0]);
        beginCameraGesture(ids[0], p.x, p.y);
      } else {
        const g = gesture;
        gesture = null;
        finishCameraGesture(g, cancelled, performance.now());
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
    markDirty();
  }
  el.viewport.addEventListener('pointerdown', onPointerDown);
  el.viewport.addEventListener('pointermove', onPointerMove);
  el.viewport.addEventListener('pointerup', function (e) { onPointerUp(e, false); });
  el.viewport.addEventListener('pointercancel', function (e) { onPointerUp(e, true); });
  el.viewport.addEventListener('lostpointercapture', function (e) { if (pointers.has(e.pointerId)) onPointerUp(e, true); });
  el.viewport.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('blur', function () { cancelGesture(); });

  // ---- Полный экран, панель настроек, привязка элементов управления ----
  // Настройки — окно поверх симуляции внутри #bh-viewport (высоту сцены не
  // меняет). Открытые настройки ставят симуляцию на паузу, музыка играет.
  function setSettingsOpen(open) {
    open = !!open;
    if (!el.settings) return false;
    if (state.settingsOpen === open && el.settings.hidden === !open) return false;
    state.settingsOpen = open;
    if (open) world?.closeCatalog?.(false);
    if (open) el.settings.scrollTop = 0;
    if (open && el.viewport && el.settings.parentNode !== el.viewport) el.viewport.appendChild(el.settings);
    el.settings.hidden = !open;
    if (open) forceFullScale(); else resetDynWindow();
    if (el.settingsToggle) {
      el.settingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      el.settingsToggle.classList.toggle('is-active', open);
      el.settingsToggle.textContent = open ? 'Скрыть настройки' : 'Настройки';
    }
    syncPauseState();
    return true;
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
    syncScenePause();
    markDirty();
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
  if (el.play) el.play.addEventListener('click', function () { togglePause(); });
  if (el.speed) {
    el.speed.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-speed]') : null;
      if (!b || b.disabled) return;
      setSpeed(b.dataset.speed);
    });
  }
  if (el.camReset) el.camReset.addEventListener('click', resetCamera);
  if (el.mapHint) el.mapHint.addEventListener('click', function () { openMap(el.mapHint); });
  el.destinationBack.addEventListener('click', backToGalaxy);
  if (el.fullscreen) el.fullscreen.addEventListener('click', toggleFullscreen);
  if (el.settingsToggle) el.settingsToggle.addEventListener('click', function () { setSettingsOpen(!!(el.settings && el.settings.hidden)); });
  if (el.quality) {
    el.quality.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-quality]') : null;
      if (!b) return;
      setQuality(b.dataset.quality);
    });
  }
  if (el.fpsCap) {
    el.fpsCap.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-fps]') : null;
      if (!b) return;
      setFpsCap(Number(b.dataset.fps));
    });
  }
  if (el.presets) {
    el.presets.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-preset]') : null;
      if (!b) return;
      applyPreset(b.dataset.preset);
    });
  }
  if (el.inertia) {
    el.inertia.addEventListener('input', function () { setInertia(Number(el.inertia.value)); });
  }
  if (el.settingsReset) el.settingsReset.addEventListener('click', function () { resetSettings(); });
  el.sliders.root.forEach(function (input) {
    input.addEventListener('input', function () {
      setSetting(input.dataset.setting, Number(input.value));
    });
  });
  if (el.musicVolume) {
    el.musicVolume.addEventListener('input', function () {
      setMusicVolume(Number(el.musicVolume.value) / 100);
    });
  }
  if (el.effectsVolume) {
    el.effectsVolume.addEventListener('input', function () {
      setEffectsVolume(Number(el.effectsVolume.value) / 100);
    });
  }
  if (el.sound) el.sound.addEventListener('click', function () { if (audio.supported) setMuted(!state.muted); });
  if (el.islandPrev) el.islandPrev.addEventListener('click', function (e) {
    e.preventDefault();
    if (audio.prev()) syncIsland();
  });
  if (el.islandNext) el.islandNext.addEventListener('click', function (e) {
    e.preventDefault();
    if (audio.next()) syncIsland();
  });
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
    if (world?.closeCatalog?.()) { e.preventDefault(); return; }
    if (world && state.settingsOpen) { e.preventDefault(); setSettingsOpen(false); return; }
    if (state.mapOpen) { e.preventDefault(); closeMap(); return; }
    if (state.fullscreenPseudo) { e.preventDefault(); setPseudoFull(false); return; }
    if (document.fullscreenElement || document.webkitFullscreenElement) { toggleFullscreen(); return; }
    if (el.settings && !el.settings.hidden) setSettingsOpen(false);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      syncAudioSuspension();
      setWarpSfx(null);
      try { audio.sfxMap(null); } catch (e) {}
      syncIsland();
    } else {
      forceFullScale();
      resetFrameClock();
      resetAudioMotion();
      syncPauseState();
      syncIsland();
    }
  });
  // Видимость сцены игры меняет js/cosmic-edge.js (порталы): пока сцена не
  // раскрыта или уже накрыта, симуляция и музыка стоят; ручная пауза остаётся.
  window.addEventListener('cosmicedge:change', syncScenePause);

  // ---- Публичный API для отладки/тестов ----
  const api = {
    sim: sim,
    audio: audio,
    get renderer() { return state.renderer; },
    get rendererKind() { return state.rendererKind; },
    get ready() { return readyPromise; },
    get renderCount() { return state.renderCount; },
    get solarInfo() { return world ? world.info : null; },
    get state() {
      return {
        phase: sim.phase, paused: activePaused(), simTime: sim.simTime,
        renderCount: state.renderCount, islandOn: state.islandOn,
        qualityMode: state.qualityMode, resolvedQuality: state.resolvedQuality,
        inertia: state.inertia,
        muted: state.muted, musicVolume: state.musicVolume, effectsVolume: state.effectsVolume,
        manualPaused: world ? world.state.paused : state.manualPaused, settingsOpen: state.settingsOpen,
        sceneHidden: state.sceneHidden, audioSuspended: state.audioSuspended,
        fps: state.fps, fpsCap: state.fpsCap, renderScale: state.renderScale, fatal: state.fatal, warnVisible: state.warnVisible,
        rendererKind: state.rendererKind, ready: state.ready, starting: state.starting, desktop: state.desktop,
        mapOrigin: mapOrigin,
        scene: visit ? visit.id : (state.mapOpen ? 'galaxy' : 'bh'),
        mapOpen: state.mapOpen && !visit, mapWarp: state.mapWarp, mapHint: state.mapHint,
        mapMode: mapCtrl ? mapCtrl.mode : ''
      };
    },
    get mapInfo() {
      if (!mapCtrl) return null;
      return {
        mode: mapCtrl.mode, particles: mapCtrl.particles,
        budget: mapCtrl.budget, quality: mapCtrl.quality
      };
    },
    get camera() {
      return {
        theta: cam.theta, phi: cam.phi, dist: cam.dist,
        target: { theta: camT.theta, phi: camT.phi, dist: camT.dist },
        vel: { theta: vTheta, phi: vPhi }
      };
    },
    get frame() { return state.lastFrame; },
    start: function () { return startRun(); },
    pause: pauseGame,
    resume: resumeGame,
    togglePause: togglePause,
    setSpeed: setSpeed,
    setQuality: function (mode) { setQuality(mode); return state.resolvedQuality; },
    setFpsCap: setFpsCap,
    setSetting: setSetting,
    applySettings: function (patch) {
      cancelGesture();
      sim.applySettings(patch);
      syncSettingsUI();
      state.hudAccum = 1;
      updateHud(0.2);
      markDirty();
      return sim.settings;
    },
    applyPreset: applyPreset,
    resetSettings: resetSettings,
    resetCamera: resetCamera,
    openMap: openMap,
    closeMap: closeMap,
    travelTo: travelTo,
    backToGalaxy: backToGalaxy,
    setInertia: function (v) { return setInertia(v); },
    setMuted: setMuted,
    setMusicVolume: setMusicVolume,
    setEffectsVolume: setEffectsVolume,
    toggleFullscreen: toggleFullscreen,
    toast: toast,
    resize: resizeAll,
    project: function (x, y, z) {
      return state.lastFrame ? projectToScreen(x, y, z, state.lastFrame.camera, state.viewW, state.viewH) : null;
    }
  };
  window.BHGame = api;

  // ---- Главный цикл ----
  // Цикл рендера стартует только после успешной инициализации рендера (по кнопке
  // «Запустить симуляцию» или после восстановления контекста), а не при загрузке.
  let loopStarted = false;
  function startLoop() {
    if (loopStarted) return;
    loopStarted = true;
    resetFrameClock();
    resetDynWindow();
    requestAnimationFrame(loop);
  }
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    if (state.fatal || !state.ready) return;

    // Варп-переход ведёт кадры сам (собственного rAF у него нет). На живой
    // фазе (отъезд от ЧД / появление ЧД) симуляция продолжает идти, и её
    // свежий кадр сразу уходит в композитор — до очистки WebGL-буфера.
    const warpActive = !!(warpCtrl && warpCtrl.isActive && warpCtrl.isActive());
    if (!warpActive) {
      state.warpCamOffset = 0;
      setWarpSfx(null);
      // Карта Галактики открыта (варп завершён или reduced-motion): симуляция,
      // камера, инерция, звук и рендер стоят, карта крутит свой цикл.
      if (state.mapOpen && !world) {
        resetFrameClock();
        return;
      }
      // Пауза: рендер, камера и время симуляции стоят; одиночный кадр рисуется
      // сразу по явному действию (настройки/камера/ресайз/фуллскрин/качество).
      // Музыка при этом не глушится (например, при открытых настройках), а
      // продолжает обновляться по реальному времени кадров.
      if (!world && sim.phase === 'running' && sim.paused) {
        resetFrameClock();
        if (state.frameDirty) {
          state.frameDirty = false;
          renderPausedFrame();
        }
        if (audio.started && !state.audioSuspended) {
          if (!state.pausedAudioLast) state.pausedAudioLast = now;
          const pdt = Math.min(0.25, Math.max(0.001, (now - state.pausedAudioLast) / 1000));
          state.pausedAudioLast = now;
          updateAudio(pdt, false);
        } else {
          state.pausedAudioLast = 0;
        }
        return;
      }
    }

    if (!gateFrame(now)) return;
    if (!state.last) state.last = now;
    let raw = (now - state.last) / 1000;
    state.last = now;
    if (!(raw > 0)) raw = 0;
    if (raw > 1.5) raw = 1.5;
    const dt = Math.min(raw, 0.1);

    if (world && !warpActive) {
      if (state.sceneHidden) { resetFrameClock(); return; }
      updateFps(raw);
      world.tick(Math.max(.001, raw), activePaused(), el.viewport.clientWidth, el.viewport.clientHeight);
      state.audioAccum += dt;
      if (audio.started && !state.audioSuspended && state.audioAccum >= .09) {
        state.audioAccum = 0;
        audio.update({ solar: true, intensity: .18, paused: activePaused(), prox: 0, weight: 0, ...world.motion });
      }
      updateHud(dt);
      return;
    }

    if (warpActive) {
      const info = warpCtrl.tick(dt);
      setWarpSfx({
        dir: warpCtrl.direction === 'out' ? 'out' : 'in',
        stage: info.stage, p: info.p
      });
      // Отъезд от ЧД и обратное приближение: камера симуляции уходит дальше
      // ручного максимума, как при скролле, и возвращается по зеркальной
      // кривой. Логический cam.dist не меняется — после варпа и при закрытии
      // карты всё возвращается само.
      const warpDist = state.mapWarp === 'in' ? info.stage === 'depart'
        : (state.mapWarp === 'out' && info.stage === 'appear');
      if (warpDist) {
        const p = clamp(info.p || 0, 0, 1);
        const e = p * p * (3 - 2 * p);
        const base = Math.max(0.001, cam.dist);
        const target = Math.max(WARP_DEPART_DIST, base);
        const k = state.mapWarp === 'in' ? e : 1 - e;
        state.warpCamOffset = base * (Math.pow(target / base, k) - 1);
      } else {
        state.warpCamOffset = 0;
      }
      let live = null;
      if (info.needLive && visit) {
        live = drawDestination(info.stage === 'depart' ? 1 - info.p : info.p);
      } else if (info.needLive) {
        if (sim.phase === 'running' && !sim.paused) {
          updateFps(raw);
          state.clock += dt;
          sim.update(dt);
          processEvents();
          smoothCamera(dt);
          const frame = buildFrame(dt);
          renderFrame(frame);
          state.frameDirty = false;
          updateHud(dt);
          updateWarn(dt);
          updateAudio(dt, false);
          live = renderCanvas;
        } else if (sim.phase === 'running' && state.renderer) {
          // На ручной паузе движется только камера, время и звук не запускаем.
          renderFrame(buildFrame(0));
          live = renderCanvas;
        } else {
          live = state.mapSimShot || null;
        }
      }
      warpCtrl.render(live);
      if (info.done) {
        warpCtrl.complete();
        setWarpSfx(null);
      }
      return;
    }

    updateFps(raw);
    if (!el.settings || el.settings.hidden) updateDynamicResolution(raw);
    else resetDynWindow();
    state.clock += dt;
    if (sim.phase === 'idle' && !gesture && !reduceMotion) {
      camT.theta += dt * 0.03;
      if (camT.theta > TAU) { camT.theta -= TAU; cam.theta -= TAU; }
    }
    sim.update(dt);
    processEvents();
    smoothCamera(dt);
    syncMapHint();
    const frame = buildFrame(dt);
    renderFrame(frame);
    state.frameDirty = false;
    updateHud(dt);
    updateWarn(dt);
    updateAudio(dt, false);
  }

  // ---- Стартовая синхронизация ----
  if (window.BHMap && el.map) {
    mapCtrl = window.BHMap.create({
      root: el.map, stage: el.mapStage, canvas: el.mapCanvas,
      closeBtn: el.mapClose, info: el.mapInfo, onTravel: travelTo,
      quality: function () { return state.resolvedQuality; },
      fpsCap: function () { return state.fpsCap; },
      coarse: coarseDevice,
      rotation: rotation,
      inertia: function () { return state.inertia; },
      force2d: params.get('map') === '2d',
      onMotion: function (m) { try { audio.sfxMap(m); } catch (e) {} },
      onClose: function () { closeMap(); }
    });
  }
  if (window.BHWarp && el.warpCanvas) warpCtrl = window.BHWarp.create({ canvas: el.warpCanvas });
  state.resolvedQuality = resolveQuality(state.qualityMode);
  state.hudAccum = 1;
  syncSoundUI();
  syncVolumeUI();
  syncSettingsUI();
  syncControls();
  syncQualityUI();
  syncFpsUI();
  syncInertiaUI();
  syncMapHint();
  syncScenePause();
  resizeAll();
  state.hudAccum = 1;
  updateHud(0.2);
  if (el.renderer) {
    el.renderer.textContent = 'ждёт старта';
    el.renderer.title = 'Рендер запустится после нажатия «Запустить симуляцию»';
  }
  const bootNote = (params.get('renderer') === 'webgl' ? 'WebGL2 выбран параметром адреса. ' : '') +
    'Рендер и звук запустятся по кнопке.';
  setStartMode('ready', 'Запустить симуляцию', bootNote);
  resetFrameClock();
  // Ленивый старт: DOM и интерфейс готовы, а рендер, цикл и звук ждут нажатия кнопки.
  if (!state.readySettled) { state.readySettled = true; readyResolve(api); }
})();
