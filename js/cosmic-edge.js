// Космическое «перелистывание страниц»: разрыв пространства.
//
// `.turn` (герой или заголовок страницы) прилипает к экрану. Первые 10% скролла
// только гаснет его содержимое — разрыв появляется уже после этого. Дальше снизу
// вверх идёт угловатая рваная кромка листа: острые зубцы и «языки», раскалённая
// кайма, осколки-треугольники, горизонтальные глитч-полосы, дуги и звёздная пыль.
// Пока кромка видна, она живёт и без скролла: зубцы дышат, форма перетекает,
// дуги мерцают, осколки и блики покачиваются (idle-анимация).
//
// Содержимое листа (.sheet-body) уже движется в обычном потоке поверх
// turn-canvas, но обрезается по нижней точке разрыва (clip-path). Поэтому
// заголовки и карточки появляются из-под кромки сразу, как только она их
// проходит, а не после полного завершения перелистывания. Когда разрыв уходит
// за верх, turn прячется, а лист показывает тот же фон и то же содержимое без
// обрезки — стык бесшовный.
//
// prefers-reduced-motion: без инерции, idle-анимации и параллакса.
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
  // Доля скролла, за которую старый контент полностью гаснет до появления разрыва.
  const INTRO = 0.1;
  const STAR_COLORS = [
    [255, 255, 255], [190, 220, 255], [190, 160, 255], [130, 230, 255], [255, 205, 235]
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
  const LIFT_RGB = [
    Math.min(255, SLAB_RGB[0] + 16),
    Math.min(255, SLAB_RGB[1] + 12),
    Math.min(255, SLAB_RGB[2] + 36)
  ];
  const slabA = (a) => 'rgba(' + SLAB_RGB.join(',') + ',' + a + ')';
  const liftA = (a) => 'rgba(' + LIFT_RGB.join(',') + ',' + a + ')';

  // ---------- Размеры: высота экрана, размах кромки и длина перелистывания ----------
  const view = { w: 1, h: 1, amp: 90, spike: 76, reach: 230, track: 1350 };

  function measure() {
    const w = window.innerWidth || root.clientWidth || 1;
    const h = window.innerHeight || root.clientHeight || 1;
    view.w = w;
    view.h = h;
    // Размах зубцов кромки вверх-вниз и высота «языков» разрыва.
    view.amp = Math.max(76, Math.min(140, Math.round(h * 0.125)));
    view.spike = Math.round(view.amp * 0.85);
    // Насколько кромка с языками выходит за базовую линию (для старта за экраном).
    view.reach = view.amp + view.spike + 26;
    // Сколько скролла занимает весь проход (включая вступление INTRO).
    view.track = Math.round(h * 1.5);
    root.style.setProperty('--vh', h + 'px');
    root.style.setProperty('--turn-track', view.track + 'px');
  }

  // Порог прогресса, начиная с которого кромка полностью ушла за верх экрана.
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
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Остроконечный «гребень» 0..1: вершина-пик, склоны прямые (без мягких волн).
  function ridge(n) { return 1 - Math.abs(n * 2 - 1); }

  // Языки-зубцы разрыва: в каждой ячейке по x вырастает острый асимметричный
  // «клык», высота которого медленно дышит во времени (idle-анимация).
  function spikeWave(x, flow, seed, time) {
    const cell = 122;
    const u = x + flow * 0.62;
    const ci = Math.floor(u / cell);
    let out = 0;
    for (let k = -1; k <= 1; k++) {
      const id = ci + k;
      const r1 = hash(id, seed + 91.3);
      const r2 = hash(id, seed + 137.7);
      const r3 = hash(id, seed + 191.1);
      const r4 = hash(id, seed + 229.9);
      const r5 = hash(id, seed + 263.3);
      const cx = (id + 0.18 + r1 * 0.64) * cell;
      const dx = u - cx;
      const wl = 7 + r2 * 19;
      const wr = 6 + r3 * 15;
      const w = dx < 0 ? wl : wr;
      const ad = Math.abs(dx);
      if (ad >= w) continue;
      const env = 1 - ad / w;
      const breath = 0.84 + 0.16 * Math.sin(time * (1.1 + r2 * 1.5) + id * 2.17 + r5 * 6.28);
      const amp = (0.3 + r4 * r4 * 0.82) * breath;
      const val = Math.pow(env, 1.75) * amp;
      if (val > out) out = val;
    }
    return out;
  }

  // Угловатый силуэт разрыва (0..1): ступени-глитчи, рваные пики и мелкая крошка.
  function riftShape(x, flow, seed, wave) {
    const px = x + flow;
    const coarse = noise1(px / (wave * 1.05) + 13.1, seed + 1.3) - 0.5;
    const mid = ridge(noise1(px / (wave * 0.17) + 41.7, seed + 7.9)) - 0.5;
    const mid2 = ridge(noise1(px / (wave * 0.067) + 7.3, seed + 13.1)) - 0.5;
    const fineA = ridge(noise1(px / 23 + 3.3, seed + 31.7)) - 0.5;
    const fineB = ridge(noise1(px / 9.1 + 8.7, seed + 43.1)) - 0.5;
    const fineC = noise1(px / 3.3 + 1.9, seed + 57.7) - 0.5;
    const cell = 11;
    const gx = Math.floor((x + flow * 0.8) / cell) * cell;
    const glitch = noise1(gx / (cell * 2.7) + 5.3, seed + 71.3) - 0.5;
    return clamp01(
      0.5 + coarse * 0.62 + mid * 0.58 + mid2 * 0.32
      + fineA * 0.22 + fineB * 0.12 + fineC * 0.07 + glitch * 0.2
    );
  }

  // Геометрия кромки: массив точек + фактические верх/низ силуэта.
  function buildRift(cfg) {
    const w = cfg.w, step = cfg.step, wave = cfg.wave, amp = cfg.amp, sh = cfg.spike;
    const flow = cfg.flow, time = cfg.time, baseY = cfg.baseY, seed = cfg.seed;
    const pts = [];
    let sum = 0;
    for (let x = -18; x <= w + 18 + step; x += step) {
      const shape = riftShape(x, flow, seed, wave);
      const sp = sh > 0 ? spikeWave(x, flow, seed, time) : 0;
      const rel = (shape - 0.5) * 2 * amp - sp * sh;
      pts.push({ x: x, y: 0, rel: rel, sp: sp });
      sum += rel;
    }
    // Центрируем силуэт: средний уровень точно совпадает с базовой линией.
    const mean = sum / pts.length;
    let yMax = -1e9, yMin = 1e9;
    for (const p of pts) {
      p.y = baseY + (p.rel - mean);
      if (p.y > yMax) yMax = p.y;
      if (p.y < yMin) yMin = p.y;
    }
    return { pts: pts, yMax: yMax, yMin: yMin };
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

  // ---------- Художник разрыва пространства ----------
  // cfg: { w,h,pts,step,xStart,xEnd,line,amp,spike,seed,dir,morphP,glowK,t,flow,paintInner,postInner }
  // dir = 1  → лист ниже кромки (накатывается снизу вверх);
  // dir = -1 → лист выше кромки (перевёрнутая кромка подвала).
  function paintEdge(ctx, cfg) {
    const w = cfg.w, h = cfg.h, pts = cfg.pts, step = cfg.step;
    const xStart = cfg.xStart, xEnd = cfg.xEnd;
    const LINE = cfg.line, AMP = cfg.amp, SH = cfg.spike || 0;
    const seed = cfg.seed, dir = cfg.dir, glowK = cfg.glowK == null ? 1 : cfg.glowK;
    const T = cfg.t || 0;
    const FLOW = cfg.flow || 0;
    const outSign = -dir; // сторона «снаружи» листа (там, где виден предыдущий слой)

    function yAt(x) {
      const i = Math.max(0, Math.min(pts.length - 1, Math.round((x - xStart) / step)));
      return pts[i].y;
    }
    const linePath = new Path2D();
    linePath.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) linePath.lineTo(pts[i].x, pts[i].y);

    const rim = ctx.createLinearGradient(0, 0, w, 0);
    rim.addColorStop(0, '#b9a2ff');
    rim.addColorStop(0.28, '#f1edff');
    rim.addColorStop(0.52, '#8df3ff');
    rim.addColorStop(0.76, '#f3c8ff');
    rim.addColorStop(1, '#a78bfa');

    // 1. Узкий энергетический ореол снаружи (на старом экране) — без «водяной» дымки.
    ctx.save();
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 2.2;
    ctx.lineCap = 'butt';
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = glowK;
    ctx.strokeStyle = 'rgba(109, 76, 255, 0.075)';
    ctx.lineWidth = Math.max(30, AMP * 0.62);
    ctx.stroke(linePath);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.085)';
    ctx.lineWidth = Math.max(11, AMP * 0.2);
    ctx.stroke(linePath);
    ctx.globalAlpha = glowK * 0.18;
    ctx.strokeStyle = rim;
    ctx.lineWidth = 4.2;
    ctx.stroke(linePath);
    ctx.restore();

    // 2. Внутренности листа — всё, что ниже/выше рваного контура, обрезается им.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.lineTo(xEnd, dir > 0 ? h + 30 : -30);
    ctx.lineTo(xStart, dir > 0 ? h + 30 : -30);
    ctx.closePath();
    ctx.clip();

    cfg.paintInner(ctx);

    // Энергия вдоль самой кромки изнутри — идёт по всем зубцам и языкам.
    ctx.save();
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 2.2;
    ctx.lineCap = 'butt';
    ctx.globalAlpha = glowK;
    // Разрывная энергия: штрих идёт не сплошной линией, а рваными сегментами,
    // чтобы кромка читалась как трещина, а не как неоновая обводка.
    ctx.setLineDash([30, 15, 10, 20, 54, 12]);
    ctx.lineDashOffset = -FLOW * 1.4;
    ctx.strokeStyle = 'rgba(124, 92, 246, 0.11)';
    ctx.lineWidth = Math.max(20, AMP * 0.36);
    ctx.stroke(linePath);
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.1)';
    ctx.lineWidth = Math.max(6, AMP * 0.12);
    ctx.stroke(linePath);
    ctx.setLineDash([]);

    // Короткая пелена у кромки — только чтобы смягчить стык с фоном листа.
    const span = AMP * 0.55 + 40;
    const haze = ctx.createLinearGradient(0, LINE, 0, LINE + dir * span);
    haze.addColorStop(0, 'rgba(196, 181, 253, 0.2)');
    haze.addColorStop(0.28, 'rgba(139, 92, 246, 0.1)');
    haze.addColorStop(0.65, 'rgba(56, 189, 248, 0.04)');
    haze.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // Кристаллические грани-осколки, «впаянные» в лист вдоль разрыва.
    const rngS = mulberry32(seed * 40503 + 149);
    const shardN = Math.max(20, Math.round(w / 46));
    const facets = [
      'rgba(167, 139, 250, 0.16)', 'rgba(103, 232, 249, 0.13)',
      'rgba(240, 171, 252, 0.11)', 'rgba(255, 255, 255, 0.075)',
      'rgba(7, 5, 24, 0.32)', 'rgba(196, 181, 253, 0.1)'
    ];
    for (let i = 0; i < shardN; i++) {
      const sx = rngS() * w;
      const y0 = yAt(sx);
      const depth = 6 + Math.pow(rngS(), 1.7) * (AMP * 0.8 + 28);
      const len = 7 + rngS() * 40;
      const skew = (rngS() - 0.5) * len * 1.7;
      ctx.fillStyle = facets[Math.floor(rngS() * facets.length)];
      ctx.beginPath();
      ctx.moveTo(sx, y0 + dir);
      ctx.lineTo(sx + len * 0.55, y0 + dir * depth * 0.42);
      ctx.lineTo(sx + skew, y0 + dir * depth);
      ctx.lineTo(sx - len * 0.45, y0 + dir * depth * 0.3);
      ctx.closePath();
      ctx.fill();
    }

    // Тонкие трещины, расходящиеся от разрыва внутрь листа.
    const rngC = mulberry32(seed * 2246822519 + 37);
    const crackN = Math.max(8, Math.round(w / 130));
    ctx.save();
    ctx.strokeStyle = 'rgba(233, 228, 255, 0.4)';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'miter';
    for (let i = 0; i < crackN; i++) {
      let cx = rngC() * w;
      let cy = yAt(cx) + dir * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      const segs = 2 + Math.floor(rngC() * 2);
      for (let s = 0; s < segs; s++) {
        const len = 8 + rngC() * 20;
        cx += (rngC() - 0.5) * len * 1.25;
        cy += dir * len * (0.62 + rngC() * 0.5);
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }
    ctx.restore();

    // Искры-пиксели и звёздная пыль внутри листа вдоль кромки.
    const sparkBins = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const sparkStyles = [
      'rgba(255, 255, 255, 0.92)', 'rgba(206, 242, 255, 0.82)',
      'rgba(196, 181, 253, 0.72)', 'rgba(240, 171, 252, 0.55)'
    ];
    const rngP = mulberry32(seed * 104729 + 503);
    const sparkN = Math.min(520, Math.max(140, Math.round(w * 0.36)));
    const sparkFall = AMP * 0.95 + 34;
    for (let i = 0; i < sparkN; i++) {
      const sx = rngP() * w;
      const dist = 1 + Math.pow(rngP(), 1.8) * sparkFall;
      const sy = yAt(sx) + dir * dist;
      if (sy < -6 || sy > h + 6) continue;
      const size = 0.7 + Math.pow(rngP(), 2.4) * 2.2;
      const wide = size * (1 + rngP() * 1.8);
      const pick = rngP();
      const b = pick < 0.42 ? 0 : pick < 0.68 ? 1 : pick < 0.88 ? 2 : 3;
      sparkBins[b].rect(sx, sy, wide, size);
    }
    ctx.save();
    ctx.globalAlpha = glowK * (0.86 + (T ? 0.14 * Math.sin(T * 2.1) : 0));
    for (let b = 0; b < sparkBins.length; b++) {
      ctx.fillStyle = sparkStyles[b];
      ctx.fill(sparkBins[b]);
    }
    ctx.restore();

    if (cfg.postInner) cfg.postInner(ctx);
    ctx.restore(); // конец внутренностей

    // 3. Электрические дуги-трещины, вырывающиеся наружу.
    const rngA = mulberry32(seed * 3571 + 307);
    const arcN = Math.max(12, Math.round(w / 72));
    const arcCols = [
      'rgba(241, 237, 255, 0.9)', 'rgba(141, 243, 255, 0.8)',
      'rgba(196, 181, 253, 0.8)', 'rgba(243, 200, 255, 0.7)'
    ];
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 3;
    for (let i = 0; i < arcN; i++) {
      const ax = rngA() * w;
      const ay = yAt(ax) + outSign * 1.5;
      const len = 7 + Math.pow(rngA(), 1.7) * (AMP * 0.72 + 10);
      const skew = (rngA() - 0.5) * len * 0.9;
      const jx = (rngA() - 0.5) * 7;
      const mx = ax + skew * 0.5 + jx;
      const my = ay + outSign * len * 0.55;
      const bx = ax + skew;
      const by = ay + outSign * len;
      const col = arcCols[Math.floor(rngA() * arcCols.length)];
      const speed = 1.7 + rngA() * 2.8;
      const phase = rngA() * 6.283;
      const base = 0.35 + rngA() * 0.55;
      const wd = 0.9 + rngA() * 0.7;
      const pulse = T ? 0.55 + 0.45 * Math.sin(T * speed + phase) : 0.85;
      const alpha = glowK * base * pulse;
      if (T && pulse > 0.62) {
        ctx.globalAlpha = alpha * 0.32;
        ctx.strokeStyle = 'rgba(124, 92, 246, 0.9)';
        ctx.lineWidth = 4.4;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(mx, my); ctx.lineTo(bx, by); ctx.stroke();
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = col;
      ctx.lineWidth = wd;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(mx, my); ctx.lineTo(bx, by); ctx.stroke();
    }
    ctx.restore();

    // 4. Осколки-треугольники, отлетающие от разрыва наружу.
    const rngF = mulberry32(seed * 7919 + 211);
    const shardCount = Math.max(18, Math.round(w / 52));
    const shardFills = [
      slabA(0.94), slabA(0.84), liftA(0.92), 'rgba(167, 139, 250, 0.56)',
      'rgba(103, 232, 249, 0.5)', 'rgba(244, 244, 255, 0.72)'
    ];
    const shardEdges = [
      null, null, 'rgba(196, 181, 253, 0.55)', 'rgba(196, 181, 253, 0.7)',
      'rgba(141, 243, 255, 0.65)', 'rgba(255, 255, 255, 0.85)'
    ];
    ctx.save();
    ctx.lineJoin = 'miter';
    for (let i = 0; i < shardCount; i++) {
      const cx = rngF() * w;
      const baseDy = 4 + Math.pow(rngF(), 1.45) * (AMP * 0.98 + 10);
      const len = 3 + Math.pow(rngF(), 1.9) * (AMP * 0.42 + 8);
      const wid = len * (0.2 + rngF() * 0.3);
      const ang = outSign * Math.PI / 2 + (rngF() - 0.5) * 1.6;
      const ph = rngF() * 6.283;
      const sp = 0.5 + rngF() * 1.1;
      const wob = 1 + rngF() * 0.9;
      // Тёмных осколков ткани больше, чем ярких — светятся только единицы.
      const bin = Math.floor(rngF() * rngF() * shardFills.length);
      const ox = T ? Math.sin(T * sp + ph) * 4 * wob : 0;
      const oy = T ? Math.cos(T * sp * 0.8 + ph) * 3 : 0;
      const px = cx + ox;
      const py = yAt(cx) + outSign * (baseDy + oy);
      if (py < -30 || py > h + 30) continue;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(len * 0.55, 0);
      ctx.lineTo(-len * 0.38, wid);
      ctx.lineTo(-len * 0.12, 0);
      ctx.lineTo(-len * 0.42, -wid * 0.85);
      ctx.closePath();
      ctx.fillStyle = shardFills[bin];
      ctx.fill();
      if (shardEdges[bin]) {
        ctx.strokeStyle = shardEdges[bin];
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();

    // 5. Горизонтальные глитч-полосы — «пространство рвётся по строкам».
    const rngG = mulberry32(seed * 2654435761 + 131);
    const barBins = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const barStyles = [
      'rgba(255, 255, 255, 0.86)', 'rgba(190, 232, 255, 0.72)',
      'rgba(196, 181, 253, 0.66)', liftA(0.82), slabA(0.88)
    ];
    const barN = Math.min(420, Math.max(90, Math.round(w * 0.28)));
    const barFall = AMP * 1.55 + 30;
    for (let i = 0; i < barN; i++) {
      const gx = rngG() * w;
      const dist = 2 + Math.pow(rngG(), 1.85) * barFall;
      const gy = yAt(gx) + outSign * dist;
      const len = 2 + Math.pow(rngG(), 2.1) * 26;
      const th = 0.8 + Math.pow(rngG(), 2) * 1.7;
      const ph = rngG() * 6.283;
      const sp = 0.5 + rngG() * 0.9;
      const drift = T ? Math.sin(T * sp + ph) * 5 : 0;
      const pick = rngG();
      const b = pick < 0.34 ? 0 : pick < 0.56 ? 1 : pick < 0.76 ? 2 : pick < 0.9 ? 3 : 4;
      if (gy < -8 || gy > h + 8) continue;
      barBins[b].rect(gx + drift, gy, len, th);
    }
    ctx.save();
    ctx.globalAlpha = glowK;
    for (let b = 0; b < barBins.length; b++) {
      ctx.fillStyle = barStyles[b];
      ctx.fill(barBins[b]);
    }
    ctx.restore();

    // 6. Звёздная пыль и пиксельные искры, выброшенные наружу.
    const rngD = mulberry32(seed * 15485863 + 71);
    const dustBins = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const dustStyles = [
      'rgba(255, 255, 255, 0.95)', 'rgba(190, 226, 255, 0.82)',
      'rgba(196, 181, 253, 0.72)', 'rgba(240, 171, 252, 0.55)'
    ];
    const dustN = Math.min(420, Math.max(100, Math.round(w * 0.24)));
    const dustFall = AMP * 1.45 + 26;
    for (let i = 0; i < dustN; i++) {
      const sx = rngD() * w;
      const dist = 2 + Math.pow(rngD(), 1.55) * dustFall;
      const sy = yAt(sx) + outSign * dist;
      const size = 0.7 + Math.pow(rngD(), 3) * 2.3;
      const ph = rngD() * 6.283;
      const pick = rngD();
      const b = pick < 0.46 ? 0 : pick < 0.72 ? 1 : pick < 0.9 ? 2 : 3;
      if (sy < -8 || sy > h + 8) continue;
      const dx = T ? Math.sin(T * 0.7 + ph) * 1.6 : 0;
      dustBins[b].rect(sx + dx, sy, size, size);
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = glowK * (0.85 + (T ? 0.15 * Math.sin(T * 1.7 + 1.1) : 0));
    for (let b = 0; b < dustBins.length; b++) {
      ctx.fillStyle = dustStyles[b];
      ctx.fill(dustBins[b]);
    }
    ctx.restore();

    // 7. Крупные блики-звёздочки на кромке (мерцают в покое).
    const rngL = mulberry32(seed * 49979687 + 17);
    const glintN = Math.max(4, Math.round(w / 240));
    for (let i = 0; i < glintN; i++) {
      const gx = (0.06 + rngL() * 0.88) * w;
      const dist = 3 + rngL() * (AMP * 0.42);
      const gy = yAt(gx) + outSign * dist;
      const rad = 7 + rngL() * 13;
      const speed = 1.4 + rngL() * 2.2;
      const ph = rngL() * 6.283;
      const base = 0.35 + rngL() * 0.45;
      const tw = T ? 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(T * speed + ph), 1.6) : 0.85;
      if (gy < -rad * 2 || gy > h + rad * 2) continue;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = glowK * base * tw;
      const gr = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
      gr.addColorStop(0, 'rgba(255,255,255,0.95)');
      gr.addColorStop(0.25, 'rgba(190,220,255,0.55)');
      gr.addColorStop(0.6, 'rgba(139,92,246,0.2)');
      gr.addColorStop(1, 'rgba(139,92,246,0)');
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(gx, gy, rad, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(gx - rad * 0.85, gy); ctx.lineTo(gx + rad * 0.85, gy);
      ctx.moveTo(gx, gy - rad * 1.35); ctx.lineTo(gx, gy + rad * 1.35);
      ctx.stroke();
      ctx.restore();
    }

    // 8. Раскалённая кайма по самому контуру разрыва + белые пики.
    ctx.save();
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 2.4;
    ctx.lineCap = 'butt';
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = glowK * 0.55;
    ctx.strokeStyle = 'rgba(124, 92, 246, 0.7)';
    ctx.lineWidth = Math.max(8, AMP * 0.17);
    ctx.stroke(linePath);
    ctx.globalAlpha = glowK * 0.62;
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.6)';
    ctx.lineWidth = Math.max(3, AMP * 0.06);
    ctx.stroke(linePath);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = glowK * 0.9;
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.7;
    // Кайма тоже рвётся: длинные и короткие штрихи с пропусками.
    ctx.setLineDash([52, 6, 16, 9, 80, 13, 24, 7, 9, 11]);
    ctx.lineDashOffset = -FLOW * 2.1;
    ctx.stroke(linePath);
    ctx.setLineDash([]);

    // Белая «раскалённая» кромка на языках и высоких зубцах.
    let hot = null;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 1.25;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const isHot = p.sp > 0.26 || (p.rel < -(AMP * 0.3 + SH * 0.35));
      if (isHot) {
        if (!hot) { hot = new Path2D(); hot.moveTo(p.x, p.y); } else hot.lineTo(p.x, p.y);
      } else if (hot) {
        ctx.stroke(hot);
        hot = null;
      }
    }
    if (hot) ctx.stroke(hot);

    // Светящиеся кончики самых высоких языков.
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 2; i < pts.length - 2; i++) {
      const p = pts[i];
      if (p.sp > 0.52 && p.sp >= pts[i - 1].sp && p.sp > pts[i + 1].sp) {
        const rr = 7 + p.sp * 14;
        const gr = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rr);
        gr.addColorStop(0, 'rgba(255,255,255,' + (0.7 * glowK).toFixed(3) + ')');
        gr.addColorStop(0.35, 'rgba(180,225,255,' + (0.32 * glowK).toFixed(3) + ')');
        gr.addColorStop(1, 'rgba(139,92,246,0)');
        ctx.globalAlpha = 1;
        ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  // ---------- Статичный фон листа (кэш по seed + размерам) ----------
  // Рисуется один раз в offscreen-canvas: цвет --slab, туманности, звёзды и
  // нижний фейд к цвету --slab (бесшовный стык с подвалом).
  const bgCache = new Map();
  function buildBg(seed, w, h, dpr) {
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return c;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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

    const rng = mulberry32(seed * 2654435761 + 5);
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
      if (bgCache.size > 10) {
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
    edgeT: 1e5,
    prev: turnEl.querySelector('.hero, .page-head'),
    prevOp: '1.000'
  } : null;

  const sheets = sheetEls.map((el) => {
    const canvas = el.querySelector('canvas.sheet-bg');
    if (!canvas) return null;
    return {
      el: el,
      canvas: canvas,
      body: el.querySelector('.sheet-body'),
      seed: Number(canvas.dataset.seed) || 1,
      w: 0, h: 0, dpr: 1,
      revealed: false, rising: false, clip: ''
    };
  }).filter(Boolean);

  function prepareTurn() {
    if (!turn) return;
    if (!fitCanvas(turn.canvas)) return;
    turn.w = turn.canvas.clientWidth;
    turn.h = turn.canvas.clientHeight;
    turn.dpr = turn.canvas.width / turn.w;
    turn.lastKey = null;
  }

  function prepareSheets() {
    for (const s of sheets) {
      if (!fitCanvas(s.canvas)) continue;
      s.w = s.canvas.clientWidth;
      s.h = s.canvas.clientHeight;
      s.dpr = s.canvas.width / s.w;
      const ctx = s.canvas.getContext('2d');
      if (!ctx) continue;
      ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      ctx.clearRect(0, 0, s.w, s.h);
      ctx.drawImage(getBg(s.seed, s.w, s.h, s.dpr), 0, 0, s.w, s.h);
    }
  }

  // Полный кадр перелистывания при прогрессе q и времени idle-анимации time.
  // q = 0 — старый экран; q = INTRO — контент погас, разрыв ещё за экраном;
  // q = 1 — разрыв ушёл за верх, виден чистый фон листа.
  function drawTurn(t, q, time) {
    const ctx = t.canvas.getContext('2d');
    if (!ctx) return;
    const w = t.w, h = t.h, dpr = t.dpr, AMP = view.amp, SH = view.spike;
    const bg = getBg(t.seed, w, h, dpr);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (q >= doneQ()) {
      ctx.drawImage(bg, 0, 0, w, h);
      t.edgeT = -1e5;
      return;
    }
    const p = clamp01((q - INTRO) / (1 - INTRO));
    if (p <= 0) {
      // Разрыв ещё не начался: холст прозрачный, виден только старый экран.
      t.edgeT = h + 400;
      return;
    }

    const reduce = reduceMotion;
    const T = reduce ? 0 : time;
    const flow = (reduce ? 0 : p * 300 + T * 13);
    // Базовая линия идёт от «чуть ниже низа» до «чуть выше верха».
    const E = (h + view.reach) - p * (h + 2 * view.reach);
    const wave = Math.max(340, Math.min(w * 0.9, 1080));
    const step = w > 760 ? 3 : 2.6;
    const geo = buildRift({
      w: w, baseY: E, amp: AMP, spike: SH, seed: t.seed, flow: flow, wave: wave, step: step, time: T
    });
    // Нижняя точка кромки: по ней обрезается содержимое листа, чтобы карточки
    // не вылезали поверх разрыва.
    t.edgeT = geo.yMax + 10;
    const morphP = reduce ? 0.5 : p;

    paintEdge(ctx, {
      w: w, h: h, pts: geo.pts, step: step,
      xStart: geo.pts[0].x, xEnd: geo.pts[geo.pts.length - 1].x,
      line: E, amp: AMP, spike: SH, seed: t.seed, dir: 1,
      morphP: morphP, glowK: 1, t: T, flow: flow,
      paintInner: function (c) {
        // Лёгкий параллакс фона листа: он наезжает снизу и встаёт на место к концу.
        const bgShift = reduce ? 0 : (1 - q) * (1 - q) * h * 0.2;
        c.fillStyle = SLAB;
        c.fillRect(0, 0, w, h);
        c.drawImage(bg, 0, bgShift, w, h);
        // Туманности, «переливающиеся» вдоль разрыва (внутри листа).
        c.save();
        glow(c, w * (0.14 + 0.05 * morphP), E + AMP * 0.35, Math.max(300, w * 0.34), AMP * 1.7 + 70, [
          [0, 'rgba(139, 92, 246, 0.34)'],
          [0.55, 'rgba(139, 92, 246, 0.11)'],
          [1, 'rgba(139, 92, 246, 0)']
        ]);
        glow(c, w * (0.84 - 0.06 * morphP), E + AMP * 0.6, Math.max(260, w * 0.3), AMP * 1.5 + 60, [
          [0, 'rgba(34, 211, 238, 0.2)'],
          [0.6, 'rgba(34, 211, 238, 0.06)'],
          [1, 'rgba(34, 211, 238, 0)']
        ]);
        glow(c, w * (0.52 + 0.06 * (morphP - 0.5)), E + AMP * 0.7, Math.max(220, w * 0.24), AMP * 1.4 + 48, [
          [0, 'rgba(244, 114, 182, 0.15)'],
          [0.6, 'rgba(244, 114, 182, 0.05)'],
          [1, 'rgba(244, 114, 182, 0)']
        ]);
        c.restore();
      }
    });
  }

  // ---------- Кромка подвала (лист → тёмный космос) ----------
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

    const center = h * 0.6;
    const amp = Math.max(16, Math.min(h * 0.2, 42));
    const spike = Math.round(amp * 0.85);
    const wave = Math.max(280, Math.min(w * 0.8, 900));
    const step = w > 760 ? 3 : 2.6;
    const flow = 73;
    const geo = buildRift({ w: w, baseY: center, amp: amp, spike: spike, seed: seed, flow: flow, wave: wave, step: step, time: 0 });

    paintEdge(ctx, {
      w: w, h: h, pts: geo.pts, step: step,
      xStart: geo.pts[0].x, xEnd: geo.pts[geo.pts.length - 1].x,
      line: center, amp: amp, spike: spike, seed: seed, dir: -1,
      morphP: 0.5, glowK: 1, t: 0, flow: flow,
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
      // Верхние 34px — ровно цвет --slab (бесшовный стык с низом листа).
      postInner: function (c) {
        const fade = c.createLinearGradient(0, 0, 0, 34);
        fade.addColorStop(0, slabA(1));
        fade.addColorStop(1, slabA(0));
        c.fillStyle = fade;
        c.fillRect(0, 0, w, 34);
      }
    });
  }

  // ---------- Скролл: кромка следует за скроллом с инерцией и живёт в покое ----------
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
  function updateClip(edgeT) {
    for (const s of sheets) {
      if (!s.body) continue;
      const top = s.body.getBoundingClientRect().top;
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

  function tick(ts) {
    rafId = 0;
    const now = typeof ts === 'number' ? ts : performance.now();
    const dt = Math.min(50, Math.max(1, now - (lastTs || now - 16)));
    lastTs = now;
    const D = view.track;
    const sY = window.pageYOffset || root.scrollTop || (document.body ? document.body.scrollTop : 0) || 0;
    let needMore = false;

    if (turn && turn.w) {
      const target = clamp01(sY / D);
      if (!turn.ready) {
        turn.q = target;
        turn.ready = true;
      } else if (reduceMotion) {
        turn.q = target;
      } else if (turn.q !== target) {
        // Экспоненциальное сглаживание: кромка «плывёт» за скроллом и мягко догоняет.
        const k = 1 - Math.exp(-dt / 110);
        turn.q += (target - turn.q) * k;
        if (Math.abs(target - turn.q) < 0.0006) turn.q = target;
        else needMore = true;
      }

      const q = turn.q;
      const dq = doneQ();
      const done = q >= dq;
      const p = clamp01((q - INTRO) / (1 - INTRO));
      const edgeVisible = p > 0 && !done;

      // Idle-анимация: пока кромка на экране и пользователь не скроллит, время
      // продолжает идти, и разрыв «живёт» (зубцы дышат, дуги мерцают и т.д.).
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
        drawTurn(turn, q, turn.time);
      }

      // Сначала (за первые INTRO пути) гаснет содержимое старого экрана —
      // только после этого в кадре появляется разрыв.
      if (turn.prev) {
        const op = (1 - smoothstep(q, 0.004, INTRO)).toFixed(3);
        if (turn.prevOp !== op) {
          turn.prevOp = op;
          turn.prev.style.opacity = op === '1.000' ? '' : op;
          turn.prev.style.pointerEvents = Number(op) < 0.05 ? 'none' : '';
        }
      }

      // Когда кромка ушла за верх: turn прячется, лист показывает тот же фон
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
        updateClip(turn.edgeT);
      } else {
        setRising(false);
      }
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
      bgCache.clear();
      measure();
      prepareTurn();
      prepareSheets();
      drawFooter();
      tick();
    }, 120);
  }

  if (reduceQuery.addEventListener) {
    reduceQuery.addEventListener('change', (e) => {
      reduceMotion = e.matches;
      if (turn) { turn.lastKey = null; turn.time = 0; }
      requestTick();
    });
  } else if (reduceQuery.addListener) {
    reduceQuery.addListener((e) => {
      reduceMotion = e.matches;
      if (turn) { turn.lastKey = null; turn.time = 0; }
      requestTick();
    });
  }

  measure();
  prepareTurn();
  prepareSheets();
  drawFooter();
  tick();

  window.addEventListener('scroll', requestTick, { passive: true });
  window.addEventListener('load', requestTick);
  window.addEventListener('resize', onResize);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(requestTick).catch(() => {});
  }
})();
