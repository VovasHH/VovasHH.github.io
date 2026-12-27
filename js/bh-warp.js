// Переход между картой и выбранной сценой. Направление in ведёт на карту.
// Кадры подаёт game.js, пока живой WebGL-буфер ещё доступен для drawImage.
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  // Фазы в секундах. Открытие и закрытие — точное зеркало друг друга.
  const T_DEPART = 1.15;
  const T_WARP = 1.35;
  const T_ZOOM = 1.50;
  const DURATION_IN = T_DEPART + T_WARP + T_ZOOM;
  const DURATION_OUT = DURATION_IN;
  const F_DEPART = T_DEPART / DURATION_IN;
  const F_WARP = T_WARP / DURATION_IN;
  const F_ZOOM = T_ZOOM / DURATION_IN;
  const REVEAL_IN = F_DEPART + F_WARP; // карта открывается под зум-аутом
  const MAP_ZOOM = 3.0;                // крупный план ≈ 3× карты
  // Камера карты движется и во время её появления или растворения.
  const MOVE_OVERLAP = 0.42 * T_WARP;
  const T_MOVE = T_ZOOM + MOVE_OVERLAP;
  const SPEED_MAX = 1.65;
  const SPACE_COLOR = '#020202';

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smooth(a, b, x) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 10), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Запекаем хвост, яркое ядро и ореол один раз для каждого оттенка.
  // Длина затем меняется вместе со скоростью, независимо от частоты кадров.
  const trails = [];
  function trail(index) {
    if (trails[index]) return trails[index];
    const color = ['144,144,144', '190,190,190', '190,175,154', '216,213,208'][index];
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 16;
    const c = cv.getContext('2d');
    if (!c) return null;
    const g = c.createLinearGradient(0, 0, 126, 0);
    g.addColorStop(0, 'rgba(' + color + ',0)');
    g.addColorStop(.58, 'rgba(' + color + ',.28)');
    g.addColorStop(.94, 'rgb(' + color + ')');
    g.addColorStop(1, '#fff');
    c.fillStyle = g;
    for (const width of [8, 3.5, 1.65]) {
      c.globalAlpha = width === 8 ? .09 : width === 3.5 ? .32 : 1;
      c.beginPath();
      c.moveTo(0, 8);
      c.lineTo(124, 8 - width);
      c.lineTo(128, 8);
      c.lineTo(124, 8 + width);
      c.fill();
    }
    trails[index] = cv;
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
    let revealed = false;
    let liveEnded = false;
    let simStarted = false;
    // Куда смотрит зум-камера: { render(zoom, px, py) → canvas карты }.
    // game.js передаёт рендер самой карты (renderView), поэтому крупный план —
    // это настоящая Галактика, а не отдельный процедурный слой.
    let view = null;
    let anchor = { x: 1, y: 1, angle: -0.12 };
    let cbReveal = null;
    let cbLiveEnd = null;
    let cbSimStart = null;
    let cbDone = null;
    let stars = null;
    let starRng = null;
    let solar = false, glow = null;

    function ensureCtx() {
      if (ctx) return ctx;
      try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
      return ctx;
    }
    function resize() {
      const host = canvas.parentElement || canvas;
      const w = Math.max(2, host.clientWidth || 2);
      const h = Math.max(2, host.clientHeight || 2);
      const dpr = Math.min(w < 700 ? 1.25 : 2, window.devicePixelRatio || 1);
      if (w === W && h === H && dpr === DPR) {
        if (!stars) buildStars();
        return;
      }
      W = w; H = h; DPR = dpr;
      // При повороте телефона меняются пропорции карты и проекция цели.
      if (view && view.resize) anchor = normalizeAnchor(view.resize(W, H));
      canvas.width = Math.max(2, Math.round(w * dpr));
      canvas.height = Math.max(2, Math.round(h * dpr));
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      if (!stars || stars.length !== starCount()) buildStars();
    }
    function normalizeAnchor(a) {
      return {
        x: a && isFinite(a.x) ? Number(a.x) : W / 2,
        y: a && isFinite(a.y) ? Number(a.y) : H / 2,
        angle: a && isFinite(a.angle) ? Number(a.angle) : -0.12
      };
    }

    // ---- Звёздный варп: поле по всему экрану, радиальный полёт ----
    // У каждой звезды свой фиксированный угол и свой радиус на экране. На
    // открытии карты она летит к центру, на закрытии — от центра. Так нет
    // общего завихрения и слёта всех звёзд в одну точку.
    function starCount() { return W < 700 ? 148 : 370; }
    function starRadial(r) { return 0.18 + 0.82 * clamp(r, 0, 1.2); }
    function buildStars() {
      const seed = (opts.seed || 20261220) ^ 0x9E3779B9;
      const rng = mulberry32(seed);
      starRng = mulberry32(seed ^ 0xA5A5A5A5);
      const n = starCount();
      stars = new Array(n);
      for (let i = 0; i < n; i++) {
        const u = rng();
        stars[i] = {
          a: rng() * TAU,
          r: Math.pow(rng(), .91) * 1.04,
          stop: .008 + rng() ** 2 * .085,
          sp: 0.60 + rng() * 0.95,
          sz: .55 + rng() ** 2 * 1.44,
          bright: .38 + rng() * .66,
          trail: trail(u < .39 ? 0 : u < .76 ? 1 : u < .92 ? 2 : 3),
          fade: 1
        };
      }
    }
    // Эффект включается не по таймеру фазы, а по скорости: пока разгон
    // маленький — звёзд нет; на разгоне они проявляются, на торможении гаснут.
    function speedGate(speed) {
      return smooth(0.20, 0.46, speed);
    }
    function respawnStar(s, inward) {
      const rng = starRng || Math.random;
      s.a = rng() * TAU;
      if (inward) {
        s.r = 1.02 + rng() * .09;
        s.stop = .008 + rng() ** 2 * .085;
      } else {
        s.r = .014 + rng() ** 2 * .29;
        s.stop = 0;
      }
      s.fade = 0;
    }
    function stepStars(dt, speed) {
      if (!stars || !(dt > 0) || !(speed > 0)) return;
      const d = Math.min(dt, 0.1);
      const inward = dir === 'in';
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        s.fade = Math.min(1, s.fade + d * 6);
        // Внешние звёзды движутся быстрее — так поток читается как
        // перспективный, а не как равномерно ползущие точки.
        const v = speed * s.sp * starRadial(s.r) * 0.95;
        s.r += (inward ? -v : v) * d;
        if (inward) {
          if (s.r <= s.stop) respawnStar(s, true);
        } else if (s.r > 1.06) {
          respawnStar(s, false);
        }
      }
    }
    function drawWarpStars(c, speed, center) {
      const gate = speedGate(speed);
      if (!stars || gate < .003) return;
      const power = clamp(speed / SPEED_MAX, 0, 1);
      const R = Math.hypot(W, H) * .55;
      const sign = dir === 'in' ? -1 : 1;
      const cap = Math.min(W, H) * (.02 + .17 * power * power);
      c.globalCompositeOperation = 'lighter';
      for (const s of stars) {
        const ca = Math.cos(s.a), sa = Math.sin(s.a);
        const x = center.x + ca * s.r * R, y = center.y + sa * s.r * R;
        if (x < -cap || y < -cap || x > W + cap || y > H + cap) continue;
        const fade = sign < 0 ? smooth(s.stop, s.stop + .09, s.r) : smooth(0, .14, s.r);
        const alpha = s.bright * gate * s.fade * fade * (.36 + .64 * power);
        if (alpha < .015 || !s.trail) continue;
        const len = Math.min(cap, R * speed * s.sp * starRadial(s.r) * (.017 + .087 * power));
        const width = Math.max(.85, s.sz * (.66 + s.r));
        const dx = ca * sign * DPR, dy = sa * sign * DPR;
        c.setTransform(dx, dy, -dy, dx, x * DPR, y * DPR);
        c.globalAlpha = Math.min(1, alpha);
        c.drawImage(s.trail, -len, -width * 3, len, width * 6);
      }
      c.setTransform(DPR, 0, 0, DPR, 0, 0);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    }

    // Ореол запекаем один раз на маршрут. Позиция и яркость меняются
    // при наложении, поэтому не нужен градиент на весь экран каждый кадр.
    function makeGlow() {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 384;
      const c = cv.getContext('2d');
      if (!c) return null;
      const g = c.createRadialGradient(192, 192, 0, 192, 192, 192);
      // Оттенок цели виден только рядом с центром. Дальний фон нейтральный.
      g.addColorStop(0, solar ? '#fff1db' : '#f3f3f3');
      g.addColorStop(.008, solar ? '#dcb88a' : '#a9a9a9');
      g.addColorStop(.021, solar ? '#835b37' : '#505050');
      g.addColorStop(.042, solar ? '#432f21' : '#292929');
      g.addColorStop(.073, solar ? '#211913' : '#161616');
      g.addColorStop(.12, solar ? '#110e0c' : '#0d0d0d');
      g.addColorStop(.21, '#080808');
      g.addColorStop(.4, '#050505');
      g.addColorStop(.7, '#030303');
      g.addColorStop(1, SPACE_COLOR);
      c.fillStyle = g;
      c.fillRect(0, 0, 384, 384);
      return cv;
    }

    function drawWarpBackdrop(c, speed, center) {
      const power = speed / SPEED_MAX;
      if (power < .01) return;
      glow ||= makeGlow();
      if (!glow) return;
      const r = Math.hypot(W,H) * .55;
      c.globalAlpha = power * power;
      c.drawImage(glow, center.x-r, center.y-r, 2*r, 2*r);
      c.globalAlpha = 1;
    }

    // Кадры карты и симуляции остаются в родных пропорциях.
    function drawScene(c, img, alpha) {
      if (!img || alpha < .003 || img.width < 2 || img.height < 2) return;
      const scale = Math.max(W / img.width, H / img.height);
      const w = img.width * scale, h = img.height * scale;
      c.globalAlpha = alpha;
      c.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
      c.globalAlpha = 1;
    }
    // Кадр самой карты от view.render(zoom, px, py): зум-камера рисует
    // крупный план у точки назначения в canvas карты, сюда он кладётся 1:1
    // (оба канваса — вьюпорт целиком, в родном разрешении DPR).
    function drawMapView(c, Z, P, alpha) {
      if (!view || typeof view.render !== 'function' || !(alpha > 0.003)) return false;
      let img = null;
      try { img = view.render(Z, P.x, P.y); } catch (e) { img = null; }
      drawScene(c, img, alpha);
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
    // Доля единого окна движения камеры по карте (0 → 1).
    function moveU(tau) {
      const t = tau * DURATION_IN;
      const start = dir === 'in' ? (T_DEPART + T_WARP - MOVE_OVERLAP) : 0;
      return clamp((t - start) / T_MOVE, 0, 1);
    }
    // Поза зум-камеры: g = 1 — крупный план ×MAP_ZOOM в центре, g = 0 —
    // полный вид карты с точкой назначения на якоре. Для 'in' g идёт от 1 к 0
    // с максимальной скоростью на старте (ease-out), для 'out' — от 0 к 1 с
    // разгоном к концу окна (ease-in): стык фаз проходит без остановки.
    function mapPose(tau) {
      const u = moveU(tau);
      const q = dir === 'in' ? 1 - u : u;
      const g = q * q;
      return {
        g: g,
        Z: Math.pow(MAP_ZOOM, g),
        P: {
          x: anchor.x + (W / 2 - anchor.x) * g,
          y: anchor.y + (H / 2 - anchor.y) * g
        }
      };
    }
    // Один профиль на оба направления. Время t отсчитывается от симуляции.
    // На стыках с картой и симуляцией скорость изменяется плавно.
    function speedFor(tau) {
      const t = (dir === 'in' ? tau : 1 - tau) * DURATION_IN;
      const thrust = smooth(0, T_DEPART + .18, t);
      const brake = 1 - smooth(DURATION_IN - T_MOVE, DURATION_IN, t);
      return SPEED_MAX * thrust * brake;
    }

    function drawFrame(tau, live) {
      const c = ctx;
      if (!c) return;
      c.setTransform(DPR, 0, 0, DPR, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.fillStyle = SPACE_COLOR;
      c.fillRect(0, 0, W, H);
      const speed = speedFor(tau);
      const pose = mapPose(tau);
      // Во время наезда точка схода следует за выбранным маркером карты.
      const t = (dir === 'in' ? tau : 1 - tau) * DURATION_IN;
      const mapAlpha = smooth(DURATION_IN - T_MOVE, T_DEPART + T_WARP, t);
      const liveAlpha = 1 - smooth(.61 * T_DEPART, T_DEPART, t);
      if (mapAlpha < 1 && liveAlpha < 1) drawWarpBackdrop(c, speed, pose.P);
      if (mapAlpha > 0) drawMapView(c, pose.Z, pose.P, mapAlpha);
      if (liveAlpha > 0) drawScene(c, live, liveAlpha);
      drawWarpStars(c, speed, pose.P);
      const op = dir === 'in' ? 1 - smooth(.95, 1, tau) : 1;
      canvas.style.opacity = op >= .999 ? '' : String(op);
    }

    function tick(dt) {
      if (!playing) return { tau: 1, stage: '', p: 1, needLive: false, done: true };
      const prevTau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
      elapsed += Math.max(0, dt || 0);
      if (elapsed > dur) elapsed = dur;
      const tau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
      const stage = dir === 'in' ? stageIn(tau) : stageOut(tau);
      const step = Math.max(0, Math.min(dt || 0, dur));
      stepStars(step, speedFor(tau));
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

    function render(live) {
      if (!playing) return;
      resize();
      const tau = dur > 0 ? clamp(elapsed / dur, 0, 1) : 1;
      drawFrame(tau, live || null);
    }

    function complete() {
      if (!playing) return;
      playing = false;
      canvas.hidden = true;
      canvas.style.opacity = '';
      const done = cbDone;
      cbDone = null; cbReveal = null; cbLiveEnd = null; cbSimStart = null;
      view = null;
      if (done) { try { done(); } catch (e) {} }
    }

    function play(direction, o) {
      o = o || {};
      if (!ensureCtx()) return false;
      if (playing) cancel();
      dir = direction === 'out' ? 'out' : 'in';
      if (solar !== (o.solar === true)) glow = null;
      solar = o.solar === true;
      stars = null;
      const d = Number(o.duration);
      dur = isFinite(d) && d > 0 ? d : (dir === 'in' ? DURATION_IN : DURATION_OUT);
      view = o.view || null;
      anchor = normalizeAnchor(o.anchor);
      cbReveal = o.onReveal || null;
      cbLiveEnd = o.onLiveEnd || null;
      cbSimStart = o.onSimStart || null;
      cbDone = o.onDone || null;
      revealed = false;
      liveEnded = false;
      simStarted = false;
      elapsed = 0;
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
      view = null;
      canvas.hidden = true;
      canvas.style.opacity = '';
    }

    function destroy() {
      cancel();
      ctx = null;
      stars = null; starRng = null; glow = null; view = null;
    }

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
