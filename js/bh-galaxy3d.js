// 3D-галактика для карты (этап 3, только тестовая ветка): WebGL2 без библиотек.
// Точки (звёзды, скопления, HII-области, пыль, гало) лежат в 3D-координатах диска;
// ортографическая камера повторяет проекцию маркеров в js/bh-map.js (наклон
// диска = sin угла подъёма), поэтому DOM-маркеры точно ложатся на 3D-сцену.
// Свечение балджа/рукавов — аналитический полноэкранный слой, bloom — bright-pass
// и гауссовы размытия на четверти разрешения. Контекст создаётся только при
// create() (лениво, из prepare()/open() карты), а не при загрузке страницы.
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const ARM_BASE = -1.72;      // стартовый наклон основного рукава (как в 2D-fallback)
  const ARM_WIND = 0.24;       // tan(pitch) ≈ 13.5°
  const ARM_R0 = 0.1;
  const MINOR_R0 = 0.2;
  const BAR_ANGLE = ARM_BASE + 0.95;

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
  function mixc(a, b, t) {
    const u = clamp(t, 0, 1);
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  }
  function num(v) { return Number(v).toFixed(5); }

  const COL = {
    warm: [1.0, 0.80, 0.58],
    warmHot: [1.0, 0.88, 0.70],
    gold: [1.0, 0.93, 0.80],
    pale: [0.93, 0.91, 1.0],
    blue: [0.66, 0.79, 1.0],
    pink: [1.0, 0.42, 0.62],
    magenta: [0.88, 0.45, 0.95],
    violet: [0.72, 0.55, 1.0],
    white: [0.93, 0.95, 1.0]
  };

  // ---- Частицы: ровно budget штук на сцену (детерминированно от seed) ----
  // Формат точки: x,y,z, r,g,b,a, size, kind. Для аддитивных слоёв a = 0,
  // для пыли rgb — тёмный тон, a — сила поглощения (blend ONE, ONE_MINUS_SRC_ALPHA).
  // kind: 0 мягкое облако, 1 звезда (ядро+ореол), 2 очень мягкое, 3 чёткая точка.
  function buildParticles(budget, seed) {
    const n = Math.max(2000, budget | 0);
    const rng = mulberry32((seed >>> 0) ^ 0x5f3759df);
    const cnt = {};
    cnt.bg = Math.round(clamp(n * 0.006, 48, 280));
    cnt.halo = Math.round(n * 0.032);
    cnt.dust = Math.round(n * 0.07);
    cnt.haze = Math.max(16, Math.round(n * 0.014));
    cnt.hii = Math.max(22, Math.round(n * 0.013));
    cnt.clusters = Math.round(n * 0.045);
    cnt.bulge = Math.round(n * 0.21);
    cnt.disk = Math.round(n * 0.16);
    cnt.arms = n - (cnt.bg + cnt.halo + cnt.dust + cnt.haze + cnt.hii +
      cnt.clusters + cnt.bulge + cnt.disk);

    const back = [], front = [], dust = [], halo = [], bg = [];
    function push(arr, x, y, z, col, inten, size, kind, alpha) {
      const a = alpha || 0;
      arr.push(x, y, z, col[0] * inten, col[1] * inten, col[2] * inten, a, size, kind);
    }
    function sampleArm() {
      const minor = rng() < 0.28;
      let base, r0;
      if (minor) {
        base = ARM_BASE + (rng() < 0.5 ? Math.PI / 2 : Math.PI * 1.5);
        r0 = MINOR_R0;
      } else {
        base = rng() < 0.5 ? ARM_BASE : ARM_BASE + Math.PI;
        r0 = ARM_R0;
      }
      const r = 0.1 + 0.98 * Math.pow(rng(), 0.78);
      const rr = clamp(r + gauss(rng) * 0.035, r0 * 0.85, 1.14);
      const ang = armAngle(base, rr, r0) + gauss(rng) * (0.055 + 0.085 * rr);
      return { x: rr * Math.cos(ang), y: rr * Math.sin(ang), r: rr };
    }
    function addStar(arr, x, y, z, col, inten, size, kind) {
      if (z < 0) push(back, x, y, z, col, inten, size, kind, 0);
      else push(front, x, y, z, col, inten, size, kind, 0);
    }

    // 1. Балдж: 3D-эллипсоид + вытянутая перемычка (бар) в плоскости диска.
    for (let i = 0; i < cnt.bulge; i++) {
      let x, y, z, col, inten;
      if (rng() < 0.56) {
        x = gauss(rng) * 0.105; y = gauss(rng) * 0.105; z = gauss(rng) * 0.072;
        const rr = Math.sqrt(x * x + y * y + z * z * 1.6);
        if (rr > 0.34) { const k = 0.34 / rr; x *= k; y *= k; z *= k; }
        col = mixc([1.0, 0.84, 0.62], [1.0, 0.66, 0.40], rng());
        inten = 0.30 + rng() * 0.62;
      } else {
        const along = clamp(gauss(rng) * 0.23, -0.62, 0.62);
        const across = gauss(rng) * 0.058;
        x = along * Math.cos(BAR_ANGLE) - across * Math.sin(BAR_ANGLE);
        y = along * Math.sin(BAR_ANGLE) + across * Math.cos(BAR_ANGLE);
        z = gauss(rng) * 0.042;
        col = mixc([1.0, 0.82, 0.58], [1.0, 0.92, 0.78], rng());
        inten = 0.26 + rng() * 0.56;
      }
      const size = rng() < 0.58 ? 0.85 + rng() * 1.25 : 1.0 + rng() * 1.15;
      const kind = rng() < 0.42 ? 3 : 1;
      if (z < 0) push(back, x, y, z, col, inten, size, kind, 0);
      else push(front, x, y, z, col, inten, size, kind, 0);
    }

    // 2. Старый звёздный диск: экспоненциальный профиль, тёплые жёлтые звёзды.
    for (let i = 0; i < cnt.disk; i++) {
      const r = clamp(-0.30 * Math.log(1 - rng() * 0.95), 0.02, 1.13);
      const a = rng() * TAU;
      const x = r * Math.cos(a), y = r * Math.sin(a);
      const z = gauss(rng) * (0.014 + 0.030 * Math.exp(-r * 2.2));
      const col = mixc(r < 0.42 ? COL.warm : COL.gold, COL.blue, rng() * (r < 0.42 ? 0.22 : 0.42));
      const inten = 0.20 + rng() * 0.48;
      const size = 0.9 + rng() * 1.35;
      addStar(back, x, y, z, col, inten, size, rng() < 0.38 ? 3 : 1);
    }

    // 3. Молодые звёзды в рукавах: голубые/белые, тонкий слой по высоте.
    for (let i = 0; i < cnt.arms; i++) {
      const s = sampleArm();
      const x = s.x + gauss(rng) * 0.012, y = s.y + gauss(rng) * 0.012;
      const z = gauss(rng) * (0.010 + 0.022 * s.r);
      let col;
      if (s.r < 0.24) col = mixc(COL.warm, COL.pale, rng() * 0.5);
      else if (s.r < 0.52) col = mixc(COL.pale, COL.blue, 0.25 + rng() * 0.55);
      else col = mixc(COL.blue, COL.pale, rng() * 0.4);
      const inten = 0.30 + rng() * 0.62;
      const size = (1.0 + rng() * 1.35) * (s.r < 0.3 ? 1.1 : 1);
      addStar(back, x, y, z, col, inten, size, rng() < 0.35 ? 3 : 1);
    }

    // 4. Голубые скопления (OB-ассоциации) в рукавах.
    for (let i = 0; i < cnt.clusters; i++) {
      const s = sampleArm();
      const x = s.x + gauss(rng) * 0.013, y = s.y + gauss(rng) * 0.013;
      const z = gauss(rng) * 0.014;
      const col = mixc([0.56, 0.72, 1.0], COL.white, rng() * 0.5);
      const soft = rng() < 0.11;
      const inten = (0.45 + rng() * 0.62) * (soft ? 0.6 : 1);
      let size = soft ? 6 + rng() * 8 : 2.4 + rng() * 4.2;
      if (!soft && rng() < 0.07) size *= 1.7;
      addStar(back, x, y, z, col, inten, size, soft ? 0 : 1);
    }

    // 5. Розовые HII-области в рукавах.
    for (let i = 0; i < cnt.hii; i++) {
      let s = sampleArm();
      for (let k = 0; k < 5 && s.r < 0.27; k++) s = sampleArm();
      const x = s.x + gauss(rng) * 0.01, y = s.y + gauss(rng) * 0.01;
      const z = gauss(rng) * 0.012;
      const t = rng();
      const col = t < 0.66 ? COL.pink : (t < 0.9 ? COL.magenta : COL.violet);
      let inten = 0.095 + rng() * 0.19;
      let size = 6 + rng() * 14;
      if (rng() < 0.1) { size *= 1.8; inten *= 0.7; }
      addStar(back, x, y, z, col, inten, size, 0);
    }

    // 6. Мягкая дымка вдоль рукавов (всегда в дальнем слое, за пылью).
    for (let i = 0; i < cnt.haze; i++) {
      const s = sampleArm();
      const t = clamp(s.r * 1.15, 0, 1);
      const col = t > 0.58 ? COL.blue : (t > 0.28 ? COL.pale : COL.warm);
      const inten = 0.032 + rng() * 0.060;
      const size = 26 + rng() * 46;
      push(back, s.x, s.y, gauss(rng) * 0.008, col, inten, size, 2, 0);
    }

    // 7. Тёмные пылевые полосы у внутреннего края рукавов (в плоскости диска).
    for (let i = 0; i < cnt.dust; i++) {
      const s = sampleArm();
      const ang = Math.atan2(s.y, s.x) - 0.10 + (rng() - 0.5) * 0.11;
      const rr = clamp(s.r + (rng() - 0.5) * 0.036, 0.06, 1.1);
      const x = rr * Math.cos(ang), y = rr * Math.sin(ang);
      const z = gauss(rng) * 0.008;
      const strength = 0.14 + rng() * 0.28;
      let size = 13 + rng() * 40;
      if (rng() < 0.08) size *= 1.35;
      dust.push(x, y, z, 0.022, 0.013, 0.015, strength, size, 2);
    }

    // 8. Гало: старые звёзды и шаровые скопления вокруг диска.
    for (let i = 0; i < cnt.halo; i++) {
      const r3 = 0.18 + Math.abs(gauss(rng)) * 0.56;
      const a = rng() * TAU;
      const cz = rng() * 2 - 1;
      const sxy = Math.sqrt(Math.max(0, 1 - cz * cz));
      const x = r3 * sxy * Math.cos(a), y = r3 * sxy * Math.sin(a), z = r3 * cz * 0.85;
      const col = mixc([1.0, 0.88, 0.72], [0.82, 0.82, 0.94], rng());
      const inten = 0.14 + rng() * 0.28;
      let size = 1.6 + rng() * 2.8;
      if (rng() < 0.1) size *= 1.6;
      halo.push(x, y, z, col[0] * inten, col[1] * inten, col[2] * inten, 0, size, 1);
    }

    // 9. Звёзды дальнего фона (экранные координаты, малый обратный параллакс).
    for (let i = 0; i < cnt.bg; i++) {
      const fx = rng(), fy = rng();
      const col = rng() < 0.5 ? [0.88, 0.92, 1.0] : [1.0, 0.93, 0.82];
      const inten = 0.22 + rng() * 0.62;
      bg.push(fx * 2 - 1, 1 - fy * 2, col[0] * inten, col[1] * inten, col[2] * inten, 0, 0.8 + rng() * 1.6, 1);
    }

    const genCount = cnt.bg + cnt.halo + cnt.dust + cnt.haze + cnt.hii +
      cnt.clusters + cnt.bulge + cnt.disk + cnt.arms;
    return {
      back: new Float32Array(back), front: new Float32Array(front), dust: new Float32Array(dust),
      halo: new Float32Array(halo), bg: new Float32Array(bg),
      count: genCount
    };
  }
  // ---- GLSL (WebGL2, GLSL ES 3.00) ----
  const VS_QUAD = `#version 300 es
layout(location = 0) in vec2 aQuad;
out vec2 vClip;
void main() {
  vClip = aQuad;
  gl_Position = vec4(aQuad, 0.0, 1.0);
}`;

  const NOISE_GLSL = `
float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(7.1, 3.7); a *= 0.5; }
  return s;
}`;

  const FS_BG = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
uniform vec2 uRes;
${NOISE_GLSL}
void main() {
  vec2 uv = vClip * 0.5 + 0.5;
  vec2 c = uv - vec2(0.5, 0.47);
  c.x *= uRes.x / max(uRes.y, 1.0);
  float r = length(c);
  vec3 col = mix(vec3(0.030, 0.028, 0.066), vec3(0.010, 0.010, 0.024), smoothstep(0.04, 0.70, r));
  col = mix(col, vec3(0.004, 0.004, 0.011), smoothstep(0.55, 1.15, r));
  float n = fbm(c * 2.6 + 3.1);
  float n2 = fbm(c * 4.4 - 1.7);
  col += vec3(0.030, 0.016, 0.058) * smoothstep(0.42, 0.86, n) * (0.25 + 0.75 * smoothstep(0.95, 0.15, r));
  col += vec3(0.010, 0.022, 0.046) * smoothstep(0.50, 0.92, n2) * smoothstep(1.0, 0.1, r);
  outColor = vec4(col, 1.0);
}`;

  // Блит кэша фона 1:1: texelFetch возвращает точные значения текстуры, поэтому
  // перенос в сцену (RGBA16F→RGBA16F или RGBA8→RGBA8) бит-в-бит совпадает с
  // процедурным FS_BG, посчитанным в каждом кадре.
  const FS_BG_BLIT = `#version 300 es
precision highp float;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  outColor = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0);
}`;

  // Аналитическое свечение галактики: балдж (круглый на экране), бар, диск и
  // логарифмические рукава в плоскости диска + мягкие пылевые полосы.
  const FS_GLOW = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
uniform vec2 uLensInv;
uniform vec2 uOff;
uniform vec2 uRot;
uniform float uTilt;
${NOISE_GLSL}
const float ARM_BASE = ${num(ARM_BASE)};
const float ARM_WIND = ${num(ARM_WIND)};
const float ARM_R0 = ${num(ARM_R0)};
const float MINOR_R0 = ${num(MINOR_R0)};
const float BAR_ANGLE = ${num(BAR_ANGLE)};
void main() {
  vec2 scr = vClip * uLensInv - uOff;
  float rf = length(scr);
  vec2 s = vec2(scr.x, -scr.y / uTilt);
  vec2 g = vec2(s.x * uRot.x + s.y * uRot.y, -s.x * uRot.y + s.y * uRot.x);
  float r = length(g);
  float th = atan(g.y, g.x);

  float lr = log(max(r, 0.03) / ARM_R0) / ARM_WIND;
  float mArm = 0.5 + 0.5 * cos(2.0 * (th - ARM_BASE - lr));
  float mainArms = mArm * mArm * mArm;
  float lr2 = log(max(r, MINOR_R0) / MINOR_R0) / ARM_WIND;
  float nArm = 0.5 + 0.5 * cos(2.0 * (th - (ARM_BASE + 1.5707963) - lr2));
  float nArm2 = nArm * nArm;
  float minorArms = nArm2 * nArm2;
  float env = smoothstep(0.055, 0.19, r) * (1.0 - smoothstep(0.78, 1.18, r)) * exp(-r * 1.05);
  float n1 = fbm(g * 6.5 + 2.3);
  float n2 = fbm(g * 13.0 - 4.1);
  float n3 = fbm(g * 27.0 + 9.7);
  float clump = smoothstep(0.40, 0.78, n2 * 0.65 + n3 * 0.45);
  float armB = (mainArms * (0.50 + 0.75 * n1) + minorArms * 0.48 * (0.45 + 0.65 * n1)) * env;

  // Пылевые полосы идут по внутреннему краю рукавов и разрываются клочьями:
  // гасят свет и одновременно краснят его (межзвёздное покраснение).
  float dustPh = th - ARM_BASE - (lr - 0.40);
  float dArm = 0.5 + 0.5 * cos(2.0 * dustPh);
  float dArm2 = dArm * dArm;
  float dustArms = dArm2 * dArm2 * dArm *
    smoothstep(0.10, 0.32, r) * (1.0 - smoothstep(0.74, 1.05, r));
  float dustAmt = clamp(dustArms * (0.35 + 0.85 * n2) * (0.55 + 0.45 * clump), 0.0, 1.0);
  float dustMask = 1.0 - 0.53 * dustAmt;
  vec3 redden = mix(vec3(1.0), vec3(0.95, 0.70, 0.50), dustAmt * 0.9);

  float cb = cos(BAR_ANGLE), sb = sin(BAR_ANGLE);
  vec2 b = vec2(g.x * cb + g.y * sb, -g.x * sb + g.y * cb);
  float bar = exp(-b.x * b.x / 0.085 - b.y * b.y / 0.012);

  vec3 col = vec3(0.0);
  // Холодный ореол старого гало и тёплое рассеянное свечение вокруг балджа.
  float haloCool = exp(-rf * 1.55) * 0.075 + exp(-rf * 3.4) * 0.05;
  col += vec3(0.42, 0.34, 0.86) * haloCool;
  col += vec3(1.0, 0.72, 0.48) * exp(-rf * 4.6) * 0.10;

  // Старый звёздный диск: экспоненциальный профиль с флоккулентностью.
  float diskOld = exp(-r * 3.3) * (0.70 + 0.55 * n1) * smoothstep(0.02, 0.14, r);
  col += vec3(0.96, 0.78, 0.60) * diskOld * 0.105 * dustMask * redden;

  // Молодые рукава: голубое неразрешённое свечение, яркие гребни и сгустки.
  float armVis = armB * smoothstep(0.09, 0.40, r) * dustMask;
  col += vec3(0.42, 0.60, 1.0) * armVis * 0.48 * redden;
  col += vec3(0.84, 0.88, 1.0) * armVis * armVis * 0.72 * clump;
  col += vec3(1.0, 0.80, 0.62) * armB * 0.15 * (1.0 - smoothstep(0.12, 0.52, r)) * dustMask;

  // Балдж (3D-эллипсоид — на экране круглый) и перемычка-бар; пыль диска
  // частично экранирует внешние части балджа, но не ядро.
  float bulge = exp(-rf * 4.7) * 1.05 + exp(-rf * 2.2) * 0.23;
  float core = exp(-rf * rf * 1050.0) * 0.82 + exp(-rf * rf * 135.0) * 0.56;
  float bDust = mix(1.0, dustMask, smoothstep(0.10, 0.32, rf) * 0.62);
  col += (vec3(1.0, 0.74, 0.46) * bulge * 0.78 + vec3(1.0, 0.90, 0.74) * core * 0.88) * bDust;
  col += vec3(1.0, 0.80, 0.56) * bar * 0.52;
  outColor = vec4(col, 0.0);
}`;
  const VS_POINT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aSize;
layout(location = 3) in float aKind;
uniform vec2 uRot;
uniform float uTilt;
uniform float uCosTilt;
uniform vec2 uScale;
uniform vec2 uCamPan;
uniform vec2 uParallax;
uniform vec2 uRes;
uniform float uSizeScale;
uniform float uMaxPoint;
uniform float uFlexBase;
uniform float uFlexY;
out vec4 vColor;
out float vKind;
void main() {
  float X = aPos.x * uRot.x - aPos.y * uRot.y;
  float Y = aPos.x * uRot.y + aPos.y * uRot.x;
  vec2 ndc = vec2(X * uScale.x, (aPos.z * uCosTilt - Y * uTilt) * uScale.y);
  float flex = uFlexBase + uFlexY * Y;
  ndc += uCamPan;
  ndc += vec2(uParallax.x / uRes.x, -uParallax.y / uRes.y) * 2.0 * flex;
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = clamp(aSize * uSizeScale, 1.0, uMaxPoint);
  vColor = aColor;
  vKind = aKind;
}`;

  const FS_POINT = `#version 300 es
precision highp float;
in vec4 vColor;
in float vKind;
out vec4 outColor;
void main() {
  vec2 pc = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(pc, pc);
  if (d2 > 1.0) discard;
  float a;
  if (vKind < 0.5) { float t = 1.0 - d2; a = t * t * (0.55 + 0.45 * t); }
  else if (vKind < 1.5) { float t = 1.0 - d2; a = min(1.0, exp(-d2 * 18.0) + t * t * 0.30); }
  else if (vKind < 2.5) { float t = 1.0 - d2; a = t * t * t; }
  else { float t = 1.0 - d2; a = t * t; }
  outColor = vec4(vColor.rgb * a, vColor.a * a);
}`;

  const VS_BGSTAR = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aSize;
uniform vec2 uOffset;
uniform float uSizeScale;
uniform float uMaxPoint;
out vec4 vColor;
out float vKind;
void main() {
  gl_Position = vec4(aPos + uOffset, 0.0, 1.0);
  gl_PointSize = clamp(aSize * uSizeScale, 1.0, uMaxPoint);
  vColor = aColor;
  vKind = 1.0;
}`;

  const FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uUv;
uniform float uThresh;
void main() {
  vec2 uv = vClip * 0.5 + 0.5;
  vec3 c = texture(uTex, uv + vec2(-uUv.x, -uUv.y)).rgb;
  c += texture(uTex, uv + vec2(uUv.x, -uUv.y)).rgb;
  c += texture(uTex, uv + vec2(-uUv.x, uUv.y)).rgb;
  c += texture(uTex, uv + vec2(uUv.x, uUv.y)).rgb;
  c *= 0.25;
  float l = max(c.r, max(c.g, c.b));
  float k = smoothstep(uThresh, uThresh + 0.55, l);
  outColor = vec4(c * k, 1.0);
}`;

  const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uDir;
void main() {
  vec2 uv = vClip * 0.5 + 0.5;
  vec3 c = texture(uTex, uv).rgb * 0.227027;
  c += (texture(uTex, uv + uDir * 1.3846).rgb + texture(uTex, uv - uDir * 1.3846).rgb) * 0.3162162;
  c += (texture(uTex, uv + uDir * 3.2308).rgb + texture(uTex, uv - uDir * 3.2308).rgb) * 0.0702703;
  outColor = vec4(c, 1.0);
}`;

  const FS_COMP = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStr;
uniform vec2 uAspect;
void main() {
  vec2 uv = vClip * 0.5 + 0.5;
  vec3 c = texture(uScene, uv).rgb;
  vec3 b = texture(uBloom, uv).rgb;
  c += b * uBloomStr;
  c = vec3(1.0) - exp(-c * 1.22);
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, 1.10);
  vec2 q = uv - 0.5;
  q.x *= uAspect.x;
  float vig = smoothstep(0.96, 0.30, length(q));
  c *= 0.84 + 0.16 * vig;
  float d = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c += d * (1.0 / 255.0);
  outColor = vec4(max(c, 0.0), 1.0);
}`;
  // ---- Бюджет частиц: качество × размер × DPI (и потолок для слабых устройств) ----
  function budgetFor(quality, w, h, dpr, coarse) {
    const base = quality === 'heavy' ? 34000 : quality === 'medium' ? 16000 : 7000;
    const dd = Math.min(2, dpr || 1);
    const pixels = Math.max(1, w * h) * dd * dd;
    const scale = clamp(1600000 / pixels, 0.5, 1.15) * (coarse ? 0.8 : 1);
    return Math.max(2500, Math.round(base * scale / 250) * 250);
  }
  // Адаптивный множитель бюджета (0.4…1.0) из js/bh-map.js: при 1.0 бюджет
  // совпадает с budgetFor() бит-в-бит, иначе — шаг 250, но не меньше 2000
  // (нижняя граница buildParticles, чтобы частицы оставались видимыми).
  function scaleBudget(base, scale) {
    const s = Number(scale);
    if (!(s > 0) || s >= 1) return base;
    return Math.max(2000, Math.round(base * clamp(s, 0.4, 1) / 250) * 250);
  }

  function create(canvas, opts) {
    opts = opts || {};
    if (!canvas) return null;
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false,
        powerPreference: 'high-performance'
      });
    } catch (e) { gl = null; }
    if (!gl) return null;

    let destroyed = false;
    let hdr = false;
    let scene = null, bloomA = null, bloomB = null, bgCache = null;
    let bgDirty = true, bgRebuilds = 0;
    let quad = null;
    let layers = null;
    let progs = null;
    let maxPoint = 64;
    let curBudget = 0, curCount = 0, curQuality = '', curCoarse = false;
    let frames = 0, lastCam = null;
    let curW = 0, curH = 0;
    const seed = opts.seed || 20261219;

    function compile(type, src) {
      const sh = gl.createShader(type);
      if (!sh) throw new Error('shader create');
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh) || 'compile';
        gl.deleteShader(sh);
        throw new Error(log);
      }
      return sh;
    }
    function makeProg(vsSrc, fsSrc) {
      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      let fs = null;
      try { fs = compile(gl.FRAGMENT_SHADER, fsSrc); } catch (e) { gl.deleteShader(vs); throw e; }
      const p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, fs);
      gl.linkProgram(p);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(p) || 'link';
        gl.deleteProgram(p);
        throw new Error(log);
      }
      return { p: p, loc: Object.create(null) };
    }
    function U(pr, name) {
      let l = pr.loc[name];
      if (l === undefined) { l = gl.getUniformLocation(pr.p, name); pr.loc[name] = l; }
      return l;
    }
    function dropProg(pr) { if (pr) { try { gl.deleteProgram(pr.p); } catch (e) {} } }

    function makeTarget(w, h, wantHdr) {
      const tex = gl.createTexture();
      const fbo = gl.createFramebuffer();
      if (!tex || !fbo) { if (tex) gl.deleteTexture(tex); if (fbo) gl.deleteFramebuffer(fbo); return null; }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (wantHdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (!ok) { gl.deleteFramebuffer(fbo); gl.deleteTexture(tex); return null; }
      return { fbo: fbo, tex: tex, w: w, h: h };
    }
    function dropTarget(t) {
      if (!t) return;
      try { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); } catch (e) {}
    }
    function resizeTargets(cw, ch) {
      dropTarget(scene); dropTarget(bloomA); dropTarget(bloomB); dropTarget(bgCache);
      scene = null; bloomA = null; bloomB = null; bgCache = null;
      scene = makeTarget(cw, ch, hdr);
      if (!scene && hdr) { hdr = false; scene = makeTarget(cw, ch, false); }
      if (!scene) return false;
      // Кэш статичного фона: тот же формат, что у сцены (HDR → RGBA16F), и тот
      // же размер, поэтому блит 1:1 бит-в-бит совпадает с процедурным фоном.
      bgCache = makeTarget(cw, ch, hdr);
      bgDirty = true;
      const bw = Math.max(4, Math.round(cw / 4)), bh = Math.max(4, Math.round(ch / 4));
      bloomA = makeTarget(bw, bh, hdr);
      bloomB = makeTarget(bw, bh, hdr);
      if (!bloomA || !bloomB) {
        dropTarget(scene); dropTarget(bloomA); dropTarget(bloomB); dropTarget(bgCache);
        scene = bloomA = bloomB = bgCache = null;
        return false;
      }
      return true;
    }

    function dropLayers() {
      if (!layers) return;
      for (const k in layers) {
        const l = layers[k];
        if (!l) continue;
        try { gl.deleteVertexArray(l.vao); gl.deleteBuffer(l.vbo); } catch (e) {}
      }
      layers = null;
      curCount = 0;
    }
    function uploadLayer(data, isBg) {
      const count = data.length / (isBg ? 7 : 9);
      if (!count) return null;
      const vao = gl.createVertexArray(), vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const stride = (isBg ? 7 : 9) * 4;
      if (isBg) {
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 8);
        gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 24);
      } else {
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 12);
        gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 28);
        gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 32);
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return { vao: vao, vbo: vbo, count: count };
    }
    function rebuildParticles(budget) {
      dropLayers();
      const data = buildParticles(budget, seed);
      layers = {
        back: uploadLayer(data.back, false), front: uploadLayer(data.front, false),
        dust: uploadLayer(data.dust, false), halo: uploadLayer(data.halo, false),
        bg: uploadLayer(data.bg, true)
      };
      curCount = data.count;
    }

    function cleanup() {
      dropLayers();
      dropTarget(scene); dropTarget(bloomA); dropTarget(bloomB); dropTarget(bgCache);
      scene = bloomA = bloomB = bgCache = null;
      if (quad) { try { gl.deleteVertexArray(quad.vao); gl.deleteBuffer(quad.vbo); } catch (e) {} quad = null; }
      if (progs) { for (const k in progs) dropProg(progs[k]); progs = null; }
    }
    try {
      progs = {
        bg: makeProg(VS_QUAD, FS_BG),
        bgBlit: makeProg(VS_QUAD, FS_BG_BLIT),
        glow: makeProg(VS_QUAD, FS_GLOW),
        points: makeProg(VS_POINT, FS_POINT),
        bgStars: makeProg(VS_BGSTAR, FS_POINT),
        bright: makeProg(VS_QUAD, FS_BRIGHT),
        blur: makeProg(VS_QUAD, FS_BLUR),
        comp: makeProg(VS_QUAD, FS_COMP)
      };
      const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
      maxPoint = Math.max(1, Math.min(512, (range && range[1]) || 64));
      try {
        if (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')) {
          const probe = makeTarget(4, 4, true);
          if (probe) { hdr = true; dropTarget(probe); }
        }
      } catch (e) { hdr = false; }
      const qvao = gl.createVertexArray(), qvbo = gl.createBuffer();
      gl.bindVertexArray(qvao);
      gl.bindBuffer(gl.ARRAY_BUFFER, qvbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      quad = { vao: qvao, vbo: qvbo };
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    } catch (err) {
      cleanup();
      try { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); } catch (e) {}
      lastError = String((err && err.message) || err);
      return null;
    }
    function resize(w, h, dpr, quality, coarse, scale) {
      if (destroyed) return null;
      const dd = Math.min(2, dpr || 1);
      const cw = Math.max(2, Math.round(w * dd)), ch = Math.max(2, Math.round(h * dd));
      if (canvas.width !== cw) canvas.width = cw;
      if (canvas.height !== ch) canvas.height = ch;
      if (canvas.style) { canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; }
      if (cw !== curW || ch !== curH || !scene) {
        if (!resizeTargets(cw, ch)) { curW = 0; curH = 0; return null; }
        curW = cw; curH = ch;
      }
      const q = quality || 'heavy';
      const budget = scaleBudget(budgetFor(q, w, h, dpr, coarse), scale);
      if (budget !== curBudget || q !== curQuality || !!coarse !== curCoarse || !layers) {
        rebuildParticles(budget);
        curBudget = budget; curQuality = q; curCoarse = !!coarse;
      }
      return { particles: curCount, budget: curBudget, quality: curQuality };
    }

    function useLayer(layer) {
      if (!layer) return false;
      gl.bindVertexArray(layer.vao);
      return true;
    }
    function useQuad() {
      gl.bindVertexArray(quad.vao);
    }

    function draw(cam) {
      if (destroyed || !cam || !scene || !layers || !quad) return false;
      if (!(cam.W > 1) || !(cam.H > 1) || !(cam.R > 1)) return false;
      const cw = canvas.width, ch = canvas.height;
      if (cw !== curW || ch !== curH) return false;
      const W = cam.W, H = cam.H, R = cam.R;
      const pxg = cam.pxg || 0, pyg = cam.pgy || 0;
      const cosR = cam.cosRot, sinR = cam.sinRot;
      const tilt = cam.tilt, cosTilt = cam.cosTilt;
      lastCam = cam;
      frames++;
      // Зум-камера крупного плана (варп): точка диска (ax, ay) остаётся в
      // экранной точке (tx, ty) при масштабе ×zoom. Без полей — обычный вид.
      const zoom = (cam.zoom > 0 && isFinite(cam.zoom)) ? cam.zoom : 1;
      const ax = isFinite(cam.ax) ? cam.ax : 0, ay = isFinite(cam.ay) ? cam.ay : 0;
      const tx = isFinite(cam.tx) ? cam.tx : W / 2, ty = isFinite(cam.ty) ? cam.ty : H / 2;
      const Xc = ax * cosR - ay * sinR, Yc = ax * sinR + ay * cosR;
      const Rz = R * zoom;
      const sizeScale = clamp(R / 240, 0.72, 1.35) * (ch / H) *
        (1 + 0.10 * clamp(Math.log(Math.max(1, zoom)), 0, 1.2));
      const kx = 2 * Rz / W, ky = 2 * Rz / H;
      const screenX = 2 * tx / W - 1, screenY = 1 - 2 * ty / H;
      const panX = screenX - Xc * kx;
      const panY = screenY + Yc * tilt * ky;

      // 1. Сцена в offscreen-таргет: фон → аналитическое свечение → звёзды.
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
      gl.viewport(0, 0, cw, ch);
      gl.disable(gl.BLEND);
      if (bgCache) {
        // Фон зависит только от размера кадра: процедурный шейдер считается один
        // раз в кэш-текстуру (после resize), каждый кадр — блит 1:1 из кэша.
        if (bgDirty) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, bgCache.fbo);
          gl.viewport(0, 0, bgCache.w, bgCache.h);
          gl.useProgram(progs.bg.p);
          gl.uniform2f(U(progs.bg, 'uRes'), bgCache.w, bgCache.h);
          useQuad();
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          bgDirty = false;
          bgRebuilds++;
          gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
          gl.viewport(0, 0, cw, ch);
        }
        gl.useProgram(progs.bgBlit.p);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, bgCache.tex);
        gl.uniform1i(U(progs.bgBlit, 'uTex'), 0);
        useQuad();
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } else {
        gl.useProgram(progs.bg.p);
        gl.uniform2f(U(progs.bg, 'uRes'), cw, ch);
        useQuad();
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(progs.glow.p);
      gl.uniform2f(U(progs.glow, 'uLensInv'), 1 / kx, 1 / ky);
      gl.uniform2f(U(progs.glow, 'uOff'), screenX / kx - Xc, screenY / ky + Yc * tilt);
      gl.uniform2f(U(progs.glow, 'uRot'), cosR, sinR);
      gl.uniform1f(U(progs.glow, 'uTilt'), tilt);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Дальний фон: экранные звёзды с обратным параллаксом -0.3.
      if (layers.bg) {
        gl.useProgram(progs.bgStars.p);
        gl.uniform2f(U(progs.bgStars, 'uOffset'), -pxg * 0.3 * 2 / W, pyg * 0.3 * 2 / H);
        gl.uniform1f(U(progs.bgStars, 'uSizeScale'), sizeScale);
        gl.uniform1f(U(progs.bgStars, 'uMaxPoint'), maxPoint);
        useLayer(layers.bg);
        gl.drawArrays(gl.POINTS, 0, layers.bg.count);
      }

      const PP = progs.points;
      gl.useProgram(PP.p);
      gl.uniform1f(U(PP, 'uTilt'), tilt);
      gl.uniform1f(U(PP, 'uCosTilt'), cosTilt);
      gl.uniform2f(U(PP, 'uScale'), kx, ky);
      gl.uniform2f(U(PP, 'uCamPan'), panX, panY);
      gl.uniform2f(U(PP, 'uParallax'), pxg, pyg);
      gl.uniform2f(U(PP, 'uRes'), W, H);
      gl.uniform1f(U(PP, 'uSizeScale'), sizeScale);
      gl.uniform1f(U(PP, 'uMaxPoint'), maxPoint);

      // Гало: 3D-облако вокруг диска, вращается медленнее (rot * 0.4).
      if (layers.halo) {
        const hr = (cam.rot || 0) * 0.4;
        useLayer(layers.halo);
        gl.uniform2f(U(PP, 'uRot'), Math.cos(hr), Math.sin(hr));
        gl.uniform1f(U(PP, 'uFlexBase'), 0.3);
        gl.uniform1f(U(PP, 'uFlexY'), 0);
        gl.drawArrays(gl.POINTS, 0, layers.halo.count);
      }
      // Дальняя половина диска (z < 0): рукава, балдж, HII, дымка.
      if (layers.back) {
        useLayer(layers.back);
        gl.uniform2f(U(PP, 'uRot'), cosR, sinR);
        gl.uniform1f(U(PP, 'uFlexBase'), 0.72);
        gl.uniform1f(U(PP, 'uFlexY'), 0.3);
        gl.drawArrays(gl.POINTS, 0, layers.back.count);
      }
      // Пылевые полосы: поглощение света под собой.
      if (layers.dust) {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        useLayer(layers.dust);
        gl.uniform2f(U(PP, 'uRot'), cosR, sinR);
        gl.uniform1f(U(PP, 'uFlexBase'), 0.72);
        gl.uniform1f(U(PP, 'uFlexY'), 0.3);
        gl.drawArrays(gl.POINTS, 0, layers.dust.count);
        gl.blendFunc(gl.ONE, gl.ONE);
      }
      // Ближняя половина диска (z >= 0).
      if (layers.front) {
        useLayer(layers.front);
        gl.uniform2f(U(PP, 'uRot'), cosR, sinR);
        gl.uniform1f(U(PP, 'uFlexBase'), 0.72);
        gl.uniform1f(U(PP, 'uFlexY'), 0.3);
        gl.drawArrays(gl.POINTS, 0, layers.front.count);
      }
      gl.disable(gl.BLEND);

      // 2. Bloom: bright-pass на 1/4 разрешения + гауссово размытие H/V ×2.
      const bw = bloomA.w, bh = bloomA.h;
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
      gl.viewport(0, 0, bw, bh);
      gl.useProgram(progs.bright.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene.tex);
      gl.uniform1i(U(progs.bright, 'uTex'), 0);
      gl.uniform2f(U(progs.bright, 'uUv'), 0.5 / bw, 0.5 / bh);
      gl.uniform1f(U(progs.bright, 'uThresh'), hdr ? 0.55 : 0.32);
      useQuad();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.useProgram(progs.blur.p);
      gl.uniform1i(U(progs.blur, 'uTex'), 0);
      useQuad();
      for (let it = 0; it < 2; it++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo);
        gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
        gl.uniform2f(U(progs.blur, 'uDir'), 1 / bw, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
        gl.bindTexture(gl.TEXTURE_2D, bloomB.tex);
        gl.uniform2f(U(progs.blur, 'uDir'), 0, 1 / bh);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      // 3. Композит на экран: tonemap, насыщенность, виньетка, дизеринг.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, cw, ch);
      gl.useProgram(progs.comp.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene.tex);
      gl.uniform1i(U(progs.comp, 'uScene'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
      gl.uniform1i(U(progs.comp, 'uBloom'), 1);
      gl.uniform1f(U(progs.comp, 'uBloomStr'), hdr ? 1.15 : 0.85);
      gl.uniform2f(U(progs.comp, 'uAspect'), cw / ch, 1);
      useQuad();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      return true;
    }

    // Отладочный замер: перерисовать последний кадр и прочитать пиксели.
    function samplePixels() {
      const out = { mode: 'gl', w: canvas.width, h: canvas.height };
      if (destroyed || !scene || !lastCam) { out.err = 'not-ready'; return out; }
      try {
        draw(lastCam);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const w = canvas.width, h = canvas.height;
        const buf = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        const stride = Math.max(1, Math.round(Math.sqrt(w * h / 40000)));
        let samples = 0, lit = 0, sum = 0;
        for (let y = 0; y < h; y += stride) {
          for (let x = 0; x < w; x += stride) {
            const i = (y * w + x) * 4;
            const r = buf[i], g = buf[i + 1], b = buf[i + 2];
            sum += (r + g + b) / 3;
            if (r + g + b > 90) lit++;
            samples++;
          }
        }
        out.samples = samples; out.lit = lit; out.stride = stride;
        out.mean = samples ? sum / samples : 0;
        out.hdr = hdr; out.frames = frames; out.particles = curCount; out.bgRebuilds = bgRebuilds;
      } catch (e) { out.err = String(e); }
      return out;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cleanup();
      try { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); } catch (e) {}
    }

    return {
      mode: 'gl',
      resize: resize,
      draw: draw,
      samplePixels: samplePixels,
      destroy: destroy,
      get particles() { return curCount; },
      get budget() { return curBudget; },
      get quality() { return curQuality; },
      get frames() { return frames; },
      get hdr() { return hdr; },
      get maxPoint() { return maxPoint; }
    };
  }

  let lastError = '';

  function isSupported() {
    try {
      const c = document.createElement('canvas');
      const g = c.getContext('webgl2');
      if (!g) return false;
      const ext = g.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
      return true;
    } catch (e) { return false; }
  }

  window.BHGalaxy3D = {
    create: create, isSupported: isSupported, budgetFor: budgetFor,
    get lastError() { return lastError; }
  };
})();
