// Карта Галактики (этап 2): наклонная 2.5D-спираль Млечного Пути на 2D-canvas.
// Vanilla IIFE без сборки и внешних ресурсов. Слои (фон, гало, диск, балдж,
// пыль, ближние звёзды) рисуются с параллаксом; спираль медленно вращается и
// замирает на hover / focus / drag (и при prefers-reduced-motion). Маркеры
// «Чёрная дыра — вы здесь» и «Солнечная система» — DOM-кнопки, которые модуль
// двигает по проекции. Видимостью, фокусом и паузой симуляции управляет js/game.js.
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const BASE_TILT = 0.42;      // наклон диска (сжатие по вертикали)
  const MIN_TILT = 0.2;
  const MAX_TILT = 0.7;
  const ROT_SPEED = 0.045;     // рад/с: медленное вращение спирали
  const SUN_R = 0.62;          // радиус орбиты Солнца в долях радиуса диска
  const ARM_BASE = -1.72;      // стартовый наклон основного рукава
  const ARM_WIND = 0.24;       // раствор логарифмической спирали (b = tan угла)
  const ARM_R0 = 0.1;
  const MINOR_R0 = 0.2;
  const BAR_ANGLE = ARM_BASE + 0.95;
  const PARA_MAX = 16;         // максимальный сдвиг параллакса, px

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
    const out = { haze: [], stars: [], dust: [], hii: [], core: [], bright: [], near: [], halo: [], bg: [] };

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
    // 9. Ближние яркие звёзды на переднем плане.
    for (let i = 0; i < 34; i++) {
      const a = rng() * TAU;
      const r = 0.15 + rng() * 1.05;
      out.near.push({
        x0: r * Math.cos(a), y0: r * Math.sin(a),
        size: 0.03 + rng() * 0.06,
        alpha: 0.35 + rng() * 0.4,
        glow: rng() < 0.3 ? 'pink' : (rng() < 0.5 ? 'white' : 'gold')
      });
    }
    // 10. Звёзды дальнего фона (в координатах сцены, с обратным малым параллаксом).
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
  const INFO_DEFAULT = 'Тяни карту, чтобы вращать и наклонять Галактику. Наведи на маркер или нажми на него — вращение остановится.';
  const INFO_MARKER = {
    bh: 'Чёрная дыра — вы здесь. Симуляция идёт у этой чёрной дыры, а на карте отмечен центр Галактики.',
    sun: 'Солнечная система. Наш дом на окраине спирального рукава — примерно в 26 тыс. световых лет от центра.'
  };

  function create(opts) {
    opts = opts || {};
    const root = opts.root || document.getElementById('bh-map');
    const stage = opts.stage || document.getElementById('bh-map-stage');
    const canvas = opts.canvas || document.getElementById('bh-map-canvas');
    const closeBtn = opts.closeBtn || document.getElementById('bh-map-close');
    const markers = {
      bh: opts.bh || document.getElementById('bh-map-bh'),
      sun: opts.sun || document.getElementById('bh-map-sun')
    };
    const infoEl = opts.info || document.getElementById('bh-map-info');
    if (!root || !stage || !canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const sprites = makeSprites();
    const galaxy = buildGalaxy(opts.seed || 20261219);
    const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduceMotion = !!(reduceQuery && reduceQuery.matches);

    let isOpen = false;
    let raf = 0;
    let last = 0;
    let W = 2, H = 2, DPR = 1, cx = 1, cy = 1, R = 100, S = 1;
    let rot = 0, spin = 0, tilt = BASE_TILT, tiltTarget = BASE_TILT;
    let px = 0, py = 0, ptx = 0, pty = 0;   // указатель (текущий / цель), [-1..1]
    let hover = false, dragging = false, focusMarker = false, forceDraw = true;
    let drag = null;       // { id, x, y }
    let active = '';       // выбранный маркер: '' | 'bh' | 'sun'
    let infoKey = '';      // какой текст сейчас в подписи
    const markerLast = { bh: '', sun: '' };
    const labelAbove = { bh: false, sun: false };
    function setLabelAbove(kind, above) {
      if (labelAbove[kind] === above) return;
      labelAbove[kind] = above;
      const btn = markers[kind];
      if (btn) btn.classList.toggle('is-label-above', above);
    }

    function resize() {
      if (!isOpen) return;
      // clientWidth/clientHeight — размеры layout-бокса: их не искажает
      // transform-анимация появления панели (scale 0.97), в отличие от getBoundingClientRect.
      const w = Math.max(2, stage.clientWidth || 2), h = Math.max(2, stage.clientHeight || 2);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w === W && h === H && dpr === DPR) return;
      W = w; H = h; DPR = dpr;
      canvas.width = Math.max(2, Math.round(w * dpr));
      canvas.height = Math.max(2, Math.round(h * dpr));
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      cx = w / 2; cy = h / 2;
      R = Math.max(40, Math.min(w * 0.42, h * 0.46));
      S = clamp(R / 240, 0.62, 1.35);
      markerLast.bh = ''; markerLast.sun = '';
      forceDraw = true;
    }

    function project(list, cosA, sinA, parX, parY) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const X = p.x0 * cosA - p.y0 * sinA;
        const Y = p.x0 * sinA + p.y0 * cosA;
        const f = 0.72 + 0.3 * Y;
        p.X = X; p.Y = Y;
        p.sx = cx + X * R + parX * f;
        p.sy = cy + Y * R * tilt + parY * f;
      }
    }
    function drawStars(pass) {
      const list = galaxy.stars;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (pass === 1 ? p.Y >= 0 : p.Y < 0) continue;
        const s = p.size * S;
        ctx.fillStyle = p.col;
        ctx.fillRect(p.sx - s / 2, p.sy - s / 2, s, s);
      }
    }
    function drawSprites(list, pass, k, core) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (pass === 1 && p.Y >= 0) continue;
        if (pass === 2 && p.Y < 0) continue;
        const d = p.size * R * k;
        ctx.globalAlpha = p.alpha;
        ctx.drawImage(sprites[p.glow], p.sx - d / 2, p.sy - d / 2, d, d);
        if (core) {
          const c = 1.7 * S;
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

    function draw() {
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const para = PARA_MAX * clamp(R / 260, 0.62, 1.15);
      const pxg = px * para, pyg = py * para;
      const cosR = Math.cos(rot), sinR = Math.sin(rot);

      // Дальний фон: звёзды экрана с малым обратным параллаксом.
      const bg = galaxy.bg;
      for (let i = 0; i < bg.length; i++) {
        const p = bg[i];
        const s = p.size * S;
        ctx.fillStyle = p.col;
        ctx.fillRect(p.fx * W - pxg * 0.3, p.fy * H - pyg * 0.3, s, s);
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
        ctx.fillRect(cx + X * R + pxg * 0.3 - s / 2, cy + Y * R * tilt + pyg * 0.3 - s / 2, s, s);
      }

      // Проекция диска на плоскость экрана.
      project(galaxy.haze, cosR, sinR, pxg, pyg);
      project(galaxy.stars, cosR, sinR, pxg, pyg);
      project(galaxy.core, cosR, sinR, pxg, pyg);
      project(galaxy.dust, cosR, sinR, pxg, pyg);
      project(galaxy.hii, cosR, sinR, pxg, pyg);
      project(galaxy.bright, cosR, sinR, pxg, pyg);
      for (let i = 0; i < galaxy.near.length; i++) {
        const p = galaxy.near[i];
        p.sx = cx + p.x0 * R + pxg * 1.35;
        p.sy = cy + p.y0 * R * tilt + pyg * 1.35;
      }

      // Едва заметное внешнее свечение галактического гало.
      const haloD = R * 2.55;
      ctx.globalAlpha = 0.14;
      ctx.drawImage(sprites.violet, cx + pxg * 0.45 - haloD / 2, cy + pyg * 0.45 - haloD / 2, haloD, haloD);
      ctx.globalAlpha = 1;

      // Дальняя половина диска (Y < 0 — за балджем).
      drawSprites(galaxy.haze, 1, 1, false);
      drawStars(1);

      // Балдж: слои свечения, перемычка и ядро.
      const bx = cx + pxg * 0.55, by = cy + pyg * 0.55;
      ctx.globalAlpha = 0.5;
      let d = R * 1.9;
      ctx.drawImage(sprites.warm, bx - d / 2, by - d / 2, d, d);
      ctx.globalAlpha = 0.62;
      d = R * 0.92;
      ctx.drawImage(sprites.gold, bx - d / 2, by - d / 2, d, d);
      ctx.globalAlpha = 0.85;
      d = R * 0.34;
      ctx.drawImage(sprites.core, bx - d / 2, by - d / 2, d, d);
      ctx.globalAlpha = 1;

      ctx.save();
      ctx.translate(bx, by);
      const ba = BAR_ANGLE + rot;
      const cb = Math.cos(ba), sb = Math.sin(ba);
      ctx.transform(cb, sb * tilt, -sb, cb * tilt, 0, 0);
      ctx.globalAlpha = 0.4;
      ctx.drawImage(sprites.warm, -R * 0.62, -R * 0.19, R * 1.24, R * 0.38);
      ctx.restore();

      const core = galaxy.core;
      for (let i = 0; i < core.length; i++) {
        const p = core[i];
        const s = p.size * S;
        ctx.fillStyle = p.col;
        ctx.fillRect(p.sx - s / 2, p.sy - s / 2, s, s);
      }

      // Ближняя половина диска.
      drawSprites(galaxy.haze, 2, 1, false);
      drawStars(2);

      // Пылевые полосы мягко вырезают свет под собой.
      ctx.globalCompositeOperation = 'destination-out';
      const dust = galaxy.dust;
      for (let i = 0; i < dust.length; i++) {
        const p = dust[i];
        const dd = p.size * R;
        ctx.globalAlpha = p.alpha;
        ctx.drawImage(sprites.soft, p.sx - dd / 2, p.sy - dd / 2, dd, dd);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'lighter';

      drawSprites(galaxy.hii, 0, 1.8, false);
      drawSprites(galaxy.bright, 0, 1.4, true);
      drawSprites(galaxy.near, 0, 1.5, true);

      // Маркеры: ЧД в центре балджа, Солнце — на рукаве.
      const sunA = SUN_ANGLE + rot;
      const sX = SUN_R * Math.cos(sunA), sY = SUN_R * Math.sin(sunA);
      const sunF = 0.72 + 0.3 * sY;
      placeMarker('bh', bx, by);
      placeMarker('sun', cx + sX * R + pxg * sunF, cy + sY * R * tilt + pyg * sunF);
      // Солнце выше центра — его подпись сверху, подпись ЧД снизу; и наоборот.
      // Подписи всегда с противоположных сторон пинов и не перекрывают друг друга.
      const sunAbove = sY < 0;
      setLabelAbove('bh', !sunAbove);
      setLabelAbove('sun', sunAbove);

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
      btn.addEventListener('blur', function () {
        focusMarker = !!(markers.bh && markers.bh === document.activeElement) ||
          !!(markers.sun && markers.sun === document.activeElement);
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

    function focusables() {
      const list = root.querySelectorAll('button:not([disabled]):not([hidden]), [href], [tabindex]:not([tabindex="-1"])');
      const out = [];
      for (let i = 0; i < list.length; i++) if (list[i].getClientRects().length) out.push(list[i]);
      return out;
    }
    function onDocKey(e) {
      if (!isOpen) return;
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation(); else e.stopPropagation();
        if (opts.onClose) opts.onClose('escape');
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], lastEl = items[items.length - 1];
      const act = document.activeElement;
      if (!root.contains(act)) { e.preventDefault(); first.focus(); return; }
      if (e.shiftKey) {
        if (act === first || act === root) { e.preventDefault(); lastEl.focus(); }
      } else if (act === lastEl) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onDocKey, true);

    function updatePointer(e) {
      const r = stage.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      ptx = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      pty = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
    }
    function pointInside(e) {
      const r = stage.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    }
    function setDraggingClass(on) {
      if (stage.classList) stage.classList.toggle('is-dragging', on);
    }
    function cancelDrag() {
      drag = null; dragging = false; spin = 0;
      setDraggingClass(false);
      ptx = 0; pty = 0; hover = false;
      forceDraw = true;
    }
    stage.addEventListener('pointerenter', function (e) {
      if (!isOpen) return;
      if (e.pointerType !== 'touch') hover = true;
      updatePointer(e);
    });
    stage.addEventListener('pointerleave', function () {
      if (!isOpen || dragging) return;
      hover = false;
      ptx = 0; pty = 0;
      forceDraw = true;
    });
    stage.addEventListener('pointerdown', function (e) {
      if (!isOpen) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const t = e.target;
      if (t && t.closest && t.closest('button, a')) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lt: performance.now() };
      dragging = true;
      updatePointer(e);
      setDraggingClass(true);
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    stage.addEventListener('pointermove', function (e) {
      if (!isOpen) return;
      updatePointer(e);
      if (!drag || drag.id !== e.pointerId) return;
      const now = performance.now();
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (dx || dy) {
        rot += dx * 0.0055;
        tiltTarget = clamp(tiltTarget + dy * 0.0022, MIN_TILT, MAX_TILT);
        const dts = Math.max((now - drag.lt) / 1000, 0.008);
        drag.lt = now;
        if (!reduceMotion) {
          const inst = clamp((dx * 0.0055) / dts, -4, 4);
          spin = spin * 0.55 + inst * 0.45;
        } else {
          spin = 0;
        }
      }
      forceDraw = true;
      e.preventDefault();
    });
    function endDrag(e, cancelled) {
      if (!drag || drag.id !== e.pointerId) return;
      const wasMouse = e.pointerType === 'mouse';
      const now = performance.now();
      const idle = now - drag.lt >= 120;
      drag = null;
      dragging = false;
      setDraggingClass(false);
      try { stage.releasePointerCapture(e.pointerId); } catch (err) {}
      if (cancelled || reduceMotion || idle) spin = 0;
      else spin = clamp(spin, -3.2, 3.2);
      const inside = pointInside(e);
      if (wasMouse && inside) {
        hover = true;
        updatePointer(e);
      } else {
        hover = false;
        ptx = 0; pty = 0;
      }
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
        if (reduceMotion) { spin = 0; px = 0; py = 0; ptx = 0; pty = 0; }
        forceDraw = true;
      };
      if (reduceQuery.addEventListener) reduceQuery.addEventListener('change', onReduce);
      else if (reduceQuery.addListener) reduceQuery.addListener(onReduce);
    }

    function frame(now) {
      if (!isOpen) return;
      raf = requestAnimationFrame(frame);
      if (W <= 2 || H <= 2) resize();
      if (!last) last = now;
      let dt = (now - last) / 1000;
      last = now;
      if (!(dt > 0)) dt = 0;
      if (dt > 0.06) dt = 0.06;
      const paused = dragging || hover || focusMarker || reduceMotion;
      if (!paused) rot += ROT_SPEED * dt;
      // Пока указатель на сцене, карта следует ровно за ним (rot уже сдвинут в
      // pointermove); инерция spin докручивает вращение только после отпускания.
      if (!dragging && spin !== 0) {
        rot += spin * dt;
        spin *= Math.exp(-dt * 3.4);
        if (Math.abs(spin) < 0.008) spin = 0;
      }
      const ease = 1 - Math.exp(-dt * 9);
      tilt += (tiltTarget - tilt) * ease;
      if (Math.abs(tiltTarget - tilt) < 1e-4) tilt = tiltTarget;
      if (reduceMotion) {
        px = 0; py = 0; ptx = 0; pty = 0;
      } else {
        const pe = 1 - Math.exp(-dt * 7.5);
        px += (ptx - px) * pe;
        py += (pty - py) * pe;
        if (Math.abs(ptx - px) < 1e-4) px = ptx;
        if (Math.abs(pty - py) < 1e-4) py = pty;
      }
      const settling = Math.abs(tiltTarget - tilt) > 1e-4 ||
        Math.abs(ptx - px) > 1e-4 || Math.abs(pty - py) > 1e-4;
      if (!paused || spin !== 0 || settling || forceDraw) {
        forceDraw = false;
        draw();
      }
    }

    function open() {
      if (isOpen) return;
      isOpen = true;
      root.hidden = false;
      resize();
      rot = 0; spin = 0; tilt = BASE_TILT; tiltTarget = BASE_TILT;
      px = 0; py = 0; ptx = 0; pty = 0;
      hover = false; dragging = false; focusMarker = false; drag = null;
      active = ''; infoKey = null;
      syncMarkerUI();
      setInfo('');
      setDraggingClass(false);
      markerLast.bh = ''; markerLast.sun = '';
      last = 0; forceDraw = true;
      draw();
      forceDraw = false;
      try { root.focus({ preventScroll: true }); } catch (e) { try { root.focus(); } catch (e2) {} }
      if (!raf) raf = requestAnimationFrame(frame);
    }
    function close() {
      if (!isOpen) return;
      isOpen = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      drag = null; dragging = false; hover = false; focusMarker = false; spin = 0;
      setDraggingClass(false);
      root.hidden = true;
    }
    function destroy() {
      close();
      document.removeEventListener('keydown', onDocKey, true);
      window.removeEventListener('resize', onResize);
      if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
    }

    return {
      open: open,
      close: close,
      isOpen: function () { return isOpen; },
      resize: resize,
      redraw: function () { if (isOpen) { forceDraw = false; draw(); } },
      destroy: destroy,
      get angle() { return rot; },
      get tilt() { return tilt; }
    };
  }

  // Публичный API: один экземпляр карты на страницу (создаёт js/game.js).
  window.BHMap = {
    create: create,
    TILT: BASE_TILT,
    SUN_R: SUN_R
  };
})();
