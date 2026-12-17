// Страница игры: пока что лёгкое звёздное поле на Canvas (заготовка под будущую игру).
// Оптимизации: DPR не выше 2, анимация останавливается вне экрана и в скрытой вкладке,
// уважается настройка «уменьшить движение».
(function () {
  'use strict';

  const canvas = document.getElementById('game-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const stage = canvas.parentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const COLORS = [
    [255, 255, 255],
    [190, 215, 255],
    [200, 170, 255],
    [130, 230, 255],
    [255, 220, 190]
  ];

  let width = 0, height = 0, dpr = 1;
  let stars = [];
  let raf = 0;
  let lastTime = 0;
  let onScreen = true;

  function createStars() {
    const count = Math.round(Math.min(240, (width * height) / 4200));
    stars = [];
    for (let i = 0; i < count; i++) {
      const depth = Math.random(); // 0 — далеко и медленно, 1 — близко и быстро
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.4 + depth * 1.5,
        speed: 4 + depth * 26,
        alpha: 0.35 + depth * 0.6,
        phase: Math.random() * Math.PI * 2,
        twinkle: 1 + Math.random() * 2.4,
        color: COLORS[Math.floor(Math.random() * COLORS.length)]
      });
    }
  }

  function resize() {
    const rect = stage.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    createStars();
    if (reduceMotion || !raf) draw(reduceMotion ? 0 : performance.now());
  }

  function draw(time) {
    ctx.clearRect(0, 0, width, height);

    // Мягкое фиолетовое свечение в центре
    const cx = width * 0.5, cy = height * 0.45;
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(width, height) * 0.65);
    glow.addColorStop(0, 'rgba(72, 45, 160, 0.28)');
    glow.addColorStop(0.45, 'rgba(20, 30, 80, 0.16)');
    glow.addColorStop(1, 'rgba(5, 5, 12, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    for (const s of stars) {
      const tw = 0.62 + 0.38 * Math.sin(time * 0.001 * s.twinkle + s.phase);
      const a = s.alpha * tw;
      ctx.fillStyle = 'rgba(' + s.color[0] + ',' + s.color[1] + ',' + s.color[2] + ',' + a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      if (s.r > 1.5) {
        ctx.fillStyle = 'rgba(' + s.color[0] + ',' + s.color[1] + ',' + s.color[2] + ',' + (a * 0.18).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function frame(time) {
    raf = requestAnimationFrame(frame);
    if (!onScreen) { lastTime = time; return; }
    const dt = Math.min(0.05, Math.max(0, (time - lastTime) / 1000) || 0);
    lastTime = time;
    for (const s of stars) {
      s.y += s.speed * dt;
      if (s.y - 4 > height) {
        s.y = -4;
        s.x = Math.random() * width;
      }
    }
    draw(time);
  }

  function start() {
    if (reduceMotion || raf || document.hidden || !onScreen) return;
    lastTime = performance.now();
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  resize();
  start();

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      onScreen = entries[0].isIntersecting;
      if (onScreen) start();
      else stop();
    }, { threshold: 0.02 }).observe(stage);
  }
})();
