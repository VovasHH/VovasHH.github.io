// Космические порталы между закреплёнными сценами.
//
// Все сцены страницы (`.scene`: старт, листы, подвал) закреплены на экране
// (position: fixed) и не двигаются. Скролл двигает только единый курсор
// таймлайна: портал i длиной 1.5h, затем пауза 0.5h, затем следующий портал.
//   • Чётный портал (тёмная сцена → светлая) — drawTurn: снизу вверх по рваной
//     кромке поднимается светлый лист, тёмная сцена остаётся сверху и
//     просвечивает сквозь прозрачную часть холста.
//   • Нечётный портал (светлая сцена → тёмная) — drawFooter (cover): снизу
//     вверх тёмный космос накрывает светлую сцену; после завершения холст
//     остаётся под входящей тёмной сценой её финальным кадром cosmicBg.
//
// Входящая сцена лежит выше холста портала и обрезается по точной рваной
// кромке через clip-path: polygon(...) на `.scene-body` (пока портал не
// завершён): контур повторяет границу S = 0 шейдера, включая шум rag, без
// запаса вниз. Фон портала рисуется под входящей сценой, а эффекты кромки
// (свечение, крошка, звёзды, обломки) — на общем overlay-холсте поверх неё
// (z-index = BASE_Z + 2i + 3), поэтому они видны и поверх контента. Исходящая
// сцена лежит ниже портала; клики по её интерактивным элементам точечно
// отключаются, когда кромка проходит поверх элемента (с гистерезисом
// ITEM_TOUCH_PX / ITEM_CLEAR_PX / FOOT_CLEAR_PX).
//
// Основной рисовальщик — WebGL-движок js/cloth-tear.js (window.ClothTear).
// Если WebGL недоступен, работает упрощённый 2D-художник (buildTear/paintTear).
// Пока портал в кадре, он живёт и без скролла (idle-анимация, ~30 fps).
// prefers-reduced-motion: без инерции и idle-анимации, T = 0.
//
// Публичный API: window.CosmicEdge { refresh({ scene, preserve }), currentScene(),
// isSceneVisible(elOrIndex), scrollToScene(scene, opts) } и событие
// `cosmicedge:change` на window при смене состояния сцен. preserve: true —
// сохранить текущую позицию (портал/точку спокойной зоны) после пересборки
// сцен (resize, смена числа листов works), а не прыгать в начало сцены scene.
// isSceneVisible(el) для элемента (например, области симуляции #bh-app)
// проверяет, что область не накрыта целиком ни одним соседним порталом:
// важна именно область элемента, а не весь лист сцены.
(function () {
  'use strict';

  const root = document.documentElement;
  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduceMotion = reduceQuery.matches;

  const MAX_DPR = 2;
  // На телефонах ограничиваем плотность канвасов: полноэкранный шейдер
  // разрыва считается на каждый пиксель, и DPR 2 на мобильном GPU заметно
  // тормозит прокрутку. 1.5 сохраняет чёткость градиентов и рваной кромки.
  const MOBILE_DPR = 1.5;
  const MOBILE_DPR_QUERY = '(max-width: 860px), (pointer: coarse)';
  function dprCap() {
    return window.matchMedia(MOBILE_DPR_QUERY).matches ? MOBILE_DPR : MAX_DPR;
  }
  function isHandheld() {
    return window.matchMedia('(pointer: coarse)').matches && window.innerWidth <= 1024;
  }
  // Максимальная высота окна (large viewport): когда панель браузера на
  // телефоне скрывается, innerHeight растёт, а 100lvh остаётся неизменной.
  // Раскладку на телефоне привязываем к ней, чтобы при скрытии панели
  // .turn, .sheet и подвал уже покрывали весь экран без пустой полосы снизу
  // и без пересборки фонов/канвасов на каждом появлении панели.
  function layoutHeight() {
    const fallback = window.innerHeight || root.clientHeight || 1;
    if (!isHandheld()) return fallback;
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:100vh;visibility:hidden;pointer-events:none;contain:strict;';
    probe.style.height = '100lvh';
    (document.body || root).appendChild(probe);
    const h = probe.getBoundingClientRect().height || probe.offsetHeight;
    probe.remove();
    return h > 0 ? Math.ceil(h) : fallback;
  }
  // Старый экран (аватарка/текст) не гаснет: он стоит на месте, а портал
  // накрывает его собой, как подвал накрывает лист. p — прогресс портала 0..1:
  // p = (q - PORTAL_START) / (1 - PORTAL_START); за первые PORTAL_FADE_IN доли
  // p его видимость плавно растёт 0..1 (fadeIn), а кромка уже входит в кадр.
  const PORTAL_START = 0.015;
  const PORTAL_FADE_IN = 0.06;
  // Кнопки старого экрана перестают нажиматься, только когда верхняя точка
  // кромки портала в пределах кнопки поднялась выше её нижнего края на
  // ITEM_TOUCH_PX; на реверсе клики возвращаются, когда кромка опустилась ниже
  // на ITEM_CLEAR_PX (гистерезис, чтобы «дыхание» языков на границе не мигало).
  const ITEM_TOUCH_PX = 2;
  const ITEM_CLEAR_PX = 24;
  // Запас для кликов по листу на нижнем разломе (гистерезис у кромки подвала).
  const FOOT_CLEAR_PX = 24;
  // Автопауза игры (isSceneVisible): область симуляции считается накрытой,
  // только когда кромка портала вышла за её пределы целиком (с запасом
  // PAUSE_HIDE_PX), а снова видимой — когда кромка отступила внутрь области на
  // PAUSE_SHOW_PX. Гистерезис не даёт «дыханию» рваной кромки в покое дёргать
  // паузу.
  const PAUSE_HIDE_PX = 2;
  const PAUSE_SHOW_PX = 12;
  // Обрезка контента входящей сцены по точной рваной кромке: шаг 2 px
  // (128…960 точек), без запаса вниз — граница контента совпадает с S = 0
  // шейдера (в 2D-фолбэке — с geo.yAt), а мелкие расхождения перекрывает
  // overlay-слой эффектов кромки.
  const CLIP_STEP_PX = 2;
  const CLIP_MIN_PTS = 128;
  const CLIP_MAX_PTS = 960;
  // Постоянная времени догоняющей анимации (мс): разрыв следует за скроллом
  // почти без задержки, но остаётся плавным на резких рывках.
  const FOLLOW_TAU = 65;
  // FRINGE — переключатель мелкой детализации вдоль кромки. В WebGL-движке
  // (js/cloth-tear.js) это крошка-частицы в обе стороны (тёмные — в светлый
  // лист, светлые — в тёмный космос); при false остаются крупные обломки,
  // рваная граница, свет из прорехи, зерно и пыль в шейдере. В 2D-фолбэке
  // это бахрома-волокна. Поставь false, чтобы отключить всё это разом.
  const FRINGE = true;
  // Единый стиль звёзд: мелкие мягкие белые/бледно-голубые точки, как у
  // исходных звёзд body::after (и их копий в WebGL/2D-плитках).
  const STAR_TINTS = [
    [255, 255, 255],
    [200, 220, 255]
  ];

  // ---------- Цвет листа из CSS-переменной --slab ----------
  const SLAB = (getComputedStyle(root).getPropertyValue('--slab') || '#120d33').trim() || '#120d33';
  const SLAB_RGB = (function (hex) {
    let h = String(hex).replace('#', '').trim();
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (/^[0-9a-f]{6}$/i.test(h)) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    return [18, 13, 51];
  })(SLAB);
  const slabA = (a) => 'rgba(' + SLAB_RGB.join(',') + ',' + a + ')';

  // ---------- Размеры: высота экрана, размах кромки и длина портала ----------
  // view.track — длина одного портала (1.5h), view.pause — пауза между
  // соседними порталами (0.5h); общая длина таймлайна считается в layoutTrack().
  const view = { w: 1, h: 1, amp: 90, spike: 76, lead: 140, reach: 230, track: 1350, pause: 450 };

  function measure() {
    const w = window.innerWidth || root.clientWidth || 1;
    const h = layoutHeight();
    view.w = w;
    view.h = h;
    // Размах рваного шва вверх-вниз и высота узких выступов-лоскутов.
    // На телефоне вертикальный размах ограничиваем ещё и шириной экрана:
    // на узком экране высокие языки выглядят непропорционально крупными.
    const ampByH = Math.round(h * 0.125);
    view.amp = isHandheld()
      ? Math.max(52, Math.min(140, ampByH, Math.round(w * 0.16)))
      : Math.max(76, Math.min(140, ampByH));
    view.spike = Math.round(view.amp * 0.85);
    // Насколько шов с выступами и островками выходит за базовую линию (выход
    // за верх экрана в конце прохода — чтобы кадр перед раскрытием был чистым
    // листом, как .scene-bg).
    view.reach = view.amp + view.spike + 26;
    // Стартовый запас хода за нижний край: с ним портал начинает проявляться
    // (слабый свет и кромка у низа экрана) ещё до того, как контент погас.
    view.lead = Math.round(view.amp * 1.25);
    // Длина одного портала и пауза между соседними порталами.
    view.track = Math.round(h * 1.5);
    view.pause = Math.round(h * 0.5);
    root.style.setProperty('--vh', h + 'px');
  }

  // ---------- Движок разрыва пространства (WebGL) ----------
  // js/cloth-tear.js (window.ClothTear) рисует прорезь в пространстве: рваная
  // линия с языками-выкусами и световыми трещинами, свет из прорехи, крошка
  // и отлетающие обломки в обе стороны. Волна тянет линию целиком, осколки
  // живут циклами (см. шапку движка). Если WebGL недоступен, create() вернёт
  // null и ниже сработает упрощённый 2D-художник.
  function makeEngine(canvas) {
    if (!canvas || !window.ClothTear || typeof window.ClothTear.create !== 'function') return null;
    try {
      return window.ClothTear.create(canvas, { slabRgb: SLAB_RGB, fringe: FRINGE });
    } catch (e) {
      if (window.console) console.warn('[cosmic-edge] cloth engine:', e);
      return null;
    }
  }
  // Движки порталов создаются лениво в ensurePortalEngine(): на старте
  // страницы не тратим время на компиляцию WebGL-программ и текстуру звёзд,
  // а первый вызов происходит, когда портал реально появляется в кадре.
  // Порог прогресса, начиная с которого разрыв полностью ушёл за верх экрана.
  function doneQ() { return 0.9995; }

  // ---------- Шум и детерминированные случайности ----------
  function hash(n, seed) {
    const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }
  function noise1(x, seed) {
    const i = Math.floor(x);
    const f = x - i;
    const u = f * f * (3 - 2 * f);
    return hash(i, seed) * (1 - u) + hash(i + 1, seed) * u;
  }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function smoothstep(x, a, b) {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }
  // Прогресс портала 0..1 по общему прогрессу перелистывания q и его плавное
  // проявление 0..1 в начале скролла (пока гаснет старый контент).
  function portalP(q) { return clamp01((q - PORTAL_START) / (1 - PORTAL_START)); }
  function portalFadeIn(p) { return smoothstep(p, 0, PORTAL_FADE_IN); }
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fitCanvas(canvas) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap());
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    return true;
  }

  // Мягкое эллиптическое свечение (туманность).
  function glow(ctx, cx, cy, rx, ry, stops) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    for (const s of stops) g.addColorStop(s[0], s[1]);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ---------- Фон подвала (совпадает с body::before / body::after) ----------
  // Космос подвала рисуется в 2D-фолбэке непрозрачной тёмной стороной
  // разлома, поэтому повторяет CSS-фон body: цвет #06060b, три радиальных
  // свечения и звёздная плитка 420×420 с прозрачностью 0.6.
  let cosmicTileCache = null;
  function cosmicTile() {
    if (cosmicTileCache) return cosmicTileCache;
    const c = document.createElement('canvas');
    c.width = c.height = 420;
    const x = c.getContext('2d');
    if (!x) return null;
    const stars = [
      [30, 40, 1.4, 0.9, 255, 255, 255], [130, 90, 1.0, 0.6, 255, 255, 255],
      [220, 160, 1.2, 0.75, 200, 220, 255], [340, 70, 1.0, 0.5, 255, 255, 255],
      [80, 260, 1.6, 0.8, 255, 255, 255], [190, 320, 1.0, 0.55, 200, 220, 255],
      [370, 240, 1.0, 0.5, 255, 255, 255], [280, 350, 1.2, 0.65, 200, 220, 255]
    ];
    for (const st of stars) {
      const g = x.createRadialGradient(st[0], st[1], 0, st[0], st[1], st[2]);
      g.addColorStop(0, 'rgba(' + st[4] + ',' + st[5] + ',' + st[6] + ',' + st[3] + ')');
      g.addColorStop(1, 'rgba(' + st[4] + ',' + st[5] + ',' + st[6] + ',0)');
      x.fillStyle = g;
      x.beginPath();
      x.arc(st[0], st[1], st[2], 0, Math.PI * 2);
      x.fill();
    }
    cosmicTileCache = c;
    return c;
  }
  function paintCosmic2D(ctx, w, h) {
    ctx.fillStyle = '#06060b';
    ctx.fillRect(0, 0, w, h);
    glow(ctx, w * 0.50, h * 1.12, 720, 640, [[0, 'rgba(244, 114, 182, 0.11)'], [0.62, 'rgba(244, 114, 182, 0)']]);
    glow(ctx, w * 0.96, h * 0.12, 760, 560, [[0, 'rgba(34, 211, 238, 0.13)'], [0.62, 'rgba(34, 211, 238, 0)']]);
    glow(ctx, w * 0.10, -h * 0.08, 900, 620, [[0, 'rgba(139, 92, 246, 0.26)'], [0.62, 'rgba(139, 92, 246, 0)']]);
    const tile = cosmicTile();
    if (!tile) return;
    const pat = ctx.createPattern(tile, 'repeat');
    if (!pat) return;
    ctx.save();
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // ---------- Геометрия разрыва: рваный шов, островки, лоскуты ----------
  // Остроконечная пила 0..1 — для мелкой рвани вдоль шва.
  function ridge(n) { return 1 - Math.abs(n * 2 - 1); }

  // Значение куска шва держится случайное время, затем за ~0.4 с скачком
  // переходит в новое (-1..1). При time = 0 — статично (reduced-motion).
  function holdState(id, salt, time, pMin, pMax) {
    const r = (k) => hash(id * 37.19 + k * 101.73, salt);
    const period = pMin + r(0.37) * (pMax - pMin);
    const phase = r(0.71) * period;
    const tt = time + phase;
    const k = Math.floor(tt / period);
    const local = tt - k * period;
    const cur = r(k * 2.31 + 5.1) * 2 - 1;
    if (k <= 0) return cur;
    const prev = r((k - 1) * 2.31 + 5.1) * 2 - 1;
    const f = smoothstep(local, 0, 0.42);
    return prev + (cur - prev) * f;
  }

  // Видимость островка/лоскута: циклы «есть / нет» с коротким плавным
  // появлением и исчезновением. Возвращает 0..1. При time = 0 — статично.
  function cycleVis(id, salt, time, pMin, pMax, onChance, initialOn) {
    const r = (k) => hash(id * 53.47 + k * 71.23, salt);
    const period = pMin + r(0.29) * (pMax - pMin);
    const fade = 0.38;
    const phase = fade + r(0.83) * Math.max(0.001, period - 2 * fade);
    const tt = time + phase;
    const k = Math.floor(tt / period);
    const local = tt - k * period;
    const stateAt = (idx) => (idx <= 0 ? (initialOn ? 1 : 0) : (r(idx * 1.97 + 2.3) < onChance ? 1 : 0));
    const cur = stateAt(k);
    if (k <= 0) return cur;
    const prev = stateAt(k - 1);
    const f = smoothstep(local, 0, fade);
    return prev + (cur - prev) * f;
  }

  // Один слой рваного шва — ломаная по случайным узлам: узлы стоят неровно
  // (ширина «куска» плавает), между ними прямые отрезки, поэтому край получается
  // из острых асимметричных обрывков и зазубрин, а не из плавных волн и не из
  // прямоугольных ступеней. Высота каждого узла скачет во времени (holdState).
  function layerOffset(x, cfg, layer) {
    const cw = Math.max(5, layer.cw * cfg.k);
    const salt = cfg.seed + layer.salt;
    const kx = (k) => k * cw + layer.shift + (hash(k, salt + 3.1) - 0.5) * cw * 0.62;
    let k = Math.floor((x - layer.shift) / cw);
    let guard = 0;
    while (x < kx(k) && guard++ < 4) k--;
    while (x >= kx(k + 1) && guard++ < 8) k++;
    const x0 = kx(k), x1 = kx(k + 1);
    const t = clamp01((x - x0) / Math.max(0.001, x1 - x0));
    const v = (id) => holdState(id + layer.id * 4096, salt, cfg.time, layer.pMin, layer.pMax);
    const a = v(k), b = v(k + 1);
    if (layer.kind === 'wide') return (a + (b - a) * t) * 0.40 * cfg.amp;
    if (layer.kind === 'mid') return (a + (b - a) * t) * 0.20 * cfg.amp;
    // tooth: узкие выступы наружу (кусок границы приподнялся) и редкие острые
    // выемки внутрь; остальные узлы лежат на базовой линии.
    const mapTooth = (kk, val) => {
      if (val < -0.3) {
        const q = (-val - 0.3) / 0.7;
        const ampK = 0.45 + 0.55 * hash(kk, salt + 9.7);
        return -Math.pow(q, 1.15) * ampK * cfg.spike * 0.9;
      }
      if (val > 0.58) {
        const q = (val - 0.58) / 0.42;
        const ampK = 0.4 + 0.6 * hash(kk, salt + 13.3);
        return Math.pow(q, 1.2) * ampK * cfg.amp * 0.26;
      }
      return 0;
    };
    const ta = mapTooth(k, a), tb = mapTooth(k + 1, b);
    return ta + (tb - ta) * t;
  }

  // Мелкая рвань вдоль шва: зазубрины, крошка, неровные срезы (статична).
  function microU(x, cfg) {
    const k = cfg.k, seed = cfg.seed, amp = cfg.amp;
    const a = noise1(x / (7.5 * k) + 3.1, seed + 31.7) - 0.5;
    const b = ridge(noise1(x / (3.1 * k) + 8.7, seed + 43.1)) - 0.5;
    const c = noise1(x / (1.5 * k) + 1.9, seed + 57.7) - 0.5;
    return (a * 0.55 + b * 0.8 + c * 0.24) * amp * 0.115;
  }

  // Смещение шва u(x) в сторону листа: плюс — внутрь листа, минус — наружу.
  function seamU(x, cfg) {
    let u = microU(x, cfg);
    for (const layer of cfg.layers) u += layerOffset(x, cfg, layer);
    return u;
  }

  // Полная геометрия разрыва:
  //   pts       — точки шва (экранные координаты);
  //   islands   — отдельные островки: тёмные (внутри листа) и светлые (снаружи);
  //   lappets   — тёмные лоскуты, свисающие с шва внутрь листа;
  //   insideMaxY — самая нижняя точка всего, что нарисовано внутри листа
  //               (по ней обрезается содержимое .sheet-body);
  //   yAt(x)    — высота шва в точке x.
  function buildTear(cfg) {
    const w = cfg.w, dir = cfg.dir, amp = cfg.amp, spike = cfg.spike;
    const seed = cfg.seed, T = cfg.time, step = cfg.step;
    const k = Math.max(0.55, Math.min(1, w / 1100));
    const scfg = {
      seed: seed, time: T, amp: amp, spike: spike, k: k,
      layers: [
        { id: 1, kind: 'wide', cw: 104, shift: 37, salt: 11.3, pMin: 3.6, pMax: 7.5 },
        { id: 2, kind: 'mid', cw: 37, shift: 11, salt: 27.1, pMin: 2.6, pMax: 5.5 },
        { id: 3, kind: 'tooth', cw: 19, shift: 5, salt: 43.7, pMin: 2.0, pMax: 5.0 }
      ]
    };

    // 1. Точки шва: смещения центрируем по baseY, чтобы проход был равномерным.
    const xs = [];
    const us = [];
    let sum = 0;
    for (let x = -18; x <= w + 18 + step; x += step) {
      const u = seamU(x, scfg);
      xs.push(x);
      us.push(u);
      sum += u;
    }
    const mean = sum / us.length;
    const pts = [];
    let yMax = -1e9, yMin = 1e9;
    for (let i = 0; i < xs.length; i++) {
      const y = cfg.baseY + dir * (us[i] - mean);
      pts.push({ x: xs[i], y: y });
      if (y > yMax) yMax = y;
      if (y < yMin) yMin = y;
    }
    const xStart = pts[0].x;
    const xEnd = pts[pts.length - 1].x;
    const yAt = function (x) {
      const i = Math.max(0, Math.min(pts.length - 1, Math.round((x - xStart) / step)));
      return pts[i].y;
    };

    // 2. Островки: тёмные (обрывки старого космоса в светлом листе) и светлые
    // (кусочки нового пространства, висящие в темноте). Живут циклами.
    const islands = [];
    const rng = mulberry32(seed * 2654435761 + 97);
    const sizeK = Math.max(0.7, Math.min(1, w / 1100));
    const islandN = Math.max(5, Math.round(w / 140));
    // Границы всего, что нарисовано внутри листа: для dir = 1 это «низ»
    // (insideMaxY, обрезка сверху), для dir = -1 — «верх» (insideMinY, обрезка
    // снизу). Считаем обе, чтобы работали оба направления разлома.
    let insideMinY = yMin;
    let insideMaxY = yMax;
    for (let i = 0; i < islandN; i++) {
      const kind = rng() < 0.55 ? 'dark' : 'light';
      const ix = 0.03 * w + rng() * 0.94 * w;
      const rx = (11 + Math.pow(rng(), 1.5) * 38) * sizeK;
      const ry = rx * (0.22 + rng() * 0.3) + 2.5;
      const dBase = kind === 'dark'
        ? 12 + rng() * (amp * 0.88 + 16)
        : 10 + rng() * (amp * 0.72 + 14);
      const n = 7 + Math.floor(rng() * 4);
      const poly = [];
      const a0 = rng() * 6.283;
      for (let j = 0; j < n; j++) {
        const ang = a0 + (j / n) * Math.PI * 2 + (rng() - 0.5) * 0.28;
        const rad = 0.68 + rng() * 0.46 + (rng() < 0.22 ? 0.2 : 0);
        poly.push({ x: Math.cos(ang) * rad, y: Math.sin(ang) * rad });
      }
      const dots = [];
      const dn = kind === 'dark' ? 2 + Math.floor(rng() * 3) : 1 + Math.floor(rng() * 2);
      for (let j = 0; j < dn; j++) {
        dots.push({ x: (rng() - 0.5) * 1.05, y: (rng() - 0.5) * 1.05, r: 0.55 + rng() * 0.9 });
      }
      // Мелкие спутники-обрывки рядом с крупным островком.
      const sats = [];
      const satN = rng() < 0.6 ? 1 + Math.floor(rng() * 2) : 0;
      for (let s = 0; s < satN; s++) {
        const srx = rx * (0.22 + rng() * 0.24);
        const sry = srx * (0.28 + rng() * 0.3) + 1.2;
        const sdx = (rng() < 0.5 ? -1 : 1) * (rx * (0.75 + rng() * 0.9) + 4);
        const sdy = (rng() - 0.5) * (ry * 2.0 + 8);
        const sn = 6 + Math.floor(rng() * 3);
        const spoly = [];
        const sa0 = rng() * 6.283;
        for (let j = 0; j < sn; j++) {
          const ang = sa0 + (j / sn) * Math.PI * 2;
          const rad = 0.7 + rng() * 0.45;
          spoly.push({ x: Math.cos(ang) * rad, y: Math.sin(ang) * rad });
        }
        sats.push({ dx: sdx, dy: sdy, rx: srx, ry: sry, poly: spoly });
      }
      const vis0 = hash(i * 3.71 + 1.3, seed + 17.9) < 0.62;
      const per = 2.6 + rng() * 3.8;
      const onCh = 0.56 + rng() * 0.16;
      const ph = rng() * 6.283;
      const sp = 0.5 + rng() * 0.5;
      const vis = cycleVis(i, seed * 0.137 + 3.3, T, per, per + 2.5, onCh, vis0);
      const bobX = Math.sin(T * sp + ph) * 2.2;
      const bobY = Math.cos(T * sp * 0.8 + ph) * 1.6;
      // Тёмные островки — внутри листа (в сторону dir), светлые — снаружи.
      const sside = kind === 'dark' ? dir : -dir;
      const cy = yAt(ix) + sside * ((dBase + bobY + ry * 0.4) * (0.5 + 0.5 * vis));
      const isl = {
        kind: kind, x: ix + bobX, y: cy, rx: rx, ry: ry, poly: poly,
        dots: dots, sats: sats, vis: vis
      };
      islands.push(isl);
      if (kind === 'dark') {
        const sy = 0.35 + 0.65 * vis;
        let extMax = cy + ry * sy * 1.34 + 3;
        let extMin = cy - ry * sy * 1.34 - 3;
        for (const s of sats) {
          const seMax = cy + (s.dy + s.ry * 1.25) * sy + 3;
          const seMin = cy + (s.dy - s.ry * 1.25) * sy - 3;
          if (seMax > extMax) extMax = seMax;
          if (seMin < extMin) extMin = seMin;
        }
        if (extMax > insideMaxY) insideMaxY = extMax;
        if (extMin < insideMinY) insideMinY = extMin;
      }
    }

    // 3. Тёмные лоскуты, свисающие с шва внутрь светлого листа (рваные полосы).
    const lappets = [];
    const lrng = mulberry32(seed * 40503 + 61);
    const lapN = Math.max(3, Math.round(w / 300));
    for (let i = 0; i < lapN; i++) {
      const ax = (i + 0.18 + lrng() * 0.64) / lapN * w;
      const w0 = (3.5 + lrng() * 7) * sizeK;
      const L = (16 + Math.pow(lrng(), 1.3) * (amp * 0.62 + 16)) * (0.75 + 0.25 * sizeK);
      const skew = (lrng() - 0.5) * L * 0.85;
      const vis0 = lrng() < 0.72;
      const per = 3.4 + lrng() * 3.6;
      const ph = lrng() * 6.283;
      const sp = 0.7 + lrng() * 0.6;
      const vis = cycleVis(i + 101, seed * 0.271 + 9.1, T, per, per + 3.0, 0.7, vis0);
      const Lv = L * (0.3 + 0.7 * vis);
      const sw = Math.sin(T * sp + ph) * Lv * 0.1;
      const y0 = yAt(ax) + dir * 0.8;
      const tipX = ax + skew + sw;
      const tipY = y0 + dir * Lv;
      const wig = (hash(i, seed + 5.5) - 0.5) * w0 * 1.6;
      const lp = [
        { x: ax - w0 * 0.5, y: y0 },
        { x: ax - w0 * 0.46 + skew * 0.16, y: y0 + dir * Lv * 0.24 },
        { x: ax - w0 * 0.36 + skew * 0.56 + wig, y: y0 + dir * Lv * 0.6 },
        { x: tipX, y: tipY },
        { x: ax + w0 * 0.32 + skew * 0.5 - wig * 0.6, y: y0 + dir * Lv * 0.54 },
        { x: ax + w0 * 0.48 + skew * 0.18, y: y0 + dir * Lv * 0.22 },
        { x: ax + w0 * 0.5, y: y0 }
      ];
      lappets.push({ pts: lp, y0: y0, tipY: tipY, skew: skew, ax: ax, Lv: Lv, vis: vis });
      if (vis > 0.05) {
        let maxy = -1e9, miny = 1e9;
        for (const p of lp) {
          if (p.y > maxy) maxy = p.y;
          if (p.y < miny) miny = p.y;
        }
        if (maxy > insideMaxY) insideMaxY = maxy;
        if (miny < insideMinY) insideMinY = miny;
      }
    }

    return {
      pts: pts, xStart: xStart, xEnd: xEnd, step: step, baseY: cfg.baseY,
      yMax: yMax, yMin: yMin, insideMaxY: insideMaxY, insideMinY: insideMinY, yAt: yAt,
      islands: islands, lappets: lappets
    };
  }

  // Верхняя точка линии разрыва (2D-фолбэк) в каждом x-диапазоне.
  function seamRangeTops2D(geo, ranges) {
    if (!ranges) return null;
    const out = new Array(ranges.length);
    const pts = geo.pts;
    for (let r = 0; r < ranges.length; r++) {
      const rg = ranges[r];
      if (!rg) { out[r] = null; continue; }
      let top = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        if (pt.x >= rg[0] && pt.x <= rg[1] && pt.y < top) top = pt.y;
      }
      out[r] = top === Infinity ? null : top;
    }
    return out;
  }

  // Значение шва из массива seamF (seamN точек на всю ширину w) в точке x.
  function seamYFromSamples(seam, seamN, w, x) {
    const t = clamp01(x / Math.max(1, w)) * (seamN - 1);
    const i0 = Math.floor(t);
    const f = t - i0;
    const i1 = i0 + 1 < seamN ? i0 + 1 : seamN - 1;
    return seam[i0] + (seam[i1] - seam[i0]) * f;
  }

  // clip-path входящей сцены по точной рваной кромке: всё ниже линии getY(x),
  // до низа экрана. Пока кромка целиком ниже экрана — сцена скрыта; когда
  // кромка целиком ушла за верх — обрезка снимается ('').
  function buildRaggedClip(w, h, getY) {
    const full = Math.round((h + 400) * 2) / 2;
    const hidden = 'inset(' + full + 'px 0px 0px 0px)';
    if (!(w > 0) || !(h > 0)) return hidden;
    const n = Math.max(CLIP_MIN_PTS, Math.min(CLIP_MAX_PTS, Math.round(w / CLIP_STEP_PX) + 1));
    const ys = new Array(n);
    let minY = 1e9, maxY = -1e9;
    for (let j = 0; j < n; j++) {
      const x = (j / (n - 1)) * w;
      let y = getY(x);
      if (typeof y !== 'number' || !isFinite(y)) y = h + 40;
      if (y < 0) y = 0;
      else if (y > h) y = h;
      y = Math.round(y * 4) / 4;
      ys[j] = y;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (minY >= h) return hidden;
    if (maxY <= 0) return '';
    const parts = new Array(n + 2);
    for (let j = 0; j < n; j++) {
      const xp = ((j / (n - 1)) * 100).toFixed(3) + '%';
      parts[j] = xp + ' ' + ys[j] + 'px';
    }
    parts[n] = '100% 100%';
    parts[n + 1] = '0% 100%';
    return 'polygon(' + parts.join(',') + ')';
  }

  // ---------- Художник разрыва ----------
  // Никакой обводки контура: граница читается контрастом «светлый лист —
  // тёмный космос», а вдоль неё — крупинки, бахрома, лоскуты и островки.
  const VOID_A = (a) => 'rgba(8,6,24,' + a + ')';

  function tracePoly(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
  }

  function drawSpecks(ctx, bins, styles, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    for (let b = 0; b < bins.length; b++) {
      ctx.fillStyle = styles[b];
      ctx.fill(bins[b]);
    }
    ctx.restore();
  }

  // Один ragged-комок (островок или его спутник) в локальных координатах.
  function drawBlob(ctx, cx, cy, rx, ry, poly, kind, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
    ctx.closePath();
    const gr = ctx.createLinearGradient(0, -1, 0, 1);
    if (kind === 'dark') {
      gr.addColorStop(0, 'rgba(26,18,60,0.95)');
      gr.addColorStop(0.5, VOID_A(0.96));
      gr.addColorStop(1, 'rgba(12,9,34,0.92)');
    } else {
      gr.addColorStop(0, 'rgba(234,226,255,0.97)');
      gr.addColorStop(0.5, 'rgba(194,176,255,0.94)');
      gr.addColorStop(1, 'rgba(152,134,244,0.92)');
    }
    ctx.fillStyle = gr;
    ctx.fill();
    ctx.restore();
  }

  // Островки одного вида: 'dark' — обрывки старого космоса внутри светлого листа,
  // 'light' — кусочки нового пространства, висящие в тёмной части экрана.
  function drawIslands(ctx, c, kind) {
    for (const isl of c.geo.islands) {
      if (isl.kind !== kind) continue;
      const vis = isl.vis;
      if (vis <= 0.02) continue;
      const sx = 0.55 + 0.45 * vis;
      const sy = 0.35 + 0.65 * vis;
      const col = clamp01(vis);
      // Сначала мелкие спутники, потом сам островок.
      for (const s of isl.sats) {
        drawBlob(ctx, isl.x + s.dx * sx, isl.y + s.dy * sy, s.rx * sx, s.ry * sy, s.poly, kind, col * 0.95);
      }
      drawBlob(ctx, isl.x, isl.y, isl.rx * sx, isl.ry * sy, isl.poly, kind, col);

      // Крупинки внутри островка: белые звёздочки в тёмном, тёмная пыль в светлом.
      ctx.save();
      ctx.globalAlpha = clamp01(vis) * 0.9;
      ctx.fillStyle = kind === 'dark' ? 'rgba(255,255,255,0.92)' : 'rgba(14,10,38,0.5)';
      for (const d of isl.dots) {
        const rr = Math.max(0.45, d.r * (0.6 + 0.4 * vis) * (isl.rx > 22 ? 1 : 0.75));
        ctx.beginPath();
        ctx.arc(isl.x + d.x * isl.rx * sx, isl.y + d.y * isl.ry * sy, rr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Тёмные лоскуты, свисающие с шва в светлый лист.
  function drawLappets(ctx, c) {
    for (const lp of c.geo.lappets) {
      if (lp.vis <= 0.02) continue;
      ctx.save();
      ctx.globalAlpha = clamp01(lp.vis);
      const gr = ctx.createLinearGradient(0, lp.y0, 0, lp.tipY);
      gr.addColorStop(0, VOID_A(0.97));
      gr.addColorStop(0.55, 'rgba(14,10,38,0.95)');
      gr.addColorStop(1, 'rgba(26,18,62,0.9)');
      tracePoly(ctx, lp.pts);
      ctx.fillStyle = gr;
      ctx.fill();
      ctx.restore();
      if (lp.Lv > 26) {
        ctx.save();
        ctx.globalAlpha = clamp01(lp.vis) * 0.85;
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.beginPath();
        ctx.arc(lp.ax + lp.skew * 0.5, lp.y0 + c.dir * lp.Lv * 0.48, 1.05, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  // Светлые крупинки и короткие штрихи в тёмном пространстве над швом.
  function drawOutsideGrain(ctx, c) {
    const w = c.w, h = c.h, dir = c.dir, amp = c.amp, seed = c.seed;
    const yAt = c.geo.yAt;
    const rng = mulberry32(seed * 15485863 + 71);
    const bins = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    // Единый стиль звёзд: белые и бледно-голубые точки, как у body::after.
    const styles = [
      'rgba(255,255,255,0.95)', 'rgba(200,220,255,0.82)',
      'rgba(200,220,255,0.62)', 'rgba(255,255,255,0.5)'
    ];
    const band = amp * 1.5 + 50;
    const n = Math.min(260, Math.max(70, Math.round(w * 0.15)));
    for (let i = 0; i < n; i++) {
      const x = rng() * w;
      const d = 1 + Math.pow(rng(), 1.55) * band;
      if (rng() > 1 - (d / band) * 0.72) continue;
      const y = yAt(x) - dir * d;
      if (y < -6 || y > h + 6) continue;
      const pick = rng();
      const b = pick < 0.44 ? 0 : pick < 0.7 ? 1 : pick < 0.88 ? 2 : 3;
      if (rng() < 0.32) {
        bins[b].rect(x, y, 2 + rng() * 7, 0.7 + rng() * 0.9);
      } else {
        const r = 0.45 + Math.pow(rng(), 2.2) * 1.55;
        bins[b].moveTo(x + r, y);
        bins[b].arc(x, y, r, 0, 6.2832);
      }
    }
    drawSpecks(ctx, bins, styles, 1);
  }

  // Крупинки и крошка внутри светлого листа (тёмные — гуще у самой кромки).
  function drawInsideGrain(ctx, c) {
    const w = c.w, h = c.h, dir = c.dir, amp = c.amp, seed = c.seed;
    const yAt = c.geo.yAt;
    const rng = mulberry32(seed * 32452843 + 19);
    const darks = [new Path2D(), new Path2D()];
    const lights = [new Path2D(), new Path2D()];
    const band = amp * 1.35 + 44;
    const nd = Math.min(360, Math.max(95, Math.round(w * 0.24)));
    for (let i = 0; i < nd; i++) {
      const x = rng() * w;
      const d = 1 + Math.pow(rng(), 1.5) * band;
      if (rng() > 1 - (d / band) * 0.68) continue;
      const y = yAt(x) + dir * d;
      if (y < -6 || y > h + 6) continue;
      const b = rng() < 0.5 ? 0 : 1;
      if (rng() < 0.3) {
        darks[b].rect(x, y, 1 + rng() * 3.2, 0.8 + rng() * 1.1);
      } else {
        const r = 0.45 + Math.pow(rng(), 2.2) * 1.5;
        darks[b].moveTo(x + r, y);
        darks[b].arc(x, y, r, 0, 6.2832);
      }
    }
    const nc = Math.min(150, Math.max(40, Math.round(w * 0.09)));
    for (let i = 0; i < nc; i++) {
      const x = rng() * w;
      const y = yAt(x) + dir * (0.8 + rng() * 11);
      if (y < -6 || y > h + 6) continue;
      darks[0].rect(x, y, 0.9 + rng() * 2.6, 0.7 + rng() * 1.2);
    }
    const nl = Math.min(220, Math.max(55, Math.round(w * 0.14)));
    for (let i = 0; i < nl; i++) {
      const x = rng() * w;
      const d = 1 + Math.pow(rng(), 1.6) * band * 1.15;
      if (rng() > 1 - (d / band) * 0.6) continue;
      const y = yAt(x) + dir * d;
      if (y < -6 || y > h + 6) continue;
      const b = rng() < 0.55 ? 0 : 1;
      const r = 0.4 + Math.pow(rng(), 2.4) * 1.25;
      lights[b].moveTo(x + r, y);
      lights[b].arc(x, y, r, 0, 6.2832);
    }
    drawSpecks(ctx, darks, ['rgba(9,7,26,0.66)', 'rgba(9,7,26,0.4)'], 1);
    drawSpecks(ctx, lights, ['rgba(255,255,255,0.85)', 'rgba(200,220,255,0.72)'], 1);
  }

  // Бахрома (отключается константой FRINGE): тонкие рваные волокна, торчащие из
  // кромки. Внутрь светлого листа — тёмные, наружу в космос — светлые. Часть
  // волокон живёт циклами (появляется и исчезает), остальные тихо покачиваются.
  function drawFibers(ctx, c) {
    if (!FRINGE) return;
    const w = c.w, dir = c.dir, seed = c.seed, T = c.t || 0;
    const yAt = c.geo.yAt;
    const rng = mulberry32(seed * 49979687 + 23);
    const inBins = [new Path2D(), new Path2D()];
    const outBins = [new Path2D(), new Path2D()];
    const n = Math.round(w / 2.2);
    for (let i = 0; i < n; i++) {
      const r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng();
      const r5 = rng(), r6 = rng(), r7 = rng(), r8 = rng();
      if (r1 > 0.58) continue;
      const inside = r2 < 0.5;
      let len = inside ? 3 + Math.pow(r3, 1.7) * 18 : 2.5 + Math.pow(r3, 1.8) * 15;
      if (r4 < 0.07) len *= 1.8 + r5;
      if (i % 11 === 0) {
        const vis = cycleVis(i + 7, seed * 0.173 + 5.7, T, 2.2, 5.2, 0.55, (i % 22 === 0));
        if (vis < 0.05) continue;
        len *= 0.3 + 0.7 * vis;
      }
      const x = (i / n) * w + (r5 - 0.5) * 2.2;
      const side = inside ? dir : -dir;
      const y0 = yAt(x) + side * 0.6;
      const skew = (r6 - 0.5) * len * 1.1;
      const sway = Math.sin(T * (1.1 + r7 * 1.6) + i * 1.37) * len * 0.09;
      const tipX = x + skew + sway;
      const tipY = y0 + side * len;
      const bw = 0.8 + r7 * 1.2;
      const p = (inside ? inBins : outBins)[r8 < 0.5 ? 0 : 1];
      p.moveTo(x - bw, y0);
      p.lineTo(x - bw * 0.5 + skew * 0.4, y0 + side * len * 0.5);
      p.lineTo(tipX, tipY);
      p.lineTo(x + bw * 0.55 + skew * 0.45, y0 + side * len * 0.52);
      p.lineTo(x + bw, y0);
      p.closePath();
    }
    drawSpecks(ctx, inBins, ['rgba(10,8,28,0.82)', 'rgba(24,17,58,0.76)'], 1);
    drawSpecks(ctx, outBins, ['rgba(226,218,255,0.86)', 'rgba(170,152,250,0.8)'], 1);
  }

  // Полный разрыв:
  // cfg: { w,h,geo,amp,seed,dir,t,leakK, paintInner(ctx), postInner(ctx) }
  // dir = 1  → лист ниже шва (накатывается снизу вверх);
  // dir = -1 → лист выше шва (перевёрнутый разрыв подвала).
  function paintTear(ctx, cfg) {
    const w = cfg.w, h = cfg.h, geo = cfg.geo, dir = cfg.dir, AMP = cfg.amp;
    const seed = cfg.seed, T = cfg.t || 0;
    const leakK = cfg.leakK == null ? 1 : cfg.leakK;
    const baseY = geo.baseY;
    const c = { w: w, h: h, geo: geo, dir: dir, amp: AMP, seed: seed, t: T };

    // 1. Мягкий свет из прорехи на старый экран (снаружи листа, без контура).
    // Градиент привязан к самому дальнему краю шва, а не к базовой линии, —
    // иначе на глубоких выемках появлялся бы ровный горизонтальный стык.
    const outSpan = AMP * 1.6 + 80;
    const outStart = dir > 0 ? geo.yMax : geo.yMin;
    const oy2 = outStart - dir * outSpan;
    const og = ctx.createLinearGradient(0, outStart, 0, oy2);
    og.addColorStop(0, 'rgba(176,156,255,' + (0.13 * leakK).toFixed(3) + ')');
    og.addColorStop(0.35, 'rgba(139,92,246,' + (0.06 * leakK).toFixed(3) + ')');
    og.addColorStop(1, 'rgba(139,92,246,0)');
    if (cfg.overlay) {
      // В overlay-проходе эффекты лежат поверх входящей сцены, поэтому
      // наружный свет ограничиваем внешней стороной шва: иначе прямоугольник
      // градиента даёт ровную горизонтальную границу поверх контента.
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(geo.pts[0].x, geo.pts[0].y);
      for (let i = 1; i < geo.pts.length; i++) ctx.lineTo(geo.pts[i].x, geo.pts[i].y);
      const outFarY = dir > 0 ? -40 : h + 40;
      ctx.lineTo(geo.xEnd, outFarY);
      ctx.lineTo(geo.xStart, outFarY);
      ctx.closePath();
      ctx.clip();
      ctx.fillStyle = og;
      ctx.fillRect(0, Math.min(outStart, oy2), w, Math.abs(oy2 - outStart));
      ctx.restore();
    } else {
      ctx.fillStyle = og;
      ctx.fillRect(0, Math.min(outStart, oy2), w, Math.abs(oy2 - outStart));
    }

    // 2. Снаружи: светлые островки и светлые крупинки в темноте.
    drawIslands(ctx, c, 'light');
    drawOutsideGrain(ctx, c);

    // 3. Лист: заливаем всё по ту сторону шва и рисуем то, что внутри.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(geo.pts[0].x, geo.pts[0].y);
    for (let i = 1; i < geo.pts.length; i++) ctx.lineTo(geo.pts[i].x, geo.pts[i].y);
    const farY = dir > 0 ? h + 40 : -40;
    ctx.lineTo(geo.xEnd, farY);
    ctx.lineTo(geo.xStart, farY);
    ctx.closePath();
    ctx.clip();

    cfg.paintInner(ctx);

    // Свет, льющийся из прорехи внутрь листа (мягкая полоса, не линия).
    const span = AMP * 1.15 + 55;
    const ly2 = baseY + dir * span;
    const lg = ctx.createLinearGradient(0, baseY, 0, ly2);
    lg.addColorStop(0, 'rgba(216,202,255,' + (0.32 * leakK).toFixed(3) + ')');
    lg.addColorStop(0.18, 'rgba(168,148,255,' + (0.2 * leakK).toFixed(3) + ')');
    lg.addColorStop(0.5, 'rgba(112,92,240,' + (0.08 * leakK).toFixed(3) + ')');
    lg.addColorStop(1, 'rgba(112,92,240,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(0, 0, w, h);

    // Внутри листа: тёмные лоскуты, тёмные островки, крупинки и крошка.
    drawLappets(ctx, c);
    drawIslands(ctx, c, 'dark');
    drawInsideGrain(ctx, c);

    if (cfg.postInner) cfg.postInner(ctx);
    ctx.restore();

    // 4. Бахрома вдоль шва (если включена): тёмная — в листе, светлая — в космосе.
    drawFibers(ctx, c);
  }

  // ---------- Статичный фон листа (кэш по seed + размерам) ----------
  // Рисуется один раз в offscreen-canvas: цвет --slab, туманности, звёзды и
  // нижний фейд к цвету --slab (бесшовный стык с подвалом). Фон рисуется на
  // весь лист (w × height листа), а не на экран: так он привязан к листу и
  // скроллится вместе с содержимым. Длинная сторона ограничена BG_MAX_PX,
  // чтобы высокие листы (много работ, узкий экран) не съедали память и не
  // превышали лимит текстуры WebGL.
  const BG_MAX_PX = 4096;
  const bgCache = new Map();
  function bgScale(w, h, dpr) {
    return Math.min(dpr, BG_MAX_PX / Math.max(w, h, 1));
  }
  function buildBg(seed, w, h, dpr) {
    const sc = bgScale(w, h, dpr);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * sc));
    c.height = Math.max(1, Math.round(h * sc));
    const ctx = c.getContext('2d');
    if (!ctx) return c;
    ctx.setTransform(sc, 0, 0, sc, 0, 0);
    ctx.fillStyle = SLAB;
    ctx.fillRect(0, 0, w, h);

    glow(ctx, w * 0.14, h * 0.16, Math.max(560, w * 0.54), Math.max(420, h * 0.46), [
      [0, 'rgba(139, 92, 246, 0.44)'],
      [0.45, 'rgba(124, 92, 246, 0.16)'],
      [1, 'rgba(124, 92, 246, 0)']
    ]);
    glow(ctx, w * 0.92, h * 0.66, Math.max(460, w * 0.43), Math.max(360, h * 0.44), [
      [0, 'rgba(34, 211, 238, 0.25)'],
      [0.5, 'rgba(34, 211, 238, 0.09)'],
      [1, 'rgba(34, 211, 238, 0)']
    ]);
    glow(ctx, w * 0.58, h * 1.02, Math.max(440, w * 0.42), Math.max(320, h * 0.36), [
      [0, 'rgba(244, 114, 182, 0.19)'],
      [0.55, 'rgba(244, 114, 182, 0.06)'],
      [1, 'rgba(244, 114, 182, 0)']
    ]);
    glow(ctx, w * 0.5, h * 0.44, Math.max(420, w * 0.5), Math.max(300, h * 0.36), [
      [0, 'rgba(79, 70, 229, 0.2)'],
      [0.6, 'rgba(79, 70, 229, 0.06)'],
      [1, 'rgba(79, 70, 229, 0)']
    ]);

    // Звёзды листа — в том же стиле, что исходные звёзды body::after: мелкие
    // мягкие белые/бледно-голубые точки (радиус 1.0–1.6 px, радиальный
    // градиент от цвета к прозрачному). Плотность выше у верхней кромки листа
    // (со стороны портала) и спадает вглубь; позиции — чистый случайный
    // разброс без сеток, рядов и симметричных цепочек (rejection sampling).
    const rng = mulberry32(seed * 1000003 + 5);
    const candidates = Math.max(140, Math.min(1800, Math.round((w * h) / 2600)));
    for (let i = 0; i < candidates; i++) {
      const x = rng() * w;
      const y = rng() * h;
      const ty = clamp01(y / h);
      // У портала (верх листа) — максимум, вдали — примерно в 4–5 раз реже.
      const portalDensity = 0.14 + 0.52 * Math.pow(1 - ty, 2.1);
      const pick = rng();
      const rPick = rng();
      const aPick = rng();
      const tintPick = rng();
      if (pick > portalDensity) continue;
      const r = 1.0 + rPick * 0.6;
      const tint = STAR_TINTS[tintPick < 0.62 ? 0 : 1];
      const aBase = 0.42 + aPick * 0.4;
      const fadeBottom = clamp01((h - 24 - y) / 140);
      const a = aBase * fadeBottom;
      if (a <= 0.01) continue;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(' + tint.join(',') + ',' + a.toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(' + tint.join(',') + ',0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const fade = ctx.createLinearGradient(0, h - 150, 0, h - 22);
    fade.addColorStop(0, slabA(0));
    fade.addColorStop(1, slabA(1));
    ctx.fillStyle = fade;
    ctx.fillRect(0, h - 150, w, 150);
    return c;
  }
  function getBg(seed, w, h, dpr) {
    const key = seed + '|' + w + '|' + h + '|' + dpr;
    let c = bgCache.get(key);
    if (!c) {
      c = buildBg(seed, w, h, dpr);
      bgCache.set(key, c);
      if (bgCache.size > 16) {
        const first = bgCache.keys().next().value;
        bgCache.delete(first);
      }
    }
    return c;
  }

  // =====================================================================
  //  Реестр закреплённых сцен и порталов
  // =====================================================================
  const BASE_Z = 10;
  const ITEM_SEL = 'a[href], button, [role="button"], input, select, textarea, [tabindex]';

  let scenes = [];
  let portals = [];
  // Общий верхний overlay-холст эффектов кромки (один на страницу: активен
  // всегда только один портал). z-index = BASE_Z + 2i + 3 — поверх входящей
  // сцены i+1 и ниже следующей сцены i+2.
  let overlay = null;
  let totalScroll = 0;
  let curScroll = 0;
  let cursorReady = false;
  let inited = false;
  let rafId = 0;
  let idleTimer = 0;
  let lastTs = 0;
  let resizeTimer = 0;
  // Якорь последней реальной позиции скролла (обновляется в scroll-обработчике
  // и после каждой перестройки геометрии) и якорь, снятый в момент resize до
  // того, как handleResize/refresh пересоберут трек под новую высоту окна.
  let lastAnchor = null;
  let pendingAnchor = null;
  let pendingAnchorValid = false;
  let lastEventSig = '';
  let itemsDirty = false;
  let itemsTimer = 0;
  let mutationObs = null;
  let bhAppEl = null;
  // Отслеживаемые области (isSceneVisible(el)): для них tick пересчитывает
  // видимость по точной кромке порталов и шлёт cosmicedge:change, даже если
  // состояния самих сцен (revealed/left) не поменялись.
  const watchers = [];

  function rawScroll() {
    return window.pageYOffset || root.scrollTop || (document.body ? document.body.scrollTop : 0) || 0;
  }

  // Мгновенный скролл: на время вызова отключаем CSS scroll-behavior: smooth.
  function withAutoScroll(fn) {
    const prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    try { fn(); } finally { root.style.scrollBehavior = prev; }
  }

  function getBhApp() {
    if (!bhAppEl || !bhAppEl.isConnected) bhAppEl = document.getElementById('bh-app');
    return bhAppEl;
  }
  function bhFullscreenActive() {
    const bh = getBhApp();
    if (!bh) return false;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && (fsEl === bh || bh.contains(fsEl))) return true;
    return bh.classList.contains('is-pseudo-full');
  }

  // ---------- Сцены ----------
  function scanScenes() {
    const els = Array.prototype.slice.call(document.querySelectorAll('.scene'));
    scenes = els.map(function (el, index) {
      return {
        el: el,
        body: el.querySelector('.scene-body'),
        index: index,
        seed: Number(el.dataset.seed) || (index === 0 ? 1 : index * 7 + 3),
        bgEl: el.querySelector('canvas.scene-bg'),
        bgKey: el.dataset.bgKey || '',
        on: null,
        revealed: null,
        clip: null
      };
    });
    for (let k = 0; k < scenes.length; k++) {
      const s = scenes[k];
      s.el.classList.remove('is-on', 'is-revealed');
      if (s.body) s.body.style.clipPath = '';
    }
  }

  // Темы сцен: чётные (0, 2, 4…) тёмные, нечётные (1, 3, 5…) светлые.
  // У светлой сцены собственный canvas.scene-bg (копия фона из кэша), у
  // тёмной > 0 фона нет: под ней лежит done-кадр cover-портала.
  function prepareScenes() {
    for (let k = 0; k < scenes.length; k++) {
      const s = scenes[k];
      const light = (k % 2) === 1;
      s.el.classList.toggle('scene--light', light);
      s.el.classList.toggle('scene--dark', !light);
      s.el.style.zIndex = String(BASE_Z + 2 * k);
      if (!light) {
        if (s.bgEl && s.bgEl.parentNode) s.bgEl.parentNode.removeChild(s.bgEl);
        s.bgEl = null;
        s.bgKey = '';
        s.el.removeAttribute('data-bg-key');
        continue;
      }
      const w = s.el.clientWidth || view.w;
      const h = s.el.clientHeight || view.h;
      if (!w || !h) continue;
      const dpr = Math.min(window.devicePixelRatio || 1, dprCap());
      const key = s.seed + '|' + w + '|' + h + '|' + dpr;
      if (s.bgEl && s.bgEl.parentNode === s.el && s.bgKey === key) continue;
      const bg = getBg(s.seed, w, h, dpr);
      // Каждый раз новый элемент canvas: WebGL-движок перезагружает текстуру
      // при смене ссылки на источник (ensureBgTex), а старый уходит из DOM.
      const c = document.createElement('canvas');
      c.className = 'scene-bg';
      c.setAttribute('aria-hidden', 'true');
      c.width = bg.width;
      c.height = bg.height;
      const ctx = c.getContext('2d');
      if (ctx) ctx.drawImage(bg, 0, 0);
      if (s.bgEl && s.bgEl.parentNode) s.bgEl.parentNode.removeChild(s.bgEl);
      s.el.insertBefore(c, s.el.firstChild);
      s.bgEl = c;
      s.bgKey = key;
      s.el.dataset.bgKey = key;
    }
  }

  function sceneStateAt(k) {
    const P = Math.max(0, scenes.length - 1);
    const T = view.track || 1, H = view.pause || 0;
    const qPrev = k > 0 ? clamp01((curScroll - (k - 1) * (T + H)) / T) : 1;
    const qNext = k < P ? clamp01((curScroll - k * (T + H)) / T) : 0;
    const entered = k === 0 || qPrev > 0;
    const revealed = k === 0 || qPrev >= doneQ();
    const left = k < P && qNext >= doneQ();
    return { entered: entered, revealed: revealed, left: left, visible: revealed && !left, on: entered && !left };
  }

  function currentSceneIndex() {
    const P = Math.max(0, scenes.length - 1);
    if (P <= 0) return 0;
    const T = view.track || 1, H = view.pause || 0;
    for (let i = 0; i < P; i++) {
      const q = clamp01((curScroll - i * (T + H)) / T);
      if (q < doneQ()) return i;
    }
    return P;
  }

  // Входящая сцена k (k > 0) обрезается clip-path по рваной кромке портала k-1:
  // сверху виден портал/старая сцена, ниже кромки — содержимое новой сцены.
  // Контур (polygon по сэмплам шва) строит отрисовщик портала; inset по edgeT —
  // запасной вариант, пока контура ещё нет (портал не рисовался).
  function applySceneClip(sc, k) {
    if (!sc.body) return;
    let clip = '';
    if (k > 0) {
      const pp = portals[k - 1];
      if (pp) {
        const full = Math.round((view.h + 400) * 2) / 2;
        if (pp.q <= 0) {
          clip = 'inset(' + full + 'px 0px 0px 0px)';
        } else if (pp.done) {
          clip = '';
        } else if (typeof pp.raggedClip === 'string') {
          clip = pp.raggedClip;
        } else {
          let v = pp.edgeT;
          if (typeof v !== 'number' || !isFinite(v)) v = view.h + 400;
          if (v < 0) v = 0;
          if (v > view.h + 400) v = view.h + 400;
          v = Math.round(v * 2) / 2;
          clip = 'inset(' + v + 'px 0px 0px 0px)';
        }
      }
    }
    if (sc.clip !== clip) {
      sc.clip = clip;
      sc.body.style.clipPath = clip;
    }
  }

  function calmRange(k) {
    const P = Math.max(0, scenes.length - 1);
    const T = view.track || 1, H = view.pause || 0;
    if (P <= 0) return [0, 0];
    if (k <= 0) return [0, 0];
    if (k >= P) return [totalScroll, totalScroll];
    return [(k - 1) * (T + H) + T, k * (T + H)];
  }

  // Якорь позиции скролла при resize: «портал i с прогрессом q» или
  // «спокойная зона сцены k с долей f» в старой геометрии. Снимается до
  // measure()/layoutTrack(), чтобы при смене высоты окна или числа листов
  // works восстановить ту же точку перехода в новой геометрии, а не сбросить
  // скролл в начало спокойного диапазона.
  function captureAnchor(y) {
    const P = Math.max(0, scenes.length - 1);
    const T = view.track || 1, H = view.pause || 0;
    if (P <= 0) return null;
    if (!isFinite(y)) y = 0;
    y = Math.max(0, Math.min(totalScroll, y));
    for (let i = 0; i < P; i++) {
      const start = i * (T + H);
      // Каждый портал, кроме первого, начинается после паузы (T+H), поэтому
      // проверяем обе границы: иначе точка из паузы перед порталом i попала бы
      // в портал i с отрицательным q.
      if (y >= start && y < start + T) return { portal: true, i: i, q: clamp01((y - start) / T) };
    }
    for (let k = 1; k < P; k++) {
      const lo = (k - 1) * (T + H) + T;
      const hi = k * (T + H);
      if (y < hi) return { portal: false, k: k, f: hi > lo ? clamp01((y - lo) / (hi - lo)) : 0 };
    }
    return { portal: false, k: P, f: 0 };
  }

  // Перевод якоря в новую геометрию (после measure()/layoutTrack()).
  // oldP — прежнее число порталов (сцен минус одна): если листов стало
  // меньше, портал мог исчезнуть, тогда встаём в спокойную зону последнего
  // листа; подвал (k >= oldP) остаётся подвалом.
  function anchorToScroll(a, oldP) {
    const P = Math.max(0, scenes.length - 1);
    const T = view.track || 1, H = view.pause || 0;
    if (P <= 0 || !a) return 0;
    let y;
    if (a.portal) {
      y = a.i < P
        ? a.i * (T + H) + a.q * T
        : calmRange(Math.max(0, Math.min(a.i, P - 1)))[0];
    } else {
      let k;
      if (a.k <= 0) k = 0;
      else if (a.k >= oldP) k = P;
      else k = Math.min(a.k, P - 1);
      const lo = calmRange(k)[0];
      const hi = calmRange(k)[1];
      y = lo + a.f * (hi - lo);
    }
    return Math.max(0, Math.min(totalScroll, y));
  }

  // Запоминает якорь текущей позиции (для сохранения места при resize).
  function stashAnchor() {
    if (!inited) return;
    const y = rawScroll();
    const P = Math.max(0, scenes.length - 1);
    lastAnchor = { a: captureAnchor(y), p: P, y: y };
  }

  // Якорь для сохранения позиции при resize/пересборке: снятый в onResize
  // (до возможного сжатия scrollY браузером) или вычисленный по текущему скроллу.
  function takeResizeAnchor() {
    let a = null;
    if (pendingAnchorValid) {
      a = pendingAnchor;
    } else {
      const y = rawScroll();
      if (lastAnchor && lastAnchor.a && lastAnchor.y > y + 0.5) a = lastAnchor.a;
      else a = captureAnchor(y);
    }
    pendingAnchor = null;
    pendingAnchorValid = false;
    return a;
  }

  function resolveSceneIndex(scene) {
    const n = scenes.length;
    if (!n || scene === undefined || scene === null) return -1;
    if (typeof scene === 'number') {
      if (!isFinite(scene)) return -1;
      return Math.max(0, Math.min(n - 1, Math.round(scene)));
    }
    if (scene && scene.nodeType === 1) {
      for (let i = 0; i < n; i++) {
        if (scenes[i].el === scene || scenes[i].el.contains(scene)) return i;
      }
    }
    return -1;
  }

  function dispatchChange(cur, states) {
    if (typeof window.CustomEvent !== 'function') return;
    try {
      window.dispatchEvent(new CustomEvent('cosmicedge:change', {
        detail: { current: cur, scenes: states }
      }));
    } catch (e) {
      if (window.console) console.warn('[cosmic-edge] change event:', e);
    }
  }

  // ---------- Портал: канвас, размеры, движок ----------
  function fitPortal(p) {
    if (!fitCanvas(p.canvas)) return false;
    p.w = p.canvas.clientWidth;
    p.h = p.canvas.clientHeight;
    p.dpr = p.w ? p.canvas.width / p.w : 1;
    return true;
  }

  function ensurePortalSize(p) {
    if (p.w && p.h && p.canvas.width > 0 && p.canvas.height > 0) return true;
    if (!fitPortal(p)) return false;
    if (p.engine) { try { p.engine.reset(); } catch (e) {} }
    return true;
  }

  function ensurePortalEngine(p) {
    if (!p.engineTried) {
      p.engineTried = true;
      p.engine = makeEngine(p.canvas);
    }
    return p.engine;
  }

  // Overlay-холст: размеры/позиция как у обычного холста портала, но лежит
  // поверх входящей сцены. Lazy-движок и 2D-фолбэк используют один холст.
  function fitOverlay() {
    if (!overlay) return false;
    if (!fitCanvas(overlay.canvas)) return false;
    overlay.w = overlay.canvas.clientWidth;
    overlay.h = overlay.canvas.clientHeight;
    overlay.dpr = overlay.w ? overlay.canvas.width / overlay.w : 1;
    return overlay.w > 0 && overlay.h > 0;
  }

  function ensureOverlayEngine() {
    if (!overlay) return null;
    if (!overlay.engineTried) {
      overlay.engineTried = true;
      overlay.engine = makeEngine(overlay.canvas);
    }
    return overlay.engine;
  }

  function showOverlay(p) {
    if (!overlay || !fitOverlay()) return false;
    overlay.canvas.style.zIndex = String(BASE_Z + 2 * p.i + 3);
    overlay.canvas.style.visibility = 'visible';
    overlay.owner = p.i;
    return true;
  }

  // Начало 2D-слоя эффектов: тот же overlay-холст, но контекст Canvas 2D
  // (когда WebGL недоступен). Возвращает очищенный контекст в CSS-пикселях.
  function beginOverlay2D(p) {
    if (!overlay || overlay.engine) return null;
    // 2D-контекст создаём только когда WebGL действительно недоступен: иначе
    // canvas навсегда закрепится за 2D и WebGL-движок overlay не получит контекст.
    if (!overlay.ctx) overlay.ctx = overlay.canvas.getContext('2d');
    const c = overlay.ctx;
    if (!c || !showOverlay(p)) return null;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, overlay.canvas.width, overlay.canvas.height);
    c.setTransform(overlay.dpr, 0, 0, overlay.dpr, 0, 0);
    return c;
  }

  function clearOverlay() {
    if (!overlay) return;
    if (overlay.engine) {
      try { overlay.engine.clear(); } catch (e) {}
    } else if (overlay.ctx) {
      try {
        const c = overlay.ctx;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, overlay.canvas.width, overlay.canvas.height);
      } catch (e) {}
    }
    overlay.canvas.style.visibility = 'hidden';
    overlay.owner = -1;
  }

  function prepareOverlay() {
    if (!overlay) return;
    if (overlay.engine) { try { overlay.engine.reset(); } catch (e) {} }
    fitOverlay();
    clearOverlay();
  }

  function cleanupPortals() {
    if (itemsTimer) { clearTimeout(itemsTimer); itemsTimer = 0; }
    itemsDirty = false;
    if (mutationObs) { mutationObs.disconnect(); mutationObs = null; }
    for (let i = 0; i < portals.length; i++) {
      const p = portals[i];
      if (p.items) {
        for (let j = 0; j < p.items.length; j++) {
          if (p.itemPe[j] === 'none') {
            try { p.items[j].style.pointerEvents = ''; } catch (e) {}
          }
        }
      }
      if (p.engine) {
        try { p.engine.destroy(); } catch (e) {}
      }
      p.engine = null;
      if (p.canvas && p.canvas.parentNode) p.canvas.parentNode.removeChild(p.canvas);
    }
    portals = [];
    if (overlay) {
      if (overlay.engine) {
        try { overlay.engine.destroy(); } catch (e) {}
      }
      if (overlay.canvas && overlay.canvas.parentNode) overlay.canvas.parentNode.removeChild(overlay.canvas);
      overlay = null;
    }
  }

  function createPortals() {
    portals = [];
    overlay = null;
    const P = Math.max(0, scenes.length - 1);
    for (let i = 0; i < P; i++) {
      const canvas = document.createElement('canvas');
      canvas.className = 'portal-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.zIndex = String(BASE_Z + 2 * i + 1);
      (document.body || root).appendChild(canvas);
      const inScene = scenes[i + 1];
      portals.push({
        i: i,
        isCover: (i % 2) === 1,
        canvas: canvas,
        outScene: scenes[i],
        inScene: inScene,
        seed: inScene.seed || ((i + 1) * 7 + 3),
        engine: null,
        engineTried: false,
        w: 0, h: 0, dpr: 1,
        q: 0, p: 0, done: false, active: false,
        time: 0, lastKey: null, drawTs: 0, drawn2d: false,
        edgeT: view.h + 400, tops: null, raggedClip: null,
        edge: null, edgeN: 0, edgeW: 0,
        items: null, itemBlocked: [], itemPe: [], itemRects: null
      });
    }
    if (P > 0) {
      const oc = document.createElement('canvas');
      oc.className = 'portal-canvas portal-overlay';
      oc.setAttribute('aria-hidden', 'true');
      oc.style.visibility = 'hidden';
      (document.body || root).appendChild(oc);
      overlay = { canvas: oc, engine: null, engineTried: false, ctx: null, owner: -1, w: 0, h: 0, dpr: 1 };
    }
  }

  function preparePortals() {
    for (let i = 0; i < portals.length; i++) {
      const p = portals[i];
      if (p.engine) {
        try { p.engine.reset(); } catch (e) {}
      } else if (p.drawn2d) {
        const ctx = p.canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, p.canvas.width, p.canvas.height);
        }
      }
      fitPortal(p);
      p.lastKey = null;
      p.time = 0;
      p.drawTs = 0;
      p.drawn2d = false;
      p.edgeT = view.h + 400;
      p.tops = null;
      p.raggedClip = null;
      p.edge = null; p.edgeN = 0; p.edgeW = 0;
      p.itemRects = null;
      p.q = 0; p.p = 0; p.done = false; p.active = false;
    }
    prepareOverlay();
  }

  function layoutTrack() {
    const P = Math.max(0, scenes.length - 1);
    const T = view.track, H = view.pause;
    totalScroll = P > 0 ? P * T + (P - 1) * H : 0;
    root.style.setProperty('--portal-track', totalScroll + 'px');
    if (!document.querySelector('.portal-track')) {
      const wrap = document.querySelector('main') || document.body || root;
      const tr = document.createElement('div');
      tr.className = 'portal-track';
      tr.setAttribute('aria-hidden', 'true');
      wrap.appendChild(tr);
    }
  }

  // ---------- Элементы старой сцены: точечная блокировка кликов ----------
  function collectItems(rootEl) {
    if (!rootEl) return [];
    const nodes = rootEl.querySelectorAll(ITEM_SEL);
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.disabled) continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      out.push(el);
    }
    return out;
  }

  function sameItems(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function rescanPortalItems(p, force) {
    const next = collectItems(p.outScene ? p.outScene.el : null);
    if (!force && p.items && sameItems(p.items, next)) return false;
    if (p.items) {
      for (let i = 0; i < p.items.length; i++) {
        if (p.itemPe[i] === 'none') {
          try { p.items[i].style.pointerEvents = ''; } catch (e) {}
        }
      }
    }
    p.items = next;
    p.itemBlocked = new Array(next.length).fill(false);
    p.itemPe = new Array(next.length).fill('');
    p.itemRects = null;
    p.tops = null;
    p.lastKey = null;
    return true;
  }

  function portalItemRanges(p) {
    const n = p.items ? p.items.length : 0;
    if (!n) return null;
    const cr = p.canvas.getBoundingClientRect();
    const ranges = new Array(n);
    // Прямоугольники элементов снимаются один раз за кадр и переиспользуются
    // в updatePortalItems (иначе на каждом тике было по два замера на элемент).
    const rects = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = p.items[i].getBoundingClientRect();
      rects[i] = r;
      if (r.width <= 0 || r.height <= 0 || r.bottom <= cr.top || r.top >= cr.bottom || r.right <= cr.left || r.left >= cr.right) {
        ranges[i] = null;
        continue;
      }
      const x0 = Math.max(0, r.left - cr.left);
      const x1 = Math.min(p.w, r.right - cr.left);
      ranges[i] = x1 > x0 ? [x0, x1] : null;
    }
    p.itemRects = rects;
    return ranges;
  }

  function updatePortalItems(p, active) {
    const items = p.items;
    if (!items || !items.length) return;
    const tops = active ? p.tops : null;
    const aligned = !!(tops && tops.length === items.length);
    const clearPx = p.isCover ? FOOT_CLEAR_PX : ITEM_CLEAR_PX;
    const skipApp = !!getBhApp() && bhFullscreenActive();
    const bh = getBhApp();
    const cached = aligned ? p.itemRects : null;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let blocked = !!p.itemBlocked[i];
      const top = aligned ? tops[i] : null;
      if (!active || top == null) {
        blocked = false;
      } else {
        const r = cached && cached[i] ? cached[i] : item.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) blocked = false;
        else if (skipApp && bh && bh.contains(item)) blocked = false;
        else if (blocked) blocked = !(top > r.bottom + clearPx);
        else blocked = top <= r.bottom - ITEM_TOUCH_PX;
      }
      p.itemBlocked[i] = blocked;
      const pe = blocked ? 'none' : '';
      if (p.itemPe[i] !== pe) {
        p.itemPe[i] = pe;
        item.style.pointerEvents = pe;
      }
    }
  }

  function observeScenes() {
    if (mutationObs) { mutationObs.disconnect(); mutationObs = null; }
    if (!window.MutationObserver) return;
    mutationObs = new MutationObserver(function () {
      if (itemsTimer) return;
      itemsTimer = setTimeout(function () {
        itemsTimer = 0;
        itemsDirty = true;
        requestTick();
      }, 100);
    });
    for (let k = 0; k < scenes.length; k++) {
      if (scenes[k].body) mutationObs.observe(scenes[k].body, { childList: true, subtree: true });
    }
  }

  // ---------- Отрисовка кадров порталов ----------
  function clearPortalCanvas(p) {
    if (p.engine) {
      try { p.engine.clear(); } catch (e) {}
    } else if (p.drawn2d) {
      const ctx = p.canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, p.canvas.width, p.canvas.height);
      }
    }
    p.drawn2d = false;
  }

  function portalTurnBg(p) {
    const sc = p.inScene;
    if (sc && sc.bgEl && sc.bgEl.parentNode === sc.el) return sc.bgEl;
    return getBg(p.seed, p.w || view.w, p.h || view.h, p.dpr || 1);
  }

  // Точный clip-path по результату движка: edge (S = 0 с шумом rag), а если
  // его нет — грубый запасной контур seam. В 2D-фолбэке клип строится по geo.yAt.
  function clipFromResult(res, w, h) {
    if (!res) return null;
    if (res.edge && res.edgeN) {
      const arr = res.edge;
      return buildRaggedClip(w, h, function (x) {
        return seamYFromSamples(arr, res.edgeN, res.edgeW || w, x);
      });
    }
    if (res.seam && res.seamN) {
      const arr = res.seam;
      return buildRaggedClip(w, h, function (x) {
        return seamYFromSamples(arr, res.seamN, res.seamW || w, x);
      });
    }
    return null;
  }

  function fadeCanvas(ctx, w, h, alpha) {
    if (alpha >= 0.999) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(0,0,0,' + Math.max(0, alpha).toFixed(4) + ')';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Область под кромкой (фон листа/космоса) в 2D-фолбэке: точки шва + низ экрана.
  function traceBelowTear(ctx, geo, h) {
    ctx.beginPath();
    ctx.moveTo(geo.pts[0].x, geo.pts[0].y);
    for (let i = 1; i < geo.pts.length; i++) ctx.lineTo(geo.pts[i].x, geo.pts[i].y);
    ctx.lineTo(geo.xEnd, h + 40);
    ctx.lineTo(geo.xStart, h + 40);
    ctx.closePath();
  }

  // Туманности у кромки для 2D-фолбэка (без фона листа/космоса).
  function paintTearGlows(c, w, E, AMP, morphP, fadeK, dir) {
    const gA = (v) => 'rgba(139, 92, 246,' + (v * fadeK).toFixed(3) + ')';
    const gB = (v) => 'rgba(34, 211, 238,' + (v * fadeK).toFixed(3) + ')';
    const gC = (v) => 'rgba(244, 114, 182,' + (v * fadeK).toFixed(3) + ')';
    c.save();
    glow(c, w * (0.14 + 0.05 * morphP), E + dir * AMP * 0.35, Math.max(300, w * 0.34), AMP * 1.7 + 70, [
      [0, gA(0.34)], [0.55, gA(0.11)], [1, gA(0)]
    ]);
    glow(c, w * (0.84 - 0.06 * morphP), E + dir * AMP * 0.6, Math.max(260, w * 0.3), AMP * 1.5 + 60, [
      [0, gB(0.2)], [0.6, gB(0.06)], [1, gB(0)]
    ]);
    glow(c, w * (0.52 + 0.06 * (morphP - 0.5)), E + dir * AMP * 0.7, Math.max(220, w * 0.24), AMP * 1.4 + 48, [
      [0, gC(0.15)], [0.6, gC(0.05)], [1, gC(0)]
    ]);
    c.restore();
  }

  // Чётный портал (тёмная → светлая): drawTurn, uCover = 0.
  // Копия точной кромки портала (S = 0) для проверки покрытия области
  // симуляции в isSceneVisible: движок переиспользует свой буфер edgeF между
  // кадрами, поэтому храним собственную копию.
  function storePortalEdge(p, edge, n, w) {
    if (!edge || !n || !(w > 0)) {
      p.edge = null; p.edgeN = 0; p.edgeW = 0;
      return;
    }
    if (!p.edge || p.edge.length !== n) p.edge = new Float32Array(n);
    p.edge.set(edge);
    p.edgeN = n;
    p.edgeW = w;
  }
  function storePortalEdgeConst(p, w, y) {
    const n = Math.max(CLIP_MIN_PTS, Math.min(CLIP_MAX_PTS, Math.round(w / CLIP_STEP_PX) + 1));
    if (!p.edge || p.edge.length !== n) p.edge = new Float32Array(n);
    p.edge.fill(y);
    p.edgeN = n;
    p.edgeW = w;
  }
  function storePortalEdge2D(p, w, getY) {
    const n = Math.max(CLIP_MIN_PTS, Math.min(CLIP_MAX_PTS, Math.round(w / CLIP_STEP_PX) + 1));
    if (!p.edge || p.edge.length !== n) p.edge = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const x = (j / (n - 1)) * w;
      let y = getY(x);
      if (typeof y !== 'number' || !isFinite(y)) y = view.h + 400;
      p.edge[j] = y;
    }
    p.edgeN = n;
    p.edgeW = w;
  }

  function drawTurnActive(p, q, pr, dt) {
    const w = p.w, h = p.h, dpr = p.dpr;
    const reduce = reduceMotion;
    const T = reduce ? 0 : p.time;
    const E = (h + view.lead) - pr * (h + view.lead + view.reach);
    const bg = portalTurnBg(p);
    const ranges = portalItemRanges(p);
    const fadeIn = portalFadeIn(pr);
    const engine = ensurePortalEngine(p);
    if (engine) {
      const o = {
        w: w, h: h, dpr: dpr, seed: p.seed,
        bg: bg, bgTop: 0, bgH: h,
        q: q, p: pr, E: E, amp: view.amp, fadeIn: fadeIn,
        T: T, reduce: reduce, dt: dt || 16.7, ranges: ranges
      };
      // Фон листа — в обычный холст под входящей сценой, эффекты и обломки —
      // в общий overlay-холст поверх неё (z-index: BASE_Z + 2i + 3).
      const oe = ensureOverlayEngine();
      const split = !!oe && showOverlay(p);
      const res = engine.drawTurn(split ? Object.assign({}, o, { pass: 'base' }) : o);
      if (split) {
        const ovOpts = Object.assign({}, o, { pass: 'overlay', ranges: null });
        if (res && res.seamData) ovOpts.seamData = res.seamData;
        oe.drawTurn(ovOpts);
      }
      p.edgeT = res && typeof res.edgeT === 'number' && isFinite(res.edgeT) ? res.edgeT : h + 400;
      p.tops = res && res.rangeTops ? res.rangeTops : null;
      p.raggedClip = clipFromResult(res, w, h);
      storePortalEdge(p, res && res.edge, res && res.edgeN, (res && res.edgeW) || w);
      p.drawn2d = false;
      return;
    }

    const ctx = p.canvas.getContext('2d');
    if (!ctx) return;
    p.drawn2d = true;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const paintBg = function (c) {
      c.fillStyle = SLAB;
      c.fillRect(0, 0, w, h);
      c.drawImage(bg, 0, 0, w, h);
    };
    const fade = 1 - smoothstep(pr, 0.94, 0.995);
    if (fade <= 0.001) {
      if (overlay && overlay.owner === p.i) clearOverlay();
      paintBg(ctx);
      p.edgeT = -1e5;
      p.tops = null;
      p.raggedClip = '';
      storePortalEdgeConst(p, w, -1e5);
      return;
    }
    if (fadeIn <= 0.001) {
      if (overlay && overlay.owner === p.i) clearOverlay();
      ctx.clearRect(0, 0, w, h);
      p.edgeT = h + 400;
      p.tops = null;
      p.raggedClip = null;
      storePortalEdgeConst(p, w, h + 400);
      return;
    }
    const AMP = view.amp, SH = view.spike;
    const step = w > 760 ? 3 : 2.6;
    const geo = buildTear({
      w: w, baseY: E, amp: AMP, spike: SH, seed: p.seed, dir: 1, time: T, step: step
    });
    p.edgeT = geo.insideMaxY + 8;
    p.tops = seamRangeTops2D(geo, ranges);
    p.raggedClip = buildRaggedClip(w, h, geo.yAt);
    storePortalEdge2D(p, w, geo.yAt);
    const morphP = reduce ? 0.5 : pr;
    const octx = beginOverlay2D(p);
    if (!octx) {
      // Запасной вариант без overlay: весь разрыв на одном холсте под сценой.
      paintTear(ctx, {
        w: w, h: h, geo: geo, amp: AMP, seed: p.seed, dir: 1, t: T, leakK: fade,
        paintInner: function (c) {
          paintBg(c);
          paintTearGlows(c, w, E, AMP, morphP, fade, 1);
        }
      });
      fadeCanvas(ctx, w, h, fadeIn);
      return;
    }
    // 2D-фолбэк с overlay: под входящей сценой — только фон листа, эффекты
    // (туманности, лоскуты, островки, крупинки, бахрома) — поверх её контента.
    ctx.save();
    traceBelowTear(ctx, geo, h);
    ctx.clip();
    paintBg(ctx);
    ctx.restore();
    fadeCanvas(ctx, w, h, fadeIn);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintTear(octx, {
      w: w, h: h, geo: geo, amp: AMP, seed: p.seed, dir: 1, t: T, leakK: fade,
      overlay: true,
      paintInner: function (c) {
        paintTearGlows(c, w, E, AMP, morphP, fade, 1);
      }
    });
    fadeCanvas(octx, w, h, fadeIn);
  }

  // Нечётный портал (светлая → тёмная): drawFooter, uCover = 1.
  function drawCoverActive(p, q, pr, dt) {
    const w = p.w, h = p.h, dpr = p.dpr;
    const reduce = reduceMotion;
    const T = reduce ? 0 : p.time;
    const E = (h + view.lead) - pr * (h + view.lead + view.reach);
    const ranges = portalItemRanges(p);
    const fadeIn = portalFadeIn(pr);
    // Плавное затухание эффектов кромки, звёзд overlay и обломков к концу
    // прохода (как в drawTurn): к done остаётся чистый cosmicBg, поэтому
    // звёздное поле overlay гаснет постепенно, а не скачком в момент done.
    const fade = 1 - smoothstep(pr, 0.94, 0.995);
    const engine = ensurePortalEngine(p);
    if (engine) {
      const o = {
        w: w, h: h, dpr: dpr, seed: p.seed,
        bg: null, bgTop: 0, bgH: h,
        q: q, p: pr, E: E, amp: view.amp, fade: fade, fadeIn: fadeIn,
        T: T, reduce: reduce, dt: dt || 16.7,
        noteX0: 0, noteX1: 0, ranges: ranges
      };
      // Космос — в обычный холст над исходящим листом и под входящей сценой;
      // свет, крошка, звёзды и обломки — в overlay поверх входящей сцены.
      const oe = ensureOverlayEngine();
      const split = !!oe && showOverlay(p);
      const res = engine.drawFooter(split ? Object.assign({}, o, { pass: 'base' }) : o);
      if (split) {
        const ovOpts = Object.assign({}, o, { pass: 'overlay', ranges: null });
        if (res && res.seamData) ovOpts.seamData = res.seamData;
        oe.drawFooter(ovOpts);
      }
      p.edgeT = res && typeof res.edgeT === 'number' && isFinite(res.edgeT) ? res.edgeT : h + 400;
      p.tops = res && res.rangeTops ? res.rangeTops : null;
      p.raggedClip = clipFromResult(res, w, h);
      storePortalEdge(p, res && res.edge, res && res.edgeN, (res && res.edgeW) || w);
      p.drawn2d = false;
      return;
    }

    const ctx = p.canvas.getContext('2d');
    if (!ctx) return;
    p.drawn2d = true;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (fade <= 0.001) {
      if (overlay && overlay.owner === p.i) clearOverlay();
      paintCosmic2D(ctx, w, h);
      p.edgeT = -1e5;
      p.tops = null;
      p.raggedClip = '';
      storePortalEdgeConst(p, w, -1e5);
      return;
    }
    if (fadeIn <= 0.001) {
      if (overlay && overlay.owner === p.i) clearOverlay();
      ctx.clearRect(0, 0, w, h);
      p.edgeT = h + 400;
      p.tops = null;
      p.raggedClip = null;
      storePortalEdgeConst(p, w, h + 400);
      return;
    }
    const AMP = view.amp, SH = view.spike;
    const step = w > 760 ? 3 : 2.6;
    const geo = buildTear({
      w: w, baseY: E, amp: AMP, spike: SH, seed: p.seed, dir: -1, time: T, step: step
    });
    p.edgeT = geo.yMax + 8;
    p.tops = seamRangeTops2D(geo, ranges);
    p.raggedClip = buildRaggedClip(w, h, geo.yAt);
    storePortalEdge2D(p, w, geo.yAt);
    const morphP = reduce ? 0.5 : pr;
    const leakK = fade;

    const paintEffects = function (c, overlayPass) {
      paintTear(c, {
        w: w, h: h, geo: geo, amp: AMP, seed: p.seed, dir: -1, t: T, leakK: leakK,
        overlay: !!overlayPass,
        paintInner: function (x) {
          paintTearGlows(x, w, E, AMP, morphP, leakK, -1);
        }
      });
    };

    const octx = beginOverlay2D(p);
    if (!octx) {
      // Запасной вариант без overlay: космос и эффекты на одном холсте.
      ctx.save();
      traceBelowTear(ctx, geo, h);
      ctx.clip();
      paintCosmic2D(ctx, w, h);
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = fade;
      paintEffects(ctx);
      ctx.restore();
      fadeCanvas(ctx, w, h, fadeIn);
      return;
    }
    // 2D-фолбэк с overlay: непрозрачный космос — под входящей сценой, свет и
    // крошка у кромки — поверх её контента; эффекты гаснут вместе с fade.
    ctx.save();
    traceBelowTear(ctx, geo, h);
    ctx.clip();
    paintCosmic2D(ctx, w, h);
    ctx.restore();
    fadeCanvas(ctx, w, h, fadeIn);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintEffects(octx, true);
    fadeCanvas(octx, w, h, fadeIn * fade);
  }

  // Завершённый cover-портал: холст остаётся под входящей тёмной сценой её
  // фоном — чистый cosmicBg (fade = 0 гасит свет, звёзды и наложения).
  function drawCoverDone(p) {
    const w = p.w, h = p.h, dpr = p.dpr;
    const engine = ensurePortalEngine(p);
    if (engine) {
      engine.drawFooter({
        w: w, h: h, dpr: dpr, seed: p.seed,
        bg: null, bgTop: 0, bgH: h,
        q: 1, p: 1, E: -(view.reach + 3 * view.amp),
        amp: view.amp, cover: 1, fade: 0, fadeIn: 1,
        T: 0, reduce: true, dt: 16.7,
        noteX0: 0, noteX1: 0, ranges: null
      });
      p.drawn2d = false;
      return;
    }
    const ctx = p.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    paintCosmic2D(ctx, w, h);
    p.drawn2d = true;
  }

  function drawPortal(p, key, q, pr, done, active, dt) {
    if (!active) {
      // Overlay-слой принадлежит активному порталу: когда он завершился,
      // выключился или сбросился, эффекты поверх входящей сцены убираются.
      if (overlay && overlay.owner === p.i) clearOverlay();
      if (key === 'done') {
        if (p.isCover) {
          if (!ensurePortalSize(p)) return false;
          drawCoverDone(p);
        } else {
          clearPortalCanvas(p);
        }
        p.edgeT = -1e5;
        p.tops = null;
      } else {
        clearPortalCanvas(p);
        p.edgeT = (p.h || view.h) + 400;
        p.tops = null;
      }
      p.raggedClip = null;
      p.edge = null; p.edgeN = 0; p.edgeW = 0;
      return true;
    }
    if (!ensurePortalSize(p)) {
      if (overlay && overlay.owner === p.i) clearOverlay();
      p.edge = null; p.edgeN = 0; p.edgeW = 0;
      return false;
    }
    if (p.isCover) drawCoverActive(p, q, pr, dt);
    else drawTurnActive(p, q, pr, dt);
    return true;
  }

  // ---------- Главный тик: единый курсор скролла и все порталы ----------
  function requestTick() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
    if (rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  function tick(ts) {
    rafId = 0;
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
    const now = typeof ts === 'number' ? ts : performance.now();
    const dt = Math.min(60, Math.max(1, now - (lastTs || now - 16)));
    lastTs = now;

    const P = portals.length;
    const T = view.track || 1;
    const H = view.pause || 0;

    let raw = rawScroll();
    if (raw < 0) raw = 0;
    else if (raw > totalScroll) raw = totalScroll;

    if (!cursorReady) {
      curScroll = raw;
      cursorReady = true;
    }
    let needMore = false;
    let idleAnim = false;
    if (reduceMotion) {
      curScroll = raw;
    } else if (curScroll !== raw) {
      const kf = 1 - Math.exp(-dt / FOLLOW_TAU);
      curScroll += (raw - curScroll) * kf;
      if (Math.abs(raw - curScroll) < 0.3) curScroll = raw;
      else needMore = true;
    }
    if (curScroll < 0) curScroll = 0;
    else if (curScroll > totalScroll) curScroll = totalScroll;

    if (itemsDirty) {
      itemsDirty = false;
      for (let i = 0; i < P; i++) {
        const p = portals[i];
        if (p.items) rescanPortalItems(p, false);
      }
    }

    for (let i = 0; i < P; i++) {
      const p = portals[i];
      const s0 = i * (T + H);
      const q = clamp01((curScroll - s0) / T);
      const done = q >= doneQ();
      const pr = portalP(q);
      const active = pr > 0 && !done;
      p.q = q; p.p = pr; p.done = done; p.active = active;

      if (active && !p.items) rescanPortalItems(p, true);

      if (active && !reduceMotion) {
        p.time += dt / 1000;
      } else if (!active) {
        p.time = 0;
      }

      let key;
      if (pr <= 0) key = 'off';
      else if (done) key = 'done';
      else key = reduceMotion ? q.toFixed(4) : (q.toFixed(4) + '|' + Math.floor(p.time * 30));

      if (p.lastKey !== key) {
        let ddt = 16.7;
        if (active && !reduceMotion) {
          ddt = p.drawTs ? Math.min(60, Math.max(1, now - p.drawTs)) : 16.7;
        }
        const ok = drawPortal(p, key, q, pr, done, active, ddt);
        if (ok) {
          p.lastKey = key;
          if (active && !reduceMotion) p.drawTs = now;
          else p.drawTs = 0;
        }
      }
      if (active && !reduceMotion) { needMore = true; idleAnim = true; }
    }

    // Состояния сцен, их классы и обрезка входящих сцен
    const states = new Array(scenes.length);
    for (let k = 0; k < scenes.length; k++) {
      const sc = scenes[k];
      const st = sceneStateAt(k);
      if (sc.on !== st.on) {
        sc.on = st.on;
        sc.el.classList.toggle('is-on', st.on);
      }
      if (sc.revealed !== st.revealed) {
        sc.revealed = st.revealed;
        sc.el.classList.toggle('is-revealed', st.revealed);
      }
      applySceneClip(sc, k);
      states[k] = {
        index: k, el: sc.el,
        visible: st.visible, revealed: st.revealed,
        entered: st.entered, left: st.left, on: st.on
      };
    }
    const cur = currentSceneIndex();

    for (let i = 0; i < P; i++) {
      const p = portals[i];
      updatePortalItems(p, p.active);
    }

    // Видимость отслеживаемых областей: пауза игры зависит от того, накрыта ли
    // область симуляции целиком, а не от состояния всего листа сцены.
    let watchChanged = false;
    for (let wq = 0; wq < watchers.length; wq++) {
      const wt = watchers[wq];
      const before = wt.hidden;
      const sc = scenes[wt.idx];
      let hidden;
      if (!wt.el || !wt.el.isConnected || !sc || !(sc.el === wt.el || sc.el.contains(wt.el))) {
        hidden = false;
      } else {
        hidden = targetHiddenAt(wt.idx, targetBox(wt.el), before);
      }
      if (hidden !== before) {
        wt.hidden = hidden;
        watchChanged = true;
      }
    }

    let sig = 'c' + cur + ':' + scenes.length;
    for (let k = 0; k < states.length; k++) {
      const st = states[k];
      sig += '|' + (st.visible ? '1' : '0') + (st.revealed ? '1' : '0') + (st.entered ? '1' : '0') + (st.left ? '1' : '0') + (st.on ? '1' : '0');
    }
    if (sig !== lastEventSig || watchChanged) {
      lastEventSig = sig;
      dispatchChange(cur, states);
    }

    if (needMore) requestTick();
    else if (idleAnim) {
      // В покое (скролл не движется, инерции нет) активный портал всё равно
      // рисует ~30 кадров/с. Не крутим requestAnimationFrame на 60 Гц впустую:
      // следующий тик планируем через 1/30 с, а любой внешний тик (скролл,
      // resize) сбрасывает таймер и идёт с обычной частотой кадров.
      idleTimer = setTimeout(function () {
        idleTimer = 0;
        if (!rafId) rafId = requestAnimationFrame(tick);
      }, 32);
    }
  }

  // ---------- Видимость области сцены (автопауза игры) ----------
  // Портал p хранит точную кромку (S = 0) в p.edge: отсчёт x = j/(n-1) * p.edgeW
  // в CSS-px холста, y — экранная высота. Выше кромки видна исходящая сцена
  // p.i, ниже — входящая p.i+1 (лист у turn, тёмный космос у cover).
  // Область элемента (getBoundingClientRect) задана в тех же координатах окна:
  // холст портала закреплён в левом верхнем углу (position: fixed; inset: 0).
  const FULL_BOX = { x0: 0, x1: 0, top: 0, bottom: 0 };
  function targetBox(el) {
    FULL_BOX.x0 = 0; FULL_BOX.x1 = view.w; FULL_BOX.top = 0; FULL_BOX.bottom = view.h;
    if (!el) return FULL_BOX;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return FULL_BOX;
    const x0 = Math.max(0, Math.min(view.w, r.left));
    const x1 = Math.max(0, Math.min(view.w, r.right));
    const top = Math.max(0, Math.min(view.h, r.top));
    const bottom = Math.max(0, Math.min(view.h, r.bottom));
    if (!(x1 > x0) || !(bottom > top)) return FULL_BOX;
    return { x0: x0, x1: x1, top: top, bottom: bottom };
  }

  function portalEdgeBounds(p, x0, x1) {
    const arr = p.edge, n = p.edgeN, ew = p.edgeW;
    if (!arr || !n || !(ew > 0)) return null;
    const last = n - 1;
    let a = Math.floor((x0 / ew) * last);
    let b = Math.ceil((x1 / ew) * last);
    if (a < 0) a = 0; else if (a > last) a = last;
    if (b < 0) b = 0; else if (b > last) b = last;
    if (b < a) b = a;
    let min = Infinity, max = -Infinity;
    for (let j = a; j <= b; j++) {
      const y = arr[j];
      if (y < min) min = y;
      if (y > max) max = y;
    }
    return min <= max ? { min: min, max: max } : null;
  }

  // Предыдущий портал (входящая сцена видна ниже кромки) накрыл область box
  // целиком, когда кромка ушла ниже её низа: minEdge >= bottom.
  // Следующий портал (исходящая сцена видна выше кромки) накрыл область
  // целиком, когда кромка ушла выше её верха: maxEdge <= top.
  // Гистерезис: скрыть — с запасом PAUSE_HIDE_PX, показать — с запасом
  // PAUSE_SHOW_PX, чтобы «дыхание» рваной кромки не дёргало паузу.
  function prevPortalCovers(p, box, wasHidden) {
    if (!p) return false;
    if (p.done) return false;
    if (!p.active) return true;
    const b = portalEdgeBounds(p, box.x0, box.x1);
    if (!b) return wasHidden == null ? true : !!wasHidden;
    if (wasHidden === true) return !(b.min <= box.bottom - PAUSE_SHOW_PX);
    if (wasHidden === false) return b.min >= box.bottom + PAUSE_HIDE_PX;
    return b.min >= box.bottom;
  }
  function nextPortalCovers(p, box, wasHidden) {
    if (!p) return false;
    if (p.done) return true;
    if (!p.active) return false;
    const b = portalEdgeBounds(p, box.x0, box.x1);
    if (!b) return wasHidden == null ? false : !!wasHidden;
    if (wasHidden === true) return !(b.max >= box.top + PAUSE_SHOW_PX);
    if (wasHidden === false) return b.max <= box.top - PAUSE_HIDE_PX;
    return b.max <= box.top;
  }
  function targetHiddenAt(idx, box, wasHidden) {
    const prev = idx > 0 ? portals[idx - 1] : null;
    const next = idx < portals.length ? portals[idx] : null;
    return prevPortalCovers(prev, box, wasHidden) || nextPortalCovers(next, box, wasHidden);
  }
  function findOrCreateWatcher(el, idx) {
    for (let i = 0; i < watchers.length; i++) {
      if (watchers[i].el === el) { watchers[i].idx = idx; return watchers[i]; }
    }
    const wt = { el: el, idx: idx, hidden: null };
    watchers.push(wt);
    if (watchers.length > 16) watchers.shift();
    return wt;
  }

  // ---------- Публичный API ----------
  // isSceneVisible(number) — вся сцена целиком; isSceneVisible(el) — область
  // элемента внутри сцены: видима, пока ни один соседний портал не накрыл её
  // полностью (область #bh-app важна для автопаузы симуляции, а не весь лист).
  function isSceneVisible(target) {
    const n = scenes.length;
    if (!n) return true;
    let idx = -1, el = null;
    if (typeof target === 'number') {
      if (target >= 0 && target < n) idx = Math.floor(target);
      else return true;
    } else if (target && target.nodeType === 1) {
      for (let i = 0; i < n; i++) {
        if (scenes[i].el === target || scenes[i].el.contains(target)) { idx = i; break; }
      }
      if (idx < 0) return true;
      el = target;
    } else {
      return true;
    }
    if (!el) {
      return !targetHiddenAt(idx, targetBox(null), null);
    }
    const wt = findOrCreateWatcher(el, idx);
    const hidden = targetHiddenAt(idx, targetBox(el), wt.hidden);
    wt.hidden = hidden;
    return !hidden;
  }

  function scrollToScene(scene, opts) {
    const k = resolveSceneIndex(scene);
    if (k < 0) return;
    const P = Math.max(0, scenes.length - 1);
    const kk = Math.max(0, Math.min(P, k));
    const T = view.track || 1, H = view.pause || 0;
    let y = 0;
    if (kk <= 0) y = 0;
    else if (kk >= P) y = totalScroll;
    else y = (kk - 1) * (T + H) + T;
    y = Math.max(0, Math.min(totalScroll, y));
    const smooth = !!(opts && opts.smooth) && !reduceMotion;
    if (smooth) {
      try {
        window.scrollTo({ top: y, left: 0, behavior: 'smooth' });
        requestTick();
        return;
      } catch (e) { /* старые браузеры — мгновенно */ }
    }
    withAutoScroll(function () { window.scrollTo(0, y); });
    curScroll = rawScroll();
    cursorReady = true;
    stashAnchor();
    requestTick();
  }

  function refresh(opts) {
    opts = opts || {};
    const hasScene = opts.scene !== undefined && opts.scene !== null;
    const first = !inited;
    const preserve = !!opts.preserve && !first;
    const oldP = Math.max(0, scenes.length - 1);
    const anchor = preserve ? takeResizeAnchor() : null;

    cleanupPortals();
    scanScenes();
    measure();
    prepareScenes();
    createPortals();
    layoutTrack();
    preparePortals();
    observeScenes();

    if (anchor) {
      const y = anchorToScroll(anchor, oldP);
      withAutoScroll(function () { window.scrollTo(0, y); });
      curScroll = rawScroll();
      cursorReady = true;
    } else if (hasScene) {
      const k = resolveSceneIndex(opts.scene);
      if (k >= 0) {
        const lo = calmRange(k)[0];
        const hi = calmRange(k)[1];
        const raw = rawScroll();
        if (raw < lo - 0.5 || raw > hi + 0.5) {
          withAutoScroll(function () { window.scrollTo(0, Math.max(0, Math.min(totalScroll, lo))); });
        }
      }
      curScroll = rawScroll();
      cursorReady = true;
    } else if (first || !cursorReady) {
      curScroll = rawScroll();
      cursorReady = true;
    } else {
      if (curScroll < 0) curScroll = 0;
      else if (curScroll > totalScroll) curScroll = totalScroll;
    }

    inited = true;
    stashAnchor();
    lastTs = 0;
    tick(performance.now());
  }

  // ---------- Ресайз и reduced-motion ----------
  function handleResize() {
    resizeTimer = 0;
    const w = window.innerWidth || root.clientWidth || 1;
    const h = layoutHeight();
    // Скрытие/появление панели Chrome на телефоне меняет только innerHeight,
    // а ширина и высота раскладки (100lvh) остаются прежними — не resize.
    if (w === view.w && h === view.h) {
      pendingAnchor = null;
      pendingAnchorValid = false;
      return;
    }
    const oldP = Math.max(0, scenes.length - 1);
    const anchor = takeResizeAnchor();
    bgCache.clear();
    measure();
    prepareScenes();
    layoutTrack();
    preparePortals();
    const y = anchorToScroll(anchor, oldP);
    withAutoScroll(function () { window.scrollTo(0, y); });
    curScroll = rawScroll();
    cursorReady = true;
    stashAnchor();
    lastTs = 0;
    tick(performance.now());
  }

  function onResize() {
    // Снимаем якорь сразу в обработчике resize: при увеличении окна браузер
    // может сжать scrollY под старую высоту трека ещё до нашей перестройки
    // (например, в подвале), а scroll-событие после resize перезапишет
    // lastAnchor сжатым значением.
    if (inited && !pendingAnchorValid) {
      const w = window.innerWidth || root.clientWidth || 1;
      const h = layoutHeight();
      if (w !== view.w || h !== view.h) {
        const y = rawScroll();
        if (lastAnchor && lastAnchor.a && lastAnchor.y > y + 0.5) pendingAnchor = lastAnchor.a;
        else pendingAnchor = captureAnchor(y);
        pendingAnchorValid = true;
      }
    }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(handleResize, 120);
  }

  function onScroll() {
    stashAnchor();
    requestTick();
  }

  function onReduceChange(e) {
    reduceMotion = e.matches;
    for (let i = 0; i < portals.length; i++) {
      const p = portals[i];
      if (p.engine) { try { p.engine.reset(); } catch (err) {} }
      p.lastKey = null;
      p.time = 0;
      p.drawTs = 0;
    }
    lastTs = 0;
    tick(performance.now());
  }

  window.CosmicEdge = {
    refresh: refresh,
    currentScene: function () { return currentSceneIndex(); },
    isSceneVisible: isSceneVisible,
    scrollToScene: scrollToScene
  };

  if (reduceQuery.addEventListener) reduceQuery.addEventListener('change', onReduceChange);
  else if (reduceQuery.addListener) reduceQuery.addListener(onReduceChange);

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('load', requestTick);
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', requestTick);
  document.addEventListener('webkitfullscreenchange', requestTick);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(requestTick).catch(function () {});
  }

  refresh({});
})();
