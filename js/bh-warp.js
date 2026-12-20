// Кинематографичный варп-переход между симуляцией ЧД и картой Галактики
// (этап 3, только тестовая ветка). Полноэкранный 2D-canvas поверх #bh-viewport.
//
// Новая хореография:
//   'in'  (ЧД → карта): живой отъезд от ЧД (симуляция продолжает идти) →
//        чистый варп без симуляции → крупный план рукава Ориона у маркера
//        «вы здесь» → зум-аут от рукава до всей карты.
//   'out' (карта → ЧД): наезд из текущего вида карты на тот же рукав →
//        обратный варп → живое появление ЧД из маленького кадра.
//
// Варп больше не запускает собственный requestAnimationFrame: кадры ведёт
// главный цикл game.js через tick()/render()/complete(). Это важно для WebGL2
// с preserveDrawingBuffer:false — живой кадр симуляции читается сразу после
// renderFrame(), пока буфер ещё не очищен композитингом.
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  // Фазы в секундах. Открытие и закрытие — точное зеркало друг друга.
  const T_DEPART = 1.35;
  const T_WARP = 2.50;
  const T_ZOOM = 2.35;
  const DURATION_IN = T_DEPART + T_WARP + T_ZOOM;
  const DURATION_OUT = DURATION_IN;
  const F_DEPART = T_DEPART / DURATION_IN;
  const F_WARP = T_WARP / DURATION_IN;
  const F_ZOOM = T_ZOOM / DURATION_IN;
  const REVEAL_IN = F_DEPART + F_WARP; // карта открывается под зум-аутом
  const MAP_ZOOM = 3.0;                // крупный план ≈ 3× карты
  const Z_NEAR = 0.14;
  const Z_FAR = 1.0;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smooth(a, b, x) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function frac(x) { return x - Math.floor(x); }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 10), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }
  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + clamp(a, 0, 1).toFixed(3) + ')';
  }

  function starColor(u) {
    if (u < 0.48) return [204, 222, 255];
    if (u < 0.70) return [184, 204 + Math.round((u - 0.48) * 80), 255];
    if (u < 0.86) return [255, 234, 210];
    if (u < 0.95) return [226, 208, 255];
    return [255, 198, 226];
  }
  function armStarColor(u) {
    if (u < 0.50) return [196, 218, 255];
    if (u < 0.72) return [228, 236, 255];
    if (u < 0.86) return [255, 218, 174];
    if (u < 0.94) return [255, 190, 204];
    return [255, 168, 196];
  }

  const GLOW_COLORS = {
    blue: [112, 160, 255],
    violet: [150, 112, 255],
    rose: [255, 104, 160],
    warm: [255, 188, 120],
    gold: [255, 218, 138],
    teal: [98, 220, 218],
    white: [232, 240, 255],
    dark: [8, 5, 16]
  };
  const glowCache = Object.create(null);
  function glowSprite(name, soft) {
    const key = name + (soft ? ':s' : ':h');
    if (glowCache[key]) return glowCache[key];
    const col = GLOW_COLORS[name] || GLOW_COLORS.white;
    const s = 96;
    const cv = document.createElement('canvas');
    cv.width = s; cv.height = s;
    const c = cv.getContext('2d');
    if (!c) return null;
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    if (name === 'dark') {
      g.addColorStop(0, rgba(col, 0.78));
      g.addColorStop(0.35, rgba(col, 0.46));
      g.addColorStop(0.72, rgba(col, 0.14));
      g.addColorStop(1, rgba(col, 0));
    } else if (soft) {
      g.addColorStop(0, rgba(col, 0.50));
      g.addColorStop(0.38, rgba(col, 0.22));
      g.addColorStop(0.72, rgba(col, 0.055));
      g.addColorStop(1, rgba(col, 0));
    } else {
      g.addColorStop(0, rgba(col, 0.95));
      g.addColorStop(0.13, rgba(col, 0.78));
      g.addColorStop(0.36, rgba(col, 0.24));
      g.addColorStop(0.70, rgba(col, 0.05));
      g.addColorStop(1, rgba(col, 0));
    }
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
    glowCache[key] = cv;
    return cv;
  }

  function create(opts) {
    opts = opts || {};
    const canvas = opts.canvas || document.getElementById('bh-warp-canvas');
    if (!canvas) return null;

    let ctx = null;
    let W = 2, H = 2, DPR = 1;
    let playing = false;
    let dir = 'in';
    let dur = DURATION_IN;
    let elapsed = 0;
    let travel = 0;
    let revealed = false;
    let liveEnded = false;
    let simStarted = false;
    let fromShot = null;
    let toShot = null;
    let anchor = { x: 1, y: 1, angle: -0.12 };
    let cbReveal = null;
    let cbLiveEnd = null;
    let cbSimStart = null;
    let cbDone = null;
    let stars = null;
    let dust = null;
    let arm = null;
    let featherDst = null;

    function ensureCtx() {
      if (ctx) return ctx;
      try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
      return ctx;
    }
    function resize() {
      const host = canvas.parentElement || canvas;
      const w = Math.max(2, host.clientWidth || 2);
      const h = Math.max(2, host.clientHeight || 2);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w === W && h === H && dpr === DPR && stars) return;
      W = w; H = h; DPR = dpr;
      canvas.width = Math.max(2, Math.round(w * dpr));
      canvas.height = Math.max(2, Math.round(h * dpr));
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      if (!stars) buildStars();
      if (!arm) buildArm();
    }
    function normalizeAnchor(a) {
      return {
        x: a && isFinite(a.x) ? Number(a.x) : W / 2,
        y: a && isFinite(a.y) ? Number(a.y) : H / 2,
        angle: a && isFinite(a.angle) ? Number(a.angle) : -0.12
      };
    }

    // ---- Звёздный варп: объём, перспектива, короткие отдельные штрихи ----
    function buildStars() {
      const rng = mulberry32((opts.seed || 20261220) ^ 0x9E3779B9);
      const n = 150;
      stars = new Array(n);
      for (let i = 0; i < n; i++) {
        const u = rng();
        stars[i] = {
          a: rng() * TAU,
          r: (0.045 + 0.80 * Math.pow(rng(), 1.35)) * Z_FAR,
          z0: Z_NEAR + (Z_FAR - Z_NEAR) * rng(),
          sp: 0.55 + rng() * 0.85,
          swirl: (rng() < 0.5 ? -1 : 1) * (0.14 + rng() * 0.92),
          sz: 0.60 + rng() * 1.45,
          bright: 0.42 + rng() * 0.62,
          col: starColor(u)
        };
      }
      dust = [];
      const nd = 54;
      for (let i = 0; i < nd; i++) {
        dust.push({
          x: rng(), y: rng(),
          size: 0.45 + rng() * 1.05,
          alpha: 0.10 + rng() * 0.26,
          tw: rng() * TAU,
          col: starColor(rng())
        });
      }
    }
    function wrapZ(z) {
      const span = Z_FAR - Z_NEAR;
      return Z_NEAR + ((((z - Z_NEAR) % span) + span) % span);
    }
    function warpCam() {
      return {
        roll: Math.sin(travel * 0.33 + 0.9) * 0.10 + Math.sin(travel * 0.12) * 0.035,
        x: Math.sin(travel * 0.41 + 1.2) * W * 0.034 + Math.sin(travel * 0.17 + 0.2) * W * 0.012,
        y: Math.cos(travel * 0.35 + 0.6) * H * 0.030 + Math.sin(travel * 0.21 + 1.7) * H * 0.012
      };
    }
    function projectStar(s, atTravel, cam, F, cx, cy) {
      const z = wrapZ(s.z0 - atTravel * s.sp);
      const near = 1 - (z - Z_NEAR) / (Z_FAR - Z_NEAR);
      const a = s.a + s.swirl * near * 0.92;
      const u = s.r * Math.cos(a) / z * F;
      const v = s.r * Math.sin(a) / z * F;
      const ca = Math.cos(cam.roll), sa = Math.sin(cam.roll);
      return {
        x: cx + cam.x + u * ca - v * sa,
        y: cy + cam.y + u * sa + v * ca,
        z: z,
        near: near
      };
    }
    function drawWarpDust(c, vis, time) {
      if (!dust) return;
      const cam = warpCam();
      for (let i = 0; i < dust.length; i++) {
        const d = dust[i];
        const tw = 0.80 + 0.20 * Math.sin(d.tw + time * 1.35);
        const x = frac(d.x + cam.x * 0.0006 + time * 0.002) * W;
        const y = frac(d.y + cam.y * 0.0008 + time * 0.0013) * H;
        c.globalAlpha = vis * d.alpha * tw;
        c.fillStyle = rgba(d.col, 1);
        c.fillRect(x, y, d.size, d.size);
      }
      c.globalAlpha = 1;
    }
    function drawWarpStars(c, vis, speed, time) {
      if (!stars || vis <= 0.003) return;
      const cx = W / 2, cy = H / 2;
      const F = Math.min(W, H) * 0.80;
      const maxR = Math.hypot(W, H) * 0.58;
      const cam = warpCam();
      const lag = Math.max(0.002, (speed || 0.6) * 0.018);
      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      drawWarpDust(c, vis * 0.65, time);
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        const p1 = projectStar(s, travel, cam, F, cx, cy);
        const p0 = projectStar(s, travel - lag, cam, F, cx, cy);
        const depth = clamp(p1.near, 0, 1);
        const dist = Math.hypot(p1.x - cx, p1.y - cy);
        const edge = 1 - smooth(0.82, 1.06, dist / Math.max(1, maxR));
        const alpha = s.bright * vis * smooth(0.0, 0.08, depth) * edge *
          (0.40 + 0.72 * Math.pow(depth, 0.66));
        if (alpha < 0.015) continue;
        const col = s.col;
        let x0 = p0.x, y0 = p0.y, x1 = p1.x, y1 = p1.y;
        const crossed = p0.z < p1.z;
        let len = crossed ? 0 : Math.hypot(x1 - x0, y1 - y0);
        // Длина штриха ограничена: даже близкая звезда остаётся короткой
        // «полосочкой», а не превращается в сплошную линию.
        const cap = Math.min(W, H) * (0.013 + 0.022 * depth);
        if (len > cap) {
          const k = cap / len;
          x0 = x1 + (x0 - x1) * k;
          y0 = y1 + (y0 - y1) * k;
          len = cap;
        }
        const lw = s.sz * (0.62 + 0.88 * depth);
        if (len < 0.9) {
          const rad = Math.max(0.5, s.sz * (0.46 + 0.34 * depth));
          c.fillStyle = rgba(col, alpha);
          c.beginPath();
          c.arc(x1, y1, rad, 0, TAU);
          c.fill();
        } else {
          c.strokeStyle = rgba(col, alpha);
          c.lineWidth = lw;
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
          // Мягкая искра на «голове» близкого штриха — глубина и блеск.
          if (depth > 0.42 && alpha > 0.30) {
            const spr = glowSprite('white', true);
            if (spr) {
              const gs = lw * (7 + 9 * depth);
              c.globalAlpha = clamp(alpha * 0.40, 0, 0.52);
              c.drawImage(spr, x1 - gs / 2, y1 - gs / 2, gs, gs);
              c.globalAlpha = 1;
            }
          }
        }
      }
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    }
    function drawWarpBackdrop(c, vis, time) {
      if (vis <= 0.003) return;
      const cx = W / 2, cy = H / 2;
      const maxR = Math.hypot(W, H) * 0.66;
      const dx = Math.sin(time * 0.21 + 0.7) * W * 0.025;
      const dy = Math.cos(time * 0.17 + 1.1) * H * 0.022;
      let g = c.createRadialGradient(cx + dx, cy + dy, 0, cx + dx, cy + dy, maxR);
      g.addColorStop(0, 'rgba(56,40,122,' + (0.34 * vis).toFixed(3) + ')');
      g.addColorStop(0.42, 'rgba(25,18,62,' + (0.24 * vis).toFixed(3) + ')');
      g.addColorStop(0.78, 'rgba(10,8,28,' + (0.11 * vis).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(2,2,8,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
      g = c.createRadialGradient(cx - W * 0.22, cy + H * 0.20, 0, cx - W * 0.22, cy + H * 0.20, maxR * 0.68);
      g.addColorStop(0, 'rgba(112,58,94,' + (0.10 * vis).toFixed(3) + ')');
      g.addColorStop(0.55, 'rgba(52,28,64,' + (0.05 * vis).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
    }

    // ---- Крупный план рукава Ориона: звёзды, газ, пыль, HII ----
    function buildArm() {
      const rng = mulberry32((opts.seed || 20261220) ^ 0x51ED270B);
      const out = { bg: [], gas: [], dust: [], stars: [], bright: [], hii: [] };
      for (let i = 0; i < 190; i++) {
        out.bg.push({
          u: (rng() * 2 - 1) * 0.96,
          v: (rng() * 2 - 1) * 0.96,
          size: 0.55 + rng() * 1.35,
          alpha: 0.10 + rng() * 0.34,
          tw: rng() * TAU,
          col: starColor(rng())
        });
      }
      const gasNames = ['violet', 'blue', 'teal', 'rose', 'warm'];
      for (let i = 0; i < 26; i++) {
        out.gas.push({
          u: (rng() * 2 - 1) * 0.94,
          v: gauss(rng) * (0.035 + rng() * 0.050) + (rng() < 0.28 ? 0.045 : 0),
          size: 0.075 + rng() * 0.20,
          alpha: 0.055 + rng() * 0.125,
          glow: gasNames[Math.floor(rng() * gasNames.length)]
        });
      }
      for (let i = 0; i < 12; i++) {
        out.dust.push({
          u: (rng() * 2 - 1) * 0.92,
          v: gauss(rng) * 0.036 + 0.045,
          size: 0.075 + rng() * 0.16,
          alpha: 0.14 + rng() * 0.20
        });
      }
      for (let i = 0; i < 360; i++) {
        const u = (rng() * 2 - 1) * 0.94;
        const wide = rng() < 0.17;
        const v = gauss(rng) * (wide ? 0.105 : (0.026 + rng() * 0.058)) +
          (wide ? 0.0 : (rng() - 0.5) * 0.016);
        const t = rng();
        out.stars.push({
          u: u, v: v,
          size: 0.45 + rng() * 1.45,
          alpha: 0.30 + rng() * 0.66,
          tw: rng() * TAU,
          col: armStarColor(t)
        });
      }
      for (let i = 0; i < 16; i++) {
        out.bright.push({
          u: (rng() * 2 - 1) * 0.86,
          v: gauss(rng) * 0.055,
          size: 0.9 + rng() * 1.7,
          alpha: 0.58 + rng() * 0.36,
          tw: rng() * TAU,
          col: armStarColor(rng())
        });
      }
      // Пара «туманных» сгустков Ориона: розовая HII-область и голубое
      // отражённое свечение чуть в стороне от маркера.
      for (let i = 0; i < 10; i++) {
        const knot = i < 6;
        out.hii.push({
          u: knot ? 0.10 + (rng() - 0.5) * 0.22 : (rng() * 2 - 1) * 0.80,
          v: knot ? (rng() - 0.5) * 0.034 : gauss(rng) * 0.07,
          size: knot ? 0.060 + rng() * 0.080 : 0.038 + rng() * 0.058,
          alpha: knot ? 0.17 + rng() * 0.18 : 0.08 + rng() * 0.12,
          glow: knot ? (rng() < 0.62 ? 'rose' : 'violet') : 'teal'
        });
      }
      arm = out;
    }
    function layerK(scale, depth) {
      return Math.pow(Math.max(0.0001, scale), depth);
    }
    function armPoint(center, ca, sa, u, v, k, D) {
      return {
        x: center.x + (u * ca - v * sa) * D * k,
        y: center.y + (u * sa + v * ca) * D * k
      };
    }
    function drawArmMarker(c, center, scale, alpha, time) {
      const D = Math.max(W, H);
      const k = Math.pow(Math.max(0.0001, scale), 1.0);
      const r = Math.max(5, D * 0.018 * k);
      const pulse = 0.82 + 0.18 * Math.sin(time * 2.1);
      const gs = r * 7.5;
      const glow = glowSprite('gold', true);
      c.globalCompositeOperation = 'lighter';
      if (glow) {
        c.globalAlpha = alpha * 0.55 * pulse;
        c.drawImage(glow, center.x - gs / 2, center.y - gs / 2, gs, gs);
      }
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = alpha * 0.90;
      c.strokeStyle = 'rgba(255,214,122,0.95)';
      c.lineWidth = Math.max(1, 1.15 * Math.min(1.6, k + 0.45));
      c.beginPath();
      c.arc(center.x, center.y, r, 0, TAU);
      c.stroke();
      c.globalAlpha = alpha;
      c.fillStyle = '#ffd166';
      c.beginPath();
      c.arc(center.x, center.y, Math.max(1.5, r * 0.24), 0, TAU);
      c.fill();
      if (k > 0.48) {
        c.globalAlpha = alpha * 0.86;
        c.fillStyle = '#ffd166';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '600 ' + Math.max(8, Math.round(10 * Math.min(1.15, k))) + 'px "Manrope", "Segoe UI", sans-serif';
        c.fillText('ВЫ ЗДЕСЬ', center.x, center.y + r + 13 * k);
      }
      c.globalAlpha = 1;
      c.textAlign = 'start';
      c.textBaseline = 'alphabetic';
    }
    function drawArm(c, o) {
      if (!arm || !o) return;
      const alpha = clamp(o.alpha, 0, 1);
      if (alpha <= 0.003) return;
      const scale = Math.max(0.0001, o.scale);
      const D = Math.max(W, H);
      const center = o.center || { x: W / 2, y: H / 2 };
      const ca = Math.cos(o.angle || 0), sa = Math.sin(o.angle || 0);
      const time = o.time || 0;
      const bgR = Math.max(2, D * 0.92 * Math.pow(scale, 0.62));
      let g = c.createRadialGradient(center.x, center.y, 0, center.x, center.y, bgR);
      g.addColorStop(0, 'rgba(8,7,22,' + (0.97 * alpha).toFixed(3) + ')');
      g.addColorStop(0.55, 'rgba(6,5,18,' + (0.91 * alpha).toFixed(3) + ')');
      g.addColorStop(0.84, 'rgba(4,4,12,' + (0.48 * alpha).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(2,2,8,0)');
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);

      // Световая полоса рукава вдоль его оси: холодный внешний край и
      // тёплый внутренний — крупный план читается как полоса Галактики.
      const bandK = layerK(scale, 0.94);
      if (bandK > 0.02) {
        const bh = D * 0.135 * bandK;
        const bl = D * 1.10 * bandK;
        c.save();
        c.translate(center.x, center.y);
        c.rotate(o.angle || 0);
        c.globalCompositeOperation = 'lighter';
        const band = c.createLinearGradient(0, -bh, 0, bh);
        band.addColorStop(0, 'rgba(40,52,110,0)');
        band.addColorStop(0.28, 'rgba(72,86,172,' + (0.16 * alpha).toFixed(3) + ')');
        band.addColorStop(0.52, 'rgba(118,96,194,' + (0.20 * alpha).toFixed(3) + ')');
        band.addColorStop(0.74, 'rgba(172,106,158,' + (0.12 * alpha).toFixed(3) + ')');
        band.addColorStop(1, 'rgba(90,40,80,0)');
        c.fillStyle = band;
        c.fillRect(-bl, -bh, bl * 2, bh * 2);
        c.restore();
        c.globalCompositeOperation = 'source-over';
      }

      const bgK = layerK(scale, 0.55);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < arm.bg.length; i++) {
        const p = arm.bg[i];
        const q = armPoint(center, ca, sa, p.u, p.v, bgK, D);
        const tw = 0.78 + 0.22 * Math.sin(p.tw + time * 1.15);
        c.globalAlpha = alpha * p.alpha * tw;
        c.fillStyle = rgba(p.col, 1);
        const s = Math.max(0.4, p.size * Math.min(1.25, 0.65 + 0.35 * scale));
        c.fillRect(q.x, q.y, s, s);
      }
      c.globalAlpha = 1;

      const gasK = layerK(scale, 0.82);
      for (let i = 0; i < arm.gas.length; i++) {
        const p = arm.gas[i];
        const q = armPoint(center, ca, sa, p.u, p.v, gasK, D);
        const size = Math.max(2, p.size * D * gasK);
        const spr = glowSprite(p.glow, true);
        if (!spr) continue;
        c.globalAlpha = alpha * p.alpha;
        c.drawImage(spr, q.x - size / 2, q.y - size / 2, size, size);
      }
      const hiiK = layerK(scale, 0.90);
      for (let i = 0; i < arm.hii.length; i++) {
        const p = arm.hii[i];
        const q = armPoint(center, ca, sa, p.u, p.v, hiiK, D);
        const size = Math.max(2, p.size * D * hiiK * 2.2);
        const spr = glowSprite(p.glow, true);
        if (!spr) continue;
        c.globalAlpha = alpha * p.alpha;
        c.drawImage(spr, q.x - size / 2, q.y - size / 2, size, size);
      }
      c.globalAlpha = 1;

      // Пылевые полосы: мягкие тёмные сгустки поверх газа.
      const dustK = layerK(scale, 0.96);
      c.globalCompositeOperation = 'source-over';
      const dustSpr = glowSprite('dark', true);
      if (dustSpr) {
        for (let i = 0; i < arm.dust.length; i++) {
          const p = arm.dust[i];
          const q = armPoint(center, ca, sa, p.u, p.v, dustK, D);
          const size = Math.max(3, p.size * D * dustK * 2.0);
          c.globalAlpha = alpha * p.alpha;
          c.drawImage(dustSpr, q.x - size / 2, q.y - size / 2, size, size);
        }
      }
      c.globalAlpha = 1;

      const starK = layerK(scale, 1.0);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < arm.stars.length; i++) {
        const p = arm.stars[i];
        const q = armPoint(center, ca, sa, p.u, p.v, starK, D);
        const tw = 0.84 + 0.16 * Math.sin(p.tw + time * 1.55);
        c.globalAlpha = alpha * p.alpha * tw;
        c.fillStyle = rgba(p.col, 1);
        const s = Math.max(0.45, p.size * Math.min(1.45, 0.70 + 0.38 * scale));
        c.fillRect(q.x, q.y, s, s);
      }
      const brightK = layerK(scale, 1.02);
      for (let i = 0; i < arm.bright.length; i++) {
        const p = arm.bright[i];
        const q = armPoint(center, ca, sa, p.u, p.v, brightK, D);
        const tw = 0.82 + 0.18 * Math.sin(p.tw + time * 1.9);
        const size = Math.max(3, p.size * D * 0.006 * brightK * 4.2);
        const spr = glowSprite('white', true);
        if (spr) {
          c.globalAlpha = alpha * p.alpha * 0.65 * tw;
          c.drawImage(spr, q.x - size / 2, q.y - size / 2, size, size);
        }
        c.globalAlpha = alpha * p.alpha * tw;
        c.fillStyle = rgba(p.col, 1);
        const s = Math.max(1, p.size * 1.35);
        c.fillRect(q.x - s / 2, q.y - s / 2, s, s);
        c.globalAlpha = alpha * p.alpha * 0.42 * tw;
        c.strokeStyle = rgba(p.col, 1);
        c.lineWidth = 0.8;
        c.beginPath();
        c.moveTo(q.x - s * 2.2, q.y);
        c.lineTo(q.x + s * 2.2, q.y);
        c.moveTo(q.x, q.y - s * 2.2);
        c.lineTo(q.x, q.y + s * 2.2);
        c.stroke();
      }
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      drawArmMarker(c, center, scale, alpha, time);
    }

    // ---- Кадры симуляции и карты ----
    function drawShot(c, img, cx, cy, scale, alpha, rot, dx, dy) {
      if (!img || !(alpha > 0.003)) return;
      const iw = img.width, ih = img.height;
      if (!(iw > 1 && ih > 1)) return;
      const ia = iw / ih, ca = W / H;
      let dw = W, dh = H;
      if (ia > ca) dw = H * ia;
      else if (ia < ca) dh = W / ia;
      const w = dw * scale, h = dh * scale;
      c.save();
      c.globalAlpha = alpha;
      c.translate(cx + (dx || 0), cy + (dy || 0));
      if (rot) c.rotate(rot);
      c.drawImage(img, -w / 2, -h / 2, w, h);
      c.restore();
      c.globalAlpha = 1;
    }
    // Мягкая эллиптическая маска для уменьшающегося/вырастающего кадра
    // симуляции: края растворяются, а при scale → 1 маска исчезает.
    function featheredShot(img, k) {
      const iw = img.width, ih = img.height;
      const fw = Math.max(2, Math.round(W * DPR)), fh = Math.max(2, Math.round(H * DPR));
      if (!(iw > 1 && ih > 1)) return img;
      if (!featherDst) featherDst = document.createElement('canvas');
      if (featherDst.width !== fw || featherDst.height !== fh) {
        featherDst.width = fw; featherDst.height = fh;
      }
      const c = featherDst.getContext('2d');
      if (!c) return img;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.clearRect(0, 0, fw, fh);
      const ia = iw / ih, ca = fw / fh;
      let dw = fw, dh = fh;
      if (ia > ca) dw = fh * ia; else if (ia < ca) dh = fw / ia;
      c.drawImage(img, (fw - dw) / 2, (fh - dh) / 2, dw, dh);
      c.globalCompositeOperation = 'destination-in';
      c.setTransform(fw / 2, 0, 0, fh / 2, fw / 2, fh / 2);
      const R = 1.45, kk = clamp(k, 0, 1);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, R);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(0.58 / R, 'rgba(0,0,0,1)');
      g.addColorStop(0.80 / R, 'rgba(0,0,0,' + (1 - 0.30 * kk).toFixed(3) + ')');
      g.addColorStop(0.93 / R, 'rgba(0,0,0,' + (1 - 0.82 * kk).toFixed(3) + ')');
      g.addColorStop(0.995 / R, 'rgba(0,0,0,' + (1 - kk).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(0,0,0,' + (1 - kk).toFixed(3) + ')');
      c.fillStyle = g;
      c.fillRect(-1, -1, 2, 2);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'source-over';
      return featherDst;
    }
    function drawLive(c, img, p, mode, staticLive) {
      if (!img) return;
      let scale, alpha, feather, rot, dx, dy;
      if (mode === 'depart') {
        if (staticLive) {
          // Ручная пауза: живых кадров симуляции нет, поэтому остаётся
          // прежний 2D-фолбэк — кадр отъезжает и растворяется.
          const e = smooth(0, 1, p);
          scale = 1 - 0.73 * e;
          alpha = 1 - smooth(0.58, 0.985, p);
          feather = smooth(0.03, 0.72, p);
          rot = -0.035 * e;
          dx = -W * 0.018 * e;
          dy = -H * 0.012 * e;
        } else {
          // Камеру симуляции уводит game.js (warpCamOffset), поэтому кадр не
          // сжимаем и не смещаем: он остаётся full-screen, а в конце плавно
          // растворяется в варп-звёздах — без «уменьшающейся картинки».
          scale = 1;
          alpha = 1 - smooth(0.78, 0.995, p);
          feather = 0;
          rot = 0;
          dx = 0;
          dy = 0;
        }
      } else if (staticLive) {
        // Ручная пауза при закрытии карты: камера не рендерит живые кадры,
        // поэтому ЧД проявляется прежним 2D-ростом из центра.
        const e = 1 - Math.pow(1 - p, 2.15);
        scale = 0.27 + 0.73 * e;
        alpha = smooth(0.02, 0.32, p);
        feather = 1 - smooth(0.55, 0.95, p);
        rot = -0.035 * (1 - e);
        dx = -W * 0.018 * (1 - e);
        dy = -H * 0.012 * (1 - e);
      } else {
        // Обратное приближение: game.js ведёт камеру от дальней точки к
        // дистанции пользователя, поэтому кадр остаётся full-screen и лишь
        // проявляется на варп-звёздах.
        scale = 1;
        alpha = smooth(0.02, 0.30, p);
        feather = 0;
        rot = 0;
        dx = 0;
        dy = 0;
      }
      if (alpha <= 0.003) return;
      let shot = img;
      if (feather > 0.01) shot = featheredShot(img, feather);
      drawShot(c, shot, W / 2, H / 2, scale, alpha, rot, dx, dy);
    }
    function drawMapShot(c, img, a, Z, P, alpha) {
      if (!img || !(alpha > 0.003)) return;
      const w = W * Z, h = H * Z;
      c.globalAlpha = alpha;
      c.drawImage(img, P.x - a.x * Z, P.y - a.y * Z, w, h);
      c.globalAlpha = 1;
    }

    function stageIn(tau) {
      if (tau < F_DEPART) return { key: 'depart', p: clamp(tau / F_DEPART, 0, 1) };
      if (tau < F_DEPART + F_WARP) return { key: 'warp', p: clamp((tau - F_DEPART) / F_WARP, 0, 1) };
      return { key: 'zoom', p: clamp((tau - F_DEPART - F_WARP) / F_ZOOM, 0, 1) };
    }
    function stageOut(tau) {
      if (tau < F_ZOOM) return { key: 'zoomIn', p: clamp(tau / F_ZOOM, 0, 1) };
      if (tau < F_ZOOM + F_WARP) return { key: 'warp', p: clamp((tau - F_ZOOM) / F_WARP, 0, 1) };
      return { key: 'appear', p: clamp((tau - F_ZOOM - F_WARP) / F_DEPART, 0, 1) };
    }
    function speedFor(stage) {
      if (stage.key === 'depart') return 0.18 + 0.34 * smooth(0, 1, stage.p);
      if (stage.key === 'appear') return 0.52 * (1 - smooth(0, 1, stage.p)) + 0.12;
      if (stage.key === 'warp') return 0.50 + 1.15 * Math.sin(Math.PI * stage.p);
      return 0;
    }

    function drawFrame(tau, live, staticLive) {
      const c = ctx;
      if (!c) return;
      c.setTransform(DPR, 0, 0, DPR, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.fillStyle = '#03030a';
      c.fillRect(0, 0, W, H);
      const cx = W / 2, cy = H / 2;
      let op = 1;

      if (dir === 'in') {
        const st = stageIn(tau);
        if (st.key === 'depart') {
          const vis = 0.55 * smooth(0.14, 1, st.p);
          drawWarpBackdrop(c, vis, elapsed);
          drawWarpStars(c, vis, speedFor(st), elapsed);
          drawLive(c, live, st.p, 'depart', !!staticLive);
        } else if (st.key === 'warp') {
          const base = 0.55 + 0.45 * smooth(0, 0.16, st.p);
          const vis = base * (1 - smooth(0.75, 0.995, st.p));
          drawWarpBackdrop(c, vis, elapsed);
          drawWarpStars(c, vis, speedFor(st), elapsed);
          const armA = smooth(0.70, 0.985, st.p);
          if (armA > 0.003) {
            drawArm(c, {
              alpha: armA,
              scale: 1.05 - 0.05 * smooth(0.70, 0.985, st.p),
              center: { x: cx, y: cy },
              angle: anchor.angle,
              time: elapsed
            });
          }
        } else {
          const e = smooth(0.06, 1, st.p);
          const Z = Math.pow(MAP_ZOOM, 1 - e);
          const P = { x: cx + (anchor.x - cx) * e, y: cy + (anchor.y - cy) * e };
          const armA = 1 - smooth(0.16, 0.62, st.p);
          const mapA = smooth(0.02, 0.30, st.p);
          drawMapShot(c, toShot, anchor, Z, P, mapA);
          if (armA > 0.003) {
            drawArm(c, {
              alpha: armA,
              scale: Z / MAP_ZOOM,
              center: P,
              angle: anchor.angle,
              time: elapsed
            });
          }
          op = 1 - smooth(0.955, 1, tau);
        }
      } else {
        const st = stageOut(tau);
        if (st.key === 'zoomIn') {
          const e = smooth(0, 1, st.p);
          const Z = Math.pow(MAP_ZOOM, e);
          const P = { x: anchor.x + (cx - anchor.x) * e, y: anchor.y + (cy - anchor.y) * e };
          const armA = smooth(0.32, 0.92, st.p);
          drawMapShot(c, fromShot, anchor, Z, P, 1);
          if (armA > 0.003) {
            drawArm(c, {
              alpha: armA,
              scale: Z / MAP_ZOOM,
              center: P,
              angle: anchor.angle,
              time: elapsed
            });
          }
        } else if (st.key === 'warp') {
          // Кадр карты в 3×-зуме ещё растворяется под рукавом и звёздами —
          // без скачка на стыке «наезд → варп».
          const mapA = 1 - smooth(0.02, 0.26, st.p);
          if (mapA > 0.003) drawMapShot(c, fromShot, anchor, MAP_ZOOM, { x: cx, y: cy }, mapA);
          const vis = smooth(0, 0.22, st.p) * (1 - 0.45 * smooth(0.72, 1, st.p));
          drawWarpBackdrop(c, vis, elapsed);
          drawWarpStars(c, vis, speedFor(st), elapsed);
          const armA = 1 - smooth(0.03, 0.28, st.p);
          if (armA > 0.003) {
            drawArm(c, {
              alpha: armA,
              scale: 1 + 0.04 * smooth(0, 0.28, st.p),
              center: { x: cx, y: cy },
              angle: anchor.angle,
              time: elapsed
            });
          }
        } else {
          const vis = 0.55 * (1 - smooth(0, 0.68, st.p));
          drawWarpBackdrop(c, vis, elapsed);
          drawWarpStars(c, vis, speedFor(st), elapsed);
          drawLive(c, live, st.p, 'appear', !!staticLive);
        }
      }

      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      canvas.style.opacity = op >= 0.999 ? '' : String(clamp(op, 0, 1).toFixed(3));
    }

    function tick(dt) {
      if (!playing) return { tau: 1, stage: '', p: 1, needLive: false, done: true };
      const prevTau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
      elapsed += Math.max(0, dt || 0);
      if (elapsed > dur) elapsed = dur;
      const tau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
      const stage = dir === 'in' ? stageIn(tau) : stageOut(tau);
      const step = Math.max(0, Math.min(dt || 0, dur));
      travel += speedFor(stage) * step;
      if (dir === 'in') {
        if (!liveEnded && prevTau < F_DEPART && tau >= F_DEPART) {
          liveEnded = true;
          const fn = cbLiveEnd;
          if (fn) { try { fn(); } catch (e) {} }
        }
        if (!revealed && prevTau < REVEAL_IN && tau >= REVEAL_IN) {
          revealed = true;
          const fn = cbReveal;
          if (fn) { try { fn(); } catch (e) {} }
        }
      } else if (!simStarted && prevTau < 1 - F_DEPART && tau >= 1 - F_DEPART) {
        simStarted = true;
        const fn = cbSimStart;
        if (fn) { try { fn(); } catch (e) {} }
      }
      return {
        tau: tau,
        stage: stage.key,
        p: stage.p,
        needLive: dir === 'in' ? (tau < F_DEPART) : (tau >= 1 - F_DEPART),
        done: tau >= 1
      };
    }

    function render(live, staticLive) {
      if (!playing) return;
      const tau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
      drawFrame(tau, live || null, !!staticLive);
    }

    function complete() {
      if (!playing) return;
      playing = false;
      canvas.hidden = true;
      canvas.style.opacity = '';
      const done = cbDone;
      cbDone = null; cbReveal = null; cbLiveEnd = null; cbSimStart = null;
      fromShot = null; toShot = null;
      if (done) { try { done(); } catch (e) {} }
    }

    function play(direction, o) {
      o = o || {};
      if (!ensureCtx()) return false;
      if (playing) cancel();
      dir = direction === 'out' ? 'out' : 'in';
      const d = Number(o.duration);
      dur = isFinite(d) && d > 0 ? d : (dir === 'in' ? DURATION_IN : DURATION_OUT);
      fromShot = o.from || null;
      toShot = o.to || null;
      anchor = normalizeAnchor(o.anchor);
      cbReveal = o.onReveal || null;
      cbLiveEnd = o.onLiveEnd || null;
      cbSimStart = o.onSimStart || null;
      cbDone = o.onDone || null;
      revealed = false;
      liveEnded = false;
      simStarted = false;
      elapsed = 0;
      travel = 0;
      resize();
      canvas.hidden = false;
      canvas.style.opacity = '';
      playing = true;
      drawFrame(0, o.live || null);
      return true;
    }

    function cancel() {
      playing = false;
      cbDone = null; cbReveal = null; cbLiveEnd = null; cbSimStart = null;
      revealed = false; liveEnded = false; simStarted = false;
      fromShot = null; toShot = null;
      canvas.hidden = true;
      canvas.style.opacity = '';
    }

    function destroy() {
      cancel();
      window.removeEventListener('resize', onWinResize);
      ctx = null;
      stars = null; dust = null; arm = null; featherDst = null;
      fromShot = null; toShot = null;
    }
    function onWinResize() { if (playing) resize(); }
    window.addEventListener('resize', onWinResize);

    const api = {
      play: play,
      tick: tick,
      render: render,
      complete: complete,
      cancel: cancel,
      destroy: destroy,
      isActive: function () { return playing; },
      get phase() {
        if (!playing) return '';
        const tau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
        return (dir === 'in' ? stageIn(tau) : stageOut(tau)).key;
      },
      get progress() { return dur > 0 ? clamp(elapsed / dur, 0, 1) : 1; },
      get direction() { return dir; }
    };
    window.BHWarp.last = api;
    return api;
  }

  window.BHWarp = {
    create: create,
    DURATION_IN: DURATION_IN,
    DURATION_OUT: DURATION_OUT,
    REVEAL_IN: REVEAL_IN,
    T_DEPART: T_DEPART,
    T_WARP: T_WARP,
    T_ZOOM: T_ZOOM,
    MAP_ZOOM: MAP_ZOOM
  };
})();
