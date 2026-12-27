// Кинематографичный варп-переход между симуляцией ЧД и картой Галактики
// (этап 3, только тестовая ветка). Полноэкранный 2D-canvas поверх #bh-viewport.
//
// Новая хореография:
//   'in'  (ЧД → карта): живой отъезд от ЧД (симуляция продолжает идти) →
//        чистый варп без симуляции → крупный план настоящей карты у точки
//        назначения (маркер ЧД) → плавный зум-аут до всей карты.
//   'out' (карта → ЧД): наезд из текущего вида карты к той же точке
//        назначения (кадры карты с зум-камерой) → обратный варп → живое
//        появление ЧД.
// Крупный план рисует сама карта (renderView в bh-map.js / bh-galaxy3d.js):
// без процедурного «второго слоя» рукава.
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
  // Единое окно движения камеры по карте: зум-аут ('in') начинается ещё в
  // конце варпа, пока карта проявляется, а наезд ('out') продолжается первыми
  // 26% варпа, пока крупный план растворяется. Скорость на стыках фаз
  // непрерывна — без остановки и повторного разгона.
  const MOVE_OVERLAP = 0.26 * T_WARP;
  const T_MOVE = T_ZOOM + MOVE_OVERLAP;
  const SPEED_MIN = 0.18;
  const SPEED_MAX = 1.65;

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
      // При повороте телефона меняются пропорции карты и проекция цели.
      if (view && view.resize) anchor = normalizeAnchor(view.resize(W, H));
      canvas.width = Math.max(2, Math.round(w * dpr));
      canvas.height = Math.max(2, Math.round(h * dpr));
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      if (!stars) buildStars();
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
    function starMaxR() { return Math.hypot(W, H) * 0.55; }
    function starRadial(r) { return 0.18 + 0.82 * clamp(r, 0, 1.2); }
    function buildStars() {
      const seed = (opts.seed || 20261220) ^ 0x9E3779B9;
      const rng = mulberry32(seed);
      starRng = mulberry32(seed ^ 0xA5A5A5A5);
      const n = 190;
      stars = new Array(n);
      for (let i = 0; i < n; i++) {
        const u = rng();
        stars[i] = {
          a: rng() * TAU,
          r: Math.sqrt(rng()) * 0.94,
          stop: 0.015 + Math.pow(rng(), 1.45) * 0.21,
          sp: 0.60 + rng() * 0.95,
          sz: 0.60 + rng() * 1.45,
          bright: 0.42 + rng() * 0.62,
          col: starColor(u),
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
        // Летим к ЧД: звезда входит из-за края экрана и гаснет на своём
        // случайном «промахе», не доходя до самого центра.
        s.r = 1.02 + rng() * 0.22;
        s.stop = 0.015 + Math.pow(rng(), 1.45) * 0.21;
      } else {
        // Летим от ЧД: новое место — случайная точка по всему экрану.
        s.r = Math.sqrt(rng()) * 0.94;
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
    function drawWarpStars(c, speed) {
      if (!stars) return;
      // Единственный «выключатель» звёзд — скорость: пока летим быстро, они
      // видны поверх карты; на торможении speedGate плавно гасит их.
      const gate = speedGate(speed);
      if (gate <= 0.003) return;
      const cx = W / 2, cy = H / 2;
      const RMAX = starMaxR();
      const inward = dir === 'in';
      const power = clamp((speed - 0.18) / 1.45, 0, 1);
      const cap = Math.min(W, H) * (0.013 + 0.030 * power);
      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        const ca = Math.cos(s.a), sa = Math.sin(s.a);
        const x1 = cx + ca * s.r * RMAX;
        const y1 = cy + sa * s.r * RMAX;
        // Хвост считается по скорости, а не по одному кадру: длина штриха
        // не зависит от частоты обновления экрана и растёт вместе со скоростью.
        const drift = speed * s.sp * starRadial(s.r) * 0.95 * 0.048;
        const tailR = inward ? s.r + drift : Math.max(0, s.r - drift);
        let x0 = cx + ca * tailR * RMAX;
        let y0 = cy + sa * tailR * RMAX;
        const ex = Math.abs(x1 - cx) / (W * 0.5);
        const ey = Math.abs(y1 - cy) / (H * 0.5);
        const edge = 1 - smooth(0.84, 1.02, Math.max(ex, ey));
        const stopFade = inward ? smooth(s.stop, s.stop + 0.075, s.r) : 1;
        const alpha = s.bright * gate * s.fade * edge * stopFade *
          (0.40 + 0.72 * power);
        if (alpha < 0.015) continue;
        let len = Math.hypot(x1 - x0, y1 - y0);
        if (len > cap) {
          const k = cap / len;
          x0 = x1 + (x0 - x1) * k;
          y0 = y1 + (y0 - y1) * k;
          len = cap;
        }
        const lw = s.sz * (0.62 + 0.86 * power);
        if (len < 0.9) {
          const rad = Math.max(0.45, s.sz * (0.42 + 0.26 * power));
          c.fillStyle = rgba(s.col, alpha);
          c.beginPath();
          c.arc(x1, y1, rad, 0, TAU);
          c.fill();
        } else {
          c.strokeStyle = rgba(s.col, alpha);
          c.lineWidth = lw;
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
          // Мягкая искра на голове летящей звезды — как в прежнем варпе.
          if (power > 0.28 && alpha > 0.24) {
            const spr = glowSprite('white', true);
            if (spr) {
              const gs = lw * (7 + 9 * power);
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
    // Фон чистого варпа — почти чёрный: только едва заметный холодный
    // виньеточный оттенок, без розово-фиолетового тумана.
    function drawWarpBackdrop(c, speed, time) {
      const vis = 0.55 * speedGate(speed);
      if (vis <= 0.003) return;
      const cx = W / 2, cy = H / 2;
      const maxR = Math.hypot(W, H) * 0.70;
      const dx = Math.sin(time * 0.13 + 0.4) * W * 0.012;
      const dy = Math.cos(time * 0.11 + 0.8) * H * 0.010;
      const g = c.createRadialGradient(cx + dx, cy + dy, 0, cx + dx, cy + dy, maxR);
      g.addColorStop(0, 'rgba(8,13,30,' + (0.16 * vis).toFixed(3) + ')');
      g.addColorStop(0.55, 'rgba(2,4,12,' + (0.07 * vis).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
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
    // Кадр самой карты от view.render(zoom, px, py): зум-камера рисует
    // крупный план у точки назначения в canvas карты, сюда он кладётся 1:1
    // (оба канваса — вьюпорт целиком, в родном разрешении DPR).
    function drawMapView(c, Z, P, alpha) {
      if (!view || typeof view.render !== 'function' || !(alpha > 0.003)) return false;
      let img = null;
      try { img = view.render(Z, P.x, P.y); } catch (e) { img = null; }
      if (!img || !(img.width > 1) || !(img.height > 1)) return false;
      const ia = img.width / img.height, ca = W / H;
      let dw = W, dh = H;
      if (ia > ca) dw = H * ia; else if (ia < ca) dh = W / ia;
      c.globalAlpha = clamp(alpha, 0, 1);
      c.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      c.globalAlpha = 1;
      return true;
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
    // Непрерывный профиль скорости через все фазы:
    //   'in':  0.18 → 1.65 на отъезде, удержание в варпе до старта движения
    //          карты, затем торможение 1.65 → 0 на зум-ауте;
    //   'out': 0 → 1.65 на наезде и первых 26% варпа, спад до 0.5 к появлению
    //          ЧД и далее 0.5 → 0.18 на самом появлении.
    function speedFor(tau) {
      const t = tau * DURATION_IN;
      if (dir === 'in') {
        if (t < T_DEPART) return SPEED_MIN + (SPEED_MAX - SPEED_MIN) * smooth(0, 1, t / T_DEPART);
        const moveStart = T_DEPART + T_WARP - MOVE_OVERLAP;
        if (t < moveStart) return SPEED_MAX;
        return SPEED_MAX * (1 - clamp((t - moveStart) / T_MOVE, 0, 1));
      }
      if (t < T_MOVE) return SPEED_MAX * clamp(t / T_MOVE, 0, 1);
      const warpEnd = T_ZOOM + T_WARP;
      if (t < warpEnd) {
        const k = clamp((t - T_MOVE) / (warpEnd - T_MOVE), 0, 1);
        return SPEED_MAX + (0.5 - SPEED_MAX) * smooth(0, 1, k);
      }
      const k2 = clamp((t - warpEnd) / T_DEPART, 0, 1);
      return 0.5 + (SPEED_MIN - 0.5) * smooth(0, 1, k2);
    }

    function drawFrame(tau, live, staticLive) {
      const c = ctx;
      if (!c) return;
      c.setTransform(DPR, 0, 0, DPR, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.fillStyle = '#02030a';
      c.fillRect(0, 0, W, H);
      let op = 1;
      const speed = speedFor(tau);
      const pose = mapPose(tau);

      if (dir === 'in') {
        const st = stageIn(tau);
        if (st.key === 'depart') {
          // Звёзды летят уже во время отъезда от ЧД: рисуем их поверх
          // уходящего кадра, а не под ним. Пока скорость мала, speedGate
          // прячет эффект; по мере разгона звёзды проявляются.
          drawWarpBackdrop(c, speed, elapsed);
          drawLive(c, live, st.p, 'depart', !!staticLive);
          drawWarpStars(c, speed);
        } else if (st.key === 'warp') {
          drawWarpBackdrop(c, speed, elapsed);
          // Карта проявляется на старте движения камеры (последние 26% варпа)
          // и сразу идёт зум-аут: скорость уже максимальная на первом кадре.
          drawMapView(c, pose.Z, pose.P, smooth(0.74, 0.98, st.p));
          drawWarpStars(c, speed);
        } else {
          // Крупный план → полный вид карты: камера продолжает движение без
          // остановки, звёзды гаснут по мере торможения (speedGate).
          drawMapView(c, pose.Z, pose.P, 1);
          drawWarpStars(c, speed);
          op = 1 - smooth(0.955, 1, tau);
        }
      } else {
        const st = stageOut(tau);
        if (st.key === 'zoomIn') {
          // Наезд из текущего вида карты к точке назначения: камера плавно
          // разгоняется, звёзды появляются поверх по мере роста скорости.
          drawMapView(c, pose.Z, pose.P, 1);
          drawWarpStars(c, speed);
        } else if (st.key === 'warp') {
          // Движение камеры продолжается первыми 26% варпа, пока крупный план
          // растворяется; звёзды летят наружу на пике скорости.
          drawWarpBackdrop(c, speed, elapsed);
          drawMapView(c, pose.Z, pose.P, 1 - smooth(0.02, 0.26, st.p));
          drawWarpStars(c, speed);
        } else {
          // Обратное приближение: звёзды поверх проявляющейся ЧД, полёт от
          // центра к краям; на замедлении speedGate гасит их.
          drawWarpBackdrop(c, speed, elapsed);
          drawLive(c, live, st.p, 'appear', !!staticLive);
          drawWarpStars(c, speed);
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

    function render(live, staticLive) {
      if (!playing) return;
      resize();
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
      view = null;
      if (done) { try { done(); } catch (e) {} }
    }

    function play(direction, o) {
      o = o || {};
      if (!ensureCtx()) return false;
      if (playing) cancel();
      dir = direction === 'out' ? 'out' : 'in';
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
      stars = null; starRng = null; view = null; featherDst = null;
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
