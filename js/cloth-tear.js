// Рваный разлом пространства (WebGL, без симуляции ткани).
//
// Старый тёмный экран — «старое пространство», светлый лист — «новое».
// Граница между ними — не шов и не ткань, а живая прорезь в реальности:
//   • линия разрыва собирается из большой бегущей волны (скролл + idle),
//     статичной рвани, узких зубцов-разрезов и 2D-поля неровностей в шейдере,
//     поэтому силуэт по-настоящему зубчатый на пиксельном уровне;
//   • из прорези льётся мягкий свет: яркая полоса у самой кромки, тающая
//     вглубь светлого листа, и слабое свечение на тёмную сторону;
//   • у тёмной кромки пространство «крошится»: редкая светлая пыль, крупинки
//     и осколки; в светлом листе — тёмная крошка и оторванные куски старого
//     пространства (тёмные, со звёздами внутри), в тёмном — светлые осколки
//     нового.
// Всё это живёт циклами: осколок появляется у разрыва, отлетает, вращается
// и исчезает; сами языки разрыва медленно дышат и перестраиваются.
//
// Модуль не знает про скролл: js/cosmic-edge.js передаёт прогресс (q, p, E),
// время, размеры и canvas фона. Если WebGL недоступен, create() возвращает
// null, и cosmic-edge.js рисует упрощённый 2D-вариант.
(function () {
  'use strict';

  // ---------- Мелкие математические помощники ----------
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
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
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
  function fadeVis(phase, inEnd, outStart) {
    return smoothstep(phase, 0, inEnd) * (1 - smoothstep(phase, outStart, 0.985));
  }

  // Случайное «дыхание» разрыва: значение держится, затем плавно переходит
  // к новой случайной цели. Моменты смены и цели зависят от номера цикла, а
  // промежутки между сменами слегка дрожат — движение не повторяется ни по
  // периоду, ни по высоте. Время перехода у каждой смены своё, случайное в
  // пределах [fadeMin, fadeMax] секунд: от короткого плавного до подольше,
  // но всегда с паузой до следующей смены. При time = 0 — статичный снимок.
  function holdRandom(id, salt, time, pMin, pMax, fadeMin, fadeMax, vMin, vMax) {
    const period = pMin + hash(id * 37.19 + 0.37, salt) * (pMax - pMin);
    const phase = hash(id * 37.19 + 0.71, salt + 1.7) * period;
    const tt = time + phase;
    // Разброс моментов смены ±0.18 периода: соседние переходы не накладываются.
    const when = (k) => k * period + (hash(id * 53.11 + k * 77.07, salt + 3.7) - 0.5) * period * 0.36;
    let k = Math.max(0, Math.floor(tt / period));
    while (k > 0 && when(k) > tt) k--;
    while (when(k + 1) <= tt) k++;
    const val = (idx) => vMin + hash(id * 71.31 + idx * 101.73 + 5.1, salt + 7.3) * (vMax - vMin);
    if (k <= 0) return val(0);
    // Переход не длиннее 78% промежутка до следующей смены, чтобы оставалась пауза.
    const gap = when(k + 1) - when(k);
    const fade = Math.min(fadeMin + hash(id * 29.41 + k * 61.37, salt + 13.9) * (fadeMax - fadeMin), gap * 0.78);
    const f = smoothstep(tt - when(k), 0, fade);
    const prev = val(k - 1), cur = val(k);
    return prev + (cur - prev) * f;
  }

  // ---------- Шейдеры ----------
  const VERT_QUAD = [
    'attribute vec2 aPos;',
    'varying vec2 vPx;',
    'uniform vec2 uRes;',
    'void main() {',
    '  gl_Position = vec4(aPos, 0.0, 1.0);',
    '  vPx = vec2((aPos.x * 0.5 + 0.5) * uRes.x, (0.5 - aPos.y * 0.5) * uRes.y);',
    '}'
  ].join('\n');

  // Полноэкранный проход разрыва: поле рваной границы (шов из CPU-текстуры +
  // 2D-шум в шейдере), лист с фоном и светом из прорехи, тёмная сторона с
  // мягким заревом, зерном и пылью. Всё в CSS-пикселях, Premultiplied alpha.
  const FRAG_RIFT = [
    '#ifdef GL_FRAGMENT_PRECISION_HIGH',
    'precision highp float;',
    '#else',
    'precision mediump float;',
    '#endif',
    'varying vec2 vPx;',
    'uniform sampler2D uBg;',
    'uniform sampler2D uSeam;',
    'uniform vec2 uRes;',
    'uniform float uSeamN;',
    'uniform float uE;',
    'uniform float uAmp;',
    'uniform float uLeak;',
    'uniform float uTime;',
    'uniform float uBgTop;', // y верха фона листа в координатах холста (CSS-px)
    'uniform float uBgH;',   // высота листа (= высоте фона) в CSS-px
    'uniform float uFade;',  // 1 — разлом в кадре, 0 — полностью ушёл (свет и частицы погашены)
    'uniform float uFadeIn;', // 0..1 — плавное проявление портала в начале скролла
    'uniform float uDir;',   // +1: лист ниже шва (turn); -1: лист выше шва (footer)
    'uniform sampler2D uStars;', // звёздная плитка 420×420 (как body::after)
    'uniform float uCover;', // 1 — подвал: холст поверх листа, тёмная сторона непрозрачна
    'uniform float uPass;', // 0 — full, 1 — только непрозрачный фон (base), 2 — только эффекты кромки (overlay)
    'uniform vec3 uSlab;',
    'uniform float uSeed;',
    // Численно устойчивый хеш (без больших произведений): одинаково точен в
    // float32 на GPU и double на CPU, поэтому CPU-контур S = 0 (computeEdge)
    // совпадает с кромкой шейдера. Старый fract(p * 123.34) терял точность
    // float32 на больших координатах, и шум на GPU расходился с CPU.
    'float hash21(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    'float vnoise(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);',
    '}',
    'float decY(vec2 rg) {',
    '  return (floor(rg.r * 255.0 + 0.5) * 256.0 + floor(rg.g * 255.0 + 0.5)) / 65535.0 * uRes.y;',
    '}',
    // RG — точная рваная линия, B — энергия свечения (fold), A — сглаженная
    // базовая волна (по ней считается широкое свечение, без «лучей» от зубцов).
    'float seamAt(float x, out float fold, out float ysm) {',
    '  float t = clamp(x / uRes.x, 0.0, 1.0) * (uSeamN - 1.0);',
    '  float i0 = floor(t);',
    '  float f = t - i0;',
    '  float i1 = min(i0 + 1.0, uSeamN - 1.0);',
    '  vec4 s0 = texture2D(uSeam, vec2((i0 + 0.5) / uSeamN, 0.5));',
    '  vec4 s1 = texture2D(uSeam, vec2((i1 + 0.5) / uSeamN, 0.5));',
    '  fold = mix(s0.b, s1.b, f);',
    '  ysm = mix(s0.a, s1.a, f) * uRes.y;',
    '  return mix(decY(s0.rg), decY(s1.rg), f);',
    '}',
    'vec3 addGlow(vec3 col, vec2 p, vec2 c, vec2 r, vec3 gc, float a) {',
    '  vec2 q = (p - c) / r;',
    '  float d = length(q);',
    '  float g = clamp(1.0 - d, 0.0, 1.0);',
    '  float al = a * pow(g, 1.55);',
    '  return col * (1.0 - al) + gc * al;',
    '}',
    // Мягкая звёздочка в одной ячейке случайно повёрнутого и сдвинутого слоя.
    // В отличие от прежней регулярной сетки, у каждой ячейки свой сдвиг и
    // размер, а слои повёрнуты на разные углы — ряды и цепочки не читаются.
    // Стиль тот же, что у звёзд body::after: белая/бледно-голубая круглая
    // точка радиусом ~1–1.6 px с мягким радиальным краем.
    'vec4 starLayer(vec2 p, float cell, float seed, float dens) {',
    '  float ang = seed * 1.37 + 0.41;',
    '  float ca = cos(ang), sa = sin(ang);',
    '  vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca) / cell;',
    '  rp += vec2(seed * 3.17, seed * 5.41);',
    '  vec2 id = floor(rp);',
    '  vec2 f = fract(rp) - 0.5;',
    '  float h = hash21(id + seed);',
    '  if (h > dens) return vec4(0.0);',
    '  vec2 off = (vec2(hash21(id + seed + 1.7), hash21(id + seed + 4.3)) - 0.5) * 0.52;',
    '  float rr = (0.95 + 0.65 * hash21(id + seed + 8.9)) / cell;',
    '  float core = 1.0 - smoothstep(0.0, rr, length(f - off));',
    '  float tint = smoothstep(0.18, 0.78, hash21(id + seed + 12.7));',
    '  vec3 sc = mix(vec3(0.78, 0.86, 1.0), vec3(1.0), tint);',
    '  float a = core * (0.62 + 0.38 * hash21(id + seed + 15.3));',
    '  return vec4(sc * a, a);',
    '}',
    // Звёздное поле у разлома: два слоя с разными ячейками и поворотом, чтобы
    // разброс был хаотичным. Плотность (доля занятых ячеек) задаёт вызывающий
    // код: она максимальна у кромки портала и экспоненциально спадает вдали.
    'vec4 starField(vec2 p, float dens) {',
    '  float d = clamp(dens, 0.0, 0.95);',
    '  vec4 a = starLayer(p, 7.6, uSeed * 0.73 + 11.0, d * 0.52);',
    '  vec4 b = starLayer(p, 11.4, uSeed * 0.37 + 29.0, d * 0.36);',
    '  vec4 o = a;',
    '  o.rgb = a.rgb + b.rgb * (1.0 - a.a);',
    '  o.a = clamp(a.a + b.a * (1.0 - a.a), 0.0, 1.0);',
    '  return o;',
    '}',
    // Угловатая крошка-щепка (повёрнутый вытянутый ромб) в ячейках.
    'float crumb(vec2 p, float cell, float seed, float dens) {',
    '  vec2 g = p / cell;',
    '  vec2 id = floor(g);',
    '  vec2 f = fract(g) - 0.5;',
    '  float h = hash21(id + seed);',
    '  if (h > dens) return 0.0;',
    '  float ang = hash21(id + seed + 5.3) * 3.1416;',
    '  float ca = cos(ang), sa = sin(ang);',
    '  vec2 q = vec2(f.x * ca + f.y * sa, -f.x * sa + f.y * ca);',
    '  vec2 off = (vec2(hash21(id + seed + 2.1), hash21(id + seed + 6.7)) - 0.5) * 0.64;',
    '  q -= off;',
    '  float len = 0.12 + 0.26 * hash21(id + seed + 3.9);',
    '  float wd = 0.05 + 0.08 * hash21(id + seed + 9.1);',
    '  float d = abs(q.x) / len + abs(q.y) / wd;',
    '  return 1.0 - smoothstep(0.55, 1.0, d);',
    '}',
    // Космический фон подвала — тот же рисунок, что у body (цвет #06060b,
    // три мягких радиальных свечения body::before и звёздная плитка
    // body::after с прозрачностью 0.6), в координатах экрана. Нужен, чтобы
    // непрозрачная тёмная сторона разлома без шва стыковалась с подвалом.
    'vec3 cosmicBg(vec2 px) {',
    '  float w = uRes.x, h = uRes.y;',
    '  vec3 c = vec3(0.02353, 0.02353, 0.04314);',
    '  float f3 = clamp(1.0 - length((px - vec2(w * 0.50, h * 1.12)) / vec2(720.0, 640.0)) / 0.62, 0.0, 1.0);',
    '  c = mix(c, vec3(0.957, 0.447, 0.714), 0.11 * f3);',
    '  float f2 = clamp(1.0 - length((px - vec2(w * 0.96, h * 0.12)) / vec2(760.0, 560.0)) / 0.62, 0.0, 1.0);',
    '  c = mix(c, vec3(0.133, 0.827, 0.933), 0.13 * f2);',
    '  float f1 = clamp(1.0 - length((px - vec2(w * 0.10, -h * 0.08)) / vec2(900.0, 620.0)) / 0.62, 0.0, 1.0);',
    '  c = mix(c, vec3(0.545, 0.361, 0.965), 0.26 * f1);',
    '  vec4 st = texture2D(uStars, px / 420.0);',
    '  c = mix(c, st.rgb, st.a * 0.6);',
    '  return c;',
    '}',
    // Фон светлого листа (uBg) в координатах холста; вне листа — цвет --slab.
    'vec3 sheetBg(vec2 px) {',
    '  vec2 suv = px / uRes;',
    '  float by = (px.y - uBgTop) / max(uBgH, 1.0);',
    '  vec3 col = texture2D(uBg, vec2(suv.x, clamp(by, 0.0, 1.0))).rgb;',
    '  if (by < 0.0 || by > 1.0) col = uSlab;',
    '  return col;',
    '}',
    // Стандартное наложение premultiplied-слоя на прозрачный холст эффектов.
    'void ov(inout vec3 c, inout float a, float k, vec3 col) {',
    '  k = clamp(k, 0.0, 1.0);',
    '  c = c * (1.0 - k) + col * k;',
    '  a = a * (1.0 - k) + k;',
    '}',
    'vec4 ov4(vec4 top, vec4 dst) {',
    '  float a = clamp(top.a, 0.0, 1.0);',
    '  return vec4(top.rgb + dst.rgb * (1.0 - a), clamp(a + dst.a * (1.0 - a), 0.0, 1.0));',
    '}',
    // Эффекты на светлой стороне кромки (premultiplied): туманности, широкий
    // свет, тень, горячая полоса, крошка и искры. Одинаковы для turn и cover;
    // в overlay-проходе выводятся поверх контента входящей сцены.
    'vec4 edgeLightFx(float S, float ddS, float fold, float leak) {',
    '  float d = max(S, 0.0);',
    '  float dS = max(ddS, 0.0);',
    '  float cx = clamp(vPx.x / uRes.x, 0.0, 1.0);',
    '  float energy = smoothstep(0.16, 0.78, fold);',
    '  float flick = 0.70 + 0.30 * vnoise(vec2(cx * 26.0 + uSeed * 3.1, 5.2));',
    '  float hotK = (0.30 + 0.70 * energy) * flick;',
    '  float rim = exp(-d / (2.8 + 2.2 * fold)) * 0.98 * hotK * leak;',
    '  float band = exp(-d / (uAmp * 0.11 + 14.0)) * 0.38 * (0.50 + 0.50 * energy) * flick * leak;',
    '  float wide = exp(-dS / (uAmp * 1.45 + 70.0)) * 0.24 * (0.78 + 0.22 * energy) * leak;',
    '  vec3 lc = mix(vec3(0.62, 0.52, 1.0), vec3(0.42, 0.80, 1.0), smoothstep(0.12, 0.88, cx));',
    '  lc = mix(lc, vec3(0.96, 0.64, 0.98), 0.28 * vnoise(vec2(cx * 3.2, uSeed * 0.37)));',
    '  vec3 oC = vec3(0.0);',
    '  float oA = 0.0;',
    '  float ga1 = 0.30 * leak * pow(clamp(1.0 - length((vPx - vec2(uRes.x * 0.14, uE + uDir * uAmp * 0.35)) / vec2(max(300.0, uRes.x * 0.34), uAmp * 1.7 + 70.0)), 0.0, 1.0), 1.55);',
    '  ov(oC, oA, ga1, vec3(0.545, 0.361, 0.965));',
    '  float ga2 = 0.17 * leak * pow(clamp(1.0 - length((vPx - vec2(uRes.x * 0.84, uE + uDir * uAmp * 0.60)) / vec2(max(260.0, uRes.x * 0.30), uAmp * 1.5 + 60.0)), 0.0, 1.0), 1.55);',
    '  ov(oC, oA, ga2, vec3(0.133, 0.827, 0.933));',
    '  float ga3 = 0.11 * leak * pow(clamp(1.0 - length((vPx - vec2(uRes.x * 0.52, uE + uDir * uAmp * 0.70)) / vec2(max(220.0, uRes.x * 0.24), uAmp * 1.4 + 48.0)), 0.0, 1.0), 1.55);',
    '  ov(oC, oA, ga3, vec3(0.957, 0.447, 0.714));',
    '  float sh = exp(-(d - 13.0) * (d - 13.0) / 110.0) * 0.07 * uFade * uFadeIn;',
    '  ov(oC, oA, sh, vec3(0.0));',
    '  float lit = clamp(band * 0.82 + wide * 0.50, 0.0, 1.0) * 0.78;',
    '  ov(oC, oA, lit, lc);',
    '  oC += lc * (band * 0.20 + wide * 0.10);',
    '  float core = clamp(rim + band * 0.26, 0.0, 1.0);',
    '  vec3 coreCol = mix(lc, vec3(1.0, 0.985, 1.0), 0.62);',
    '  ov(oC, oA, core * 0.80, coreCol);',
    '  oC += vec3(0.92, 0.86, 1.0) * rim * 0.08;',
    '  float cr = crumb(vPx, 11.0, uSeed * 0.53 + 31.0, 0.20 * exp(-d / (uAmp * 0.42 + 24.0)) * uFade * uFadeIn);',
    '  cr += 0.7 * crumb(vPx + 37.0, 17.0, uSeed * 0.81 + 47.0, 0.11 * exp(-d / (uAmp * 0.55 + 30.0)) * uFade * uFadeIn);',
    '  cr = clamp(cr, 0.0, 1.0);',
    '  ov(oC, oA, cr * 0.72, vec3(0.050, 0.034, 0.125));',
    '  vec4 lStars = starField(vPx, 0.14 * exp(-d / (uAmp * 0.8 + 40.0)) * uFade * uFadeIn);',
    '  float lK = lStars.a * 0.85;',
    '  oC = oC * (1.0 - lK) + lStars.rgb * 0.85;',
    '  oA = oA * (1.0 - lK) + lK;',
    '  return vec4(oC, clamp(oA, 0.0, 1.0));',
    '}',
    'void main() {',
    '  float fold;',
    '  float ySm;',
    '  float yS = seamAt(vPx.x, fold, ySm);',
    '  float dd = (vPx.y - yS) * uDir;',
    '  float ddS = (vPx.y - ySm) * uDir;',
    '  float ad = abs(dd);',
    '  float big = exp(-ad / (uAmp * 0.85 + 50.0));',
    '  float tm = uTime;',
    '  vec2 q1 = vec2(vPx.x * 0.047 + tm * 0.045, vPx.y * 0.050 - tm * 0.028) + vec2(uSeed * 0.173, uSeed * 0.091);',
    '  vec2 q2 = vec2(vPx.x * 0.143 - tm * 0.075, vPx.y * 0.150 + tm * 0.040) + vec2(uSeed * 0.311, uSeed * 0.137);',
    '  vec2 q3 = vec2(vPx.x * 0.41 + tm * 0.11, vPx.y * 0.41 - tm * 0.09) + vec2(uSeed * 0.57, uSeed * 0.23);',
    '  float rag = (vnoise(q1) - 0.5) * 11.0 + (vnoise(q2) - 0.5) * 5.5 + (vnoise(q3) - 0.5) * 2.2;',
    // Гребни-складки (1 - |2n-1|) дают острые углы и зазубрины вместо мягких холмов.
    '  float cre = 1.0 - abs(vnoise(vec2(vPx.x * 0.074 - tm * 0.023, vPx.y * 0.034 + tm * 0.015) + vec2(uSeed * 0.41, uSeed * 0.73)) * 2.0 - 1.0);',
    '  rag -= (cre - 0.55) * 5.5;',
    '  float S = dd + rag * (0.72 + 0.34 * fold) * (0.70 + 0.42 * big);',
    // Когда разлом уходит за край (uFade -> 0), весь свет из прорехи гаснет:
    // тогда в последнем кадре остаётся чистый фон, и стык с .scene-bg бесшовен.
    '  float leak = uLeak * uFade * uFadeIn;',
    // side = 1 на светлой стороне (лист/входящая светлая сцена для turn,
    // исходящий лист для cover), 0 — на тёмной стороне (космос).
    '  float side = smoothstep(-0.55, 0.55, S);',
    // uPass = 1 (base): только непрозрачный фон под входящей сценой. Свет,
    // крошка, звёзды и тёмное зарево в этом проходе не выводятся, поэтому
    // не считаем их вовсе (раньше полный шейдер эффектов гонялся впустую).
    '  if (uPass > 0.5 && uPass < 1.5) {',
    '    vec3 baseCol;',
    '    float baseA;',
    '    if (uCover > 0.5) {',
    '      baseCol = cosmicBg(vPx);',
    '      baseA = (1.0 - side) * uFadeIn;',
    '    } else {',
    '      baseCol = sheetBg(vPx);',
    '      baseA = side * uFadeIn;',
    '    }',
    '    if (baseA <= 0.002) discard;',
    '    gl_FragColor = vec4(baseCol * baseA, baseA);',
    '    return;',
    '  }',
    // Эффекты кромки (overlay и полный проход). Вдали от кромки сторона
    // определена однозначно (S вне полосы ±0.55): на чисто светлой стороне
    // тёмные эффекты умножены на dk = 0, на чисто тёмной — светлые на side = 0.
    '  vec4 fx = vec4(0.0);',
    '  if (S >= 0.55) {',
    '    fx = edgeLightFx(S, ddS, fold, leak);',
    '  } else if (S <= -0.55) {',
    '    float extraK = (uCover > 0.5) ? smoothstep(0.1, -0.4, S) : 1.0;',
    '    float dk = extraK;',
    '    float depth = max(-S, 0.0);',
    '    float depthW = max(-ddS, 0.0);',
    '    float halo = exp(-depthW / (uAmp * 0.62 + 34.0)) * 0.22 * leak * dk;',
    '    float hot = exp(-depthW / (uAmp * 0.10 + 7.0)) * 0.10 * leak * dk;',
    '    float hsum = clamp(halo + hot, 0.0, 1.0);',
    '    vec3 hc = mix(vec3(0.46, 0.40, 0.95), vec3(0.80, 0.88, 1.0), clamp(0.35 + 0.35 * fold, 0.0, 1.0));',
    '    fx = vec4(hc * hsum, hsum);',
    '    float sdens = (0.005 + 0.14 * exp(-depth / (uAmp * 0.8 + 40.0))) * leak * dk;',
    '    vec4 dStars = starField(vPx, sdens);',
    '    fx.rgb += dStars.rgb * (1.0 - clamp(fx.a, 0.0, 1.0));',
    '    fx.a = clamp(fx.a + dStars.a * (1.0 - clamp(fx.a, 0.0, 1.0)), 0.0, 1.0);',
    '  } else {',
    // Полоса перехода: смешиваем светлую и тёмную стороны как раньше.
    '    float extraK = (uCover > 0.5) ? smoothstep(0.1, -0.4, S) : 1.0;',
    '    float dk = (1.0 - side) * extraK;',
    '    float depth = max(-S, 0.0);',
    '    float depthW = max(-ddS, 0.0);',
    '    float halo = exp(-depthW / (uAmp * 0.62 + 34.0)) * 0.22 * leak * dk;',
    '    float hot = exp(-depthW / (uAmp * 0.10 + 7.0)) * 0.10 * leak * dk;',
    '    float hsum = clamp(halo + hot, 0.0, 1.0);',
    '    vec3 hc = mix(vec3(0.46, 0.40, 0.95), vec3(0.80, 0.88, 1.0), clamp(0.35 + 0.35 * fold, 0.0, 1.0));',
    '    vec4 dfx = vec4(hc * hsum, hsum);',
    '    float sdens = (0.005 + 0.14 * exp(-depth / (uAmp * 0.8 + 40.0))) * leak * dk;',
    '    vec4 dStars = starField(vPx, sdens);',
    '    dfx.rgb += dStars.rgb * (1.0 - clamp(dfx.a, 0.0, 1.0));',
    '    dfx.a = clamp(dfx.a + dStars.a * (1.0 - clamp(dfx.a, 0.0, 1.0)), 0.0, 1.0);',
    '    vec4 lfx = edgeLightFx(S, ddS, fold, leak) * side;',
    '    fx = ov4(lfx, dfx);',
    '  }',
    '  float fxA = clamp(fx.a, 0.0, 1.0);',
    // uPass = 2: только эффекты (overlay-холст поверх входящей сцены).
    '  if (uPass > 1.5) {',
    '    if (fxA <= 0.002 && dot(fx.rgb, fx.rgb) < 1e-8) discard;',
    '    gl_FragColor = vec4(fx.rgb, fxA);',
    '    return;',
    '  }',
    // Непрозрачный фон под контентом: лист для turn, космос для cover.
    '  vec3 baseCol;',
    '  float baseA;',
    '  if (uCover > 0.5) {',
    '    baseCol = cosmicBg(vPx);',
    '    baseA = (1.0 - side) * uFadeIn;',
    '  } else {',
    '    baseCol = sheetBg(vPx);',
    '    baseA = side * uFadeIn;',
    '  }',
    // uPass = 0: полный кадр в один проход (запасной режим без overlay).
    '  vec3 outC = fx.rgb + baseCol * baseA * (1.0 - fxA);',
    '  float outA = fxA + baseA * (1.0 - fxA);',
    '  if (outA <= 0.002) discard;',
    '  gl_FragColor = vec4(outC, min(outA, 1.0));',
    '}'
  ].join('\n');

  // Осколки: треугольники с локальными координатами для кромки/градиента.
  // aPos(2), aLocal(2), aCol(4: tint+alpha), aShade(1) — 9 float.
  const VERT_SHARD = [
    'attribute vec2 aPos;',
    'attribute vec2 aLocal;',
    'attribute vec4 aCol;',
    'attribute float aShade;',
    'uniform vec2 uRes;',
    'varying vec2 vPx;',
    'varying vec2 vLocal;',
    'varying vec4 vCol;',
    'varying float vShade;',
    'void main() {',
    '  gl_Position = vec4(aPos.x / uRes.x * 2.0 - 1.0, 1.0 - aPos.y / uRes.y * 2.0, 0.0, 1.0);',
    '  vPx = aPos;',
    '  vLocal = aLocal;',
    '  vCol = aCol;',
    '  vShade = aShade;',
    '}'
  ].join('\n');

  const FRAG_SHARD = [
    '#ifdef GL_FRAGMENT_PRECISION_HIGH',
    'precision highp float;',
    '#else',
    'precision mediump float;',
    '#endif',
    'varying vec2 vPx;',
    'varying vec2 vLocal;',
    'varying vec4 vCol;',
    'varying float vShade;',
    'uniform sampler2D uStars;',
    'uniform float uMode;', // 0 — тёмные осколки старого пространства, 1 — светлые
    'uniform float uSeed;',
    'uniform float uFade;', // гаснут вместе с разломом у края, чтобы не пропасть скачком
    'uniform float uFadeIn;', // плавное проявление портала в начале скролла
    'float hash21(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    'float vnoise(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);',
    '}',
    // Мелкие звёзды-точки внутри тёмных обломков берутся из общей звёздной
    // плитки uStars (как у body::after), отдельных сеточных звёзд здесь нет.
    'void main() {',
    '  float a = vCol.a * uFade * uFadeIn;',
    '  if (a <= 0.004) discard;',
    '  vec3 col;',
    '  float rim;',
    '  if (uMode < 0.5) {',
    // Тёмный осколок: кусок старого космоса со звёздами и подсвеченной кромкой.
    '    vec2 sp = vPx / 420.0 + vec2(uSeed * 0.13, uSeed * 0.071);',
    '    vec4 st = texture2D(uStars, sp);',
    '    vec3 base = vec3(0.020, 0.019, 0.044);',
    '    float neb = vnoise(vPx * 0.011 + uSeed * 0.7);',
    '    base += vec3(0.14, 0.08, 0.30) * neb * neb * 0.55;',
    '    base += vec3(0.05, 0.08, 0.17) * vCol.rgb;',
    '    base += st.rgb * st.a * 1.25;',
    '    base *= 0.90 + 0.20 * hash21(floor(vPx * 0.85) + 3.0);',
    '    float rad = length(vLocal);',
    '    rim = smoothstep(0.50, 0.98, rad) * (0.22 + 0.78 * vShade);',
    '    vec3 lc = vec3(0.67, 0.61, 0.97) * 0.62;',
    '    col = mix(base, lc, clamp(rim * 0.72, 0.0, 1.0));',
    '    col += vec3(0.75, 0.80, 1.0) * smoothstep(0.84, 1.0, rim) * 0.12;',
    '    col *= vCol.rgb;',
    '  } else {',
    // Светлый осколок нового пространства, вылетевший в темноту.
    '    vec3 cA = vec3(0.965, 0.945, 1.0);',
    '    vec3 cB = vec3(0.62, 0.54, 0.98);',
    '    float k = smoothstep(0.22, 0.86, vShade);',
    '    col = mix(cB, cA, k) * vCol.rgb;',
    '    rim = smoothstep(0.45, 0.98, length(vLocal)) * 0.30;',
    '    col = mix(col, vec3(1.0, 0.99, 1.0), clamp(rim, 0.0, 1.0) * 0.6);',
    '  }',
    '  gl_FragColor = vec4(col * a, a);',
    '}'
  ].join('\n');

  // Светлая «звёздная» плитка — тот же рисунок, что у body::after (тайл
  // 420×420 CSS-px), но в текстуре 1024×1024: WebGL1 требует степень двойки
  // для REPEAT (на NPOT-текстуре выборка возвращает чёрный цвет). Один тайл
  // 420 px растянут на всю текстуру, поэтому в шейдерах её сэмплят как
  // vPx / 420.0 — период и позиции звёзд совпадают с CSS-фоном.
  const STAR_TILE = 1024;
  const STAR_PERIOD = 420;
  let starTileCache = null;
  function makeStarTile() {
    if (starTileCache) return starTileCache;
    const c = document.createElement('canvas');
    c.width = c.height = STAR_TILE;
    starTileCache = c;
    const ctx = c.getContext('2d');
    if (!ctx) return c;
    const k = STAR_TILE / STAR_PERIOD;
    const stars = [
      [30, 40, 1.4, '255,255,255', 0.9],
      [130, 90, 1.0, '255,255,255', 0.6],
      [220, 160, 1.2, '200,220,255', 0.75],
      [340, 70, 1.0, '255,255,255', 0.5],
      [80, 260, 1.6, '255,255,255', 0.8],
      [190, 320, 1.0, '200,220,255', 0.55],
      [370, 240, 1.0, '255,255,255', 0.5],
      [280, 350, 1.2, '200,220,255', 0.65]
    ];
    for (const st of stars) {
      const x = st[0] * k, y = st[1] * k, r = st[2] * k;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(' + st[3] + ',' + st[4] + ')');
      g.addColorStop(1, 'rgba(' + st[3] + ',0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    return c;
  }

  // ---------- WebGL-обвязка ----------
  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('shader: ' + log);
    }
    return sh;
  }
  function makeProgram(gl, vsSrc, fsSrc, attrNames, uniNames) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    for (let i = 0; i < attrNames.length; i++) gl.bindAttribLocation(prog, i, attrNames[i]);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error('link: ' + log);
    }
    const uni = {};
    for (const n of uniNames) uni[n] = gl.getUniformLocation(prog, n);
    return { prog: prog, uni: uni };
  }

  const SEAM_N = 1024;
  const EDGE_N = 960;
  const SHARD_STRIDE = 9;
  const SHARD_MAXV = 9000;

  function create(canvas, opts) {
    opts = opts || {};
    // Создаём контекст сразу на целевом canvas: лишний пробный WebGL-контекст
    // не нужен, а при неудаче canvas остаётся доступным для 2D-фолбэка.
    const glOpts = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' };
    const gl = canvas.getContext('webgl', glOpts) || canvas.getContext('experimental-webgl', glOpts);
    if (!gl) return null;

    const SLAB = opts.slabRgb || [18, 13, 51];
    const slabV = [SLAB[0] / 255, SLAB[1] / 255, SLAB[2] / 255];
    // FRINGE: мелкая крошка-частицы. При false остаются крупные обломки,
    // рваная граница, свет из прорехи и зерно/пыль в шейдере.
    const FRINGE = opts.fringe !== false;

    let sheetP, shardP;
    try {
      sheetP = makeProgram(gl, VERT_QUAD, FRAG_RIFT, ['aPos'],
        ['uBg', 'uSeam', 'uRes', 'uSeamN', 'uE', 'uAmp', 'uLeak', 'uTime', 'uBgTop', 'uBgH', 'uFade', 'uFadeIn', 'uDir', 'uStars', 'uCover', 'uPass', 'uSlab', 'uSeed']);
      shardP = makeProgram(gl, VERT_SHARD, FRAG_SHARD, ['aPos', 'aLocal', 'aCol', 'aShade'],
        ['uRes', 'uMode', 'uSeed', 'uStars', 'uFade', 'uFadeIn']);
    } catch (e) {
      if (window.console) console.warn('[cloth-tear]', e.message || e);
      return null;
    }

    // --- Буферы и атрибуты ---
    const quadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const enabled = [false, false, false, false];
    function setAttribs(mask) {
      for (let i = 0; i < enabled.length; i++) {
        const want = (mask & (1 << i)) !== 0;
        if (want !== enabled[i]) {
          if (want) gl.enableVertexAttribArray(i); else gl.disableVertexAttribArray(i);
          enabled[i] = want;
        }
      }
    }
    const shardBuf = new Float32Array(SHARD_MAXV * SHARD_STRIDE);
    const shardVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, shardVbo);
    gl.bufferData(gl.ARRAY_BUFFER, shardBuf.byteLength, gl.DYNAMIC_DRAW);

    // --- Текстуры ---
    const starTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, starTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, makeStarTile());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Текстура шва: R+G — 16-битная высота рваной линии, B — энергия свечения,
    // A — сглаженная базовая волна для широкого света.
    const seamU8 = new Uint8Array(SEAM_N * 4);
    const seamTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, seamTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SEAM_N, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    // Два слота фоновой текстуры: лист перехода (turn) и подвал (foot),
    // чтобы не перезагружать 2D-canvas при чередовании кадров.
    const bgSlots = {};
    // Заглушка 1×1 для режима cover: фон листа там не нужен (тёмная сторона
    // рисуется cosmicBg), но текстура uBg всё равно должна быть валидной.
    const emptyBg = document.createElement('canvas');
    emptyBg.width = 1;
    emptyBg.height = 1;
    function ensureBgTex(slot, bg) {
      let st = bgSlots[slot];
      if (!st) {
        st = bgSlots[slot] = { tex: gl.createTexture(), last: null };
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, st.tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      }
      const src = bg || emptyBg;
      if (src !== st.last) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, st.tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        st.last = src;
      }
      return st.tex;
    }
    function uploadSeam() {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, seamTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SEAM_N, 1, gl.RGBA, gl.UNSIGNED_BYTE, seamU8);
    }

    // =====================================================================
    //  Сцены, рваная линия и осколки
    // =====================================================================
    const seamF = new Float32Array(SEAM_N);
    let seamMinY = 0, seamMaxY = 0, seamW = 1;

    function newScene(mode) {
      return {
        mode: mode, dir: mode === 0 ? 1 : -1, w: 0, h: 0, dpr: 0, seed: 0,
        E: 0, amp: 0, leak: 1, ready: false, parts: [], notches: [], micro: []
      };
    }
    const S = newScene(0);   // переход (лист снизу)
    const FC = newScene(1);  // подвал (лист сверху, разрыв перевёрнут)

    // Список частиц сцены (без состояния: цикл каждой частицы — чистая функция
    // от времени, номера цикла и текущей линии разрыва).
    function makeParts(sc) {
      const w = sc.w, seed = sc.seed, footer = sc.mode === 1;
      const parts = [];
      function add(type, side, count, perLo, perHi, offLo, offHi, saltBase) {
        if (count <= 0) return;
        const rng = mulberry32((seed * 104729 + side * 911 + type * 313 + saltBase + (footer ? 733 : 0)) | 0);
        for (let i = 0; i < count; i++) {
          const r1 = rng(), r2 = rng();
          parts.push({
            type: type, side: side, idx: i,
            salt: saltBase + i * 17 + side * 101 + type * 503,
            period: perLo + r1 * (perHi - perLo),
            off: offLo + r2 * (offHi - offLo)
          });
        }
      }
      // type: 0 — крошка, 1 — крупный обломок;
      // side: 0 — тёмный (летит в лист), 1 — светлый (летит в темноту).
      if (FRINGE) {
        add(0, 0, clamp(Math.round(w / 11), 36, 120), 1.25, 3.0, 0.16, 0.52, 11);
        add(0, 1, clamp(Math.round(w / 24), 18, 60), 1.5, 3.4, 0.16, 0.52, 23);
      }
      add(1, 0, footer ? Math.max(2, Math.round(w / 360)) : Math.max(3, Math.round(w / 270)), 2.8, 5.0, 0.16, 0.58, 37);
      add(1, 1, footer ? Math.max(2, Math.round(w / 470)) : Math.max(2, Math.round(w / 420)), 3.0, 5.4, 0.16, 0.58, 41);
      return parts;
    }

    function setupScene(sc, w, h, dpr, seed) {
      sc.w = w; sc.h = h; sc.dpr = dpr; sc.seed = seed;
      sc.E = sc.mode === 0 ? 0 : h * 0.52;
      sc.amp = sc.mode === 0 ? 0 : Math.max(16, Math.min(h * 0.2, 42));
      sc.leak = sc.mode === 0 ? 1 : 0.7;

      // Форма разрыва — не «горный хребет», а рваный край: крупные тёмные
      // языки свисают в светлый лист (a > 0), между ними в тьму бьют узкие
      // световые прорези-трещины (a < 0). Языки широкие, с крутыми боками и
      // неровным дном; прорези тонкие и глубокие.
      const rng = mulberry32((seed * 9173 + 17 + sc.mode * 101) | 0);
      const K = Math.max(8, Math.min(12, Math.round(w / 120)));
      const cellW = w / K;
      const notches = [];
      for (let i = 0; i < K; i++) {
        const r0 = rng(), r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng(), r5 = rng(), r6 = rng();
        let wK, aK, powK, sign;
        if (r0 < 0.52) {
          // Тёмный язык, свисающий в лист.
          wK = 0.16 + r1 * 0.16;
          aK = 0.36 + r2 * 0.50;
          powK = 0.90 + r1 * 0.50;
          sign = 1;
        } else if (r0 < 0.74) {
          // Узкая световая трещина, пробивающая тьму.
          wK = 0.030 + r1 * 0.045;
          aK = 0.42 + r2 * 0.46;
          powK = 1.15 + r1 * 0.55;
          sign = -1;
        } else {
          // Средний рваный выступ.
          wK = 0.08 + r1 * 0.085;
          aK = 0.24 + r2 * 0.34;
          powK = 0.95 + r1 * 0.55;
          sign = r5 < 0.72 ? 1 : -1;
        }
        const half = cellW * wK;
        const wL = half * (0.50 + r3 * 1.0);
        const wR = half * (0.50 + r4 * 1.0);
        notches.push({
          id: i + 1,
          cx: ((i + 0.10 + r6 * 0.80) / K) * w,
          wL: wL, wR: wR, wl: wL, wr: wR,
          a: sign * aK, pow: powK,
          dyn: 1
        });
      }
      sc.notches = notches;

      // Мелкие зазубрины вдоль всей линии — короткие острые зубчики между
      // крупными языками, чтобы контур не выглядел гладкой волной.
      const M = clamp(Math.round(w / 70), 9, 20);
      const cellM = w / M;
      const micro = [];
      for (let i = 0; i < M; i++) {
        const r0 = rng(), r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng();
        const half = cellM * (0.12 + r0 * 0.20);
        const wL = half * (0.55 + r1 * 0.9);
        const wR = half * (0.55 + r2 * 0.9);
        micro.push({
          id: i + 211,
          cx: ((i + 0.08 + r3 * 0.84) / M) * w,
          wL: wL, wR: wR, wl: wL, wr: wR,
          a: (r4 < 0.58 ? 1 : -1) * (0.04 + r1 * 0.10),
          pow: 1.30 + r2 * 0.60,
          dyn: 1
        });
      }
      sc.micro = micro;
      sc.parts = makeParts(sc);
      sc.ready = true;
    }

    // Собирает линию разрыва: бегущая волна + статичная рвань + зубцы-разрезы
    // + мелкий джиттер. Результат идёт в seamF (для геометрии) и в seamU8
    // (RGBA8-текстура для шейдера: RG — высота, B — энергия свечения).
    function computeSeam(sc, E, amp, q, p, T) {
      const w = sc.w, h = sc.h, seed = sc.seed;
      const k1 = 6.2831853 / (w * 0.62 + 200);
      const k2 = 6.2831853 / (w * 0.31 + 140);
      const ph2 = seed * 2.9 - q * 5.0 - T * 0.8;
      const ph3 = seed * 0.6 + q * 7.3 + T * 1.15;
      const env = 0.55 + 0.45 * smoothstep(p, 0.02, 0.28);
      const notches = sc.notches, micro = sc.micro;
      const nK = notches.length, nM = micro.length;
      // Языки, трещины и зазубрины меняют высоту и ширину случайными
      // удержаниями: без синусоидального периода, каждая смена — к новой
      // случайной цели через случайный промежуток, а время самого перехода
      // каждый раз своё — от короткого плавного до подольше.
      const sN = seed * 0.137 + 3.3 + (sc.mode === 1 ? 41.7 : 0);
      for (let j = 0; j < nK; j++) {
        const n = notches[j];
        n.dyn = holdRandom(n.id, sN, T, 1.6, 4.2, 0.75, 1.9, 0.24, 1.0);
        n.wl = n.wL * holdRandom(n.id + 13.1, sN + 19.1, T, 2.2, 4.8, 0.85, 2.0, 0.84, 1.12);
        n.wr = n.wR * holdRandom(n.id + 29.7, sN + 37.3, T, 2.2, 4.8, 0.85, 2.0, 0.84, 1.12);
      }
      const sM = seed * 0.211 + 7.1 + (sc.mode === 1 ? 29.3 : 0);
      for (let j = 0; j < nM; j++) {
        const m = micro[j];
        m.dyn = holdRandom(m.id, sM, T, 1.2, 3.2, 0.55, 1.25, 0.25, 1.0);
        m.wl = m.wL * holdRandom(m.id + 17.3, sM + 11.9, T, 1.6, 3.6, 0.6, 1.35, 0.85, 1.14);
        m.wr = m.wR * holdRandom(m.id + 31.1, sM + 23.7, T, 1.6, 3.6, 0.6, 1.35, 0.85, 1.14);
      }
      const s0 = seed * 1.37 + 2.1, s1 = seed * 2.91 + 5.3, s2 = seed * 4.13 + 9.7;
      // Медленный «разгон/торможение» бега волн: сдвиг координаты шума во
      // времени не даёт слоям пересекать узлы шума по расписанию.
      const dw1 = (noise1(T * 0.39 + 17.3, seed + 67.1) - 0.5) * 1.5;
      const dw2 = (noise1(T * 0.47 + 29.7, seed + 73.7) - 0.5) * 1.3;
      const dw3 = (noise1(T * 0.61 + 43.1, seed + 79.3) - 0.5) * 1.0;
      let minY = 1e9, maxY = -1e9;
      for (let i = 0; i < SEAM_N; i++) {
        const x = (i / (SEAM_N - 1)) * w;
        // Бегущая волна — не синусы с постоянным периодом, а гладкие полосы
        // шума, ползущие вдоль шва с разной скоростью и в разные стороны:
        // ни в одной точке высота не повторяется через равный промежуток.
        const wave = 1.45 * (noise1(x * 0.0022 + T * 0.12 + dw1, seed + 31.7) - 0.5) +
                     0.90 * (noise1(x * 0.0050 - T * 0.20 + dw2, seed + 43.1) - 0.5) +
                     0.50 * (noise1(x * 0.0115 + T * 0.30 + dw3, seed + 57.9) - 0.5);
        // Рвань вдоль линии: сравнительно высокочастотная и невысокая, чтобы
        // силуэт не превращался в плавные «горные хребты» — крупную форму
        // задают языки и трещины, а не низкочастотный рельеф.
        const ragC = ((noise1(x * 0.017 + s0, seed) - 0.5) * 0.34 +
                      (noise1(x * 0.047 + s1, seed + 3) - 0.5) * 0.30 +
                      (noise1(x * 0.125 + s2, seed + 7) - 0.5) * 0.20 +
                      (noise1(x * 0.34 + s0 * 1.7, seed + 13) - 0.5) * 0.10) * amp * 0.65;
        let tooth = 0;
        for (let j = 0; j < nK; j++) {
          const n = notches[j];
          if (x > n.cx - n.wl && x < n.cx + n.wr) {
            const t = x < n.cx ? (x - (n.cx - n.wl)) / n.wl : ((n.cx + n.wr) - x) / n.wr;
            tooth += n.a * n.dyn * Math.pow(t, n.pow);
          }
        }
        for (let j = 0; j < nM; j++) {
          const m = micro[j];
          if (x > m.cx - m.wl && x < m.cx + m.wr) {
            const t = x < m.cx ? (x - (m.cx - m.wl)) / m.wl : ((m.cx + m.wr) - x) / m.wr;
            tooth += m.a * m.dyn * Math.pow(t, m.pow);
          }
        }
        const jit = (hash(i * 1.713 + 0.37, seed + 31) - 0.5) * 1.6;
        const ySm = E + env * amp * 0.32 * wave;
        const y = ySm + env * (ragC + tooth * amp) + jit;
        seamF[i] = y;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const y16 = Math.round(clamp(y / h, 0, 1) * 65535);
        seamU8[i * 4] = (y16 >> 8) & 255;
        seamU8[i * 4 + 1] = y16 & 255;
        const flick = noise1(x * 0.019 + s0 + T * 0.11, seed + 89.7) - 0.5;
        const fold = clamp01(0.5 + 0.20 * Math.sin(x * k2 - ph2 + 0.7) + 0.16 * Math.sin(x * k1 + ph3 * 0.5) + 0.32 * tooth * env + 0.42 * flick);
        seamU8[i * 4 + 2] = Math.round(fold * 255);
        seamU8[i * 4 + 3] = Math.round(clamp(ySm / h, 0, 1) * 255);
      }
      seamW = w;
      seamMinY = minY;
      seamMaxY = maxY;
    }

    function seamYAt(x) {
      const t = clamp01(x / seamW) * (SEAM_N - 1);
      const i0 = Math.floor(t);
      const f = t - i0;
      const i1 = i0 + 1 < SEAM_N ? i0 + 1 : SEAM_N - 1;
      return seamF[i0] + (seamF[i1] - seamF[i0]) * f;
    }

    // =====================================================================
    //  Точный контур кромки (CPU): граница S = 0 того же шейдера
    // =====================================================================
    // Шейдер рисует кромку по полю S = dd + rag * (0.72 + 0.34 * fold) *
    // (0.70 + 0.42 * big), где rag — 2D-шум от x и y. Для clip-path входящей
    // сцены нужно то же самое S = 0, поэтому здесь повторены hash21/vnoise и
    // формула шейдера, а корень ищется по y при каждом x (сверху вниз — первое
    // вхождение в сторону входящей сцены). Контур плотнее сетки шва (EDGE_N
    // точек на ширину), без запаса вниз: контент обрезается ровно по кромке.
    const edgeF = new Float32Array(EDGE_N);
    function frac1(v) { return v - Math.floor(v); }
    // Точная копия hash21 из FRAG_RIFT (устойчив к float32-округлениям).
    function hash21c(px, py) {
      const a = frac1(px * 0.1031);
      const b = frac1(py * 0.1031);
      const d = a * (b + 33.33) + b * (a + 33.33) + a * (a + 33.33);
      return frac1((a + d + (b + d)) * (a + d));
    }
    function vnoise2(px, py) {
      const ix = Math.floor(px), iy = Math.floor(py);
      const fx = px - ix, fy = py - iy;
      const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
      const a = hash21c(ix, iy), b = hash21c(ix + 1, iy);
      const c = hash21c(ix, iy + 1), d = hash21c(ix + 1, iy + 1);
      const ab = a + (b - a) * ux;
      const cd = c + (d - c) * ux;
      return ab + (cd - ab) * uy;
    }
    function edgeSide(x, y, yS, fold, seed, amp, T, dir) {
      const dd = (y - yS) * dir;
      const big = Math.exp(-Math.abs(dd) / (amp * 0.85 + 50));
      const q1x = x * 0.047 + T * 0.045 + seed * 0.173;
      const q1y = y * 0.050 - T * 0.028 + seed * 0.091;
      const q2x = x * 0.143 - T * 0.075 + seed * 0.311;
      const q2y = y * 0.150 + T * 0.040 + seed * 0.137;
      const q3x = x * 0.41 + T * 0.11 + seed * 0.57;
      const q3y = y * 0.41 - T * 0.09 + seed * 0.23;
      let rag = (vnoise2(q1x, q1y) - 0.5) * 11 +
                (vnoise2(q2x, q2y) - 0.5) * 5.5 +
                (vnoise2(q3x, q3y) - 0.5) * 2.2;
      const cn = vnoise2(x * 0.074 - T * 0.023 + seed * 0.41, y * 0.034 + T * 0.015 + seed * 0.73);
      const cre = 1 - Math.abs(cn * 2 - 1);
      rag -= (cre - 0.55) * 5.5;
      const S = dd + rag * (0.72 + 0.34 * fold) * (0.70 + 0.42 * big);
      return S * dir;
    }
    function computeEdge(sc, amp, T, dir) {
      const w = sc.w, h = sc.h, seed = sc.seed;
      for (let j = 0; j < EDGE_N; j++) {
        const x = (j / (EDGE_N - 1)) * w;
        const t = clamp01(x / w) * (SEAM_N - 1);
        const i0 = Math.floor(t);
        const f = t - i0;
        const i1 = i0 + 1 < SEAM_N ? i0 + 1 : SEAM_N - 1;
        const y0 = ((seamU8[i0 * 4] << 8) | seamU8[i0 * 4 + 1]) / 65535 * h;
        const y1 = ((seamU8[i1 * 4] << 8) | seamU8[i1 * 4 + 1]) / 65535 * h;
        const yS = y0 + (y1 - y0) * f;
        const fold = (seamU8[i0 * 4 + 2] + (seamU8[i1 * 4 + 2] - seamU8[i0 * 4 + 2]) * f) / 255;
        // Корень S = 0 ищем от линии шва в ту сторону, куда уходит знак:
        // edgeSide отрицательна выше кромки и положительна ниже. Шаг поиска
        // 3 px (запас ±44 px перекрывает выброс rag), затем 10 бисекций —
        // точность ~0.003 px. Раньше на каждую точку уходило до 48 вызовов
        // edgeSide (проход сверху с шагом 1.5 px + 12 бисекций).
        const at = (yy) => edgeSide(x, yy, yS, fold, seed, amp, T, dir);
        const fS = at(yS);
        if (fS === 0) { edgeF[j] = yS; continue; }
        let lo, hi, found = false;
        if (fS < 0) {
          lo = yS;
          for (let yy = yS + 3; yy <= yS + 44; yy += 3) {
            if (at(yy) >= 0) { hi = yy; found = true; break; }
            lo = yy;
          }
        } else {
          hi = yS;
          for (let yy = yS - 3; yy >= yS - 44; yy -= 3) {
            if (at(yy) < 0) { lo = yy; found = true; break; }
            hi = yy;
          }
        }
        if (!found) { edgeF[j] = yS; continue; }
        for (let it = 0; it < 10; it++) {
          const mid = (lo + hi) * 0.5;
          if (at(mid) < 0) lo = mid;
          else hi = mid;
        }
        edgeF[j] = (lo + hi) * 0.5;
      }
      return edgeF;
    }

    function putV(buf, o, x, y, lx, ly, r, g, b, a, shade) {
      buf[o] = x; buf[o + 1] = y;
      buf[o + 2] = lx; buf[o + 3] = ly;
      buf[o + 4] = r; buf[o + 5] = g; buf[o + 6] = b; buf[o + 7] = a;
      buf[o + 8] = shade;
      return o + SHARD_STRIDE;
    }

    // Временные массивы для вершин одного многогранного осколка.
    const SX = new Float32Array(16), SY = new Float32Array(16);
    const SLX = new Float32Array(16), SLY = new Float32Array(16), SSH = new Float32Array(16);
    let dmax = -1e9, dmin = 1e9;

    // Угловатый осколок-многоугольник (веер из нулевой вершины). Локальные
    // координаты лежат в единичном круге (для радиальной подсветки кромки),
    // aShade зависит от того, насколько вершина обращена к разрыву.
    function emitGon(o, cx, cy, R, rot, nv, elong, r, g, b, alpha, sgn, rng, edge) {
      const buf = shardBuf;
      const cr = Math.cos(rot), sr = Math.sin(rot);
      const isq = 1 / Math.sqrt(elong);
      let maxR = 1e-6;
      for (let i = 0; i < nv; i++) {
        const ang = (i / nv) * 6.2831853 + (rng() - 0.5) * (6.2831853 / nv) * 0.86;
        const rad = 0.42 + rng() * 0.58;
        const lx = Math.cos(ang) * rad * elong;
        const ly = Math.sin(ang) * rad * isq;
        const rr = Math.sqrt(lx * lx + ly * ly);
        if (rr > maxR) maxR = rr;
        SX[i] = lx; SY[i] = ly;
      }
      const k = 0.97 / maxR;
      for (let i = 0; i < nv; i++) {
        const lx = SX[i] * k, ly = SY[i] * k;
        const ox = (lx * cr - ly * sr) * R;
        const oy = (lx * sr + ly * cr) * R;
        SX[i] = cx + ox; SY[i] = cy + oy;
        SLX[i] = lx; SLY[i] = ly;
        SSH[i] = clamp01(0.5 - 0.64 * sgn * (oy / R));
      }
      // В edgeT (обрезку содержимого листа) идут только заметные тёмные
      // осколки у самой кромки (edge считает buildBatch): одинокая почти
      // прозрачная крошка или далеко улетевший обломок не должны прятать
      // заголовок по всей ширине листа.
      const mark = edge;
      for (let j = 1; j < nv - 1; j++) {
        const a = 0, b2 = j, c = j + 1;
        if (mark) {
          if (SY[a] > dmax) dmax = SY[a];
          if (SY[b2] > dmax) dmax = SY[b2];
          if (SY[c] > dmax) dmax = SY[c];
          if (SY[a] < dmin) dmin = SY[a];
          if (SY[b2] < dmin) dmin = SY[b2];
          if (SY[c] < dmin) dmin = SY[c];
        }
        o = putV(buf, o, SX[a], SY[a], SLX[a], SLY[a], r, g, b, alpha, SSH[a]);
        o = putV(buf, o, SX[b2], SY[b2], SLX[b2], SLY[b2], r, g, b, alpha, SSH[b2]);
        o = putV(buf, o, SX[c], SY[c], SLX[c], SLY[c], r, g, b, alpha, SSH[c]);
      }
      return o;
    }

    // Собирает все осколки кадра в один буфер: сначала тёмные (mode 0), затем
    // светлые (mode 1). Позиции — чистая функция от T, номера цикла (новый
    // случайный разлёт каждый цикл) и текущей линии разрыва seamYAt().
    // Возвращает границы пачек и самую нижнюю точку тёмных осколков.
    function buildBatch(sc, T, fade) {
      const buf = shardBuf;
      const w = sc.w, h = sc.h, seed = sc.seed, dir = sc.dir;
      const scK = clamp(w / 1280, 0.66, 1.10) * (sc.mode === 1 ? 0.88 : 1);
      const maxO = (SHARD_MAXV - 64) * SHARD_STRIDE;
      let o = 0, darkVerts = 0;
      dmax = -1e9;
      dmin = 1e9;
      const parts = sc.parts;

      for (let side = 0; side < 2; side++) {
        if (side === 1) darkVerts = o / SHARD_STRIDE;
        for (let pi = 0; pi < parts.length; pi++) {
          if (o > maxO) break;
          const p = parts[pi];
          if (p.side !== side) continue;
          const cyc = T / p.period + p.off;
          const cycle = Math.floor(cyc);
          const ph = cyc - cycle;
          const rng = mulberry32((Math.imul(seed, 97) + Math.imul(cycle, 7919) + Math.imul(sc.seed, 53) + Math.imul(p.salt, 131)) | 0);
          const dark = side === 0;
          const sgn = dark ? dir : -dir;

          if (p.type === 0) {
            // ----- Мелкая крошка: россыпь у самой кромки, летит и крутится.
            const vis = fadeVis(ph, 0.12, 0.64);
            if (vis < 0.03) continue;
            const tau = ph * p.period;
            const x0 = (rng() * 1.12 - 0.06) * w;
            const sy = seamYAt(clamp(x0, 0, w));
            const start = (0.8 + rng() * 8.5) * scK;
            const v0 = (dark ? 16 + rng() * 54 : 8 + rng() * 32) * scK;
            const g = (dark ? 24 + rng() * 78 : 12 + rng() * 44) * scK;
            const dist = start + v0 * tau + 0.5 * g * tau * tau;
            const vx = (rng() - 0.5) * (dark ? 34 : 20) * scK;
            const wob = (2 + rng() * 5) * scK, wf = 1.0 + rng() * 2.2, wph = rng() * 6.2832;
            const x = x0 + vx * tau + wob * Math.sin(tau * wf + wph);
            const y = sy + sgn * dist;
            if (x < -80 || x > w + 80 || y < -140 || y > h + 260) continue;
            const rot = rng() * 6.2832 + (rng() - 0.5) * 2 * (dark ? 3.6 : 2.4) * tau;
            const R = (0.85 + Math.pow(rng(), 2.0) * (dark ? 2.9 : 2.2)) * scK * (0.82 + 0.22 * vis);
            const nv = 4 + Math.floor(rng() * 3);
            const elong = 1.0 + rng() * (rng() < 0.35 ? 1.5 : 0.45);
            const tint = rng() - 0.5;
            const alpha = vis * (dark ? 0.86 + 0.12 * rng() : 0.70 + 0.24 * rng());
            const cr = dark ? 0.93 + tint * 0.22 : 1.0;
            const cg = dark ? 0.91 + tint * 0.10 : 0.95 + tint * 0.06;
            const cb = dark ? 1.08 - tint * 0.18 : 1.0 + tint * 0.04;
            // Крошка — мелкая пыль, летящая впереди кромки: на обрезку
            // содержимого (edgeT) она не влияет.
            o = emitGon(o, x, y, R, rot, nv, elong, cr, cg, cb, alpha, sgn, rng, false);
            continue;
          }

          if (p.type === 1) {
            // ----- Крупный обломок: кусок старого пространства со звёздами
            // (или светлый сгусток нового), медленно кувыркается и отлетает.
            const vis = fadeVis(ph, 0.09, 0.80);
            if (vis < 0.03) continue;
            const tau = ph * p.period;
            const x0 = (0.02 + rng() * 0.96) * w;
            const sy = seamYAt(x0);
            const start = (2 + rng() * 16) * scK;
            const v0 = (dark ? 7 + rng() * 24 : 5 + rng() * 16) * scK;
            const g = (dark ? 12 + rng() * 34 : 8 + rng() * 20) * scK;
            const dist = start + v0 * tau + 0.5 * g * tau * tau;
            const vx = (rng() - 0.5) * (dark ? 26 : 14) * scK;
            const wob = (3 + rng() * 9) * scK, wf = 0.55 + rng() * 0.9, wph = rng() * 6.2832;
            const x = x0 + vx * tau + wob * Math.sin(tau * wf + wph);
            const y = sy + sgn * dist;
            if (x < -90 || x > w + 90 || y < -160 || y > h + 300) continue;
            const rot = rng() * 6.2832 + (rng() - 0.5) * 2 * (0.35 + rng() * 0.75) * tau;
            const big = rng() < 0.2 ? 1.35 : 1.0;
            const R = (5.0 + rng() * 9.0) * scK * big;
            const nv = 8 + Math.floor(rng() * 3);
            const elong = 1.3 + rng() * 0.9;
            const tint = rng() - 0.5;
            const hue = rng();
            const alpha = vis * (dark ? 0.94 : 0.90);
            let cr, cg, cb;
            if (dark) {
              cr = 0.95 + tint * 0.25; cg = 0.90 + tint * 0.12; cb = 1.06 - tint * 0.16;
              if (hue < 0.3) { cr += 0.05; cb -= 0.03; }
            } else {
              cr = 1.0; cg = 0.95 + hue * 0.04; cb = 1.0;
              if (hue < 0.35) { cg -= 0.04; cb += 0.01; }
              else if (hue > 0.7) { cg += 0.03; cb += 0.02; }
            }
            // На edgeT влияют только видимые (alpha * fade) тёмные обломки
            // рядом с кромкой: далеко улетевший кусок — уже отдельный объект,
            // дрейфующий над листом, он не должен задерживать появление текста.
            const edge = dark && alpha * fade > 0.45 && dist < 170 * scK;
            o = emitGon(o, x, y, R, rot, nv, elong, cr, cg, cb, alpha, sgn, rng, edge);
            continue;
          }
        }
      }
      return { darkVerts: darkVerts, totalVerts: o / SHARD_STRIDE, darkMaxY: dmax, darkMinY: dmin };
    }

    // =====================================================================
    //  Отрисовка
    // =====================================================================
    let curW = 1, curH = 1, curSeed = 1;

    function drawSheetPass(o) {
      gl.useProgram(sheetP.prog);
      const u = sheetP.uni;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, o.bgTex);
      gl.uniform1i(u.uBg, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, seamTex);
      gl.uniform1i(u.uSeam, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, starTex);
      gl.uniform1i(u.uStars, 2);
      gl.uniform2f(u.uRes, o.w, o.h);
      gl.uniform1f(u.uSeamN, SEAM_N);
      gl.uniform1f(u.uE, o.E);
      gl.uniform1f(u.uAmp, o.amp);
      gl.uniform1f(u.uLeak, o.leak);
      gl.uniform1f(u.uTime, o.time);
      gl.uniform1f(u.uBgTop, o.bgTop);
      gl.uniform1f(u.uBgH, o.bgH);
      gl.uniform1f(u.uFade, o.fade);
      gl.uniform1f(u.uFadeIn, o.fadeIn);
      gl.uniform1f(u.uDir, o.dir);
      gl.uniform1f(u.uCover, o.cover ? 1 : 0);
      gl.uniform1f(u.uPass, o.pass || 0);
      gl.uniform3f(u.uSlab, slabV[0], slabV[1], slabV[2]);
      gl.uniform1f(u.uSeed, o.seed);
      setAttribs(1);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // Рисует пачку осколков из общего VBO. startVert — с какого по счёту
    // треугольника начинать (0 — тёмные, darkVerts — светлые), mode — 0/1.
    function drawShards(startVert, count, mode, fade, fadeIn) {
      if (!count) return;
      gl.useProgram(shardP.prog);
      const u = shardP.uni;
      gl.uniform2f(u.uRes, curW, curH);
      gl.uniform1f(u.uMode, mode);
      gl.uniform1f(u.uSeed, curSeed);
      gl.uniform1f(u.uFade, fade);
      gl.uniform1f(u.uFadeIn, fadeIn);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, starTex);
      gl.uniform1i(u.uStars, 0);
      setAttribs(15);
      gl.bindBuffer(gl.ARRAY_BUFFER, shardVbo);
      const base = startVert * 36;
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 36, base);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 36, base + 8);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 36, base + 16);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, base + 32);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    }

    function drawBatch(batch, fade, fadeIn) {
      if (!batch.totalVerts) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, shardVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, shardBuf.subarray(0, batch.totalVerts * SHARD_STRIDE));
      drawShards(0, batch.darkVerts, 0, fade, fadeIn);
      drawShards(batch.darkVerts, batch.totalVerts - batch.darkVerts, 1, fade, fadeIn);
    }

    function beginFrame() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.SCISSOR_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    // Режим прохода: 'full' — весь кадр в один холст (запасной вариант),
    // 'base' — только непрозрачный фон под входящей сценой, 'overlay' — только
    // эффекты кромки и обломки поверх входящей сцены.
    function passNumber(o) {
      return o && o.pass === 'overlay' ? 2 : (o && o.pass === 'base' ? 1 : 0);
    }

    // ---------- Кадр перехода (turn) ----------
    function drawTurn(o) {
      const w = o.w, h = o.h, dpr = o.dpr, seed = o.seed || 1;
      if (!S.ready || S.w !== w || S.h !== h || Math.abs(S.dpr - dpr) > 1e-3 || S.seed !== seed) {
        setupScene(S, w, h, dpr, seed);
      }
      const T = o.reduce ? 0 : (o.T || 0);
      const q = o.q, p = o.p, E = o.E, amp = o.amp;
      const pass = passNumber(o);
      curW = w; curH = h; curSeed = seed;
      // Свет из прорехи и частицы гаснут на последних процентах пути (p 0.94..0.995),
      // когда шов уже уходит за верх: в финальном кадре остаётся чистый фон листа,
      // и переход к .sheet-bg происходит без скачка.
      const fade = 1 - smoothstep(p, 0.94, 0.995);
      const fadeIn = o.fadeIn === undefined ? 1 : o.fadeIn;
      if (o.seamData) {
        // overlay-проход берёт шов, уже посчитанный base-проходом этого кадра.
        seamF.set(o.seamData.f);
        seamU8.set(o.seamData.u8);
        seamW = o.seamData.w; seamMinY = o.seamData.minY; seamMaxY = o.seamData.maxY;
      } else {
        computeSeam(S, E, amp, q, p, T);
      }
      const batch = pass === 1 ? null : buildBatch(S, T, fade * fadeIn);
      beginFrame();
      const bgTex = ensureBgTex('turn', o.bg);
      uploadSeam();
      drawSheetPass({
        w: w, h: h, E: E, amp: amp, leak: 1, time: T,
        bgTop: o.bgTop || 0, bgH: o.bgH || h, fade: fade, fadeIn: fadeIn,
        dir: 1, seed: seed, bgTex: bgTex, pass: pass
      });
      if (batch) drawBatch(batch, fade, fadeIn);
      if (pass === 2) return null;
      // Нижняя точка всего, что нарисовано внутри листа: запасной вариант
      // плоской обрезки, если контур кромки почему-то недоступен. Основной
      // клип JS строит по точному контуру S = 0 (edge).
      let edgeT = seamMaxY + 14;
      if (batch && batch.darkMaxY + 10 > edgeT) edgeT = batch.darkMaxY + 10;
      // Верхняя точка рваной кромки в заданных x-диапазонах (например, под
      // кнопками старого экрана): по ней JS выключает клики только тогда, когда
      // портал реально дополз до элемента. Диапазоны — в пикселях холста.
      let rangeTops = null;
      if (o.ranges && o.ranges.length) {
        rangeTops = new Array(o.ranges.length);
        const last = SEAM_N - 1;
        for (let r = 0; r < o.ranges.length; r++) {
          const rg = o.ranges[r];
          if (!rg) { rangeTops[r] = null; continue; }
          const a = clamp(Math.floor((rg[0] / w) * last), 0, last);
          const b = clamp(Math.ceil((rg[1] / w) * last), 0, last);
          let top = 1e9;
          for (let i = a; i <= b; i++) if (seamF[i] < top) top = seamF[i];
          rangeTops[r] = top;
        }
      }
      // edge/edgeN/edgeW — точный контур кромки (S = 0, включая шум rag) для
      // clip-path входящей сцены; seam* оставлены как грубый запасной контур.
      return {
        edgeT: edgeT, rangeTops: rangeTops,
        edge: computeEdge(S, amp, T, 1), edgeN: EDGE_N, edgeW: w,
        seam: seamF, seamN: SEAM_N, seamW: seamW,
        // base-проход отдаёт готовый шов overlay-движку, чтобы не считать его дважды.
        seamData: pass === 1 ? { f: seamF, u8: seamU8, w: seamW, minY: seamMinY, maxY: seamMaxY } : null
      };
    }

    // ---------- Разрыв в подвале (лист → тёмный космос, перевёрнут) ----------
    // Зеркало drawTurn: линия идёт снизу вверх (E убывает), лист сверху,
    // тёмный космос снизу. Холст лежит поверх листа (uCover = 1): тёмная
    // сторона непрозрачна и сама накрывает лист с содержимым по рваной кромке,
    // светлая — прозрачна. Возвращает seamTop (верхняя точка шва) и seamNote
    // (самая нижняя точка шва в пределах ширины строки подвала) — по ней
    // JS проявляет текст подвала, только когда строка целиком под кромкой.
    function drawFooter(o) {
      const w = o.w, h = o.h, dpr = o.dpr, seed = o.seed || 1;
      if (!FC.ready || FC.w !== w || FC.h !== h || Math.abs(FC.dpr - dpr) > 1e-3 || FC.seed !== seed) {
        setupScene(FC, w, h, dpr, seed);
      }
      const T = o.reduce ? 0 : (o.T || 0);
      const q = o.q || 0, p = o.p || 0, E = o.E, amp = o.amp;
      const fade = o.fade === undefined ? 1 : o.fade;
      const fadeIn = o.fadeIn === undefined ? 1 : o.fadeIn;
      const pass = passNumber(o);
      curW = w; curH = h; curSeed = seed;
      if (o.seamData) {
        seamF.set(o.seamData.f);
        seamU8.set(o.seamData.u8);
        seamW = o.seamData.w; seamMinY = o.seamData.minY; seamMaxY = o.seamData.maxY;
      } else {
        computeSeam(FC, E, amp, q, p, T);
      }
      const batch = pass === 1 ? null : buildBatch(FC, T, fade * fadeIn);
      beginFrame();
      const bgTex = ensureBgTex('foot', o.bg);
      uploadSeam();
      drawSheetPass({
        w: w, h: h, E: E, amp: amp, leak: 1, time: T,
        bgTop: o.bgTop || 0, bgH: o.bgH || h, fade: fade, fadeIn: fadeIn,
        dir: -1, seed: seed, bgTex: bgTex, cover: 1, pass: pass
      });
      if (batch) drawBatch(batch, fade, fadeIn);
      if (pass === 2) return null;
      let noteY = seamMaxY;
      if (typeof o.noteX1 === 'number' && o.noteX1 > o.noteX0) {
        const a = clamp(Math.floor((o.noteX0 / w) * (SEAM_N - 1)), 0, SEAM_N - 1);
        const b = clamp(Math.ceil((o.noteX1 / w) * (SEAM_N - 1)), 0, SEAM_N - 1);
        noteY = -1e9;
        for (let i = a; i <= b; i++) if (seamF[i] > noteY) noteY = seamF[i];
      }
      // Запасной вариант плоской границы обрезки входящей тёмной сцены (как
      // edgeT в drawTurn): основной клип строится по контуру шва (seamF).
      const edgeT = seamMaxY + 14;
      // Верхняя точка рваной кромки в x-диапазонах интерактивных элементов
      // исходящей сцены (для точечной блокировки кликов под кромкой).
      let rangeTops = null;
      if (o.ranges && o.ranges.length) {
        rangeTops = new Array(o.ranges.length);
        const last = SEAM_N - 1;
        for (let r = 0; r < o.ranges.length; r++) {
          const rg = o.ranges[r];
          if (!rg) { rangeTops[r] = null; continue; }
          const a = clamp(Math.floor((rg[0] / w) * last), 0, last);
          const b = clamp(Math.ceil((rg[1] / w) * last), 0, last);
          let top = 1e9;
          for (let i = a; i <= b; i++) if (seamF[i] < top) top = seamF[i];
          rangeTops[r] = top;
        }
      }
      return {
        seamTop: seamMinY, seamNote: noteY, edgeT: edgeT, rangeTops: rangeTops,
        edge: computeEdge(FC, amp, T, -1), edgeN: EDGE_N, edgeW: w,
        seam: seamF, seamN: SEAM_N, seamW: seamW,
        seamData: pass === 1 ? { f: seamF, u8: seamU8, w: seamW, minY: seamMinY, maxY: seamMaxY } : null
      };
    }

    function reset() {
      S.ready = false;
      FC.ready = false;
    }
    function resize() {
      S.ready = false;
      FC.ready = false;
    }
    function clear() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    let destroyed = false;
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch (e) {}
    }

    return {
      drawTurn: drawTurn,
      drawFooter: drawFooter,
      clear: clear,
      reset: reset,
      resize: resize,
      destroy: destroy,
      isWebGL: true
    };
  }

  window.ClothTear = { create: create, supported: true };
})();
