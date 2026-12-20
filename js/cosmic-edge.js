// Космическое «перелистывание страниц»: разрыв пространства.
//
// `.turn` (герой или заголовок страницы) прилипает к экрану. В самом начале
// скролла гаснет его содержимое (аватарка/текст), и одновременно снизу уже
// плавно проявляется портал: сначала слабый свет и кромка у нижнего края, затем
// из-за низа экрана поднимается светлое «новое пространство» (лист), а старый
// тёмный экран сверху остаётся рваным краем: это не контур, не неон и не гора,
// а прорезь в пространстве — крупные тёмные языки свисают в светлый лист, между
// ними в тьму бьют узкие световые трещины, по кромке рассыпана крошка, а в
// темноту отлетают обломки старого космоса со звёздами и светлые осколки
// нового. Свет идёт из прорехи: тонкая горячая кромка, мягкая полоса внутрь
// листа и общее зарево на тёмную сторону (по сглаженной линии, чтобы не
// подсвечивать каждый зубец).
//
// Пока разрыв виден, он живёт и без скролла: языки и трещины дышат и
// перестраиваются, осколки и крошка рождаются у кромки, летят, вращаются и
// исчезают — портал живёт своей жизнью (idle-анимация, ~30 fps в покое).
//
// Основной рисовальщик — WebGL-движок js/cloth-tear.js (window.ClothTear):
// линия разрыва считается на CPU (волна + рвань + языки/трещины + мелкие
// зазубрины) и уходит в шейдер текстурой, лист/свет/крошка и осколки рисуются
// шейдерами. Если WebGL недоступен, create() вернёт null и ниже сработает
// упрощённый 2D-художник (buildTear/paintTear).
//
// Содержимое листа (.sheet-body) уже движется в обычном потоке поверх
// turn-canvas, но обрезается по нижней точке разрыва (clip-path). Поэтому
// заголовки и карточки появляются из-под кромки сразу, как только она их
// проходит, а не после полного завершения перелистывания. Когда разрыв уходит
// за верх, turn прячется, а лист показывает тот же фон и то же содержимое без
// обрезки — стык бесшовный.
//
// Низ страницы — зеркальный разлом: лист замирает у нижнего края окна, пока
// скроллится спейсер .foot-track, а canvas.footer-edge в закреплённом подвале
// (на время прохода подвал поднимается поверх main) тем же таймлайном двигает
// линию снизу вверх: сверху остаётся лист с содержимым (холст там прозрачен),
// а непрозрачная тёмная сторона — космос подвала — накрывает лист по рваной
// кромке без всякой прямой обрезки. Строка подвала проявляется только после
// того, как кромка прошла выше неё по всей ширине строки.
//
// prefers-reduced-motion: без инерции и idle-анимации; разрыв рисуется
// детерминированной статикой (T = 0).
(function () {
  'use strict';

  const turnEl = document.querySelector('.turn');
  const turnCanvas = turnEl ? turnEl.querySelector('canvas.turn-canvas') : null;
  const sheetEls = Array.from(document.querySelectorAll('.sheet'));
  const footerCanvas = document.querySelector('canvas.footer-edge');
  if (!turnCanvas && !sheetEls.length && !footerCanvas) return;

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

  // ---------- Размеры: высота экрана, размах кромки и длина перелистывания ----------
  const view = { w: 1, h: 1, amp: 90, spike: 76, lead: 140, reach: 230, track: 1350 };
  let sheetsDirty = true;
  let footGeomCache = null;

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
    // листом, как .sheet-bg).
    view.reach = view.amp + view.spike + 26;
    // Стартовый запас хода за нижний край: с ним портал начинает проявляться
    // (слабый свет и кромка у низа экрана) ещё до того, как контент погас.
    view.lead = Math.round(view.amp * 1.25);
    // Сколько скролла занимает весь проход (включая вступление INTRO).
    view.track = Math.round(h * 1.5);
    root.style.setProperty('--vh', h + 'px');
    root.style.setProperty('--turn-track', view.track + 'px');
    root.style.setProperty('--foot-track', view.track + 'px');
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
  // Движки создаются лениво: на старте страницы не тратим время на компиляцию
  // двух WebGL-программ и текстуры звёзд. Первый вызов происходит, когда
  // портал реально появляется в кадре, либо заранее в простое (scheduleWarmup).
  let turnEngine = null;
  let turnEngineTried = false;
  let footerEngine = null;
  let footerEngineTried = false;
  function getTurnEngine() {
    if (!turnEngineTried) {
      turnEngineTried = true;
      turnEngine = makeEngine(turnCanvas);
    }
    return turnEngine;
  }
  function getFooterEngine() {
    if (!footerEngineTried) {
      footerEngineTried = true;
      footerEngine = makeEngine(footerCanvas);
    }
    return footerEngine;
  }

  // Прогрев движков после загрузки страницы, в простое: сначала верхний
  // портал, затем подвал — чтобы первый скролл к разрыву не подвисал на
  // компиляции шейдеров, а сама загрузка не блокировалась.
  let warmScheduled = false;
  function scheduleWarmup() {
    if (warmScheduled) return;
    warmScheduled = true;
    const idle = typeof window.requestIdleCallback === 'function'
      ? (fn) => window.requestIdleCallback(fn, { timeout: 1800 })
      : (fn) => setTimeout(fn, 320);
    idle(() => {
      getTurnEngine();
      idle(() => {
        getFooterEngine();
      });
    });
  }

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
    ctx.fillStyle = og;
    ctx.fillRect(0, Math.min(outStart, oy2), w, Math.abs(oy2 - outStart));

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
      if (bgCache.size > 4) {
        const first = bgCache.keys().next().value;
        bgCache.delete(first);
      }
    }
    return c;
  }

  // ---------- Состояние перелистывания и листов ----------
  const turn = turnCanvas ? {
    el: turnEl,
    canvas: turnCanvas,
    seed: Number(turnCanvas.dataset.seed) || 1,
    w: 0, h: 0, dpr: 1,
    q: 0, time: 0, ready: false, lastKey: null, done: false,
    drawTs: 0, drawn2d: false,
    edgeT: 1e5,
    // Интерактивные элементы старого экрана (кнопки TikTok/Steam и т.п.):
    // клики по ним выключаются только когда кромка портала доползла до них.
    items: Array.from(turnEl.querySelectorAll('a[href], button, [role="button"], input, select, textarea, [tabindex]'))
      .filter(function (el) { return !el.disabled && el.getAttribute('aria-hidden') !== 'true'; }),
    itemBlocked: [],
    itemPe: [],
    tops: null
  } : null;

  const sheets = sheetEls.map((el) => {
    const canvas = el.querySelector('canvas.sheet-bg');
    if (!canvas) return null;
    return {
      el: el,
      canvas: canvas,
      body: el.querySelector('.sheet-body'),
      seed: Number(canvas.dataset.seed) || 1,
      w: 0, h: 0, dpr: 1, bodyDocTop: 0,
      revealed: false, rising: false, clip: '',
      footRising: false, footDone: false, footPin: false
    };
  }).filter(Boolean);

  // Нижний разлом: видимые над кромкой элементы листа должны оставаться
  // кликабельными, а накрытые подвалом — нет. seamTop — верхняя точка шва;
  // если низ элемента ниже неё, кромка уже могла его накрыть.
  const sheetItemBlocked = new WeakMap();
  const bhAppEl = document.getElementById('bh-app');
  let sheetPtrActive = false;
  function bhFullscreenActive() {
    if (!bhAppEl) return false;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && (fsEl === bhAppEl || bhAppEl.contains(fsEl))) return true;
    return bhAppEl.classList.contains('is-pseudo-full');
  }
  function updateSheetItems(seamTop, footEdge) {
    if (!sheetPtrActive && !footEdge) return;
    const sel = '.sheet-body a[href], .sheet-body button, .sheet-body [role="button"], .sheet-body input, .sheet-body select, .sheet-body textarea, .sheet-body [tabindex]';
    const skipApp = !!bhAppEl && bhFullscreenActive();
    for (const s of sheets) {
      if (!s.body) continue;
      const nodes = s.el.querySelectorAll(sel);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const wasBlocked = sheetItemBlocked.get(node) === true;
        // Нативный fullscreen оставляет #bh-app внутри .sheet-body: кромка
        // подвала не должна блокировать его кнопки в полноэкранном режиме.
        const inFullscreenApp = skipApp && bhAppEl.contains(node);
        let blocked = false;
        if (!inFullscreenApp && footEdge && s.revealed && !node.disabled && node.getAttribute('aria-hidden') !== 'true') {
          const r = node.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            if (wasBlocked) blocked = !(r.bottom + FOOT_CLEAR_PX < seamTop);
            else blocked = r.bottom > seamTop;
          }
        }
        sheetItemBlocked.set(node, blocked);
        const pe = blocked ? 'none' : '';
        if (node.style.pointerEvents !== pe) node.style.pointerEvents = pe;
      }
    }
    sheetPtrActive = !!footEdge;
  }

  const footTrack = document.querySelector('.foot-track');
  const footerEl = document.querySelector('.site-footer');
  const footer = footerCanvas ? {
    el: footerEl,
    canvas: footerCanvas,
    noteEl: footerEl ? footerEl.querySelector('.footer-inner') : null,
    seed: Number(footerCanvas.dataset.seed) || 1,
    w: 0, h: 0, dpr: 1,
    q: 0, time: 0, ready: false, lastKey: null, drawTs: 0, drawn2d: false,
    seamTop: 1e5, seamNote: 1e5, live: false,
    noteVal: 0, noteReady: false, noteOp: ''
  } : null;

  function prepareTurn() {
    if (!turn) return;
    if (!fitCanvas(turn.canvas)) return;
    turn.w = turn.canvas.clientWidth;
    turn.h = turn.canvas.clientHeight;
    turn.dpr = turn.canvas.width / turn.w;
    turn.lastKey = null;
    turn.drawTs = 0;
    if (turnEngine) turnEngine.reset();
  }

  // Сцена листа занимает весь .sheet (canvas.sheet-bg — absolute inset 0),
  // поэтому фон строится на размеры листа и растягивается по нему; пиксели
  // ограничены BG_MAX_PX так же, как у исходного фона.
  function prepareSheets() {
    for (const s of sheets) {
      const w = s.canvas.clientWidth;
      const h = s.canvas.clientHeight;
      if (!w || !h) continue;
      const dpr = Math.min(window.devicePixelRatio || 1, dprCap());
      const bg = getBg(s.seed, w, h, dpr);
      if (s.canvas.width !== bg.width || s.canvas.height !== bg.height) {
        s.canvas.width = bg.width;
        s.canvas.height = bg.height;
      }
      s.w = w;
      s.h = h;
      s.dpr = s.canvas.width / w;
      s.bg = bg;
      if (s.body) s.bodyDocTop = docTop(s.body);
      const ctx = s.canvas.getContext('2d');
      if (!ctx) continue;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
      ctx.drawImage(bg, 0, 0);
    }
    // Размеры листа изменились — кэш геометрии нижнего прохода больше не верен.
    footGeomCache = null;
    sheetsDirty = false;
    if (turn) turn.lastKey = null;
    if (footer) footer.lastKey = null;
  }

  function prepareFooter() {
    if (!footer) return;
    if (!fitCanvas(footer.canvas)) return;
    footer.w = footer.canvas.clientWidth;
    footer.h = footer.canvas.clientHeight;
    footer.dpr = footer.canvas.width / footer.w;
    footer.lastKey = null;
    footer.drawTs = 0;
    if (footerEngine) footerEngine.reset();
  }

  // Документная верхняя граница элемента (без учёта sticky-сдвига).
  function docTop(el) {
    let y = 0, node = el;
    while (node) {
      y += node.offsetTop || 0;
      node = node.offsetParent;
    }
    return y;
  }

  // Геометрия нижнего прохода: pinY — момент, когда лист в обычном потоке
  // стоит низом ровно по низу окна (начало нижнего разрыва), span — сколько
  // скролла осталось до конца документа (высота .foot-track). Документные
  // координаты не зависят от scrollY, поэтому считаем один раз до следующей
  // смены размеров/раскладки (см. prepareSheets).
  function footGeometry(sY) {
    const s = sheets[0];
    if (!s) return null;
    if (!footGeomCache) {
      const bottom = footTrack
        ? footTrack.getBoundingClientRect().top + sY
        : docTop(s.el) + s.el.offsetHeight;
      const doc = document.documentElement;
      const docH = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
      const maxScroll = Math.max(0, docH - view.h);
      const pinY = bottom - view.h;
      const span = maxScroll - pinY;
      footGeomCache = { pinY: pinY, span: span > 0 ? span : 0, maxScroll: maxScroll };
    }
    return footGeomCache;
  }

  // Фон листа в координатах закреплённого холста подвала (он лежит в (0,0)
  // вьюпорта): тот же лист, что и .sheet-bg, с тем же верхом и высотой.
  function footerBgPlace() {
    const s = sheets[0];
    if (!s || !s.bg) return null;
    const sr = s.el.getBoundingClientRect();
    return { bg: s.bg, top: sr.top, h: s.h };
  }

  // Положение фона листа в координатах холста перехода: фон принадлежит листу
  // (верх листа на экране + высота листа), поэтому в turn-canvas он рисуется
  // ровно там же, где окажется .sheet-bg после раскрытия, и движется вместе
  // с содержимым листа — без «сползания» по карточкам.
  function sheetBgPlace(t) {
    const s = sheets[0];
    if (!s || !s.bg) return null;
    const cr = t.canvas.getBoundingClientRect();
    const sr = s.el.getBoundingClientRect();
    return { bg: s.bg, top: sr.top - cr.top, h: s.h };
  }

  // X-диапазоны интерактивных элементов старого экрана в координатах холста
  // (canvas.turn-canvas занимает весь экран: .turn sticky top 0). null — элемент
  // вне кадра или нулевого размера.
  function turnItemRanges(t) {
    const n = t.items ? t.items.length : 0;
    if (!n) return null;
    const ranges = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = t.items[i].getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.right <= 0 || r.left >= t.w) { ranges[i] = null; continue; }
      const x0 = r.left < 0 ? 0 : r.left;
      const x1 = r.right > t.w ? t.w : r.right;
      ranges[i] = x1 > x0 ? [x0, x1] : null;
    }
    return ranges;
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

  // Полный кадр перелистывания при прогрессе q, времени idle-анимации time и
  // реальном времени кадра dt (мс); WebGL-движок получает всё это одним вызовом.
  // q = 0 — старый экран; с q ≈ PORTAL_START гаснет контент и одновременно
  // снизу плавно проявляется портал (fadeIn 0..1 за PORTAL_FADE_IN доли p);
  // q = 1 — разрыв ушёл за верх, виден чистый фон листа.
  function drawTurn(t, q, time, dt) {
    const w = t.w, h = t.h, dpr = t.dpr;
    const done = q >= doneQ();
    const p = portalP(q);
    // Портал вне кадра (ещё не начался или уже ушёл за верх): движок не
    // создаём — только гасим прошлый кадр, если он уже был нарисован.
    if (done || p <= 0) {
      if (turnEngine) {
        turnEngine.clear();
      } else if (t.drawn2d) {
        const ctx = t.canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, t.canvas.width, t.canvas.height);
        }
      }
      t.drawn2d = false;
      t.edgeT = done ? -1e5 : h + 400;
      t.tops = null;
      return;
    }

    const place = sheetBgPlace(t);
    const bg = place ? place.bg : getBg(t.seed, t.w, t.h, t.dpr);
    const bgTop = place ? place.top : 0;
    const bgH = place ? place.h : t.h;
    const ranges = turnItemRanges(t);

    // Движок создаётся лениво — только когда портал реально виден в кадре.
    const engine = getTurnEngine();
    if (engine) {
      const reduce = reduceMotion;
      // От низа экрана со стартовым запасом lead (портал уже чуть входит в кадр,
      // пока проявляется) до верха с запасом reach (шов полностью уходит за верх).
      const E = (h + view.lead) - p * (h + view.lead + view.reach);
      const res = engine.drawTurn({
        w: w, h: h, dpr: dpr, seed: t.seed,
        bg: bg, bgTop: bgTop, bgH: bgH,
        q: q, p: p, E: E, amp: view.amp, fadeIn: portalFadeIn(p),
        T: reduce ? 0 : time, reduce: reduce,
        dt: dt || 16.7, ranges: ranges
      });
      t.edgeT = res.edgeT;
      t.tops = res.rangeTops || null;
      t.drawn2d = false;
      return;
    }
    const ctx = t.canvas.getContext('2d');
    if (!ctx) return;
    const AMP = view.amp, SH = view.spike;
    t.drawn2d = true;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Фон листа в координатах листа (то же место, что и у .sheet-bg).
    const paintBg = function (c) {
      c.fillStyle = SLAB;
      c.fillRect(0, 0, w, h);
      c.save();
      c.beginPath();
      c.rect(0, bgTop, w, bgH);
      c.clip();
      c.drawImage(bg, 0, bgTop, w, bgH);
      c.restore();
    };

    // Свет из прорехи гаснет на последних процентах пути (p 0.94..0.995) —
    // как в WebGL-движке, чтобы стык с .sheet-bg был без скачка.
    const fade = 1 - smoothstep(p, 0.94, 0.995);
    if (fade <= 0.001) {
      paintBg(ctx);
      t.edgeT = -1e5;
      t.tops = null;
      return;
    }
    // В начале скролла портал проявляется плавно (как uFadeIn в WebGL-шейдере).
    const fadeIn = portalFadeIn(p);
    if (fadeIn <= 0.001) {
      t.edgeT = h + 400;
      t.tops = null;
      return;
    }

    const reduce = reduceMotion;
    const T = reduce ? 0 : time;
    // Базовая линия идёт от «чуть ниже низа» (со стартовым запасом lead) до
    // «чуть выше верха» (с запасом reach).
    const E = (h + view.lead) - p * (h + view.lead + view.reach);
    const step = w > 760 ? 3 : 2.6;
    const geo = buildTear({
      w: w, baseY: E, amp: AMP, spike: SH, seed: t.seed, dir: 1, time: T, step: step
    });
    // Самая нижняя точка всего, что нарисовано внутри листа: по ней обрезается
    // содержимое .sheet-body, чтобы карточки не наезжали на разрыв и лоскуты.
    t.edgeT = geo.insideMaxY + 8;
    t.tops = seamRangeTops2D(geo, ranges);
    const morphP = reduce ? 0.5 : p;

    paintTear(ctx, {
      w: w, h: h, geo: geo, amp: AMP, seed: t.seed, dir: 1, t: T, leakK: fade,
      paintInner: function (c) {
        paintBg(c);
        // Туманности нового пространства у самого разрыва (гаснут вместе с ним).
        const gA = (v) => 'rgba(139, 92, 246,' + (v * fade).toFixed(3) + ')';
        const gB = (v) => 'rgba(34, 211, 238,' + (v * fade).toFixed(3) + ')';
        const gC = (v) => 'rgba(244, 114, 182,' + (v * fade).toFixed(3) + ')';
        c.save();
        glow(c, w * (0.14 + 0.05 * morphP), E + AMP * 0.35, Math.max(300, w * 0.34), AMP * 1.7 + 70, [
          [0, gA(0.34)], [0.55, gA(0.11)], [1, gA(0)]
        ]);
        glow(c, w * (0.84 - 0.06 * morphP), E + AMP * 0.6, Math.max(260, w * 0.3), AMP * 1.5 + 60, [
          [0, gB(0.2)], [0.6, gB(0.06)], [1, gB(0)]
        ]);
        glow(c, w * (0.52 + 0.06 * (morphP - 0.5)), E + AMP * 0.7, Math.max(220, w * 0.24), AMP * 1.4 + 48, [
          [0, gC(0.15)], [0.6, gC(0.05)], [1, gC(0)]
        ]);
        c.restore();
      }
    });
    // Плавное проявление всего портала в начале скролла: умножаем альфу холста
    // на fadeIn (в canvas 2D нет глобального uniform, как uFadeIn в WebGL).
    if (fadeIn < 0.999) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(0,0,0,' + fadeIn.toFixed(4) + ')';
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  // ---------- Разрыв в подвале (лист → тёмный космос, перевёрнут) ----------
  // Тот же таймлайн, что у верхнего портала, но линия едет снизу вверх
  // (dir = -1): лист сверху, тёмный космос снизу. Холст лежит поверх листа:
  // непрозрачная тёмная сторона (космос подвала) накрывает лист по рваной
  // кромке, светлая сторона прозрачна — сквозь неё виден сам лист, а холст
  // добавляет поверх него только свет из прорехи, туманности и осколки.
  // seamTop — верхняя точка шва; seamNote — самая нижняя точка шва в пределах
  // ширины строки подвала (по ней JS проявляет текст, когда строка накрыта).
  function drawFooterFrame(f, q, time, dt) {
    if (!f || !f.w || !f.h) return;
    const w = f.w, h = f.h, dpr = f.dpr;
    const done = q >= doneQ();
    const p = portalP(q);
    if (done) {
      // Портал ушёл за верх, но подвал сохраняет его финальный космический
      // фон — ту же тьму, звёзды и свечения, что видны при кусочке портала.
      // Шов отодвинут за верх экрана, но свет прорехи не гасим (fade: 1):
      // иначе вместе с кромкой пропадает и звёздное поле тёмной стороны.
      const place = footerBgPlace();
      const bg = place ? place.bg : getBg(f.seed, f.w, f.h, f.dpr);
      const bgTop = place ? place.top : 0;
      const bgH = place ? place.h : f.h;
      const engine = getFooterEngine();
      if (engine) {
        engine.drawFooter({
          w: w, h: h, dpr: dpr, seed: f.seed,
          bg: bg, bgTop: bgTop, bgH: bgH,
          q: 1, p: 1, E: -view.reach,
          amp: view.amp, fade: 1, fadeIn: 1,
          T: 0, reduce: true, dt: 16.7,
          noteX0: 0, noteX1: 0
        });
        f.drawn2d = false;
      } else {
        const ctx = f.canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          paintCosmic2D(ctx, w, h);
          f.drawn2d = true;
        }
      }
      f.seamTop = -1e5;
      f.seamNote = -1e5;
      return;
    }
    // Вне кадра нижний движок тоже не создаём — только гасим прошлый кадр.
    if (p <= 0) {
      if (footerEngine) {
        footerEngine.clear();
      } else if (f.drawn2d) {
        const ctx = f.canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, f.canvas.width, f.canvas.height);
        }
      }
      f.drawn2d = false;
      f.seamTop = h + 400;
      f.seamNote = h + 400;
      return;
    }

    const place = footerBgPlace();
    const bg = place ? place.bg : getBg(f.seed, f.w, f.h, f.dpr);
    const bgTop = place ? place.top : 0;
    const bgH = place ? place.h : f.h;
    const nr = f.noteEl ? f.noteEl.getBoundingClientRect() : null;
    const nx0 = nr ? nr.left : 0;
    const nx1 = nr ? nr.right : w;

    // Движок создаётся лениво — только когда разрыв реально виден.
    const engine = getFooterEngine();
    if (engine) {
      const E = (h + view.lead) - p * (h + view.lead + view.reach);
      // Свет прорехи у нижнего разлома не гаснет при уходе шва за верх:
      // подвал должен сохранить звёзды и подсветку, как пока виден кусочек
      // портала, а не оставаться с пустым фоном после раскрытия.
      const fade = 1;
      const res = engine.drawFooter({
        w: w, h: h, dpr: dpr, seed: f.seed,
        bg: bg, bgTop: bgTop, bgH: bgH,
        q: q, p: p, E: E, amp: view.amp, fade: fade, fadeIn: portalFadeIn(p),
        T: reduceMotion ? 0 : time, reduce: reduceMotion,
        dt: dt || 16.7, noteX0: nx0, noteX1: nx1
      });
      f.seamTop = res && typeof res.seamTop === 'number' ? res.seamTop : -1e5;
      f.seamNote = res && typeof res.seamNote === 'number' ? res.seamNote : -1e5;
      f.drawn2d = false;
      return;
    }

    const ctx = f.canvas.getContext('2d');
    if (!ctx) return;
    f.drawn2d = true;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const fade = 1 - smoothstep(p, 0.94, 0.995);
    const fadeIn = portalFadeIn(p);
    const AMP = view.amp, SH = view.spike;
    const E = (h + view.lead) - p * (h + view.lead + view.reach);
    const step = w > 760 ? 3 : 2.6;
    const T = reduceMotion ? 0 : time;
    const geo = buildTear({
      w: w, baseY: E, amp: AMP, spike: SH, seed: f.seed, dir: -1, time: T, step: step
    });
    f.seamTop = geo.yMin;
    let noteY = geo.yMax;
    let noteFound = false;
    for (let i = 0; i < geo.pts.length; i++) {
      const pt = geo.pts[i];
      if (pt.x >= nx0 && pt.x <= nx1) {
        if (!noteFound || pt.y > noteY) noteY = pt.y;
        noteFound = true;
      }
    }
    f.seamNote = noteY;

    // 1. Непрозрачная тёмная сторона (низ, под швом) — космос подвала как у
    //    body; накрывает лист с содержимым по рваной кромке без clip-path.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(geo.pts[0].x, geo.pts[0].y);
    for (let i = 1; i < geo.pts.length; i++) ctx.lineTo(geo.pts[i].x, geo.pts[i].y);
    ctx.lineTo(geo.xEnd, h + 40);
    ctx.lineTo(geo.xStart, h + 40);
    ctx.closePath();
    ctx.clip();
    paintCosmic2D(ctx, w, h);
    ctx.restore();

    // 2. Светлая сторона (верх, лист) прозрачна: paintInner рисует только
    //    туманности у кромки поверх листа, не дублируя его фон.
    if (fade <= 0.001) return;
    const morphP = reduceMotion ? 0.5 : p;
    paintTear(ctx, {
      w: w, h: h, geo: geo, amp: AMP, seed: f.seed, dir: -1, t: T, leakK: fade,
      paintInner: function (c) {
        // Те же туманности у разрыва, что и в верхнем переходе, но зеркально:
        // для dir = -1 они лежат выше шва, в листе.
        const gA = (v) => 'rgba(139, 92, 246,' + (v * fade).toFixed(3) + ')';
        const gB = (v) => 'rgba(34, 211, 238,' + (v * fade).toFixed(3) + ')';
        const gC = (v) => 'rgba(244, 114, 182,' + (v * fade).toFixed(3) + ')';
        c.save();
        glow(c, w * (0.14 + 0.05 * morphP), E - AMP * 0.35, Math.max(300, w * 0.34), AMP * 1.7 + 70, [
          [0, gA(0.34)], [0.55, gA(0.11)], [1, gA(0)]
        ]);
        glow(c, w * (0.84 - 0.06 * morphP), E - AMP * 0.60, Math.max(260, w * 0.3), AMP * 1.5 + 60, [
          [0, gB(0.2)], [0.6, gB(0.06)], [1, gB(0)]
        ]);
        glow(c, w * (0.52 + 0.06 * (morphP - 0.5)), E - AMP * 0.70, Math.max(220, w * 0.24), AMP * 1.4 + 48, [
          [0, gC(0.15)], [0.6, gC(0.05)], [1, gC(0)]
        ]);
        c.restore();
      }
    });
    // Плавное проявление всего портала (как uFadeIn в WebGL-движке).
    if (fadeIn < 0.999) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(0,0,0,' + fadeIn.toFixed(4) + ')';
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  // ---------- Скролл: разрыв следует за скроллом с инерцией и живёт в покое ----------
  let rafId = 0;
  let lastTs = 0;
  let resizeTimer = 0;

  function setRising(flag) {
    for (const s of sheets) {
      if (s.rising === flag) continue;
      s.rising = flag;
      s.el.classList.toggle('is-rising', flag);
      if (!flag && s.body) {
        s.clip = '';
        s.body.style.clipPath = '';
      }
    }
  }

  // Обрезаем содержимое листа по нижней точке разрыва: всё, что выше неё,
  // ещё не показано, всё, что ниже — уже видно на листе.
  function updateClip(edgeT, sY) {
    for (const s of sheets) {
      if (!s.body) continue;
      // Верх .sheet-body в документных координатах кэширован в prepareSheets;
      // так в кадре нет принудительного layout-чтения getBoundingClientRect.
      const top = s.bodyDocTop ? s.bodyDocTop - sY : s.body.getBoundingClientRect().top;
      let clip = edgeT - top;
      if (clip < 0) clip = 0;
      const maxClip = (s.h || view.h) + 200;
      if (clip > maxClip) clip = maxClip;
      const v = Math.round(clip * 2) / 2;
      const val = 'inset(' + v + 'px 0px 0px 0px)';
      if (s.clip !== val) {
        s.clip = val;
        s.body.style.clipPath = val;
      }
    }
  }

  // Лист на нижнем проходе остаётся видимым (его накрывает холст подвала по
  // рваной кромке); is-foot-rising только выключает клики по листу.
  function setFootRising(flag) {
    for (const s of sheets) {
      if (s.footRising === flag) continue;
      s.footRising = flag;
      s.el.classList.toggle('is-foot-rising', flag);
    }
  }

  function setFootDone(flag) {
    for (const s of sheets) {
      if (s.footDone === flag) continue;
      s.footDone = flag;
      s.el.classList.toggle('is-foot-done', flag);
    }
  }

  // Нижний проход: с pinY (лист встал низом ровно по низу окна) лист замирает,
  // скролл едет по .foot-track дальше, а разлом поднимается по неподвижному
  // листу. Замирание — нативный CSS sticky (position: sticky) с отрицательным
  // top = view.h - высота листа: низ листа держится ровно по низу окна, пока
  // лист едет внутри main (вместе с .foot-track). Sticky считает композитор и
  // не отстаёт от скролла (JS-transform давал дёрганье на каждом кадре). Пока
  // normal-top выше pin-точки, sticky ничего не сдвигает, поэтому реверс
  // отпускает лист непрерывно, без гистерезиса.
  function setFootPin(flag) {
    for (const s of sheets) {
      if (s.footPin === flag) continue;
      s.footPin = flag;
      if (flag) {
        // Низ листа встаёт ровно по низу окна: top = -(высота листа - view.h).
        const h = s.el.getBoundingClientRect().height;
        s.el.style.setProperty('--foot-pin-top', (view.h - h).toFixed(2) + 'px');
      }
      s.el.classList.toggle('is-foot-pin', flag);
      if (!flag) s.el.style.removeProperty('--foot-pin-top');
    }
  }

  // Размер листа мог измениться без resize окна (загрузка работ, фильтры,
  // шрифты) — тогда пересобираем фон под новую высоту, чтобы он всегда
  // покрывал лист целиком и совпадал с turn-canvas.
  function syncSheetSizes() {
    sheetsDirty = false;
    for (const s of sheets) {
      if (!s.canvas.clientWidth) continue;
      if (s.w !== s.canvas.clientWidth || s.h !== s.canvas.clientHeight) {
        // Высота листа изменилась без resize окна (подгрузились работы,
        // шрифты, сменился фильтр). Пересобираем фон и сбрасываем кэш
        // геометрии нижнего прохода; pin-точку пересчитываем, если лист закреплён.
        prepareSheets();
        if (s.footPin) {
          const hh = s.el.getBoundingClientRect().height;
          s.el.style.setProperty('--foot-pin-top', (view.h - hh).toFixed(2) + 'px');
        }
        return;
      }
    }
  }

  function tick(ts) {
    rafId = 0;
    const now = typeof ts === 'number' ? ts : performance.now();
    const dt = Math.min(50, Math.max(1, now - (lastTs || now - 16)));
    lastTs = now;
    const D = view.track;
    const sY = window.pageYOffset || root.scrollTop || (document.body ? document.body.scrollTop : 0) || 0;
    let needMore = false;
    if (sheetsDirty || !window.ResizeObserver) syncSheetSizes();

    const footActivePrev = !!(footer && footer.ready && footer.q > 0);
    const rawTurnTarget = clamp01(sY / D);
    // При скролле вверх сначала доигрывает реверс нижнего разрыва: пока он не
    // закрылся, верхний портал удерживается в положении «done», чтобы два
    // разлома не накладывались друг на друга.
    let turnTarget = rawTurnTarget;
    if (footActivePrev && turnTarget < 1) turnTarget = 1;
    let turnDoneNow = true;

    if (turn && turn.w) {
      if (!turn.ready) {
        turn.q = turnTarget;
        turn.ready = true;
      } else if (reduceMotion) {
        turn.q = turnTarget;
      } else if (turn.q !== turnTarget) {
        // Экспоненциальное сглаживание: разрыв «плывёт» за скроллом и мягко догоняет.
        const k = 1 - Math.exp(-dt / FOLLOW_TAU);
        turn.q += (turnTarget - turn.q) * k;
        if (Math.abs(turnTarget - turn.q) < 0.0006) turn.q = turnTarget;
        else needMore = true;
      }

      const q = turn.q;
      const dq = doneQ();
      const done = q >= dq;
      turnDoneNow = done;
      const p = portalP(q);
      const edgeVisible = p > 0 && !done;

      // Idle-анимация: пока разрыв на экране и пользователь не скроллит, время
      // продолжает идти, и структура портала сама перестраивается.
      if (edgeVisible && !reduceMotion) {
        turn.time += dt / 1000;
        needMore = true;
      } else if (!edgeVisible) {
        turn.time = 0;
      }

      const frame = edgeVisible && !reduceMotion ? String(Math.floor(turn.time * 30)) : '';
      const key = done ? '1' : edgeVisible ? q.toFixed(4) + '|' + frame : 'off';
      if (turn.lastKey !== key) {
        turn.lastKey = key;
        // Реальное время между кадрами передаётся движку (dt, мс): в покое
        // кадры идут 30 раз в секунду, при скролле — каждый кадр.
        let ddt = 16.7;
        if (edgeVisible && !reduceMotion) {
          ddt = turn.drawTs ? Math.min(60, Math.max(1, now - turn.drawTs)) : 16.7;
          turn.drawTs = now;
        } else {
          turn.drawTs = 0;
        }
        drawTurn(turn, q, turn.time, ddt);
      }

      // Содержимое старого экрана не гаснет: аватарка и текст стоят на месте,
      // а кромка портала проходит по ним снизу вверх и накрывает листом — тот
      // же эффект, что у нижнего разлома, накрывающего лист подвалом. Клики по
      // кнопкам старого экрана выключаем не с началом появления портала, а
      // только когда его рваная кромка уже залезла на кнопку (верхняя точка
      // кромки в пределах кнопки поднялась выше её нижнего края); на реверсе
      // возвращаем клики, когда кромка опустилась ниже с запасом — иначе
      // «дыхание» языков на самой границе мигало бы кликабельностью.
      if (turn.items && turn.items.length) {
        const tops = turn.tops;
        for (let i = 0; i < turn.items.length; i++) {
          const item = turn.items[i];
          let blocked = !!turn.itemBlocked[i];
          const top = edgeVisible && tops ? tops[i] : null;
          if (!edgeVisible || top == null) {
            blocked = false;
          } else {
            const r = item.getBoundingClientRect();
            if (r.height <= 0) blocked = false;
            else if (blocked) blocked = !(top > r.bottom + ITEM_CLEAR_PX);
            else blocked = top <= r.bottom - ITEM_TOUCH_PX;
          }
          turn.itemBlocked[i] = blocked;
          const pe = blocked ? 'none' : '';
          if (turn.itemPe[i] !== pe) {
            turn.itemPe[i] = pe;
            item.style.pointerEvents = pe;
          }
        }
      }

      // Когда разрыв ушёл за верх: turn прячется, лист показывает тот же фон
      // и то же содержимое уже без обрезки.
      if (turn.done !== done) {
        turn.done = done;
        turn.el.classList.toggle('is-done', done);
        for (const s of sheets) {
          s.revealed = done;
          s.el.classList.toggle('is-revealed', done);
        }
      }
      if (done) {
        setRising(false);
      } else if (edgeVisible) {
        setRising(true);
        updateClip(turn.edgeT, sY);
      } else {
        setRising(false);
      }
    }

    // ---------- Нижний разрыв: лист → подвал ----------
    if (footer && footer.w) {
      const geom = footGeometry(sY);
      setFootPin(!!geom && geom.span > 0 && sY - geom.pinY > 0.5);
      let target = geom && geom.span > 0 ? clamp01((sY - geom.pinY) / geom.span) : 0;
      // Нижний проход не стартует, пока верхний портал не доиграл (при быстром
      // прыжке скролла вниз сначала завершается верхний разрыв).
      if (turn && turn.w && !turnDoneNow) target = 0;
      if (!footer.ready) {
        footer.q = target;
        footer.ready = true;
      } else if (reduceMotion) {
        footer.q = target;
      } else if (footer.q !== target) {
        const k = 1 - Math.exp(-dt / FOLLOW_TAU);
        footer.q += (target - footer.q) * k;
        if (Math.abs(target - footer.q) < 0.0006) footer.q = target;
        else needMore = true;
      }

      const qF = footer.q;
      const doneF = qF >= doneQ();
      const pF = portalP(qF);
      const footEdge = pF > 0 && !doneF;
      if (footEdge && !reduceMotion) {
        footer.time += dt / 1000;
        needMore = true;
      } else if (!footEdge) {
        footer.time = 0;
      }

      const frameF = footEdge && !reduceMotion ? String(Math.floor(footer.time * 30)) : '';
      const keyF = doneF ? 'done' : qF <= 0 ? 'off' : footEdge ? qF.toFixed(4) + '|' + frameF : 'pre';
      if (footer.lastKey !== keyF) {
        footer.lastKey = keyF;
        let ddt = 16.7;
        if (footEdge && !reduceMotion) {
          ddt = footer.drawTs ? Math.min(60, Math.max(1, now - footer.drawTs)) : 16.7;
          footer.drawTs = now;
        } else {
          footer.drawTs = 0;
        }
        drawFooterFrame(footer, qF, footer.time, ddt);
      }

      const live = qF > 0;
      if (footer.live !== live) {
        footer.live = live;
        if (footer.el) footer.el.classList.toggle('is-live', live);
      }
      if (doneF) {
        setFootDone(true);
        setFootRising(false);
      } else if (footEdge) {
        setFootDone(false);
        setFootRising(true);
      } else {
        setFootDone(false);
        setFootRising(false);
      }
      updateSheetItems(footer.seamTop, footEdge);

      // Строка подвала проявляется только когда тёмная сторона разлома
      // накрыла её по всей ширине: самая нижняя точка шва в пределах строки
      // поднялась выше её верха. На реверсе так же плавно гаснет.
      if (footer.noteEl) {
        if (qF <= 0) {
          footer.noteVal = 0;
          footer.noteReady = false;
        } else {
          let noteTarget = 0;
          if (doneF) {
            noteTarget = 1;
          } else if (footEdge) {
            const nr = footer.noteEl.getBoundingClientRect();
            noteTarget = 1 - smoothstep(footer.seamNote, nr.top - 46, nr.top - 16);
          }
          if (!footer.noteReady || reduceMotion) {
            footer.noteVal = noteTarget;
            footer.noteReady = true;
          } else if (footer.noteVal !== noteTarget) {
            const kn = 1 - Math.exp(-dt / FOLLOW_TAU);
            footer.noteVal += (noteTarget - footer.noteVal) * kn;
            if (Math.abs(noteTarget - footer.noteVal) < 0.002) footer.noteVal = noteTarget;
            else needMore = true;
          }
        }
        const no = footer.noteVal <= 0.002 ? '0' : footer.noteVal >= 0.998 ? '1' : footer.noteVal.toFixed(3);
        if (footer.noteOp !== no) {
          footer.noteOp = no;
          footer.noteEl.style.opacity = no;
        }
      }

      // Нижний разрыв только что закрылся на реверсе — будим верхний портал,
      // который всё это время удерживался в done.
      if (footer.q <= 0 && turn && turn.w && turn.q !== rawTurnTarget) needMore = true;
    }

    if (needMore) requestTick();
  }

  function requestTick() {
    if (rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const w = window.innerWidth || root.clientWidth || 1;
      // На телефоне раскладка считается по максимальной высоте (100lvh),
      // поэтому скрытие/появление панели браузера (меняется только высота
      // окна) не пересобирает фоны и холсты. Поворот/смена ширины
      // применяются как обычно.
      if (isHandheld() && w === view.w) return;
      bgCache.clear();
      measure();
      prepareTurn();
      prepareSheets();
      prepareFooter();
      // Размер окна/листа изменился — пересчитываем pin-точку с нуля.
      setFootPin(false);
      tick();
    }, 120);
  }

  function onReduceChange(e) {
    reduceMotion = e.matches;
    if (turnEngine) turnEngine.reset();
    if (turn) { turn.lastKey = null; turn.time = 0; turn.drawTs = 0; }
    if (footerEngine) footerEngine.reset();
    if (footer) { footer.lastKey = null; footer.time = 0; footer.drawTs = 0; }
    requestTick();
  }
  if (reduceQuery.addEventListener) reduceQuery.addEventListener('change', onReduceChange);
  else if (reduceQuery.addListener) reduceQuery.addListener(onReduceChange);

  measure();
  prepareTurn();
  prepareSheets();
  prepareFooter();
  tick();

  window.addEventListener('scroll', requestTick, { passive: true });
  window.addEventListener('load', requestTick);
  window.addEventListener('resize', onResize);
  // Нативный fullscreen не меняет скролл, но #bh-app остаётся внутри
  // .sheet-body — пересчитываем блокировку кнопок листа под кромкой подвала,
  // чтобы в полноэкранном режиме они не теряли клики (и возвращали их на выходе).
  document.addEventListener('fullscreenchange', requestTick);
  document.addEventListener('webkitfullscreenchange', requestTick);
  if (document.readyState === 'complete') scheduleWarmup();
  else window.addEventListener('load', scheduleWarmup, { once: true });
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      sheetsDirty = true;
      requestTick();
    });
    for (const s of sheets) ro.observe(s.el);
  }
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(requestTick).catch(() => {});
  }
})();



