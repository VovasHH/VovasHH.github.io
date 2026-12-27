// 3D-карта на WebGL2. Камера и проекция маркеров — в js/bh-map.js.
// Гибридный рендер: интегрируем свет и поглощение вдоль луча через объём
// диска и ядра, затем проецируем отдельные звёзды с учётом пыли перед ними.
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
  // Формат точки: x,y,z, r,g,b,a, size, kind. Для аддитивных слоёв a = 0.
  // kind: 0 мягкое облако, 1 звезда (ядро+ореол), 2 очень мягкое, 3 чёткая точка.
  function buildParticles(budget, seed) {
    const n = Math.max(2000, budget | 0);
    const rng = mulberry32((seed >>> 0) ^ 0x5f3759df);
    const cnt = {};
    cnt.bg = Math.round(clamp(n * 0.006, 48, 280));
    cnt.halo = Math.round(n * 0.032);
    cnt.haze = Math.max(16, Math.round(n * 0.014));
    cnt.hii = Math.max(22, Math.round(n * 0.013));
    cnt.clusters = Math.round(n * 0.045);
    cnt.bulge = Math.round(n * 0.21);
    cnt.disk = Math.round(n * 0.16);
    cnt.arms = n - (cnt.bg + cnt.halo + cnt.haze + cnt.hii +
      cnt.clusters + cnt.bulge + cnt.disk);

    const stars = [], bg = [];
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
      const r = 0.12 + 0.93 * rng();
      const rr = clamp(r + gauss(rng) * 0.062, r0 * 0.85, 1.17);
      const ang = armAngle(base, rr, r0) + gauss(rng) * (0.19 + 0.095 * rr);
      return { x: rr * Math.cos(ang), y: rr * Math.sin(ang), r: rr };
    }
    function addStar(x, y, z, col, inten, size, kind) {
      stars.push(x, y, z, col[0] * inten, col[1] * inten, col[2] * inten, 0, size, kind);
    }

    // 1. Балдж: 3D-эллипсоид + вытянутая перемычка (бар) в плоскости диска.
    for (let i = 0; i < cnt.bulge; i++) {
      let x, y, z, col, inten;
      if (rng() < 0.56) {
        x = gauss(rng) * 0.105; y = gauss(rng) * 0.105; z = gauss(rng) * 0.072;
        const rr = Math.sqrt(x * x + y * y + z * z * 1.6);
        if (rr > 0.34) { const k = 0.34 / rr; x *= k; y *= k; z *= k; }
        col = mixc([1.0, 0.84, 0.62], [1.0, 0.66, 0.40], rng());
        inten = 0.035 + Math.pow(rng(), 4) * 0.30;
      } else {
        const along = clamp(gauss(rng) * 0.15, -0.46, 0.46);
        const across = gauss(rng) * 0.058;
        x = along * Math.cos(BAR_ANGLE) - across * Math.sin(BAR_ANGLE);
        y = along * Math.sin(BAR_ANGLE) + across * Math.cos(BAR_ANGLE);
        z = gauss(rng) * 0.042;
        col = mixc([1.0, 0.82, 0.58], [1.0, 0.92, 0.78], rng());
        inten = 0.035 + Math.pow(rng(), 4) * 0.28;
      }
      const size = rng() < 0.58 ? 0.85 + rng() * 1.25 : 1.0 + rng() * 1.15;
      const kind = rng() < 0.42 ? 3 : 1;
      addStar(x, y, z, col, inten, size, kind);
    }

    // 2. Старый звёздный диск: экспоненциальный профиль, тёплые жёлтые звёзды.
    for (let i = 0; i < cnt.disk; i++) {
      const r = clamp(-0.30 * Math.log(1 - rng() * 0.95), 0.02, 1.13);
      const a = rng() * TAU;
      const x = r * Math.cos(a), y = r * Math.sin(a);
      const z = gauss(rng) * (0.032 + 0.034 * Math.exp(-r * 2.2));
      const col = mixc(r < 0.42 ? COL.warm : COL.gold, COL.blue, rng() * (r < 0.42 ? 0.22 : 0.42));
      const inten = 0.05 + Math.pow(rng(), 4) * 0.40;
      const size = 0.9 + rng() * 1.35;
      addStar(x, y, z, col, inten, size, rng() < 0.38 ? 3 : 1);
    }

    // 3. Молодые звёзды в рукавах: голубые/белые, тонкий слой по высоте.
    for (let i = 0; i < cnt.arms; i++) {
      const s = sampleArm();
      const x = s.x + gauss(rng) * 0.012, y = s.y + gauss(rng) * 0.012;
      const z = gauss(rng) * (0.014 + 0.016 * s.r);
      let col;
      if (s.r < 0.24) col = mixc(COL.warm, COL.pale, rng() * 0.5);
      else if (s.r < 0.52) col = mixc(COL.pale, COL.blue, 0.25 + rng() * 0.55);
      else col = mixc(COL.blue, COL.pale, rng() * 0.4);
      const inten = (0.094 + Math.pow(rng(), 3) * 0.74) * clamp((1.13 - s.r) * 3.5, 0, 1);
      const size = (1.0 + rng() * 1.35) * (s.r < 0.3 ? 1.1 : 1);
      addStar(x, y, z, col, inten, size, rng() < 0.35 ? 3 : 1);
    }

    // 4. Голубые скопления (OB-ассоциации) в рукавах.
    for (let i = 0; i < cnt.clusters; i++) {
      const s = sampleArm();
      const x = s.x + gauss(rng) * 0.013, y = s.y + gauss(rng) * 0.013;
      const z = gauss(rng) * 0.014;
      const col = mixc([0.56, 0.72, 1.0], COL.white, rng() * 0.5);
      const soft = rng() < 0.11;
      const inten = (0.16 + Math.pow(rng(), 3) * 1.1) * (soft ? 0.24 : 1) * clamp((1.12 - s.r) * 4, 0, 1);
      let size = soft ? 5 + rng() * 7 : 1.75 + rng() * 2.5;
      if (!soft && rng() < 0.07) size *= 1.7;
      addStar(x, y, z, col, inten, size, soft ? 0 : 1);
    }

    // 5. Розовые HII-области в рукавах.
    for (let i = 0; i < cnt.hii; i++) {
      let s = sampleArm();
      for (let k = 0; k < 5 && s.r < 0.27; k++) s = sampleArm();
      const x = s.x + gauss(rng) * 0.01, y = s.y + gauss(rng) * 0.01;
      const z = gauss(rng) * 0.012;
      const t = rng();
      const col = t < 0.66 ? COL.pink : (t < 0.9 ? COL.magenta : COL.violet);
      let inten = (0.045 + rng() * 0.155) * clamp((1.08 - s.r) * 4, 0, 1);
      let size = 2.5 + rng() * 5;
      if (rng() < 0.1) { size *= 1.8; inten *= 0.7; }
      addStar(x, y, z, col, inten, size, 0);
    }

    // 6. Мягкая дымка вдоль рукавов.
    for (let i = 0; i < cnt.haze; i++) {
      const s = sampleArm();
      const t = clamp(s.r * 1.15, 0, 1);
      const col = t > 0.58 ? COL.blue : (t > 0.28 ? COL.pale : COL.warm);
      const inten = (0.017 + rng() * 0.029) * clamp((1.13 - s.r) * 3.5, 0, 1);
      const size = 19 + rng() * 34;
      addStar(s.x, s.y, gauss(rng) * 0.021, col, inten, size, 2);
    }

    // 7. Гало: старые звёзды и шаровые скопления вокруг диска.
    for (let i = 0; i < cnt.halo; i++) {
      const r3 = 0.18 + Math.abs(gauss(rng)) * 0.56;
      const a = rng() * TAU;
      const cz = rng() * 2 - 1;
      const sxy = Math.sqrt(Math.max(0, 1 - cz * cz));
      const x = r3 * sxy * Math.cos(a), y = r3 * sxy * Math.sin(a), z = r3 * cz * 0.85;
      const col = mixc([1.0, 0.88, 0.72], [0.82, 0.82, 0.94], rng());
      const inten = 0.06 + Math.pow(rng(), 3) * 0.36;
      let size = 1.2 + rng() * 1.65;
      if (rng() < 0.1) size *= 1.6;
      addStar(x, y, z, col, inten, size, 1);
    }

    // 8. Звёзды дальнего фона (экранные координаты).
    for (let i = 0; i < cnt.bg; i++) {
      const fx = rng(), fy = rng();
      const col = rng() < 0.5 ? [0.88, 0.92, 1.0] : [1.0, 0.93, 0.82];
      const inten = 0.22 + rng() * 0.62;
      bg.push(fx * 2 - 1, 1 - fy * 2, col[0] * inten, col[1] * inten, col[2] * inten, 0, 0.8 + rng() * 1.6);
    }

    return { stars: new Float32Array(stars), bg: new Float32Array(bg), count: n };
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
float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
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
  vec3 col = mix(vec3(0.023, 0.032, 0.056), vec3(0.006, 0.009, 0.019), smoothstep(0.1, 1.0, r));
  float n = fbm(c * 2.6 + 3.1);
  float n2 = fbm(c * 4.4 - 1.7);
  col += vec3(0.031, 0.019, 0.012) * smoothstep(0.42, 0.86, n);
  col += vec3(0.008, 0.016, 0.032) * smoothstep(0.50, 0.92, n2);
  float stars = hash21(gl_FragCoord.xy);
  col += vec3(0.23,0.27,0.34) * pow(stars, 540.0);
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

  // В текстуре плотности RGBA8: старые звёзды с перемычкой, молодые
  // скопления, оптическая толщина пыли и локальные области HII.
  const FS_DENSITY = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
${NOISE_GLSL}
const float ARM_BASE = ${num(ARM_BASE)};
const float ARM_WIND = ${num(ARM_WIND)};
const float ARM_R0 = ${num(ARM_R0)};
const float MINOR_R0 = ${num(MINOR_R0)};
const float BAR_ANGLE = ${num(BAR_ANGLE)};
void main() {
  vec2 g = vClip * 1.25;
  float r = length(g);
  if (r > 1.21) { outColor = vec4(0.0); return; }
  // Деформация координат по нескольким масштабам создаёт ветвление
  // волокон. Шум привязан к рукавам и не меняется при движении камеры.
  vec2 flow = vec2(fbm(g * 5.3), fbm(g * 5.3 + 47.8)) - 0.4375;
  vec2 u = g + 0.067 * flow;
  u += 0.022 * (vec2(fbm(u * 23.0 + 7.5), fbm(u * 23.0 - 13.1)) - 0.4375);
  float cloud = fbm(u * 12.0 + 2.7);
  float knots = fbm(u * 52.0 + 5.2);
  float fine = fbm(u * 174.0 - 4.8);
  float speck = hash21(gl_FragCoord.xy);
  float rr = max(length(u), 0.09);
  float phase = atan(u.y, u.x) - ARM_BASE - log(rr / ARM_R0) / ARM_WIND;
  float side = phase - 1.5707963 + log(MINOR_R0 / ARM_R0) / ARM_WIND;
  float spiral = sin(phase);
  float spur = sin(side + flow.x * 1.1 + (cloud-0.44) * 0.44);
  float major = exp(-7.0 * spiral * spiral);
  float minor = exp(-10.0 * spur * spur) * smoothstep(0.16,0.39,r);
  float envelope = (1.0 - smoothstep(0.67,1.14,rr)) * smoothstep(0.105,0.265,rr);
  float arms = major + minor * 0.56 + 0.2 * exp(-1.6 * spiral * spiral);
  float gas = cloud*0.42 + knots*0.35 + fine*0.23;
  float clumps = 0.14 + 1.45 * smoothstep(0.31, 0.65, gas);
  float young = envelope * (0.048 + arms) * clumps * (0.53 + 0.85 * speck) * exp(-0.74*r);
  float hii = smoothstep(0.57,0.74,knots*0.59 + fine*0.23 + cloud*0.18)
              * envelope * arms;

  float lane = sin(phase - 0.31 - (knots - 0.44)*0.20);
  float split = sin(side - 0.25 + 0.42 * flow.y);
  float thread = exp(-27.0*lane*lane) + 0.46*exp(-20.0*split*split);
  float dust = (thread + 0.26*arms + 0.12) * smoothstep(0.21,0.67,gas)
               * smoothstep(0.045,0.20,r) * (1.0-smoothstep(0.6,1.06,rr));
  float cb = cos(BAR_ANGLE), sb = sin(BAR_ANGLE);
  vec2 b = vec2(g.x * cb + g.y * sb, -g.x * sb + g.y * cb);
  float bar = exp(-b.x*b.x/0.079 - b.y*b.y/0.004);
  float old = (exp(-r*3.35) * (0.55 + 0.35*cloud + 0.19*speck) + 0.63*bar)
              * (1.0 - smoothstep(0.75,1.19,r));
  outColor = vec4(old, young, dust, hii);
}`;

  // Координаты в системе Галактики: ось z перпендикулярна диску.
  // Один профиль пыли для звёзд и газа с обеих сторон диска.
  const VOLUME_GLSL = `
uniform sampler2D uDensity;
uniform highp sampler3D uClouds;
uniform vec2 uRot;
uniform float uTilt;
uniform float uCosTilt;
uniform float uPerspective;
vec3 toGalaxy(vec3 p) {
  return vec3(dot(p.xy, uRot), dot(p.xy, vec2(-uRot.y,uRot.x)), p.z);
}
vec3 eyePosition() {
  return toGalaxy(vec3(0.0,uCosTilt,uTilt)) / uPerspective;
}
// Трёхлинейный шум с двумя пространственными масштабами. Форма облаков
// остаётся привязана к диску при любом положении наблюдателя.
vec2 clouds(vec3 p) {
  return vec2(textureLod(uClouds, p * vec3(0.36,0.36,0.59), 0.0).r,
              textureLod(uClouds, p * 1.24 + 0.19, 0.0).r) - 0.5;
}
vec2 fieldUV(vec3 p, vec2 n) {
  return 0.5 + 0.4*(p.xy + p.z*n*1.1);
}
float extinction(vec3 p, float dust, vec2 n) {
  float z = p.z + 0.031*n.x + 0.009*n.y;
  return 118.0 * dust * exp(-z*z*2050.0) * max(0.06,1.0+2.1*n.x+1.3*n.y);
}
const vec3 reddening = vec3(0.72,1.0,1.39);
`;

  // Луч проходит вперёд от камеры до дальней границы объёма. Параметр
  // отсчитываем от ближайшей к ядру точки луча, что удобно при виде с ребра.
  const FS_GLOW = `#version 300 es
precision highp float;
in vec2 vClip;
out vec4 outColor;
${VOLUME_GLSL}
uniform vec2 uLensInv;
uniform vec2 uOff;
uniform vec2 uRoll;
uniform float uSteps;
uniform float uLod;
void main() {
  vec2 q = (vClip - uOff) * uLensInv;
  vec2 s = vec2(dot(q,uRoll), dot(q,vec2(-uRoll.y,uRoll.x)));
  vec3 eye = eyePosition();
  vec3 ray = normalize(toGalaxy(vec3(s.x,s.y*uTilt,-s.y*uCosTilt)) - eye);
  vec3 nearCore = eye - ray*dot(eye,ray);
  float r2 = dot(nearCore,nearCore);
  vec3 col = vec3(0.074,0.077,0.099)*exp(-2.2*length(s));
  // Пересечение ограничивающей сферы с полосой |z| <= 0.205.
  float chord = sqrt(max(0.0, 1.48 - r2));
  float dz = abs(ray.z) < 0.00001 ? 0.00001 : ray.z;
  vec2 bounds = (vec2(-0.205,0.205) - nearCore.z) / dz;
  float start = max(-chord,min(bounds.x,bounds.y));
  float end = min(chord,max(bounds.x,bounds.y));
  if (end <= start) { outColor = vec4(col,0.0); return; }
  float steps = uSteps * mix(0.52,1.0,smoothstep(0.38,1.9,end-start));
  // Сгущаем пробы около тонкой пылевой полосы. Когда луч параллелен
  // диску или пересекает лишь край, шаги остаются равномерными.
  float zMid = nearCore.z + ray.z * (start+end)*0.5;
  float focus = 0.72 * smoothstep(0.13,0.38,abs(ray.z)*(end-start))
                * (1.0-smoothstep(0.0,0.095,abs(zMid)));
  vec3 hash = fract(gl_FragCoord.xyx * vec3(0.1031,0.1030,0.0973));
  hash += dot(hash,hash.yzx+33.33);
  float jitter = fract((hash.x+hash.y)*hash.z);
  float tau = 0.0;
  // Интегрируем узкий пик яркости ядра отдельно, чтобы он не пропадал
  // между шагами на слабых GPU. Поглощение до центра берём из того же луча.
  float coreTau = 0.0;
  float t0 = start;
  for (int i=0; i<72; ++i) {
    if (float(i) >= steps || tau > 8.0) break;
    float u = min(1.0,(float(i)+1.0)/steps)*2.0-1.0;
    float t1 = mix(start,end,0.5+0.5*mix(u,u*u*u,focus));
    float ds = t1-t0;
    if (ds < 0.000001) break;
    float t = 0.5*(t0+t1);
    t0 = t1;
    vec3 p = nearCore + ray*(t + (jitter-0.5)*ds*0.78);
    jitter = fract(jitter+0.618034);
    vec2 n = clouds(p);
    vec4 field = textureLod(uDensity, fieldUV(p,n), uLod);
    float r = length(p.xy);
    float z = p.z + 0.024*n.x;
    float cluster = max(0.04,0.81 - n.x*2.35 + n.y*1.65);
    float young = field.g * exp(-z*z*1350.0)*cluster;
    float old = field.r * exp(-p.z*p.z*260.0);
    vec3 hot = mix(vec3(1.0,0.79,0.57),vec3(0.43,0.68,1.0),smoothstep(0.16,0.46,r));
    vec3 cool = mix(vec3(1.0,0.73,0.48),vec3(0.73,0.78,0.92),smoothstep(0.19,0.85,r));
    vec3 light = 2.85*old*cool + (13.0+9.0*smoothstep(0.2,0.65,r))*young*hot;
    light += vec3(43.0,6.6,14.0)*field.a*exp(-z*z*2450.0)*cluster;
    vec3 b = nearCore + ray*t;
    float d2 = dot(b,b) + 0.75*b.z*b.z;
    light += vec3(1.0,0.70,0.46) * (1.29*exp(-d2*29.0) + 5.2*exp(-d2*152.0))
             * (1.0-smoothstep(0.135,0.205,abs(b.z)));
    float dtau = ds * extinction(p,field.b,n);
    col += light * ds * exp(-reddening*(tau+0.5*dtau));
    tau += dtau;
    coreTau += dtau * clamp(0.5-t/ds,0.0,1.0);
  }
  col += vec3(2.4,2.1,1.72) * exp(-r2*1500.0 - reddening*coreTau);
  outColor = vec4(col, 0.0);
}`;
  const VS_POINT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aSize;
layout(location = 3) in float aKind;
${VOLUME_GLSL}
uniform vec2 uScale;
uniform vec2 uCamPan;
uniform vec2 uRoll;
uniform float uSizeScale;
uniform float uMaxPoint;
out vec4 vColor;
out float vKind;
void main() {
  float X = aPos.x * uRot.x - aPos.y * uRot.y;
  float Y = aPos.x * uRot.y + aPos.y * uRot.x;
  float depth = Y*uCosTilt + aPos.z*uTilt;
  float w = 1.0 - uPerspective*depth;
  float magnification = 1.0 / max(0.04, w);
  vec2 projected = X*uRoll + (Y*uTilt - aPos.z*uCosTilt)*vec2(-uRoll.y,uRoll.x);
  gl_Position = vec4(projected * uScale + uCamPan*w, 0.0, w);
  gl_PointSize = clamp(aSize * uSizeScale * min(4.0,magnification), 1.0, uMaxPoint);
  // Учитываем только пыль между этой звездой и камерой. Ограничиваем
  // участок луча толщиной пылевого диска даже при взгляде снизу.
  vec3 toEye = eyePosition() - aPos;
  vec3 dir = normalize(toEye);
  vec2 hit = (vec2(-0.055,0.055)-aPos.z) / (abs(dir.z)<0.00001 ? 0.00001 : dir.z);
  float a = max(0.0,min(hit.x,hit.y));
  float b = min(length(toEye),max(hit.x,hit.y));
  float tau = 0.0;
  if (b > a) {
    float ds = (b-a)/6.0;
    for (int j=0; j<6; ++j) {
      vec3 p = aPos + dir*(a+(float(j)+0.5)*ds);
      vec2 n = clouds(p);
      float dust = textureLod(uDensity,fieldUV(p,n),1.0).b;
      tau += ds * extinction(p,dust,n);
    }
  }
  vColor = vec4(aColor.rgb * exp(-reddening*tau),0.0);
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
uniform float uSizeScale;
uniform float uMaxPoint;
out vec4 vColor;
out float vKind;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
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
  float vig = 1.0 - smoothstep(0.30, 0.96, length(q));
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
    let scene = null, bloomA = null, bloomB = null, bgCache = null, density = null;
    let clouds = null, raySteps = 48;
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

    // Небольшой периодический объём шума (256 КиБ), общий для всех ракурсов.
    function makeClouds() {
      const rng = mulberry32(seed ^ 0x321d);
      const data = new Uint8Array(64 * 64 * 64);
      for (let i = 0; i < data.length; i++) data[i] = rng() * 256;
      clouds = gl.createTexture();
      if (!clouds) throw new Error('cloud texture');
      gl.bindTexture(gl.TEXTURE_3D, clouds);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 64, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_3D, null);
    }

    // Структура Галактики зависит только от качества. Поворот, зум,
    // смена размера окна и адаптивный бюджет не требуют новой генерации.
    function prepareDensity(quality) {
      const size = quality === 'heavy' ? 2048 : quality === 'medium' ? 1024 : 512;
      if (density && density.w === size) return true;
      dropTarget(density);
      density = makeTarget(size, size, false);
      if (!density) return false;
      gl.bindFramebuffer(gl.FRAMEBUFFER, density.fbo);
      gl.viewport(0, 0, size, size);
      gl.disable(gl.BLEND);
      gl.useProgram(progs.density.p);
      useQuad();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, density.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 5);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindVertexArray(null);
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
        stars: uploadLayer(data.stars, false),
        bg: uploadLayer(data.bg, true)
      };
      curCount = data.count;
    }

    function cleanup() {
      dropLayers();
      dropTarget(density);
      density = null;
      if (clouds) { gl.deleteTexture(clouds); clouds = null; }
      dropTarget(scene); dropTarget(bloomA); dropTarget(bloomB); dropTarget(bgCache);
      scene = bloomA = bloomB = bgCache = null;
      if (quad) { try { gl.deleteVertexArray(quad.vao); gl.deleteBuffer(quad.vbo); } catch (e) {} quad = null; }
      if (progs) { for (const k in progs) dropProg(progs[k]); progs = null; }
    }
    try {
      progs = {
        bg: makeProg(VS_QUAD, FS_BG),
        bgBlit: makeProg(VS_QUAD, FS_BG_BLIT),
        density: makeProg(VS_QUAD, FS_DENSITY),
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
      makeClouds();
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
      if (!prepareDensity(q)) return null;
      const steps = q === 'heavy' ? 64 : q === 'medium' ? 44 : 30;
      raySteps = Math.round(steps * Math.sqrt(clamp(scale || 1, 0.4, 1)));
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
      const cosR = cam.cosRot, sinR = cam.sinRot;
      const tilt = cam.tilt, cosTilt = cam.cosTilt;
      lastCam = cam;
      frames++;
      // Начало координат диска с учётом зума варпа задаёт bh-map.js.
      const zoom = (cam.zoom > 0 && isFinite(cam.zoom)) ? cam.zoom : 1;
      const Rz = R * zoom;
      const sizeScale = clamp(R / 240, 0.72, 1.35) * (ch / H) *
        (1 + 0.10 * clamp(Math.log(Math.max(1, zoom)), 0, 1.2));
      // Направление Y в CSS противоположно направлению Y в WebGL.
      const kx = 2 * Rz / W, ky = -2 * Rz / H;
      const panX = 2 * cam.ox / W - 1, panY = 1 - 2 * cam.oy / H;

      // 1. Сцена в offscreen-таргет: фон → объём → звёзды.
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
      gl.bindTexture(gl.TEXTURE_2D, density.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, clouds);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(U(progs.glow, 'uDensity'), 0);
      gl.uniform1i(U(progs.glow, 'uClouds'), 1);
      gl.uniform1f(U(progs.glow, 'uSteps'), raySteps);
      const lod = Math.log2(density.w * 0.4 * W / (Rz * cw)) - 0.35;
      gl.uniform1f(U(progs.glow, 'uLod'), Math.max(0, 1 - raySteps / 50, lod));
      gl.uniform2f(U(progs.glow, 'uLensInv'), 1 / kx, 1 / ky);
      gl.uniform2f(U(progs.glow, 'uOff'), panX, panY);
      gl.uniform2f(U(progs.glow, 'uRot'), cosR, sinR);
      gl.uniform2f(U(progs.glow, 'uRoll'), cam.rollX, cam.rollY);
      gl.uniform1f(U(progs.glow, 'uPerspective'), cam.perspective);
      gl.uniform1f(U(progs.glow, 'uTilt'), tilt);
      gl.uniform1f(U(progs.glow, 'uCosTilt'), cosTilt);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Дальний фон: экранные звёзды.
      if (layers.bg) {
        gl.useProgram(progs.bgStars.p);
        gl.uniform1f(U(progs.bgStars, 'uSizeScale'), sizeScale);
        gl.uniform1f(U(progs.bgStars, 'uMaxPoint'), maxPoint);
        useLayer(layers.bg);
        gl.drawArrays(gl.POINTS, 0, layers.bg.count);
      }

      const PP = progs.points;
      gl.useProgram(PP.p);
      gl.uniform1i(U(PP, 'uDensity'), 0);
      gl.uniform1i(U(PP, 'uClouds'), 1);
      gl.uniform1f(U(PP, 'uTilt'), tilt);
      gl.uniform1f(U(PP, 'uCosTilt'), cosTilt);
      gl.uniform2f(U(PP, 'uScale'), kx, ky);
      gl.uniform2f(U(PP, 'uCamPan'), panX, panY);
      gl.uniform2f(U(PP, 'uRoll'), cam.rollX, cam.rollY);
      gl.uniform1f(U(PP, 'uPerspective'), cam.perspective);
      gl.uniform1f(U(PP, 'uSizeScale'), sizeScale);
      gl.uniform1f(U(PP, 'uMaxPoint'), maxPoint);

      gl.uniform2f(U(PP, 'uRot'), cosR, sinR);
      useLayer(layers.stars);
      gl.drawArrays(gl.POINTS, 0, layers.stars.count);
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
