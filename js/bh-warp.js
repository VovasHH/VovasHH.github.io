// Варп-переход между симуляцией ЧД и картой Галактики (этап 3, только тестовая ветка).
// Полноэкранный 2D-canvas поверх #bh-viewport: звёздный туннель из полос ~0.7-0.8 с.
// Контекст создаётся лениво при первом play(); до этого модуль ничего не рисует.
// Направления: 'in' — уходим от ЧД к карте (разгон, звёзды уносятся назад, к центру
// туннеля, вспышка, проявление карты под варпом), 'out' — возвращаемся к ЧД
// (вспышка гаснет, звёзды летят навстречу, из центра, полосы замедляются,
// проявляется симуляция).
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const DURATION_IN = 0.82;
  const DURATION_OUT = 0.72;
  const REVEAL_IN = 0.72;   // доля времени, когда под вспышкой проявляется карта
  const STREAK_DT = 0.016;  // «выдержка» для длины полосы, с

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
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function starColor(u) {
    if (u < 0.52) return [206 + Math.round(u * 60), 222 + Math.round(u * 30), 255];
    if (u < 0.74) return [188, 200 + Math.round((u - 0.52) * 90), 255];
    if (u < 0.9) return [255, 232, 204];
    if (u < 0.96) return [226, 206, 255];
    return [255, 196, 226];
  }

  function create(opts) {
    opts = opts || {};
    const canvas = opts.canvas || document.getElementById('bh-warp-canvas');
    if (!canvas) return null;

    let ctx = null;
    let raf = 0;
    let playing = false;
    let dir = 'in';
    let dur = DURATION_IN;
    let elapsed = 0;
    let prevTs = 0;
    let travel = 0;
    let cbReveal = null;
    let cbDone = null;
    let revealed = false;
    let W = 2, H = 2, DPR = 1;
    let stars = null;

    function ensureCtx() {
      if (ctx) return ctx;
      try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
      return ctx;
    }
    function buildStars() {
      const rng = mulberry32(opts.seed || 20261220);
      const n = 300;
      const list = new Array(n);
      for (let i = 0; i < n; i++) {
        const u = rng();
        list[i] = {
          a: rng() * TAU,
          r: Math.pow(rng(), 0.72),
          sp: 0.55 + rng() * 1.2,
          sz: 0.65 + rng() * 1.5,
          bright: 0.55 + rng() * 0.45,
          ph: rng() * TAU,
          col: starColor(u)
        };
      }
      stars = list;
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
    }

    // Скорость «полёта» (циклов звёзд в секунду) в зависимости от прогресса.
    function speed(tau) {
      if (dir === 'in') {
        const s = smooth(0.06, 0.76, tau);
        return 0.32 + 5.6 * s * s;
      }
      const s = 1 - smooth(0.06, 0.72, tau);
      return 0.24 + 5.2 * s * s;
    }

    function drawFrame(tau, sp) {
      const c = ctx;
      if (!c) return;
      c.setTransform(DPR, 0, 0, DPR, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      const cx = W / 2, cy = H / 2;
      const maxR = Math.hypot(W, H) * 0.56;

      c.fillStyle = '#03030a';
      c.fillRect(0, 0, W, H);
      // Мягкое фиолетово-синее свечение в глубине туннеля.
      let g = c.createRadialGradient(cx, cy, 0, cx, cy, maxR);
      g.addColorStop(0, 'rgba(54,36,112,0.55)');
      g.addColorStop(0.42, 'rgba(20,15,48,0.34)');
      g.addColorStop(1, 'rgba(2,2,8,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);

      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      const list = stars;
      if (list) {
        const lag = sp * STREAK_DT;
        // 'in' (от ЧД): фаза убывает — звёзды от края сжимаются к центру, хвост
        // полосы снаружи; 'out' (к ЧД): фаза растёт — звёзды летят из центра наружу.
        const sgn = dir === 'in' ? -1 : 1;
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          const p1 = frac(s.r + sgn * travel * s.sp);
          const p0raw = frac(s.r + sgn * (travel - lag * 1.25) * s.sp);
          const wrapped = sgn > 0 ? p1 < p0raw : p0raw < p1;
          const r1 = Math.pow(p1, 1.65) * maxR;
          const r0 = wrapped ? (sgn > 0 ? 0 : r1) : Math.pow(p0raw, 1.65) * maxR;
          const a1 = s.a + travel * 0.16;
          const a0 = s.a + (travel - lag * 1.25) * 0.16;
          const x1 = cx + Math.cos(a1) * r1;
          const y1 = cy + Math.sin(a1) * r1 * 0.94;
          const x0 = cx + Math.cos(a0) * r0;
          const y0 = cy + Math.sin(a0) * r0 * 0.94;
          const edge = smooth(0, 0.1, p1) * (1 - smooth(0.8, 0.995, p1));
          const alpha = edge * (0.32 + 0.68 * Math.min(1, p1 * 1.7)) * s.bright;
          if (alpha < 0.02) continue;
          const len = Math.hypot(x1 - x0, y1 - y0);
          const col = s.col;
          if (len < 1.1) {
            const rad = s.sz * 0.62 * (0.65 + 0.75 * p1);
            c.fillStyle = 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + alpha.toFixed(3) + ')';
            c.beginPath();
            c.arc(x1, y1, rad, 0, TAU);
            c.fill();
          } else {
            c.strokeStyle = 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + alpha.toFixed(3) + ')';
            c.lineWidth = s.sz * (0.55 + 0.85 * p1);
            c.beginPath();
            c.moveTo(x0, y0);
            c.lineTo(x1, y1);
            c.stroke();
          }
        }
      }

      // Вспышка в центре: разгоняется к концу входа и гаснет в начале выхода.
      const flash = dir === 'in'
        ? smooth(0.56, 0.78, tau) * (1 - smooth(0.9, 1, tau) * 0.55)
        : (1 - smooth(0.02, 0.34, tau));
      if (flash > 0.003) {
        const fg = c.createRadialGradient(cx, cy, 0, cx, cy, maxR);
        fg.addColorStop(0, 'rgba(255,255,255,' + (0.95 * flash).toFixed(3) + ')');
        fg.addColorStop(0.22, 'rgba(218,202,255,' + (0.74 * flash).toFixed(3) + ')');
        fg.addColorStop(0.58, 'rgba(122,96,232,' + (0.34 * flash).toFixed(3) + ')');
        fg.addColorStop(1, 'rgba(20,10,60,0)');
        c.fillStyle = fg;
        c.fillRect(0, 0, W, H);
      }
      c.globalCompositeOperation = 'source-over';

      let op = 1;
      if (dir === 'in') {
        op = Math.min(smooth(0, 0.07, tau), 1 - smooth(0.76, 1, tau));
      } else {
        op = 1 - smooth(0.74, 1, tau);
      }
      canvas.style.opacity = op >= 0.999 ? '' : String(clamp(op, 0, 1).toFixed(3));
    }

    function finish() {
      playing = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      prevTs = 0;
      canvas.hidden = true;
      canvas.style.opacity = '';
      const done = cbDone;
      cbDone = null; cbReveal = null;
      if (done) done();
    }

    function tick(ts) {
      if (!playing) return;
      if (!prevTs) prevTs = ts;
      let dt = (ts - prevTs) / 1000;
      prevTs = ts;
      if (!(dt > 0)) dt = 0;
      if (dt > 0.05) dt = 0.05;
      elapsed += dt;
      const tau = dur > 0 ? Math.min(1, elapsed / dur) : 1;
      const sp = speed(tau);
      travel += sp * dt;
      drawFrame(tau, sp);
      if (!revealed && dir === 'in' && tau >= REVEAL_IN) {
        revealed = true;
        const reveal = cbReveal;
        cbReveal = null;
        if (reveal) reveal();
      }
      if (tau >= 1) { finish(); return; }
      raf = requestAnimationFrame(tick);
    }

    function play(direction, o) {
      o = o || {};
      if (!ensureCtx()) return false;
      if (playing) cancel();
      dir = direction === 'out' ? 'out' : 'in';
      const d = Number(o.duration);
      dur = isFinite(d) && d > 0 ? d : (dir === 'in' ? DURATION_IN : DURATION_OUT);
      cbReveal = o.onReveal || null;
      cbDone = o.onDone || null;
      revealed = false;
      elapsed = 0;
      prevTs = 0;
      travel = 0;
      resize();
      canvas.hidden = false;
      canvas.style.opacity = dir === 'in' ? '0' : '1';
      playing = true;
      drawFrame(0, speed(0));
      raf = requestAnimationFrame(tick);
      return true;
    }

    function cancel() {
      if (!playing) { canvas.hidden = true; canvas.style.opacity = ''; return; }
      playing = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      prevTs = 0;
      cbDone = null; cbReveal = null; revealed = false;
      canvas.hidden = true;
      canvas.style.opacity = '';
    }

    function destroy() {
      cancel();
      window.removeEventListener('resize', onWinResize);
      ctx = null;
      stars = null;
    }
    function onWinResize() { if (playing) resize(); }
    window.addEventListener('resize', onWinResize);

    return {
      play: play,
      cancel: cancel,
      destroy: destroy,
      isActive: function () { return playing; },
      get direction() { return dir; },
      duration: function (d) { return d === 'out' ? DURATION_OUT : DURATION_IN; }
    };
  }

  window.BHWarp = {
    create: create,
    DURATION_IN: DURATION_IN,
    DURATION_OUT: DURATION_OUT,
    REVEAL_IN: REVEAL_IN
  };
})();
