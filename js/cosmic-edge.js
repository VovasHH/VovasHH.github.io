// Космическое «перелистывание страниц» в духе рваной туманной кромки Silver Palace.
//
// Каждая секция .sheet — это «лист» со sticky-canvas .sheet-bg на весь экран.
// Canvas рисует фон листа (цвет --slab, туманные свечения и звёзды) и рваную
// кромку: выше кромки — прозрачно (видна предыдущая секция), ниже — лист.
// Пока лист проезжает экран, кромка проходит по всей его высоте снизу вверх,
// а при скролле назад — обратно. Когда лист «прилип», canvas замирает и
// показывает чистый фон без перерисовки; вне экрана тоже ничего не рисуется.
//
// Форма кромки: крупные пологие «затёки» + средние рваные языки + мелкая
// бумажная рвань, а поверх — россыпь крупинок, брызг и волосков, как у
// чернильной/туманной дисперсии (крупинки цвета листа улетают на предыдущую
// секцию, светлая звёздная пыль — внутрь листа).
// prefers-reduced-motion: форма кромки статична (не перестраивается при скролле).
(function () {
  'use strict';

  const sheetEls = Array.from(document.querySelectorAll('.sheet'));
  const footerCanvas = document.querySelector('canvas.footer-edge');
  if (!sheetEls.length && !footerCanvas) return;

  const root = document.documentElement;
  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduceMotion = reduceQuery.matches;

  const MAX_DPR = 2;
  const STAR_COLORS = [
    [255, 255, 255], [190, 220, 255], [190, 160, 255], [130, 230, 255], [255, 205, 235]
  ];
  const MIST_COLORS = ['167,139,250', '103,232,249', '240,171,252', '129,140,248'];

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
  // Чуть более светлый «приподнятый» тон листа — для части крупинок.
  const LIFT_RGB = [
    Math.min(255, SLAB_RGB[0] + 14),
    Math.min(255, SLAB_RGB[1] + 11),
    Math.min(255, SLAB_RGB[2] + 32)
  ];
  const slabA = (a) => 'rgba(' + SLAB_RGB.join(',') + ',' + a + ')';
  const liftA = (a) => 'rgba(' + LIFT_RGB.join(',') + ',' + a + ')';

  // ---------- Размеры: высота экрана и «заход» листа за верх ----------
  const view = { w: 1, h: 1, line: 160, amp: 64, topHide: 226 };

  function measure() {
    const w = window.innerWidth || root.clientWidth || 1;
    const h = window.innerHeight || root.clientHeight || 1;
    view.w = w;
    view.h = h;
    // Локальная высота, на которой живёт середина рваной кромки.
    view.line = Math.max(120, Math.min(230, h * 0.24));
    // Размах «языков» кромки вверх-вниз.
    view.amp = Math.round(view.line * 0.44);
    // На сколько canvas прячется над верхом экрана в прилипшем состоянии.
    view.topHide = Math.round(view.line + view.amp + 2);
    root.style.setProperty('--vh', h + 'px');
    root.style.setProperty('--edge-line', view.topHide + 'px');
  }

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
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Форма рваной кромки в точке x: 0..1 (0 — «язык» вверх, 1 — вниз).
  // Крупные пологие затёки + средние языки + мелкая рвань; phase медленно
  // сдвигает рисунок при скролле, поэтому кромка «переливается», а не едет статично.
  function tornShape(x, phase, seed, wave) {
    // Крупные пологие «затёки»: 1–2 больших изгиба на всю ширину.
    const macro = noise1((x + phase * 0.5) / (wave * 1.5) + 11.3, seed + 1.7);
    const macro2 = noise1((x - phase * 0.28) / (wave * 0.72) + 47.9, seed + 5.3);
    // Средние рваные языки (2 октавы fbm с лёгкой доменной деформацией).
    const warp = (noise1((x + phase * 0.4) / (wave * 0.8) + 5.1, seed + 77) - 0.5) * 0.9;
    const xm = (x + phase) / (wave * 0.36) + warp;
    const n = 0.62 * noise1(xm + 17.3, seed + 4.1) + 0.38 * noise1(xm * 2.17 + 41.7, seed + 8.2);
    // Мелкая «бумажная» рвань — лёгкая: основную зернистость дают крупинки.
    const px = x + phase * 1.12;
    const fine = (noise1(px / 27 + 3.3, seed + 31) - 0.5) * 0.1
      + (noise1(px / 11.5 + 8.7, seed + 43) - 0.5) * 0.055
      + (noise1(px / 4.4 + 1.9, seed + 57) - 0.5) * 0.03;
    // Мягкое насыщение вместо жёсткого обрезания: без длинных плоских «полок».
    const v = (macro - 0.5) * 1.15 + (macro2 - 0.5) * 0.55 + (n - 0.5) * 0.62 + fine;
    return 0.5 + 0.5 * Math.tanh(v * 2.2);
  }

  function fitCanvas(canvas) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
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

  // Эллипс как отдельная подтраектория Path2D (без паразитных линий).
  function addEllipse(p, cx, cy, rx, ry, rot) {
    const c = Math.cos(rot), s = Math.sin(rot);
    p.moveTo(cx + rx * c, cy + rx * s);
    p.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
  }

  // ---------- Общий художник рваной кромки ----------
  // cfg: { w, h, pts, step, xStart, xEnd, line, amp, seed, dir, morphP, paintInner }
  // dir = 1  → лист ниже кромки (обычный лист, наступает снизу вверх);
  // dir = -1 → лист выше кромки (перевёрнутая кромка подвала).
  function paintEdge(ctx, cfg) {
    const w = cfg.w, h = cfg.h, pts = cfg.pts, step = cfg.step, xStart = cfg.xStart, xEnd = cfg.xEnd;
    const LINE = cfg.line, AMP = cfg.amp, seed = cfg.seed, dir = cfg.dir, morphP = cfg.morphP;
    const outSign = -dir; // сторона «снаружи» листа (там, где виден предыдущий слой)

    function yAt(x) {
      const i = Math.max(0, Math.min(pts.length - 1, Math.round((x - xStart) / step)));
      return pts[i].y;
    }
    function trace() {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    }
    function clipInside() {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (dir > 0) {
        ctx.lineTo(xEnd, h + 24);
        ctx.lineTo(xStart, h + 24);
      } else {
        ctx.lineTo(xEnd, -24);
        ctx.lineTo(xStart, -24);
      }
      ctx.closePath();
      ctx.clip();
    }

    const rim = ctx.createLinearGradient(0, 0, w, 0);
    rim.addColorStop(0, '#a78bfa');
    rim.addColorStop(0.42, '#67e8f9');
    rim.addColorStop(0.72, '#c4b5fd');
    rim.addColorStop(1, '#f0abfc');

    const fog = ctx.createLinearGradient(0, 0, w, 0);
    fog.addColorStop(0, 'rgba(167, 139, 250, 0.17)');
    fog.addColorStop(0.45, 'rgba(103, 232, 249, 0.15)');
    fog.addColorStop(0.78, 'rgba(196, 181, 253, 0.13)');
    fog.addColorStop(1, 'rgba(240, 171, 252, 0.17)');

    // 1. Туманная дымка снаружи кромки (на предыдущем слое). Широкие мягкие
    //    мазки без чёткой линии — туман «дышит» вдоль всей рваной границы.
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    trace(); ctx.strokeStyle = 'rgba(110, 80, 230, 0.05)'; ctx.lineWidth = Math.max(48, AMP * 0.95); ctx.stroke();
    trace(); ctx.strokeStyle = 'rgba(56, 189, 248, 0.055)'; ctx.lineWidth = Math.max(22, AMP * 0.46); ctx.stroke();
    trace(); ctx.strokeStyle = fog; ctx.lineWidth = 11; ctx.stroke();
    ctx.restore();

    // 2. Внутренности листа: фон, туманности у кромки, дымка, светящаяся кайма, пыль.
    ctx.save();
    clipInside();
    cfg.paintInner(ctx);

    // Туманная пелена, наползающая с кромки внутрь листа (плавный градиент,
    // без резких полос — кромка «дышит» туманом).
    const span = AMP + 150;
    const haze = ctx.createLinearGradient(0, LINE, 0, LINE + dir * span);
    haze.addColorStop(0, 'rgba(170, 150, 255, 0.2)');
    haze.addColorStop(0.18, 'rgba(128, 110, 245, 0.11)');
    haze.addColorStop(0.5, 'rgba(110, 96, 235, 0.04)');
    haze.addColorStop(1, 'rgba(128, 110, 245, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, w, h);

    // Мягкая светящаяся кайма изнутри (без резкой неоновой обводки).
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    trace(); ctx.strokeStyle = 'rgba(139, 92, 246, 0.11)'; ctx.lineWidth = 16; ctx.stroke();
    trace(); ctx.strokeStyle = 'rgba(103, 232, 249, 0.12)'; ctx.lineWidth = 6; ctx.stroke();
    trace(); ctx.strokeStyle = rim; ctx.globalAlpha = 0.26; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.globalAlpha = 1;

    // Необязательная пост-обработка внутри листа (например, бесшовный стык подвала).
    if (cfg.postInner) cfg.postInner(ctx);

    // Светлая «пена» и звёздная пыль внутри листа вдоль кромки.
    const foamDefs = [
      { style: 'rgba(234, 228, 255, 0.82)', path: new Path2D() },
      { style: 'rgba(206, 196, 255, 0.58)', path: new Path2D() },
      { style: 'rgba(160, 226, 255, 0.5)', path: new Path2D() },
      { style: 'rgba(150, 135, 250, 0.4)', path: new Path2D() }
    ];
    const rngF = mulberry32(seed * 104729 + 503);
    const foamCount = Math.min(1500, Math.max(320, Math.round(w * 0.95)));
    const inFall = AMP * 1.0 + 28;
    for (let i = 0; i < foamCount; i++) {
      const fx = rngF() * w;
      const u = rngF();
      const dist = 0.5 + Math.pow(u, 2.3) * inFall;
      const fs = 0.4 + Math.pow(rngF(), 2.6) * 1.9;
      const sx = fs * (1 + rngF() * 1.6);
      const fy = yAt(fx) - dir * dist;
      if (fy < -8 || fy > h + 8) continue;
      const b = Math.floor(rngF() * foamDefs.length);
      addEllipse(foamDefs[b].path, fx, fy, sx, fs, 0);
    }

    // Звёздная пыль вокруг кромки (внутри листа).
    const rngD = mulberry32(seed * 2654435761 + 347);
    const dustCount = Math.min(260, Math.round(w / 4.6));
    const dustSpan = AMP * 2.2 + 120;
    for (let i = 0; i < dustCount; i++) {
      const x = rngD() * w;
      const dy = (rngD() + rngD() - 1) * dustSpan;
      const r = 0.35 + rngD() * rngD() * 1.7;
      const col = STAR_COLORS[Math.floor(rngD() * STAR_COLORS.length)];
      const aBase = 0.3 + rngD() * 0.6;
      const y = yAt(x) + dy;
      if (y < 2 || y > h - 2) continue;
      const alpha = Math.max(0.06, aBase * (1 - Math.abs(dy) / (dustSpan * 1.15)));
      ctx.fillStyle = 'rgba(' + col.join(',') + ',' + alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (r > 1.3) {
        ctx.fillStyle = 'rgba(' + col.join(',') + ',' + (alpha * 0.16).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const d of foamDefs) { ctx.fillStyle = d.style; ctx.fill(d.path); }
    ctx.restore();

    // 3. Туманные клочья снаружи, парящие над кромкой.
    const rngM = mulberry32(seed * 911 + 401);
    const puffCount = Math.max(4, Math.round(w / 210));
    for (let i = 0; i < puffCount; i++) {
      const cx = (0.05 + rngM() * 0.9) * w;
      const r = 66 + rngM() * 96;
      const dy = 12 + rngM() * (AMP * 0.5 + 6);
      const cy = yAt(cx) + outSign * dy;
      if (cy < -r || cy > h + r) continue;
      const col = MIST_COLORS[Math.floor(rngM() * MIST_COLORS.length)];
      const a = 0.045 + rngM() * 0.05;
      const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      gr.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(3) + ')');
      gr.addColorStop(0.6, 'rgba(' + col + ',' + (a * 0.35).toFixed(3) + ')');
      gr.addColorStop(1, 'rgba(' + col + ',0)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * 1.45, r * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Россыпь крупинок цвета листа, «отлетающих» на предыдущий слой.
    const slabDefs = [
      { style: slabA(0.96), path: new Path2D() },
      { style: slabA(0.74), path: new Path2D() },
      { style: slabA(0.52), path: new Path2D() },
      { style: slabA(0.34), path: new Path2D() },
      { style: liftA(0.9), path: new Path2D() },
      { style: liftA(0.55), path: new Path2D() }
    ];
    const rngG = mulberry32(seed * 2654435761 + 131);
    const grainCount = Math.min(2400, Math.max(520, Math.round(w * 1.2)));
    const grainFall = Math.max(AMP * 1.7 + 16, 74);
    for (let i = 0; i < grainCount; i++) {
      const gx = rngG() * w;
      const u = rngG();
      const dist = 1 + Math.pow(u, 2.15) * grainFall;
      const gs = 0.45 + Math.pow(rngG(), 2.7) * 2.5;
      const sx = gs * (1 + rngG() * 1.9);
      const gy = yAt(gx) + outSign * dist;
      if (gy < -10 || gy > h + 10) continue;
      const pick = rngG();
      const b = pick < 0.24 ? 0 : pick < 0.5 ? 1 : pick < 0.76 ? 2 : pick < 0.89 ? 3 : pick < 0.95 ? 4 : 5;
      addEllipse(slabDefs[b].path, gx, gy, sx, gs, 0);
    }

    // Отдельные «брызги»-островки: стайки капель, оторвавшихся от кромки.
    const rngCl = mulberry32(seed * 7919 + 211);
    const clCount = Math.max(5, Math.round(w / 105));
    for (let i = 0; i < clCount; i++) {
      const cx = rngCl() * w;
      const baseDy = 6 + rngCl() * (AMP * 0.95 + 8);
      const r0 = 1.5 + rngCl() * rngCl() * 4.4;
      const n = 3 + Math.floor(rngCl() * 10);
      const cy0 = yAt(cx) + outSign * (baseDy + morphP * 4);
      for (let j = 0; j < n; j++) {
        const ox = (rngCl() + rngCl() - 1) * r0 * 4.6;
        const oy = (rngCl() + rngCl() - 1) * r0 * 3.4;
        const gx = cx + ox;
        const gy = cy0 + outSign * (Math.abs(oy) * 0.55 + oy * 0.45);
        if (gx < -8 || gx > w + 8 || gy < -8 || gy > h + 8) continue;
        const rr = Math.max(0.4, r0 * (0.16 + rngCl() * rngCl() * 0.62));
        const st = 1 + rngCl() * 1.2;
        const rot = (rngCl() - 0.5) * 0.9;
        const pick = rngCl();
        const b = pick < 0.5 ? 0 : pick < 0.76 ? 1 : pick < 0.92 ? 2 : 3;
        addEllipse(slabDefs[b].path, gx, gy, rr * st, rr, rot);
      }
    }
    for (const d of slabDefs) { ctx.fillStyle = d.style; ctx.fill(d.path); }

    // 5. Сухие «волоски»/мазки, тянущиеся от кромки наружу (эффект рваной бумаги).
    const rngH = mulberry32(seed * 3571 + 307);
    const hairCount = Math.max(36, Math.round(w / 13));
    const hairDefs = [
      { style: slabA(0.8), wd: 1.3, path: new Path2D() },
      { style: slabA(0.62), wd: 2.3, path: new Path2D() },
      { style: slabA(0.45), wd: 3.6, path: new Path2D() },
      { style: liftA(0.62), wd: 1.5, path: new Path2D() }
    ];
    for (let i = 0; i < hairCount; i++) {
      const hx = rngH() * w;
      const hy = yAt(hx) + outSign * 1;
      const len = 4 + Math.pow(rngH(), 1.9) * (AMP * 0.62 + 12);
      const dx = (rngH() - 0.5) * len * 0.5;
      const bend = (rngH() - 0.5) * len * 0.35;
      const d = hairDefs[Math.floor(rngH() * hairDefs.length)];
      d.path.moveTo(hx, hy);
      d.path.quadraticCurveTo(hx + dx * 0.35 + bend, hy + outSign * len * 0.55, hx + dx, hy + outSign * len);
    }
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const d of hairDefs) {
      ctx.strokeStyle = d.style;
      ctx.lineWidth = d.wd;
      ctx.stroke(d.path);
    }
    ctx.restore();

    // 6. Тонкий светящийся контур по самой рваной границе (едва заметный).
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    trace(); ctx.strokeStyle = 'rgba(200, 190, 255, 0.2)'; ctx.lineWidth = 1.3; ctx.stroke();
    ctx.restore();
  }

  // ---------- Листы ----------
  const sheets = sheetEls.map((el) => {
    const canvas = el.querySelector('canvas.sheet-bg');
    if (!canvas) return null;
    const prev = el.previousElementSibling;
    return {
      el: el,
      canvas: canvas,
      seed: Number(canvas.dataset.seed) || 1,
      bg: null,
      w: 0,
      h: 0,
      dpr: 1,
      lastKey: null,
      prev: prev && !prev.classList.contains('sheet') && prev.tagName !== 'MAIN' && prev.tagName !== 'BODY' ? prev : null,
      prevOp: '1.000'
    };
  }).filter(Boolean);

  // Статичный фон листа: цвет --slab, туманности и звёзды. Рисуется один раз
  // в offscreen-canvas, а при скролле только переиспользуется (быстро).
  function buildSheetBackground(s, w, h, dpr) {
    const bg = s.bg;
    const ctx = bg.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = SLAB;
    ctx.fillRect(0, 0, w, h);

    // Координаты свечений привязаны к экрану в прилипшем состоянии:
    // local y = topHide + доля высоты экрана.
    const top = view.topHide;
    const vh = view.h;

    glow(ctx, w * 0.14, top + vh * 0.16, Math.max(560, w * 0.54), Math.max(420, vh * 0.46), [
      [0, 'rgba(139, 92, 246, 0.44)'],
      [0.45, 'rgba(124, 92, 246, 0.16)'],
      [1, 'rgba(124, 92, 246, 0)']
    ]);
    glow(ctx, w * 0.92, top + vh * 0.66, Math.max(460, w * 0.43), Math.max(360, vh * 0.44), [
      [0, 'rgba(34, 211, 238, 0.25)'],
      [0.5, 'rgba(34, 211, 238, 0.09)'],
      [1, 'rgba(34, 211, 238, 0)']
    ]);
    glow(ctx, w * 0.58, top + vh * 1.02, Math.max(440, w * 0.42), Math.max(320, vh * 0.36), [
      [0, 'rgba(244, 114, 182, 0.19)'],
      [0.55, 'rgba(244, 114, 182, 0.06)'],
      [1, 'rgba(244, 114, 182, 0)']
    ]);
    glow(ctx, w * 0.5, top + vh * 0.44, Math.max(420, w * 0.5), Math.max(300, vh * 0.36), [
      [0, 'rgba(79, 70, 229, 0.2)'],
      [0.6, 'rgba(79, 70, 229, 0.06)'],
      [1, 'rgba(79, 70, 229, 0)']
    ]);

    // Звёзды по всему листу; у нижнего края плавно гаснут, чтобы стык с подвалом был чистым.
    const rng = mulberry32(s.seed * 2654435761 + 5);
    const starCount = Math.max(70, Math.min(320, Math.round((w * h) / 6200)));
    for (let i = 0; i < starCount; i++) {
      const x = rng() * w;
      const y = rng() * h;
      const r = 0.4 + rng() * rng() * 1.55;
      const col = STAR_COLORS[Math.floor(rng() * STAR_COLORS.length)];
      const aBase = 0.22 + rng() * 0.58;
      const fadeBottom = clamp01((h - 24 - y) / 140);
      const a = aBase * fadeBottom;
      if (a <= 0.01) continue;
      ctx.fillStyle = 'rgba(' + col.join(',') + ',' + a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (r > 1.2) {
        ctx.fillStyle = 'rgba(' + col.join(',') + ',' + (a * 0.14).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Низ canvas делаем ровно цвета --slab — бесшовный переход к рваной кромке подвала.
    const fade = ctx.createLinearGradient(0, h - 150, 0, h - 22);
    fade.addColorStop(0, slabA(0));
    fade.addColorStop(1, slabA(1));
    ctx.fillStyle = fade;
    ctx.fillRect(0, h - 150, w, 150);
  }

  function prepareSheet(s) {
    const canvas = s.canvas;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    fitCanvas(canvas);
    const dpr = canvas.width / w;
    if (!s.bg) s.bg = document.createElement('canvas');
    if (s.bg.width !== canvas.width || s.bg.height !== canvas.height) {
      s.bg.width = canvas.width;
      s.bg.height = canvas.height;
      buildSheetBackground(s, w, h, dpr);
    }
    s.w = w;
    s.h = h;
    s.dpr = dpr;
    s.lastKey = null;
  }

  // Полный кадр листа при данном прогрессе p (0 — кромка только показалась снизу,
  // 1 — лист полностью накрыл экран и сейчас прилипнет).
  function drawSheet(s, p) {
    const ctx = s.canvas.getContext('2d');
    if (!ctx) return;
    const w = s.w, h = s.h, dpr = s.dpr;
    const LINE = view.line, AMP = view.amp;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Кромка ушла за верх — показываем чистый фон листа.
    if (p >= 0.9999) {
      ctx.drawImage(s.bg, 0, 0, w, h);
      return;
    }

    const morphP = reduceMotion ? 0.5 : p;
    const phase = morphP * 210;
    const wave = Math.max(340, Math.min(w * 0.9, 1080));
    const step = w > 760 ? 3 : 2.6;
    const pts = [];
    for (let x = -16; x <= w + 16 + step; x += step) {
      pts.push({ x: x, y: LINE + (tornShape(x, phase, s.seed, wave) - 0.5) * 2 * AMP });
    }

    paintEdge(ctx, {
      w: w, h: h, pts: pts, step: step, xStart: pts[0].x, xEnd: pts[pts.length - 1].x,
      line: LINE, amp: AMP, seed: s.seed, dir: 1, morphP: morphP,
      paintInner: function (c) {
        c.drawImage(s.bg, 0, 0, w, h);
        // Туманности, «переливающиеся» вдоль кромки (внутри листа).
        glow(c, w * (0.16 + 0.03 * morphP), LINE + AMP * 0.25, Math.max(320, w * 0.36), AMP * 2.1 + 90, [
          [0, 'rgba(139, 92, 246, 0.4)'],
          [0.55, 'rgba(139, 92, 246, 0.13)'],
          [1, 'rgba(139, 92, 246, 0)']
        ]);
        glow(c, w * (0.8 - 0.04 * morphP), LINE + AMP * 0.55, Math.max(280, w * 0.32), AMP * 1.9 + 76, [
          [0, 'rgba(34, 211, 238, 0.23)'],
          [0.6, 'rgba(34, 211, 238, 0.07)'],
          [1, 'rgba(34, 211, 238, 0)']
        ]);
        glow(c, w * (0.52 + 0.05 * (morphP - 0.5)), LINE + AMP * 0.65, Math.max(230, w * 0.26), AMP * 1.7 + 56, [
          [0, 'rgba(244, 114, 182, 0.18)'],
          [0.6, 'rgba(244, 114, 182, 0.05)'],
          [1, 'rgba(244, 114, 182, 0)']
        ]);
      }
    });
  }

  // ---------- Рваная кромка подвала (лист → тёмный космос) ----------
  function drawFooter() {
    if (!footerCanvas) return;
    const w = footerCanvas.clientWidth;
    const h = footerCanvas.clientHeight;
    if (!w || !h) return;
    fitCanvas(footerCanvas);
    const ctx = footerCanvas.getContext('2d');
    if (!ctx) return;
    const dpr = footerCanvas.width / w;
    const seed = Number(footerCanvas.dataset.seed) || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const center = h * 0.54;
    const amp = Math.min(h * 0.27, 54);
    const wave = Math.max(280, Math.min(w * 0.8, 900));
    const step = w > 760 ? 3 : 2.6;
    const pts = [];
    for (let x = -16; x <= w + 16 + step; x += step) {
      const shape = tornShape(x, 73, seed, wave);
      pts.push({ x: x, y: center + (shape - 0.5) * 2 * amp });
    }

    paintEdge(ctx, {
      w: w, h: h, pts: pts, step: step, xStart: pts[0].x, xEnd: pts[pts.length - 1].x,
      line: center, amp: amp, seed: seed, dir: -1, morphP: 0.5,
      paintInner: function (c) {
        c.fillStyle = SLAB;
        c.fillRect(0, 0, w, h);

        glow(c, w * 0.18, center - amp * 1.1, Math.max(300, w * 0.34), amp * 2.4 + 30, [
          [0, 'rgba(139, 92, 246, 0.36)'],
          [0.55, 'rgba(139, 92, 246, 0.12)'],
          [1, 'rgba(139, 92, 246, 0)']
        ]);
        glow(c, w * 0.82, center - amp * 0.9, Math.max(260, w * 0.3), amp * 2.2 + 26, [
          [0, 'rgba(34, 211, 238, 0.2)'],
          [0.6, 'rgba(34, 211, 238, 0.06)'],
          [1, 'rgba(34, 211, 238, 0)']
        ]);
        glow(c, w * 0.52, center - amp * 0.7, Math.max(220, w * 0.24), amp * 2 + 20, [
          [0, 'rgba(244, 114, 182, 0.16)'],
          [0.6, 'rgba(244, 114, 182, 0.05)'],
          [1, 'rgba(244, 114, 182, 0)']
        ]);

        // Звёзды листа, гаснущие у верхнего стыка с основным canvas.
        const rng = mulberry32(seed * 104729 + 11);
        const starCount = Math.max(24, Math.min(110, Math.round((w * center) / 3400)));
        for (let i = 0; i < starCount; i++) {
          const x = rng() * w;
          const y = rng() * center;
          const r = 0.4 + rng() * rng() * 1.5;
          const col = STAR_COLORS[Math.floor(rng() * STAR_COLORS.length)];
          const aBase = 0.22 + rng() * 0.55;
          const fadeTop = clamp01((y - 24) / 60);
          const a = aBase * fadeTop;
          if (a <= 0.01) continue;
          c.fillStyle = 'rgba(' + col.join(',') + ',' + a.toFixed(3) + ')';
          c.beginPath();
          c.arc(x, y, r, 0, Math.PI * 2);
          c.fill();
        }

      },
      // Верхние 34px — ровно цвет --slab (бесшовный стык с низом листа,
      // перекрывает дымку и кайму, чтобы на стыке не было видно шва).
      postInner: function (c) {
        const fade = c.createLinearGradient(0, 0, 0, 34);
        fade.addColorStop(0, slabA(1));
        fade.addColorStop(1, slabA(0));
        c.fillStyle = fade;
        c.fillRect(0, 0, w, 34);
      }
    });
  }

  // ---------- Скролл: перерисовываем только когда прогресс реально изменился ----------
  let rafId = 0;
  let resizeTimer = 0;

  function tick() {
    rafId = 0;
    const VH = view.h;
    for (const s of sheets) {
      if (!s.w || !s.h) continue;
      const rect = s.el.getBoundingClientRect();
      // p = 0: середина кромки у нижнего края экрана; p = 1: рваная кромка
      // полностью ушла за верх и canvas сейчас «прилипнет».
      const rawP = ((VH - view.line) - rect.top) / (VH + view.amp);
      const p = Math.max(0, Math.min(1, rawP));

      // Пока лист наползает, содержимое предыдущей секции плавно гаснет
      // (как в референсе), а при скролле назад — возвращается.
      if (s.prev && (p > 0 || s.prevOp !== '1.000')) {
        const op = (1 - smoothstep(p, 0.0, 0.5)).toFixed(3);
        if (s.prevOp !== op) {
          s.prevOp = op;
          s.prev.style.opacity = op === '1.000' ? '' : op;
          s.prev.style.pointerEvents = op === '1.000' ? '' : 'none';
        }
      }

      const onCanvas = rect.bottom > -2 && rect.top < VH + 2;
      const edgeNear = p > 0 || rect.top < VH - view.line + view.amp;
      if (!onCanvas || !edgeNear) continue;

      const key = reduceMotion ? (p >= 1 ? '1' : '0') : p.toFixed(4);
      if (s.lastKey === key) continue;
      s.lastKey = key;
      drawSheet(s, p);
    }
  }

  function requestTick() {
    if (rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      measure();
      for (const s of sheets) prepareSheet(s);
      drawFooter();
      // Сброс кэша, чтобы кадр перерисовался после изменения размеров.
      for (const s of sheets) s.lastKey = null;
      tick();
    }, 120);
  }

  if (reduceQuery.addEventListener) {
    reduceQuery.addEventListener('change', (e) => {
      reduceMotion = e.matches;
      for (const s of sheets) s.lastKey = null;
      requestTick();
    });
  } else if (reduceQuery.addListener) {
    reduceQuery.addListener((e) => {
      reduceMotion = e.matches;
      for (const s of sheets) s.lastKey = null;
      requestTick();
    });
  }

  measure();
  for (const s of sheets) prepareSheet(s);
  drawFooter();
  tick();

  window.addEventListener('scroll', requestTick, { passive: true });
  window.addEventListener('load', requestTick);
  window.addEventListener('resize', onResize);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(requestTick).catch(() => {});
  }
})();
