// Космические края между секциями.
// Рисует на <canvas data-edge="top|bottom"> рваную кромку из туманности и звёздной пыли,
// которая плавно перестраивается при прокрутке страницы (эффект как у «чернильного» перехода,
// только в космическом стиле). Цвет заливки берётся из CSS-переменной --slab.
(function () {
  'use strict';

  const canvases = Array.from(document.querySelectorAll('canvas[data-edge]'));
  if (!canvases.length) return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rootStyle = getComputedStyle(document.documentElement);
  const SLAB = (rootStyle.getPropertyValue('--slab') || '#0a0820').trim();
  const MAX_DPR = 2;
  const COLORS = ['255,255,255', '190,220,255', '190,160,255', '130,230,255', '255,205,235'];

  let rafId = 0;
  let resizeTimer = 0;

  // Детерминированные случайности, чтобы рисунок не «прыгал» между кадрами.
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
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function resize(canvas) {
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

  function draw(canvas, progress) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = canvas.width / w;
    const seed = Number(canvas.dataset.seed) || 1;
    const flip = canvas.dataset.edge === 'bottom';
    const p = Math.max(-1, Math.min(1, progress));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    if (flip) {
      // Нижний край — тот же рисунок, только перевёрнутый.
      ctx.translate(0, h);
      ctx.scale(1, -1);
    }

    // --- 1. Рваная граница (фрактальный шум + острые «языки») ---
    const shift = p * 150;
    const baseY = h * 0.5;
    const amp = h * 0.34;
    const step = 3;
    const pts = [];
    const clamp01 = (v) => Math.max(0, Math.min(1, v));

    for (let x = -12; x <= w + 12; x += step) {
      const xx = (x + shift) / 230;
      let n = 0, a = 1, norm = 0, f = 1;
      for (let o = 0; o < 6; o++) {
        n += a * noise1(xx * f + o * 13.7, seed + o * 3.1);
        norm += a;
        a *= 0.55;
        f *= 2.13;
      }
      n /= norm;
      // Контраст: растягиваем шум, чтобы волна была высокой и «рваной».
      n = clamp01((n - 0.5) * 2.4 + 0.5);
      const ridge = Math.pow(1 - Math.abs(2 * noise1(xx * 2.35 + 40, seed + 9.7) - 1), 1.35);
      const shape = clamp01(n * 0.58 + ridge * 0.42);
      // Мелкая «рваность»: тонкие языки и крупинки туманности по кромке.
      const px = x + shift;
      const fine = (noise1(px * 0.085 + 7, seed + 21) - 0.5) * 0.16
        + (noise1(px * 0.31 + 3, seed + 33) - 0.5) * 0.075;
      pts.push([x, baseY - (shape - 0.5 + fine) * 2 * amp]);
    }

    function boundaryAt(x) {
      const i = Math.max(0, Math.min(pts.length - 1, Math.round((x + 12) / step)));
      return pts[i][1];
    }

    // --- 2. Заливка «плиты» цветом секции ---
    ctx.beginPath();
    ctx.moveTo(-20, h + 4);
    ctx.lineTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.lineTo(w + 20, h + 4);
    ctx.closePath();
    ctx.fillStyle = SLAB;
    ctx.fill();

    // --- 3. «Капли» звёздной пыли над кромкой (аналог чернильных брызг) ---
    const rngClump = mulberry32(seed * 7919 + 17);
    const clumpCount = Math.max(4, Math.round(w / 150));
    for (let i = 0; i < clumpCount; i++) {
      const cx = rngClump() * w;
      const r = 1.3 + rngClump() * rngClump() * 6.5;
      const lift = 6 + rngClump() * 42 + r * 1.4;
      const stretch = 1 + rngClump() * 0.9;
      const rot = rngClump() * 3.14;
      const wob = rngClump();
      const cy = boundaryAt(cx) - lift - p * 5 * wob;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * stretch, r, rot, 0, Math.PI * 2);
      ctx.fillStyle = SLAB;
      ctx.fill();
      ctx.strokeStyle = 'rgba(140, 190, 255, 0.22)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // Мелкие «брызги» пыли, оторвавшиеся от кромки.
    const rngSpray = mulberry32(seed * 3571 + 29);
    const sprayCount = Math.min(90, Math.round(w / 11));
    ctx.fillStyle = SLAB;
    for (let i = 0; i < sprayCount; i++) {
      const sx = rngSpray() * w;
      const sr = 0.8 + rngSpray() * 2.2;
      const sdy = 2 + rngSpray() * rngSpray() * 26;
      const sy = boundaryAt(sx) - sdy - p * 3 * rngSpray();
      const sstr = 1 + rngSpray() * 0.7;
      ctx.beginPath();
      ctx.ellipse(sx, sy, sr * sstr, sr, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // --- 4. Туманное свечение вдоль кромки (внутри плиты) ---
    ctx.save();
    ctx.clip();
    const glows = [
      { x: 0.18, color: '139, 92, 246', a: 0.30 },
      { x: 0.52, color: '34, 211, 238', a: 0.20 },
      { x: 0.84, color: '244, 114, 182', a: 0.22 }
    ];
    for (const g of glows) {
      const cx = (((g.x + p * 0.04) % 1) + 1) % 1 * w;
      const cy = baseY - amp * 0.25;
      const rad = Math.max(60, (h - cy) * 0.96);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(2.7, 1);
      const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
      gr.addColorStop(0, 'rgba(' + g.color + ',' + g.a + ')');
      gr.addColorStop(0.55, 'rgba(' + g.color + ',' + (g.a * 0.28).toFixed(3) + ')');
      gr.addColorStop(1, 'rgba(' + g.color + ', 0)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    // --- 5. Светящаяся кайма по границе ---
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const rim = ctx.createLinearGradient(0, 0, w, 0);
    rim.addColorStop(0, '#a78bfa');
    rim.addColorStop(0.45, '#67e8f9');
    rim.addColorStop(0.75, '#c4b5fd');
    rim.addColorStop(1, '#f0abfc');

    const tracePath = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    };
    ctx.strokeStyle = 'rgba(124, 92, 246, 0.20)';
    ctx.lineWidth = 18;
    tracePath();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.26)';
    ctx.lineWidth = 8;
    tracePath();
    ctx.stroke();
    ctx.strokeStyle = rim;
    ctx.lineWidth = 2;
    tracePath();
    ctx.stroke();

    // --- 6. Звёздная пыль вокруг кромки ---
    const rng = mulberry32(seed * 2654435761 + 5);
    const starCount = Math.min(430, Math.round(w / 3.4));
    for (let i = 0; i < starCount; i++) {
      // Всегда тратим одинаковое число случайных чисел — звёзды не «прыгают» при скролле.
      const x = rng() * w;
      const dy = (rng() + rng() - 1) * h * 0.82;
      const r = 0.35 + rng() * rng() * 1.9;
      const col = COLORS[Math.floor(rng() * COLORS.length)];
      const alphaBase = 0.35 + rng() * 0.62;

      const y = boundaryAt(x) + dy - p * dy * 0.14;
      if (y < 1 || y > h - 1) continue;

      const alpha = Math.max(0.08, alphaBase * (1 - Math.abs(dy) / (h * 1.05)));
      ctx.fillStyle = 'rgba(' + col + ',' + alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (r > 1.35) {
        ctx.fillStyle = 'rgba(' + col + ',' + (alpha * 0.16).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(x, y, r * 3.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // --- 7. Редкие далёкие звёзды по всей высоте кромки ---
    const rngFar = mulberry32(seed * 911 + 3);
    const farCount = Math.round(w / 9);
    for (let i = 0; i < farCount; i++) {
      const x = rngFar() * w;
      const y = rngFar() * h;
      const r = 0.35 + rngFar() * 0.7;
      const col = COLORS[Math.floor(rngFar() * COLORS.length)];
      const alpha = 0.18 + rngFar() * 0.35;
      ctx.fillStyle = 'rgba(' + col + ',' + alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  // Пересчитываем только видимые кромки (и чуть за пределами экрана).
  function tick() {
    rafId = 0;
    const vh = window.innerHeight || 1;
    for (const canvas of canvases) {
      const rect = canvas.getBoundingClientRect();
      if (rect.bottom < -180 || rect.top > vh + 180) continue;
      const center = rect.top + rect.height / 2;
      const progress = (center - vh / 2) / (vh / 2 + rect.height / 2);
      draw(canvas, progress);
    }
  }

  function requestTick() {
    if (reduceMotion || rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  canvases.forEach(resize);

  if (reduceMotion) {
    canvases.forEach((c) => draw(c, 0));
  } else {
    tick();
    window.addEventListener('scroll', requestTick, { passive: true });
    window.addEventListener('load', requestTick);
  }

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      canvases.forEach((c) => resize(c));
      if (reduceMotion) canvases.forEach((c) => draw(c, 0));
      else requestTick();
    }, 150);
  });
})();
