// Карта Галактики: второй вид внутри #bh-viewport (этап 3, только тестовая ветка).
// Открывается/закрывается варпом из js/game.js; управляет собственной сценой,
// маркерами и подписями. Рендер — WebGL2-галактика (js/bh-galaxy3d.js) с
// объёмным балджем, рукавами и пылью; при недоступности WebGL2, ошибке шейдеров
// или параметре ?map=2d — прежний 2D-canvas-fallback. Управление как у камеры
// ЧД: drag по X крутит диск, по Y меняет наклон, после отпускания цель катится
// по инерции (тот же ползунок, что у камеры), вид плавно догоняет её. Параллакса
// от указателя нет: маркеры «Чёрная дыра — вы здесь» и «Солнечная система» —
// DOM-кнопки на проекции диска и двигаются только с вращением/наклоном.
// Авто-вращение медленное, замирает на hover / focus / drag и при
// prefers-reduced-motion.
// Контекст отрисовки создаётся лениво при первом prepare()/open(), а не при загрузке.
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const BASE_TILT = 0.42;      // наклон диска (сжатие по вертикали)
  const MIN_TILT = 0.2;
  const MAX_TILT = 0.7;
  const ROT_SPEED = 0.045;     // рад/с: медленное авто-вращение спирали
  const SUN_R = 0.62;          // радиус орбиты Солнца в долях радиуса диска
  const BH_R = 0.46;           // радиус ЧД в другом спиральном рукаве (не в центре)
  const ARM_BASE = -1.72;      // стартовый наклон основного рукава
  const ARM_WIND = 0.24;       // раствор логарифмической спирали (b = tan угла)
  const ARM_R0 = 0.1;
  const MINOR_R0 = 0.2;
  const BAR_ANGLE = ARM_BASE + 0.95;
  // Камера галактики как у ЧД: после отпускания цель катится с трением, а вид
  // плавно догоняет её (те же константы, что у камеры в js/game.js).
  const FOLLOW = 17.0;         // скорость подтягивания вида, 1/с
  const FRICTION_BASE = 3.6;   // базовое трение инерции, 1/с
  const MAX_VROT = 4.0, MAX_VTILT = 2.5; // предельные угловые скорости, рад/с

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }
  function armAngle(base, r, r0) {
    return base + Math.log(Math.max(r, r0) / r0) / ARM_WIND;
  }
  function mix(a, b, t) {
    const u = clamp(t, 0, 1);
    return [
      Math.round(a[0] + (b[0] - a[0]) * u),
      Math.round(a[1] + (b[1] - a[1]) * u),
      Math.round(a[2] + (b[2] - a[2]) * u)
    ];
  }
  function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }

  // Мягкий радиальный спрайт: свечение звёзд/облаков (additive) и «ластик» пыли.
  function makeGlow(color, soft) {
    const s = 64;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    if (soft) {
      g.addColorStop(0, rgba(color, 0.55));
      g.addColorStop(0.4, rgba(color, 0.26));
      g.addColorStop(0.75, rgba(color, 0.06));
      g.addColorStop(1, rgba(color, 0));
    } else {
      g.addColorStop(0, rgba(color, 1));
      g.addColorStop(0.14, rgba(color, 0.82));
      g.addColorStop(0.38, rgba(color, 0.24));
      g.addColorStop(0.7, rgba(color, 0.05));
      g.addColorStop(1, rgba(color, 0));
    }
    x.fillStyle = g;
    x.fillRect(0, 0, s, s);
    return c;
  }
  function makeSoft() {
    const s = 64;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.95)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.5)');
    g.addColorStop(0.8, 'rgba(0,0,0,0.1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, s, s);
    return c;
  }
  function makeSprites() {
    return {
      warm: makeGlow([255, 196, 126], false),
      gold: makeGlow([255, 230, 190], false),
      white: makeGlow([232, 238, 255], false),
      blue: makeGlow([158, 194, 255], false),
      pink: makeGlow([255, 124, 168], false),
      core: makeGlow([255, 250, 236], false),
      violet: makeGlow([182, 150, 255], true),
      soft: makeSoft()
    };
  }

  // Детерминированная генерация Галактики: рукава, диск, балдж, пыль, гало и звёзды фона.
  // Координаты диска нормированы на радиус 1; x0/y0 — положение при rot = 0.
  function buildGalaxy(seed) {
    const rng = mulberry32(seed >>> 0);
    const warm = [255, 214, 166], pale = [236, 232, 255], blue = [168, 202, 255];
    const arms = [
      { base: ARM_BASE, r0: ARM_R0 },
      { base: ARM_BASE + Math.PI, r0: ARM_R0 },
      { base: ARM_BASE + Math.PI / 2, r0: MINOR_R0 },
      { base: ARM_BASE + Math.PI * 1.5, r0: MINOR_R0 }
    ];
    function sampleArm() {
      const arm = rng() < 0.7
        ? arms[rng() < 0.5 ? 0 : 1]
        : arms[rng() < 0.5 ? 2 : 3];
      const r = 0.1 + 0.94 * Math.pow(rng(), 0.78);
      const rr = clamp(r + gauss(rng) * 0.035, arm.r0 * 0.85, 1.1);
      const ang = armAngle(arm.base, rr, arm.r0) + gauss(rng) * (0.055 + 0.085 * rr);
      return { x: rr * Math.cos(ang), y: rr * Math.sin(ang), r: rr, ang: ang };
    }
    const out = { haze: [], stars: [], dust: [], hii: [], core: [], bright: [], halo: [], bg: [] };

    // 1. Мягкое свечение вдоль рукавов.
    for (let i = 0; i < 150; i++) {
      const s = sampleArm();
      const t = clamp(s.r * 1.2, 0, 1);
      out.haze.push({
        x0: s.x, y0: s.y,
        size: 0.09 + rng() * 0.16,
        alpha: 0.03 + rng() * 0.05,
        glow: t > 0.66 ? 'blue' : (t > 0.35 ? 'white' : 'warm')
      });
    }
    // 2. Звёзды вдоль спиральных рукавов.
    for (let i = 0; i < 780; i++) {
      const s = sampleArm();
      const t = clamp(s.r + (rng() - 0.5) * 0.1, 0, 1);
      const base = t < 0.22 ? warm : (t < 0.55 ? pale : blue);
      const col = mix(base, pale, rng() * 0.35);
      out.stars.push({
        x0: s.x, y0: s.y,
        size: (0.7 + rng() * 1.5) * (t < 0.3 ? 1.1 : 1),
        col: rgba(col, 0.35 + rng() * 0.55)
      });
    }
    // 3. Межрукавный диск (экспоненциальное распределение к центру).
    for (let i = 0; i < 300; i++) {
      const r = clamp(-0.32 * Math.log(1 - rng() * 0.95), 0.03, 1.1);
      const a = rng() * TAU;
      const col = mix(r < 0.35 ? warm : pale, blue, rng() * 0.5);
      out.stars.push({
        x0: r * Math.cos(a), y0: r * Math.sin(a),
        size: 0.6 + rng() * 1.2,
        col: rgba(col, 0.25 + rng() * 0.45)
      });
    }
    // 4. Яркие звёзды-свечения в рукавах.
    for (let i = 0; i < 46; i++) {
      const s = sampleArm();
      out.bright.push({
        x0: s.x, y0: s.y,
        size: 0.03 + rng() * 0.05,
        alpha: 0.3 + rng() * 0.35,
        glow: rng() < 0.2 ? 'pink' : (rng() < 0.55 ? 'white' : 'blue')
      });
    }
    // 5. Плотное ядро балджа.
    for (let i = 0; i < 180; i++) {
      const r = Math.min(Math.abs(gauss(rng)) * 0.16, 0.34);
      const a = rng() * TAU;
      const col = mix([255, 226, 176], [255, 196, 130], rng());
      out.core.push({
        x0: r * Math.cos(a), y0: r * Math.sin(a),
        size: 0.6 + rng() * 1.3,
        col: rgba(col, 0.35 + rng() * 0.55)
      });
    }
    // 6. Пылевые полосы у внутреннего края рукавов (мягко вырезают свет).
    for (let i = 0; i < 150; i++) {
      const s = sampleArm();
      const ang = Math.atan2(s.y, s.x) - 0.11 + (rng() - 0.5) * 0.1;
      const rr = clamp(s.r + (rng() - 0.5) * 0.03, 0.06, 1.08);
      out.dust.push({
        x0: rr * Math.cos(ang), y0: rr * Math.sin(ang),
        size: 0.05 + rng() * 0.12,
        alpha: 0.12 + rng() * 0.18
      });
    }
    // 7. Розовые области HII.
    for (let i = 0; i < 54; i++) {
      const s = sampleArm();
      out.hii.push({
        x0: s.x, y0: s.y,
        size: 0.02 + rng() * 0.05,
        alpha: 0.1 + rng() * 0.2,
        glow: rng() < 0.7 ? 'pink' : 'violet'
      });
    }
    // 8. Гало: старые звёзды и шаровые скопления вокруг диска.
    for (let i = 0; i < 90; i++) {
      const r = 0.25 + Math.abs(gauss(rng)) * 0.62;
      const a = rng() * TAU;
      const col = mix([255, 224, 186], [210, 210, 240], rng());
      out.halo.push({
        x0: r * Math.cos(a), y0: r * Math.sin(a),
        size: 0.5 + rng() * 1.1,
        col: rgba(col, 0.12 + rng() * 0.25)
      });
    }
    // 9. Звёзды дальнего фона (в координатах сцены).
    for (let i = 0; i < 130; i++) {
      out.bg.push({
        fx: rng(), fy: rng(),
        size: 0.5 + rng() * 1.1,
        col: rgba(rng() < 0.5 ? [225, 232, 255] : [255, 238, 210], 0.12 + rng() * 0.45)
      });
    }
    return out;
  }

  const SUN_ANGLE = armAngle(ARM_BASE, SUN_R, ARM_R0);
  const BH_ANGLE = armAngle(ARM_BASE + Math.PI, BH_R, ARM_R0);
  // Точки назначения для крупного плана варпа (точка диска до поворота):
  // сейчас цель — маркер ЧД; позже сюда же добавляется Солнечная система.
  const TARGETS = {
    bh: { angle: BH_ANGLE, r: BH_R },
    sun: { angle: SUN_ANGLE, r: SUN_R }
  };
  const INFO_DEFAULT = 'Тяни карту, чтобы вращать и наклонять Галактику. Наведи на маркер или нажми на него — вращение остановится.';
  const INFO_MARKER = {
    bh: 'Чёрная дыра — вы здесь. Симуляция идёт у этой чёрной дыры в одном из спиральных рукавов Галактики, в стороне от центра.',
    sun: 'Солнечная система. Наш дом на окраине спирального рукава — примерно в 26 тыс. световых лет от центра.'
  };

  function create(opts) {
    opts = opts || {};
    const root = opts.root || document.getElementById('bh-map');
    const stage = opts.stage || document.getElementById('bh-map-stage');
    let canvas = opts.canvas || document.getElementById('bh-map-canvas');
    const closeBtn = opts.closeBtn || document.getElementById('bh-map-close');
    const markers = {
      bh: opts.bh || document.getElementById('bh-map-bh'),
      sun: opts.sun || document.getElementById('bh-map-sun')
    };
    const infoEl = opts.info || document.getElementById('bh-map-info');
    if (!root || !stage || !canvas) return null;

    let ctx = null;
    let sprites = null;
    let galaxy = null;
    // Бэкенд: WebGL2-галактика или 2D-canvas. force2d — по ?map=2d или после
    // ошибки WebGL2; в этом случае используется прежний 2D-рендер.
    let backend = null;
    let backendKind = '';
    let force2d = !!opts.force2d;
    let lastQuality = '';
    let lastCoarse = false;

    function currentQuality() {
      const q = typeof opts.quality === 'function' ? opts.quality() : opts.quality;
      return q === 'light' || q === 'medium' || q === 'heavy' ? q : 'heavy';
    }
    function currentCoarse() {
      return typeof opts.coarse === 'function' ? !!opts.coarse() : !!opts.coarse;
    }
    function currentFpsCap() {
      let v = opts.fpsCap;
      if (typeof v === 'function') { try { v = v(); } catch (e) { v = 0; } }
      const n = Number(v);
      return isFinite(n) && n > 0 ? n : 0;
    }
    function replaceCanvas() {
      let fresh = null;
      try { fresh = canvas.cloneNode(false); } catch (e) { fresh = null; }
      if (!fresh) return false;
      if (canvas.parentNode) canvas.parentNode.replaceChild(fresh, canvas);
      canvas = fresh;
      return true;
    }
    function ensureInit() {
      if (backend) return true;
      if (!force2d && window.BHGalaxy3D && typeof window.BHGalaxy3D.create === 'function') {
        let glb = null;
        try { glb = window.BHGalaxy3D.create(canvas, { seed: opts.seed || 20261219 }); } catch (e) { glb = null; }
        if (glb) { backend = glb; backendKind = 'gl'; return true; }
        // WebGL2-контекст мог остаться на canvas (ошибка компиляции шейдеров) —
        // свежий canvas нужен, чтобы получить 2D-контекст.
        replaceCanvas();
      }
      let c = null;
      try { c = canvas.getContext('2d'); } catch (e) { c = null; }
      if (!c) return false;
      ctx = c;
      backendKind = '2d';
      sprites = makeSprites();
      galaxy = buildGalaxy(opts.seed || 20261219);
      backend = { mode: '2d' };
      return true;
    }
    function switchTo2d() {
      force2d = true;
      resetBudgetAdapt();
      if (backendKind === 'gl' && backend && backend.destroy) {
        try { backend.destroy(); } catch (e) {}
      }
      backend = null; backendKind = ''; ctx = null; sprites = null; galaxy = null;
      replaceCanvas();
      ensureInit();
    }

    function resetBudgetWindow() {
      adaptFrames = 0; adaptTime = 0; adaptLow = 0; adaptGood = 0; adaptMiss = 0; budgetPrevAt = 0;
    }
    function resetBudgetAdapt() {
      budgetScaleIdx = 0;
      budgetScale = 1;
      adaptCap = -1;
      resetBudgetWindow();
    }
    function setBudgetScale(idx, apply) {
      const i = clamp(idx | 0, 0, BUDGET_SCALES.length - 1);
      budgetScaleIdx = i;
      budgetScale = BUDGET_SCALES[i];
      resetBudgetWindow();
      if (apply) resize();
    }
    function budgetTargetFps(cap) {
      const est = rafPeriod > 0 ? 1 / rafPeriod : 0;
      if (cap > 0 && cap <= 60) return cap;
      const top = cap > 0 ? cap : 240;
      if (est > 0) return Math.min(top, Math.max(60, est));
      return cap > 0 ? Math.min(cap, 60) : 60;
    }
    function updateBudgetAdapt(now) {
      if (backendKind !== 'gl') return;
      const cap = lastFpsCap;
      if (cap !== adaptCap) {
        adaptCap = cap;
        if (budgetScaleIdx !== 0) setBudgetScale(0, true);
        else resetBudgetWindow();
      }
      const target = budgetTargetFps(cap);
      if (!(target > 1)) { budgetPrevAt = 0; adaptFrames = 0; adaptTime = 0; return; }
      if (!budgetPrevAt) { budgetPrevAt = now; return; }
      const fdt = (now - budgetPrevAt) / 1000;
      budgetPrevAt = now;
      // Вкладка скрыта или цикл прервался (пауза/сон) — окно замера сбрасываем.
      if (document.hidden || fdt > 1.0) { resetBudgetWindow(); return; }
      if (!(fdt > 0)) return;
      adaptFrames++;
      adaptTime += fdt;
      if (adaptTime < BUDGET_WINDOW) return;
      const fps = adaptFrames / adaptTime;
      adaptFrames = 0; adaptTime = 0;
      if (fps < target * BUDGET_DOWN_RATIO) {
        adaptLow++;
        // Одиночное подвисание (GC, смена вкладки) серию хороших окон не
        // обнуляет; при повторных сбоях серия начинается заново. Пока серии
        // нет (adaptGood = 0), сбой её и так не обнуляет.
        if (adaptGood > 0) {
          adaptMiss++;
          if (adaptMiss > BUDGET_UP_MISSES) adaptGood = 0;
        }
        if (adaptLow >= BUDGET_DOWN_WINDOWS) {
          adaptLow = 0;
          adaptGood = 0;
          adaptMiss = 0;
          if (budgetScaleIdx < BUDGET_SCALES.length - 1) setBudgetScale(budgetScaleIdx + 1, true);
        }
        return;
      }
      adaptLow = 0;
      if (fps >= target * BUDGET_UP_RATIO) {
        adaptGood++;
        if (adaptGood >= BUDGET_UP_WINDOWS) {
          adaptGood = 0;
          adaptMiss = 0;
          if (budgetScaleIdx > 0) setBudgetScale(0, true);
        }
      } else {
        adaptGood = 0;
        adaptMiss = 0;
      }
    }

    const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduceMotion = !!(reduceQuery && reduceQuery.matches);

    let isOpen = false;
    // Служебная зум-камера для кадров варпа: { zoom, ax, ay, tx, ty } —
    // точка диска (ax, ay) рисуется в (tx, ty) с масштабом ×zoom. В обычном
    // режиме null; DOM-маркеры при таком рендере не двигаются.
    let zoomView = null;
    let raf = 0;
    let last = 0;
    let nextFrameAt = 0;
    let lastFpsCap = currentFpsCap();
    // ---- Адаптивный бюджет частиц карты ----
    // Если карта устойчиво не держит целевой FPS (ниже 85% цели два окна
    // подряд, ~1.2 с), бюджет частиц ступенчато снижается 1 → 0.85 → 0.7 →
    // 0.55 → 0.4; после ~4.8 с стабильной частоты (>= 95% цели; один разовый
    // сбой замера серию не обнуляет) возвращается к 1.0.
    // Цель — лимит FPS карты, но не выше частоты обновления экрана (на
    // мониторе 60 Гц при лимите 120 цель — 60 к/с, а не 120).
    const BUDGET_SCALES = [1, 0.85, 0.7, 0.55, 0.4];
    const BUDGET_WINDOW = 0.6;
    const BUDGET_DOWN_WINDOWS = 2;
    const BUDGET_UP_WINDOWS = 8;
    const BUDGET_UP_MISSES = 1;   // допустимые сбои замера за серию восстановления
    const BUDGET_DOWN_RATIO = 0.85, BUDGET_UP_RATIO = 0.95;
    let budgetScaleIdx = 0;
    let budgetScale = 1;
    let lastBudgetScale = 1;   // множитель, с которым реально построен backend
    let adaptCap = -1;
    let adaptFrames = 0, adaptTime = 0, adaptLow = 0, adaptGood = 0, adaptMiss = 0;
    let budgetPrevAt = 0;
    let lastRafAt = 0, rafPeriod = 0;
    let W = 2, H = 2, DPR = 1, cx = 1, cy = 1, R = 100, S = 1;
    let rot = 0, rotT = 0, tilt = BASE_TILT, tiltTarget = BASE_TILT;
    let vRot = 0, vTilt = 0;   // угловые скорости цели после отпускания
    let hover = false, dragging = false, focusMarker = false, forceDraw = true;
    let drag = null;       // { id, x, y, lt, lastT, samples }
    let active = '';       // выбранный маркер: '' | 'bh' | 'sun'
    let infoKey = '';      // какой текст сейчас в подписи
    const markerLast = { bh: '', sun: '' };
    const labelAbove = { bh: false, sun: false };
    function inertiaK() {
      let v = opts.inertia;
      if (typeof v === 'function') { try { v = v(); } catch (e) { v = 1; } }
      const n = Number(v);
      return isFinite(n) ? clamp(n, 0, 2) : 1;
    }
    function setLabelAbove(kind, above) {
      if (labelAbove[kind] === above) return;
      labelAbove[kind] = above;
      const btn = markers[kind];
      if (btn) btn.classList.toggle('is-label-above', above);
    }

    function size2d() {
      canvas.width = Math.max(2, Math.round(W * DPR));
      canvas.height = Math.max(2, Math.round(H * DPR));
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
    }

    function resize(forceW, forceH) {
      if (!isOpen) return;
      // clientWidth/clientHeight — размеры layout-бокса: их не искажает
      // transform-анимация появления панели (scale 0.97), в отличие от getBoundingClientRect.
      // forceW/forceH нужны снимку до открытия скрытой карты (stage.clientWidth = 0).
      const fw = Number(forceW), fh = Number(forceH);
      const w = Math.max(2, (fw > 0 && isFinite(fw)) ? Math.round(fw) : (stage.clientWidth || 2));
      const h = Math.max(2, (fh > 0 && isFinite(fh)) ? Math.round(fh) : (stage.clientHeight || 2));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const q = currentQuality();
      const coarse = currentCoarse();
      const changed = w !== W || h !== H || dpr !== DPR || q !== lastQuality || coarse !== lastCoarse || !backend;
      // Смена размера/качества/DPI сбрасывает адаптивный множитель бюджета.
      if (changed) resetBudgetAdapt();
      if (!changed && (backendKind !== 'gl' || budgetScale === lastBudgetScale)) return;
      W = w; H = h; DPR = dpr; lastQuality = q; lastCoarse = coarse;
      cx = w / 2; cy = h / 2;
      R = Math.max(40, Math.min(w * 0.42, h * 0.46));
      S = clamp(R / 240, 0.62, 1.35);
      markerLast.bh = ''; markerLast.sun = '';
      if (backendKind === 'gl') {
        let res = null;
        try { res = backend.resize(w, h, dpr, q, coarse, budgetScale); } catch (e) { res = null; }
        if (!res) {
          // WebGL не смог пересоздать таргеты — дальше рисуем 2D.
          switchTo2d();
          size2d();
        } else {
          lastBudgetScale = budgetScale;
        }
      } else {
        size2d();
      }
      forceDraw = true;
    }

    // Эффективная камера диска: обычно (cx, cy, R); при зум-рендере варпа —
    // масштаб ×zoom вокруг точки диска (ax, ay), которая попадает в (tx, ty).
    function camVals() {
      const zv = zoomView;
      const Z = zv ? zv.zoom : 1;
      const cosR = Math.cos(rot), sinR = Math.sin(rot);
      const Xc = zv ? zv.ax * cosR - zv.ay * sinR : 0;
      const Yc = zv ? zv.ax * sinR + zv.ay * cosR : 0;
      const rad = R * Z;
      return {
        ox: zv ? zv.tx - Xc * rad : cx,
        oy: zv ? zv.ty - Yc * rad * tilt : cy,
        rad: rad,
        zv: Z,
        starS: S * (1 + 0.08 * Math.max(0, Z - 1))
      };
    }
    function project(list, cosA, sinA, cam) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const X = p.x0 * cosA - p.y0 * sinA;
        const Y = p.x0 * sinA + p.y0 * cosA;
        p.X = X; p.Y = Y;
        p.sx = cam.ox + X * cam.rad;
        p.sy = cam.oy + Y * cam.rad * tilt;
      }
    }
    function drawStars(pass, cam) {
      const list = galaxy.stars;
      const sv = cam.starS;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (pass === 1 ? p.Y >= 0 : p.Y < 0) continue;
        const s = p.size * sv;
        ctx.fillStyle = p.col;
        ctx.fillRect(p.sx - s / 2, p.sy - s / 2, s, s);
      }
    }
    function drawSprites(list, pass, k, core, cam) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (pass === 1 && p.Y >= 0) continue;
        if (pass === 2 && p.Y < 0) continue;
        const d = p.size * cam.rad * k;
        ctx.globalAlpha = p.alpha;
        ctx.drawImage(sprites[p.glow], p.sx - d / 2, p.sy - d / 2, d, d);
        if (core) {
          const c = 1.7 * cam.starS;
          ctx.globalAlpha = Math.min(1, p.alpha * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(p.sx - c / 2, p.sy - c / 2, c, c);
        }
      }
      ctx.globalAlpha = 1;
    }
    function placeMarker(kind, x, y) {
      const btn = markers[kind];
      if (!btn) return;
      const sx = Math.round(x * 10) / 10, sy = Math.round(y * 10) / 10;
      const key = sx + ',' + sy;
      if (markerLast[kind] === key) return;
      markerLast[kind] = key;
      btn.style.left = sx + 'px';
      btn.style.top = sy + 'px';
    }

    function placeMarkers() {
      // Маркеры: ЧД — в одном из спиральных рукавов, Солнце — на окраине
      // другого рукава; обе точки жёстко привязаны к диску и двигаются только
      // вместе с его вращением и наклоном.
      const bhA = BH_ANGLE + rot;
      const bX = BH_R * Math.cos(bhA), bY = BH_R * Math.sin(bhA);
      const sunA = SUN_ANGLE + rot;
      const sX = SUN_R * Math.cos(sunA), sY = SUN_R * Math.sin(sunA);
      placeMarker('bh', cx + bX * R, cy + bY * R * tilt);
      placeMarker('sun', cx + sX * R, cy + sY * R * tilt);
      // Подписи всегда с противоположных сторон пинов и не перекрывают друг друга.
      const sunAbove = sY < 0;
      setLabelAbove('bh', !sunAbove);
      setLabelAbove('sun', sunAbove);
    }

    // WebGL2-галактика: 3D-частицы проецируются ортографической камерой точно
    // так же, как 2D-слои (наклон диска = sin угла подъёма), поэтому DOM-маркеры
    // остаются на своих местах в обоих режимах.
    function drawGL() {
      const cam = {
        rot: rot,
        cosRot: Math.cos(rot), sinRot: Math.sin(rot),
        tilt: tilt, cosTilt: Math.sqrt(Math.max(0, 1 - tilt * tilt)),
        W: W, H: H, R: R, pxg: 0, pyg: 0
      };
      if (zoomView) {
        cam.zoom = zoomView.zoom;
        cam.ax = zoomView.ax; cam.ay = zoomView.ay;
        cam.tx = zoomView.tx; cam.ty = zoomView.ty;
      }
      let ok = false;
      try { ok = backend.draw(cam); } catch (e) { ok = false; }
      if (!ok) {
        // WebGL сломался на ходу — возвращаемся к 2D без пустого окна.
        switchTo2d();
        size2d();
        if (ctx) draw2d();
        return;
      }
      if (!zoomView) placeMarkers();
    }

    function draw() {
      if (backendKind === 'gl') { drawGL(); return; }
      if (ctx) draw2d();
    }

    function draw2d() {
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const cosR = Math.cos(rot), sinR = Math.sin(rot);
      const cam = camVals();

      // Дальний фон: звёзды экрана.
      const bg = galaxy.bg;
      for (let i = 0; i < bg.length; i++) {
        const p = bg[i];
        const s = p.size * S;
        ctx.fillStyle = p.col;
        ctx.fillRect(p.fx * W, p.fy * H, s, s);
      }
      ctx.globalCompositeOperation = 'lighter';

      // Гало (вращается медленнее диска).
      const cosH = Math.cos(rot * 0.4), sinH = Math.sin(rot * 0.4);
      const halo = galaxy.halo;
      for (let i = 0; i < halo.length; i++) {
        const p = halo[i];
        const X = p.x0 * cosH - p.y0 * sinH;
        const Y = p.x0 * sinH + p.y0 * cosH;
        const s = p.size * S;
        ctx.fillStyle = p.col;
        ctx.fillRect(cam.ox + X * cam.rad - s / 2, cam.oy + Y * cam.rad * tilt - s / 2, s, s);
      }

      // Проекция диска на плоскость экрана.
      project(galaxy.haze, cosR, sinR, cam);
      project(galaxy.stars, cosR, sinR, cam);
      project(galaxy.core, cosR, sinR, cam);
      project(galaxy.dust, cosR, sinR, cam);
      project(galaxy.hii, cosR, sinR, cam);
      project(galaxy.bright, cosR, sinR, cam);

      // Едва заметное внешнее свечение галактического гало.
      const haloD = cam.rad * 2.55;
      ctx.globalAlpha = 0.14;
      ctx.drawImage(sprites.violet, cam.ox - haloD / 2, cam.oy - haloD / 2, haloD, haloD);
      ctx.globalAlpha = 1;

      // Дальняя половина диска (Y < 0 — за балджем).
      drawSprites(galaxy.haze, 1, 1, false, cam);
      drawStars(1, cam);

      // Балдж: слои свечения, перемычка и ядро.
      const bx = cam.ox, by = cam.oy;
      ctx.globalAlpha = 0.5;
      let d = cam.rad * 1.9;
      ctx.drawImage(sprites.warm, bx - d / 2, by - d / 2, d, d);
      ctx.globalAlpha = 0.62;
      d = cam.rad * 0.92;
      ctx.drawImage(sprites.gold, bx - d / 2, by - d / 2, d, d);
      ctx.globalAlpha = 0.85;
      d = cam.rad * 0.34;
      ctx.drawImage(sprites.core, bx - d / 2, by - d / 2, d, d);
      ctx.globalAlpha = 1;

      ctx.save();
      ctx.translate(bx, by);
      const ba = BAR_ANGLE + rot;
      const cb = Math.cos(ba), sb = Math.sin(ba);
      ctx.transform(cb, sb * tilt, -sb, cb * tilt, 0, 0);
      ctx.globalAlpha = 0.4;
      ctx.drawImage(sprites.warm, -cam.rad * 0.62, -cam.rad * 0.19, cam.rad * 1.24, cam.rad * 0.38);
      ctx.restore();

      const core = galaxy.core;
      for (let i = 0; i < core.length; i++) {
        const p = core[i];
        const s = p.size * cam.starS;
        ctx.fillStyle = p.col;
        ctx.fillRect(p.sx - s / 2, p.sy - s / 2, s, s);
      }

      // Ближняя половина диска.
      drawSprites(galaxy.haze, 2, 1, false, cam);
      drawStars(2, cam);

      // Пылевые полосы мягко вырезают свет под собой.
      ctx.globalCompositeOperation = 'destination-out';
      const dust = galaxy.dust;
      for (let i = 0; i < dust.length; i++) {
        const p = dust[i];
        const dd = p.size * cam.rad;
        ctx.globalAlpha = p.alpha;
        ctx.drawImage(sprites.soft, p.sx - dd / 2, p.sy - dd / 2, dd, dd);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'lighter';

      drawSprites(galaxy.hii, 0, 1.8, false, cam);
      drawSprites(galaxy.bright, 0, 1.4, true, cam);

      if (!zoomView) placeMarkers();

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    function setInfo(kind) {
      const key = kind || '';
      if (key === infoKey) return;
      infoKey = key;
      if (infoEl) infoEl.textContent = key ? INFO_MARKER[key] : INFO_DEFAULT;
    }
    function syncMarkerUI() {
      for (let i = 0; i < 2; i++) {
        const kind = i === 0 ? 'bh' : 'sun';
        const btn = markers[kind];
        if (!btn) continue;
        const on = active === kind;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    function bindMarker(kind) {
      const btn = markers[kind];
      if (!btn) return;
      btn.addEventListener('pointerenter', function () { setInfo(kind); });
      btn.addEventListener('pointerleave', function () { setInfo(active); });
      btn.addEventListener('focus', function () { focusMarker = true; setInfo(kind); });
      btn.addEventListener('blur', function (e) {
        // Новый фокус берём из relatedTarget: при программном focus()
        // document.activeElement в момент blur ещё может указывать на старый маркер.
        const next = e.relatedTarget;
        focusMarker = !!(next && (next === markers.bh || next === markers.sun));
        setInfo(active);
      });
      btn.addEventListener('click', function () {
        active = active === kind ? '' : kind;
        syncMarkerUI();
        setInfo(kind);
      });
    }
    bindMarker('bh');
    bindMarker('sun');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        if (opts.onClose) opts.onClose('button');
      });
    }

    function pointInside(e) {
      const r = stage.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    }
    function setDraggingClass(on) {
      if (stage.classList) stage.classList.toggle('is-dragging', on);
    }
    function cancelDrag() {
      drag = null; dragging = false; vRot = 0; vTilt = 0;
      setDraggingClass(false);
      hover = false;
      forceDraw = true;
    }
    stage.addEventListener('pointerenter', function (e) {
      if (!isOpen) return;
      if (e.pointerType !== 'touch') hover = true;
    });
    stage.addEventListener('pointerleave', function () {
      if (!isOpen || dragging) return;
      hover = false;
      forceDraw = true;
    });
    stage.addEventListener('pointerdown', function (e) {
      if (!isOpen) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const t = e.target;
      if (t && t.closest && t.closest('button, a')) return;
      const now = performance.now();
      // Новая сессия вращения одним указателем: история движения для броска
      // начинается с текущей цели, прежний разгон гасится.
      drag = {
        id: e.pointerId, x: e.clientX, y: e.clientY, lt: now, lastT: now,
        samples: [{ t: now, rot: rotT, tilt: tiltTarget }]
      };
      dragging = true;
      vRot = 0; vTilt = 0;
      setDraggingClass(true);
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    stage.addEventListener('pointermove', function (e) {
      if (!isOpen) return;
      if (!drag || drag.id !== e.pointerId) return;
      const now = performance.now();
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (dx || dy) {
        rotT += dx * 0.0055;
        tiltTarget = clamp(tiltTarget + dy * 0.0022, MIN_TILT, MAX_TILT);
        if (Math.abs(rotT) > 2000) { rotT %= TAU; rot %= TAU; drag.samples.length = 0; }
        drag.lastT = now;
        drag.samples.push({ t: now, rot: rotT, tilt: tiltTarget });
        while (drag.samples.length > 2 && now - drag.samples[0].t > 140) drag.samples.shift();
      }
      forceDraw = true;
      e.preventDefault();
    });
    function endDrag(e, cancelled) {
      if (!drag || drag.id !== e.pointerId) return;
      const wasMouse = e.pointerType === 'mouse';
      const now = performance.now();
      const g = drag;
      drag = null;
      dragging = false;
      vRot = 0; vTilt = 0;
      setDraggingClass(false);
      try { stage.releasePointerCapture(e.pointerId); } catch (err) {}
      // Отпускание: средняя скорость цели за последние ~140 мс раскручивает
      // галактику дальше (как камеру у ЧД). Пауза перед отпусканием, отмена
      // жеста, reduced-motion или нулевая инерция — без броска.
      const k = inertiaK();
      if (!cancelled && !reduceMotion && k > 0.001) {
        const samples = g.samples || [];
        const last = samples.length ? samples[samples.length - 1] : null;
        if (samples.length >= 2 && last && now - g.lastT < 110) {
          let first = samples[0];
          for (let i = 0; i < samples.length - 1; i++) {
            if (last.t - samples[i].t >= 24) { first = samples[i]; break; }
          }
          const span = (last.t - first.t) / 1000;
          if (span >= 0.008) {
            vRot = clamp((last.rot - first.rot) / span, -MAX_VROT, MAX_VROT);
            vTilt = clamp((last.tilt - first.tilt) / span, -MAX_VTILT, MAX_VTILT);
            if ((tiltTarget <= MIN_TILT && vTilt < 0) || (tiltTarget >= MAX_TILT && vTilt > 0)) vTilt = 0;
          }
        }
      }
      hover = !!(wasMouse && pointInside(e));
      forceDraw = true;
    }
    stage.addEventListener('pointerup', function (e) { endDrag(e, false); });
    stage.addEventListener('pointercancel', function (e) { endDrag(e, true); });
    stage.addEventListener('lostpointercapture', function (e) {
      if (drag && drag.id === e.pointerId) cancelDrag();
    });
    window.addEventListener('blur', function () { if (isOpen) cancelDrag(); });

    function onResize() { if (isOpen) resize(); }
    window.addEventListener('resize', onResize);
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(function () { if (isOpen) resize(); });
      ro.observe(stage);
    }
    if (reduceQuery) {
      const onReduce = function () {
        reduceMotion = !!reduceQuery.matches;
        if (reduceMotion) { vRot = 0; vTilt = 0; }
        forceDraw = true;
      };
      if (reduceQuery.addEventListener) reduceQuery.addEventListener('change', onReduce);
      else if (reduceQuery.addListener) reduceQuery.addListener(onReduce);
    }

    // Сигнал для звука карты: фактические угловые скорости вращения/наклона.
    // null — карта закрыта.
    function emitMotion(rotVel, tiltVel) {
      if (typeof opts.onMotion !== 'function') return;
      try {
        opts.onMotion(rotVel === null || rotVel === undefined
          ? null
          : { active: true, rotVel: rotVel, tiltVel: tiltVel || 0, dragging: dragging });
      } catch (e) {}
    }

    function frame(now) {
      if (!isOpen) return;
      raf = requestAnimationFrame(frame);
      // Оценка периода обновления экрана по rAF (нужна как потолок цели FPS).
      if (lastRafAt > 0) {
        const rd = (now - lastRafAt) / 1000;
        if (rd > 0.002 && rd < 0.1) rafPeriod = rafPeriod > 0 ? rafPeriod + (rd - rafPeriod) * 0.15 : rd;
      }
      lastRafAt = now;
      // Предел FPS карты читаем каждый кадр (30/60 на телефоне, 120 на ПК).
      const cap = currentFpsCap();
      lastFpsCap = cap;
      if (cap > 0) {
        const interval = 1000 / cap;
        if (!nextFrameAt) nextFrameAt = now;
        if (now + 1.5 < nextFrameAt) return;
        const nextDue = nextFrameAt + interval;
        nextFrameAt = nextDue > now ? nextDue : now + interval;
      } else {
        nextFrameAt = 0;
      }
      if (W <= 2 || H <= 2) resize();
      updateBudgetAdapt(now);
      if (!last) last = now;
      let dt = (now - last) / 1000;
      last = now;
      if (!(dt > 0)) dt = 0;
      if (dt > 0.06) dt = 0.06;
      const prevRot = rot, prevTilt = tilt;
      // Инерция после отпускания: цель катится с трением, вид догоняет её с
      // задержкой — галактика не встаёт колом в момент отпускания.
      if (!dragging && (vRot !== 0 || vTilt !== 0)) {
        rotT += vRot * dt;
        tiltTarget = clamp(tiltTarget + vTilt * dt, MIN_TILT, MAX_TILT);
        if (tiltTarget <= MIN_TILT || tiltTarget >= MAX_TILT) vTilt = 0;
        const k = inertiaK();
        const friction = k > 0.001 ? FRICTION_BASE / k : 1000;
        const decay = Math.exp(-dt * friction);
        vRot *= decay; vTilt *= decay;
        if (Math.abs(vRot) < 0.002) vRot = 0;
        if (Math.abs(vTilt) < 0.002) vTilt = 0;
        if (Math.abs(rotT) > 2000) { rotT %= TAU; rot %= TAU; }
      }
      const paused = dragging || hover || focusMarker || reduceMotion;
      if (!paused) rotT += ROT_SPEED * dt;
      const follow = 1 - Math.exp(-dt * FOLLOW);
      rot += (rotT - rot) * follow;
      tilt += (tiltTarget - tilt) * follow;
      if (Math.abs(rotT - rot) < 1e-4) rot = rotT;
      if (Math.abs(tiltTarget - tilt) < 1e-4) tilt = tiltTarget;
      const settling = Math.abs(rotT - rot) > 1e-4 || Math.abs(tiltTarget - tilt) > 1e-4;
      if (!paused || vRot !== 0 || vTilt !== 0 || settling || forceDraw) {
        forceDraw = false;
        draw();
      }
      emitMotion(dt > 0 ? (rot - prevRot) / dt : 0, dt > 0 ? (tilt - prevTilt) / dt : 0);
    }

    // Ленивая подготовка: размер окна известен из #bh-viewport ещё до показа
    // карты, поэтому контекст и данные (а для WebGL — таргеты и частицы) можно
    // создать на старте варпа. Размеры задаём явно: скрытая карта имеет
    // stage.clientWidth = 0, а первым кадрам варпа renderView нужен готовый
    // backend без пересоздания.
    function prepare(w0, h0) {
      if (!ensureInit()) return false;
      const fw = Number(w0), fh = Number(h0);
      if (fw > 0 && fh > 0 && isFinite(fw) && isFinite(fh)) {
        const wasOpen = isOpen;
        isOpen = true;
        resize(Math.round(fw), Math.round(fh));
        isOpen = wasOpen;
      }
      return true;
    }
    function open(hold) {
      if (!ensureInit()) return false;
      if (isOpen) return true;
      isOpen = true;
      resetBudgetAdapt();
      root.hidden = false;
      resize();
      rot = 0; rotT = 0; tilt = BASE_TILT; tiltTarget = BASE_TILT;
      vRot = 0; vTilt = 0;
      hover = false; dragging = false; focusMarker = false; drag = null;
      active = ''; infoKey = null;
      syncMarkerUI();
      setInfo('');
      setDraggingClass(false);
      markerLast.bh = ''; markerLast.sun = '';
      last = 0; nextFrameAt = 0; lastRafAt = 0; rafPeriod = 0;
      lastFpsCap = currentFpsCap(); forceDraw = true;
      draw();
      forceDraw = false;
      emitMotion(0, 0);
      try { root.focus({ preventScroll: true }); } catch (e) { try { root.focus(); } catch (e2) {} }
      // hold — карта раскрывается статично под варпом (rot=0, базовый наклон);
      // анимацию запустит resume(), когда варп закончит растворяться.
      if (!hold && !raf) raf = requestAnimationFrame(frame);
      return true;
    }
    function resume() {
      if (!isOpen || raf) return false;
      last = 0;
      nextFrameAt = 0;
      lastRafAt = 0; rafPeriod = 0;
      resetBudgetWindow();
      lastFpsCap = currentFpsCap();
      forceDraw = true;
      raf = requestAnimationFrame(frame);
      return true;
    }
    function close() {
      if (!isOpen) return;
      isOpen = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      drag = null; dragging = false; hover = false; focusMarker = false;
      vRot = 0; vTilt = 0;
      resetBudgetAdapt();
      lastRafAt = 0; rafPeriod = 0;
      setDraggingClass(false);
      root.hidden = true;
      emitMotion(null);
    }
    // Копия текущего содержимого canvas карты в offscreen 2D-canvas. Вызывать
    // сразу после синхронного draw(): у WebGL2 без preserveDrawingBuffer буфер
    // очищается после композитинга, и drawImage из другого такта даёт черноту.
    function copyCanvas() {
      let out = null;
      try {
        const w = canvas.width, h = canvas.height;
        if (w > 1 && h > 1) {
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const x = c.getContext('2d');
          if (x) {
            x.fillStyle = '#04040b';
            x.fillRect(0, 0, w, h);
            x.drawImage(canvas, 0, 0, w, h);
            out = c;
          }
        }
      } catch (e) { out = null; }
      return out;
    }
    // Снимок покоя карты (rot=0, базовый наклон) для кинематографичного варпа:
    // до открытия #bh-map скрыт, поэтому размеры передаём явно. Рисуем во
    // временном состоянии, затем возвращаем прежнее и копируем кадр.
    function snapshot(w0, h0) {
      if (!ensureInit()) return null;
      const wasOpen = isOpen;
      const prevRot = rot, prevRotT = rotT, prevTilt = tilt, prevTiltT = tiltTarget;
      const prevVRot = vRot, prevVTilt = vTilt;
      isOpen = true;
      rot = 0; rotT = 0; tilt = BASE_TILT; tiltTarget = BASE_TILT;
      vRot = 0; vTilt = 0;
      markerLast.bh = ''; markerLast.sun = '';
      resize(w0, h0);
      draw();
      const out = copyCanvas();
      rot = prevRot; rotT = prevRotT; tilt = prevTilt; tiltTarget = prevTiltT;
      vRot = prevVRot; vTilt = prevVTilt;
      isOpen = wasOpen;
      if (wasOpen) { forceDraw = true; draw(); }
      return out;
    }
    // Снимок текущего вида открытой карты для варпа закрытия: синхронный
    // draw() (с актуальным поворотом/наклоном) и немедленная копия кадра.
    function capture() {
      if (!ensureInit() || !isOpen) return null;
      draw();
      return copyCanvas();
    }
    // Кадр самой карты для крупного плана варпа: камера смотрит на точку
    // диска (ax, ay) с масштабом ×zoom, и эта точка попадает в (tx, ty)
    // экрана. Рисует в canvas карты (закрытая карта тоже рисуется), обычное
    // состояние вида и DOM-маркеры не меняет: вызывающий сразу забирает кадр.
    function renderView(view) {
      if (!ensureInit() || !view) return null;
      const fw = Number(view.w), fh = Number(view.h);
      const w = Math.max(2, (fw > 0 && isFinite(fw)) ? Math.round(fw) : (W > 2 ? W : (stage.clientWidth || 2)));
      const h = Math.max(2, (fh > 0 && isFinite(fh)) ? Math.round(fh) : (H > 2 ? H : (stage.clientHeight || 2)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const wasOpen = isOpen;
      const resized = w !== W || h !== H || dpr !== DPR || !backend ||
        (backendKind === 'gl' && budgetScale !== lastBudgetScale);
      if (resized) {
        // resize() работает только при открытой карте; на время подгонки
        // размеров под вьюпорт флаг открываем и сразу возвращаем.
        isOpen = true;
        resize(w, h);
        isOpen = wasOpen;
      }
      const z = Number(view.zoom);
      const Z = clamp(isFinite(z) && z > 0 ? z : 1, 1, 8);
      const prevRot = rot, prevTilt = tilt, prevZoom = zoomView;
      if (isFinite(view.rot)) rot = Number(view.rot);
      if (isFinite(view.tilt)) tilt = clamp(Number(view.tilt), MIN_TILT, MAX_TILT);
      zoomView = {
        zoom: Z,
        ax: isFinite(view.ax) ? Number(view.ax) : 0,
        ay: isFinite(view.ay) ? Number(view.ay) : 0,
        tx: isFinite(view.tx) ? Number(view.tx) : cx,
        ty: isFinite(view.ty) ? Number(view.ty) : cy
      };
      try { draw(); } catch (e) {}
      zoomView = prevZoom;
      rot = prevRot;
      tilt = prevTilt;
      return canvas;
    }
    // Якорь точки назначения для зума варпа: сейчас это маркер ЧД ('bh'),
    // позже — Солнечная система ('sun'). base=true — вид покоя (rot=0,
    // базовый наклон), иначе — текущий поворот/наклон открытой карты.
    // ax/ay — координаты точки в диске (до поворота) для зум-камеры.
    function targetAnchor(kind, base, w0, h0) {
      const key = (kind && TARGETS[kind]) ? kind : 'bh';
      const d = TARGETS[key];
      const fw = Number(w0), fh = Number(h0);
      const w = Math.max(2, (fw > 0 && isFinite(fw)) ? fw : W);
      const h = Math.max(2, (fh > 0 && isFinite(fh)) ? fh : H);
      const rr = Math.max(40, Math.min(w * 0.42, h * 0.46));
      const th = d.angle + (base ? 0 : rot);
      const tl = base ? BASE_TILT : tilt;
      // Вектор касательной к логарифмической спирали r(θ), сжатый по Y
      // наклоном диска (для ориентации эффектов у точки назначения).
      const tx = Math.cos(th) - Math.sin(th) / ARM_WIND;
      const ty = Math.sin(th) + Math.cos(th) / ARM_WIND;
      let angle = Math.atan2(ty * tl, tx);
      while (angle > Math.PI / 2) angle -= Math.PI;
      while (angle < -Math.PI / 2) angle += Math.PI;
      return {
        kind: key,
        x: w / 2 + d.r * Math.cos(th) * rr,
        y: h / 2 + d.r * Math.sin(th) * rr * tl,
        ax: d.r * Math.cos(d.angle),
        ay: d.r * Math.sin(d.angle),
        angle: angle,
        r: rr,
        discR: d.r,
        tilt: tl,
        rot: base ? 0 : rot
      };
    }
    // Совместимая обёртка прежнего имени: теперь ведёт к маркеру ЧД.
    function armAnchor(base, w0, h0) { return targetAnchor('bh', base, w0, h0); }
    function destroy() {
      close();
      zoomView = null;
      window.removeEventListener('resize', onResize);
      if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
      if (backend && backendKind === 'gl' && backend.destroy) { try { backend.destroy(); } catch (e) {} }
      backend = null; backendKind = '';
      ctx = null; sprites = null; galaxy = null;
    }
    function syncQuality() {
      if (!isOpen) return;
      resize();
      forceDraw = true;
    }
    // Отладочная выборка пикселей для тестов: GL читает кадр через readPixels,
    // 2D — через getImageData (как раньше). Возвращает долю ярких и среднюю яркость.
    function debugPixels() {
      if (backendKind === 'gl' && backend && backend.samplePixels) {
        try { return backend.samplePixels(); } catch (e) { return { mode: 'gl', err: String(e) }; }
      }
      const out = { mode: '2d', w: canvas.width, h: canvas.height };
      if (!ctx) { out.err = 'no-ctx'; return out; }
      try {
        const w = canvas.width, h = canvas.height;
        const d = ctx.getImageData(0, 0, w, h).data;
        const stride = Math.max(1, Math.round(Math.sqrt(w * h / 40000)));
        let samples = 0, lit = 0, sum = 0;
        for (let y = 0; y < h; y += stride) {
          for (let x = 0; x < w; x += stride) {
            const i = (y * w + x) * 4;
            const r = d[i], g = d[i + 1], b = d[i + 2];
            sum += (r + g + b) / 3;
            if (r + g + b > 90) lit++;
            samples++;
          }
        }
        out.samples = samples; out.lit = lit; out.stride = stride;
        out.mean = samples ? sum / samples : 0;
      } catch (e) { out.err = String(e); }
      return out;
    }

    const api = {
      prepare: prepare,
      open: open,
      resume: resume,
      snapshot: snapshot,
      capture: capture,
      renderView: renderView,
      targetAnchor: targetAnchor,
      armAnchor: armAnchor,
      close: close,
      isOpen: function () { return isOpen; },
      resize: resize,
      redraw: function () { if (isOpen) { forceDraw = false; draw(); } },
      destroy: destroy,
      syncQuality: syncQuality,
      debugPixels: debugPixels,
      get mode() { return backendKind || '2d'; },
      get particles() { return backendKind === 'gl' && backend ? backend.particles : 0; },
      get budget() { return backendKind === 'gl' && backend ? backend.budget : 0; },
      get particleScale() { return budgetScale; },
      get quality() { return backend && backend.quality ? backend.quality : lastQuality; },
      get fpsCap() { return lastFpsCap; },
      get angle() { return rot; },
      get tilt() { return tilt; }
    };
    window.BHMap.last = api;
    return api;
  }

  // Публичный API: один экземпляр карты на страницу (создаёт js/game.js).
  window.BHMap = {
    create: create,
    TILT: BASE_TILT,
    SUN_R: SUN_R,
    BH_R: BH_R
  };
})();
