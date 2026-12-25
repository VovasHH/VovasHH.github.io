// GLSL ES 3.00 (WebGL2) — запасной рендер: те же геодезические лучи, тонкий
// аккреционный диск с чёрнотельным свечением, доплером/гравитацией и
// самозатенением, линзированное процедурное звёздное небо (Млечный Путь,
// пыль, звёзды), фотонное кольцо, джеты и гало квазара в одном проходе
// + ACES/виньетка/зерно.
(function () {
  'use strict';

  const sceneVert = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

  const sceneFrag = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
precision highp samplerCube;
out vec4 fragColor;
in vec2 vUv;

uniform vec2 uRes;
uniform vec3 uCamPos, uCamRight, uCamUp, uCamFwd;
uniform float uTanH, uAspect;
uniform float uTime, uMass, uSpin, uDiskOuter, uDBright, uFill, uQuasar;
uniform vec4 uAux;
uniform float uFlash, uExplosion, uDust, uExposure, uGrain, uSeed, uDetail;
uniform int uSteps, uOctaves;
// Таблица шума 64³ (R16F, repeat + linear) создаётся рендерером один раз.
uniform sampler3D uNoise;
// Запечённая HDR-кубокарта неба (RGBA16F + мипы) для мобильных профилей;
// uSkyOn = 0 — аналитический skyProc (десктоп и fallback без float-FBO).
uniform samplerCube uSky;
uniform float uSkyOn;

float hash31(vec3 p) {
  vec3 q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec3 hash33(vec3 p) {
  vec3 q = fract(p * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}
// Value-noise по 3D-текстуре: та же формула с smoothstep-весами, что и по
// восьми hash31, но вместо арифметики углов — одна выборка текстуры. Координата
// (floor(p) + u + 0.5) / 64 ставит линейную интерполяцию ровно на долю u
// (центры текселей — на полшага), repeat замыкает решётку по модулю 64.
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return textureLod(uNoise, (i + u + 0.5) * (1.0 / 64.0), 0.0).r;
}
float fbm(vec3 p, int oct) {
  float amp = 0.5;
  float sum = 0.0;
  int o = clamp(oct, 1, 6);
  for (int i = 0; i < 6; i++) {
    if (i >= o) break;
    sum += amp * vnoise(p);
    p = p * 2.03 + vec3(17.3, 9.1, 33.7);
    amp *= 0.52;
  }
  return sum;
}
// Аналитический value-noise (как в main) и fbm для неба: рисунок облаков и
// пыли совпадает с main (координаты не замыкаются по модулю 64).
float vnoiseA(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}
float fbmA(vec3 p, int oct) {
  float amp = 0.5;
  float sum = 0.0;
  int o = clamp(oct, 1, 6);
  for (int i = 0; i < 6; i++) {
    if (i >= o) break;
    sum += amp * vnoiseA(p);
    p = p * 2.03 + vec3(17.3, 9.1, 33.7);
    amp *= 0.52;
  }
  return sum;
}
vec3 aces(vec3 x) {
  vec3 a = x * (2.51 * x + 0.03);
  vec3 b = x * (2.43 * x + 0.59) + 0.14;
  return clamp(a / b, 0.0, 1.0);
}
vec3 diskPalette(float t) {
  float x = clamp(t, 0.0, 2.0);
  vec3 c0 = vec3(0.50, 0.065, 0.012);
  vec3 c1 = vec3(1.20, 0.28, 0.045);
  vec3 c2 = vec3(2.05, 0.82, 0.20);
  vec3 c3 = vec3(2.75, 1.72, 0.72);
  vec3 c4 = vec3(2.95, 2.62, 1.85);
  vec3 c5 = vec3(2.45, 2.65, 2.95);
  vec3 col = mix(c0, c1, smoothstep(0.0, 0.30, x));
  col = mix(col, c2, smoothstep(0.26, 0.52, x));
  col = mix(col, c3, smoothstep(0.50, 0.76, x));
  col = mix(col, c4, smoothstep(0.76, 1.02, x));
  col = mix(col, c5, smoothstep(1.02, 1.45, x));
  return col;
}
float diskInner(float spin) {
  return max(2.8 - 1.1 * spin, 1.8);
}
float diskTempNorm(float x) {
  float xi = max(x, 1.0);
  float s = inversesqrt(xi);
  float t = s * sqrt(s) * sqrt(sqrt(max(7.0 * (1.0 - s), 0.0)));
  return t * 1.26;
}
float diskShift(vec3 p, vec3 rayDir, float rho, float spin) {
  vec3 tang = normalize(vec3(-p.z, 0.0, p.x) + vec3(0.0001, 0.0, 0.0001));
  float beta = clamp(sqrt(0.5 / max(rho - 1.0, 0.65)) * (1.0 + 0.32 * spin), 0.0, 0.64);
  float gamma = inversesqrt(1.0 - beta * beta);
  float dop = 1.0 / (gamma * (1.0 + dot(tang, rayDir) * beta));
  float grav = sqrt(max(1.0 - 1.0 / max(rho, 1.25), 0.04));
  return clamp(dop * grav, 0.30, 2.4);
}
// Тонкое фотонное кольцо: критическая кривая Шварцшильда b_c = 3√3/2 rs
// (прицельный параметр b = sqrt(h²)); доплеровский сдвиг — в точке наибольшего
// сближения луча с дырой (белеет на приближающейся стороне).
vec3 photonRing(vec3 p0, vec3 v0, float h2, float spin, float bright,
                float fill, float q, float dust, float detail) {
  float b = sqrt(max(h2, 0.0));
  float bc = 2.602 + 0.018 * spin;
  if (abs(b - bc) > 0.36) return vec3(0.0);
  bool hi = detail > 0.5;
  float tp = uAux.x;
  float w0 = 0.026 + 0.008 * tp;
  float w = hi ? w0 * 0.84 : w0;
  float db = (b - bc) / w;
  float core = exp(-db * db);
  float halo = exp(-db * db * 0.085);
  float dsub = (b - bc - 0.092) / (w * 0.52);
  float sub = exp(-dsub * dsub);
  if (core + 0.22 * halo + 0.30 * sub < 0.002) return vec3(0.0);
  vec3 vn = normalize(v0);
  float tca = -dot(p0, vn);
  vec3 pca = normalize(p0 + vn * tca + vec3(0.00001, 0.0, 0.0));
  vec3 vca = normalize(cross(cross(p0, vn), pca) + vec3(0.0, 0.00001, 0.0));
  vec3 tang = normalize(cross(vec3(0.0, 1.0, 0.0), pca) + vec3(0.00001, 0.0, 0.00001));
  float beta = clamp(1.0 * (1.0 + 0.32 * spin), 0.0, 0.64);
  float gam = inversesqrt(1.0 - beta * beta);
  float dop = 1.0 / (gam * (1.0 + dot(tang, vca) * beta));
  float freq = clamp(dop * 0.86, 0.38, 2.3);
  float tc = 1.10 * tp * pow(freq, 0.72) * (1.0 + 0.05 * q);
  vec3 col0 = diskPalette(tc);
  vec3 col = mix(col0, col0 * vec3(0.84, 0.93, 1.16), q);
  float intenK = 0.66 + 0.28 * fill + 0.07 * q;
  float hotK = tp * (1.0 + 0.15 * q);
  float dk = clamp(dust, 0.2, 2.0);
  float ringK = 0.26 + 0.10 * dk;
  float emis = 0.46 * bright * intenK * hotK * pow(freq, 1.85) * ringK;
  float shape = core * 1.30 + halo * 0.14 + sub * 0.34;
  if (hi) {
    // ПК: второе субкольцо (n = 2) и лёгкая азимутальная неоднородность.
    float dsub2 = (b - bc - 0.185) / (w * 0.40);
    float sub2 = exp(-dsub2 * dsub2);
    float ang = atan(pca.z, pca.x);
    float hot = 1.0 + 0.11 * sin(ang * 2.0 + 0.6) + 0.05 * sin(ang * 5.0 - 1.1);
    shape = (core * 1.42 + halo * 0.13 + sub * 0.36 + sub2 * 0.17) * hot;
  }
  return col * emis * shape;
}
// Звёзды в ячейках сетки: у каждой звезды своя яркость (степенное
// распределение — много слабых, мало ярких), радиус, цвет по температуре
// (голубовато-белые → белые → жёлтые → оранжевые → красноватые) и мягкий
// ореол у редких ярких «героев».
vec3 starField(vec2 uv, float density, float seed, float sizeK) {
  vec2 base = floor(uv);
  vec2 fuv = fract(uv);
  vec3 acc = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int k = -1; k <= 1; k++) {
      vec2 cell = base + vec2(float(k), float(j));
      vec3 h = hash33(vec3(cell, seed));
      if (h.x > density) continue;
      vec2 center = vec2(float(k) + 0.5, float(j) + 0.5) + (h.yz - 0.5) * 0.66;
      float d = length(fuv - center);
      float rad = (0.013 + 0.027 * h.y * h.y) * sizeK;
      float dd = d * d;
      float rr = rad * rad;
      float core = exp(-dd / rr);
      float hero = smoothstep(0.84, 0.995, h.z);
      float hz2 = h.z * h.z;
      float bright = hz2 * h.z * 2.8 + 0.12;
      float glow = 0.055 * exp(-dd / (rr * 5.0));
      float t = fract(h.y * 5.17 + h.z * 3.71 + seed * 0.137);
      vec3 tint = mix(vec3(0.64, 0.77, 1.00), vec3(0.93, 0.95, 1.00), smoothstep(0.00, 0.28, t));
      tint = mix(tint, vec3(1.00, 0.92, 0.78), smoothstep(0.28, 0.58, t));
      tint = mix(tint, vec3(1.00, 0.74, 0.52), smoothstep(0.58, 0.84, t));
      tint = mix(tint, vec3(1.00, 0.58, 0.40), smoothstep(0.84, 1.00, t));
      acc += tint * (core * (0.76 + 0.24 * core) + glow * (1.0 + 1.6 * hero)) * bright;
      acc += tint * hero * 0.30 * exp(-dd / (rr * 22.0));
    }
  }
  return acc;
}
vec3 starLayer(vec2 starUV, float scale, float density, float seed, float sizeK) {
  return starField(starUV * scale, density, seed, sizeK);
}
// Далёкая галактика: крошечный наклонный эллипс со слабым ядром в стороне от
// центра c; axis задаёт плоскость диска (перпендикулярен c), ratio — сжатие.
float galaxyGlow(vec3 dir, vec3 c, vec3 axis, float ratio, float size, float tilt) {
  vec3 t1 = normalize(cross(axis, c));
  vec3 t2 = cross(c, t1);
  float f0 = dot(dir, c);
  float ok = step(0.05, f0);
  float f = max(f0, 0.05);
  vec2 uv = vec2(dot(dir, t1), dot(dir, t2)) / f;
  float ct = cos(tilt), st = sin(tilt);
  uv = vec2(uv.x * ct - uv.y * st, uv.x * st + uv.y * ct);
  float rr = (uv.x * uv.x) / (size * size) + (uv.y * uv.y) / (size * size * ratio * ratio);
  return ok * (exp(-rr * 2.2) + 0.9 * exp(-rr * 12.0));
}
// Процедурное небо: тёмный холодный фон, наклонная полоса Млечного Пути с
// облаками, тёплым балджем в центре Галактики, тёмными пылевыми разломами,
// розовыми областями HII, слоями звёзд по цвету/яркости, парой шаровых
// скоплений и далёких галактик. Всё в мировых координатах: небо закреплено в
// мире и плавно плывёт при вращении камеры вокруг ЧД. oct/detail управляют
// числом октав шума и мелких слоёв (на слабых устройствах дешевле).
vec3 skyProc(vec3 dir, int oct, float detail) {
  vec3 col = vec3(0.00055, 0.00075, 0.0020);
  // Координаты звёздных слоёв общие для всех слоёв: один atan/asin/cos.
  float starLon = atan(dir.x, dir.z);
  float starLat = asin(clamp(dir.y, -1.0, 1.0));
  vec2 starUV = vec2(starLon * max(cos(starLat), 0.14), starLat);
  // Галактический базис: gc — направление на центр Галактики (в кадре по
  // умолчанию левее и выше ЧД), gn — полюс, gx — вдоль плоскости диска.
  vec3 gc = normalize(vec3(-0.674, -0.094, -0.733));
  vec3 gn = normalize(vec3(0.34, 0.84, -0.42));
  vec3 gx = normalize(cross(gn, gc));
  float h = clamp(dot(dir, gn), -1.0, 1.0);
  float lat2 = h * h;
  float dc = dot(dir, gc);
  float dx = dot(dir, gx);
  float lon = atan(dx, dc);
  float latb = asin(h);
  vec3 gp = vec3(dc, h, dx);
  float disc = exp(-lat2 / 0.020);
  float halo = exp(-lat2 / 0.085);
  // Балдж в центре Галактики (l = 0, b = 0), вытянут вдоль плоскости:
  // компактное яркое ядро (~3°), тёплый балдж (~8°) и слабое широкое гало.
  float bx = lon * sqrt(max(1.0 - lat2, 0.0)) * 0.82;
  float by = latb * 1.25;
  float bd2 = bx * bx + by * by;
  float bulge = exp(-bd2 / (2.0 * 0.125 * 0.125));
  float bcore = exp(-bd2 / (2.0 * 0.048 * 0.048));
  float bwide = exp(-bd2 / (2.0 * 0.34 * 0.34));
  // Анизотропный шум: по широте сжатее, чем вдоль плоскости, — облака и
  // пылевые прожилки вытягиваются вдоль галактического диска.
  vec3 q1 = vec3(gp.x, gp.y * 1.9, gp.z);
  vec3 q2 = vec3(gp.x, gp.y * 2.8, gp.z);
  float n1 = fbmA(q1 * 2.5 + vec3(3.1, 1.7, 0.4), oct);
  float n2 = fbmA(q1 * 5.3 + vec3(0.0, 5.2, 1.3), max(oct - 1, 1));
  float n3 = fbmA(q2 * 6.6 + vec3(1.9, 0.3, 4.1), max(oct - 2, 2));
  float rift = smoothstep(0.43, 0.63, n3) * exp(-lat2 / 0.013);
  float riftCore = smoothstep(0.40, 0.62, 0.55 * n2 + 0.45 * n3) * exp(-lat2 / 0.007);
  float riftFine = 0.0;
  if (detail > 0.5) {
    float n4 = fbmA(q2 * 12.4 + vec3(4.3, 2.1, 7.7), max(oct - 3, 2));
    riftFine = smoothstep(0.46, 0.66, n4) * exp(-lat2 / 0.008);
  }
  float dustK = (1.0 - 0.86 * rift) * (1.0 - 0.42 * riftCore) * (1.0 - 0.62 * riftFine);
  float dust2 = (1.0 - 0.70 * rift) * (1.0 - 0.62 * riftFine);
  // Облака Млечного Пути: холодные снаружи, тёплые и плотнее к балджу.
  float clouds = smoothstep(0.26, 0.78, 0.60 * n1 + 0.40 * n2);
  float cloud = disc * (0.22 + 0.95 * clouds);
  float warm = clamp(bcore * 1.20 + bulge * 0.35 + 0.18 * n2, 0.0, 1.0);
  vec3 mwCol = mix(vec3(0.14, 0.19, 0.36), vec3(0.60, 0.48, 0.33), warm);
  col += mwCol * cloud * dustK * (0.32 + 0.18 * bulge);
  col += vec3(0.06, 0.09, 0.19) * halo * (0.25 + 0.75 * n1) * 0.16;
  // Тёплый балдж/ядро с неоднородной фактурой и пылевыми полосами поверх.
  float tex = 0.55 + 0.75 * (0.55 * n1 + 0.45 * n2);
  vec3 bulgeCol = vec3(1.50, 0.84, 0.42) * (bulge * 0.30 + bcore * 0.58 + bwide * 0.022) * tex;
  bulgeCol *= (1.0 - 0.72 * rift) * (1.0 - 0.50 * riftCore) * (1.0 - 0.45 * riftFine);
  col += bulgeCol;
  // Розоватая дымка областей HII вдоль диска.
  float hii = smoothstep(0.55, 0.70, 0.55 * n2 + 0.45 * n3) * smoothstep(0.30, 0.72, n1) * disc * dust2;
  col += vec3(0.85, 0.28, 0.30) * hii * (0.060 + 0.040 * bulge);
  // Тёплая пылевая подсветка у плоскости.
  col += vec3(0.26, 0.14, 0.22) * exp(-lat2 / 0.012) * smoothstep(0.42, 0.85, n2) * dust2 * 0.075;
  // Звёзды: россыпь по всему небу + сгущение к диску (и меньше в пылевых
  // разломах), разные масштабы, яркости и цвета.
  float starBand = disc * (1.0 - 0.60 * rift) * (1.0 - 0.35 * riftCore);
  col += starLayer(starUV, 9.0, 0.19, 1.0, 0.92) * 1.18;
  col += starLayer(starUV, 23.0, 0.13, 7.0, 1.10) * 0.86;
  col += starLayer(starUV, 51.0, 0.075, 13.0, 1.32) * 0.58;
  col += starLayer(starUV, 37.0, 0.15, 29.0, 1.12) * (0.10 + 3.1 * starBand) * 0.62;
  if (detail > 0.5) {
    col += starLayer(starUV, 71.0, 0.10, 41.0, 1.12) * (0.12 + 2.2 * starBand) * 0.46;
  }
  // Пара шаровых скоплений в гало Галактики.
  float d1 = acos(clamp(dot(dir, normalize(vec3(0.054, 0.140, -0.988))), -1.0, 1.0));
  float d2 = acos(clamp(dot(dir, normalize(vec3(-0.713, -0.520, -0.478))), -1.0, 1.0));
  float u1 = d1 / 0.0055, v1 = d1 / 0.0150;
  float u2 = d2 / 0.0065, v2 = d2 / 0.0180;
  float gran = 0.55 + 0.45 * (0.55 * n2 + 0.45 * n3);
  col += vec3(0.95, 0.86, 0.70) * (exp(-u1 * u1) * 0.090 + exp(-v1 * v1) * 0.022 +
                                  exp(-u2 * u2) * 0.075 + exp(-v2 * v2) * 0.018) * gran;
  // Две далёкие слабые галактики в тёмных углах кадра по умолчанию.
  vec3 ga1 = normalize(vec3(0.164, -0.435, -0.883));
  vec3 ga2 = normalize(vec3(0.206, -0.114, -0.973));
  col += vec3(0.80, 0.84, 1.00) * galaxyGlow(dir, ga1, vec3(0.0, 1.0, 0.2), 0.36, 0.020, 0.85) * 0.050;
  col += vec3(0.95, 0.86, 0.76) * galaxyGlow(dir, ga2, vec3(0.3, 1.0, 0.0), 0.42, 0.013, -0.50) * 0.040;
  return col;
}
// Турбулентность диска живёт ограниченное время. Два поколения со сдвигом по
// фазе плавно сменяют друг друга, поэтому дифференциальное кеплеровское
// вращение не накапливает закрутку: «пышные» волокна и сгустки сохраняются на
// любой длительности, а смена поколения в точке совпадения лагов не даёт скачка.
// Крупные сгустки и кольца живут дольше, тонкие волокна и зерно — меньше,
// чтобы на середине цикла смешение слоёв не съедало мелкую фактуру.
const float TURB_LIFE_SLOW = 6.0;
const float TURB_LIFE_FAST = 1.5;
const float TAU = 6.283185307;
struct DiskLayer {
  float lane;
  float turb;
  float ringHi;
  float ringLo;
  float spArm;
  float n1;
  float n2;
};
struct DiskFast {
  float fiber;
  float fiber2;
  float grain;
  float knot;
};
// Крупный масштаб: турбулентные сгустки, кольца и спиральные волны.
// Координаты уже повёрнуты на ограниченный лаг, поэтому рисунок не вырождается
// в параллельные полосы. Абсолютное время даёт только равномерное «кипение»
// (сдвиг в пространстве шума), без дифференциального сдвига.
DiskLayer diskLayer(float rx, float rz, float rho, float time, int oct, float detail) {
  float cph = rx / rho;
  float sph = rz / rho;
  float n1 = fbm(vec3(rx * 0.70, rho * 0.50, rz * 0.70) + vec3(1.7, 3.1, 0.4) + vec3(time * 0.030, time * 0.018, -time * 0.036), oct);
  float n2 = fbm(vec3(cph * 1.65 + 2.3, rho * 3.05 + (n1 - 0.5) * 1.7, sph * 1.65 - 1.1) + vec3(time * 0.041, time * 0.023, -time * 0.035), max(oct - 1, 1));
  float lane = smoothstep(0.36, 0.68, n2);
  float turb = smoothstep(0.22, 0.80, n1);
  float ringPh = rho * 9.2 + (n1 - 0.5) * 4.4 + 1.1 * sin(cph * 2.0 + sph * 2.0 + rho * 3.1);
  float rings = 0.5 + 0.5 * sin(ringPh);
  float ringHi = smoothstep(0.58, 0.96, rings);
  float ringLo = 1.0 - smoothstep(0.04, 0.42, rings);
  float spArm = 0.0;
  if (detail > 0.5) {
    // ПК: закрученные двухрукавные спиральные волны плотности.
    float spA = 3.6 * log(rho) + 1.8 * (n1 - 0.5) + 0.5 * sin(rho * 1.9);
    float spiral = 0.5 + 0.5 * (2.0 * cph * sph * cos(spA) + (cph * cph - sph * sph) * sin(spA));
    spArm = smoothstep(0.50, 0.94, spiral);
  }
  return DiskLayer(lane, turb, ringHi, ringLo, spArm, n1, n2);
}
// Мелкий масштаб: тонкие волокна, второй слой волокон и зерно. Смещение
// варпа берётся из уже смешанных крупных полей n1/n2, поэтому фактура остаётся
// связной, а собственное вращение волокон ограничено коротким циклом.
DiskFast diskFast(float rx, float rz, float rho, float n1, float n2, float time, float detail) {
  float cph = rx / rho;
  float sph = rz / rho;
  float fib = vnoise(vec3(cph * 5.2 + (n2 - 0.5) * 2.2, rho * 7.8 + (n1 - 0.5) * 1.8, sph * 5.2 + 0.9) + vec3(0.0, time * 0.012, 0.0));
  float fiber = smoothstep(0.54, 0.86, fib);
  float grain = vnoise(vec3(rx * 4.3, rho * 6.1, rz * 4.3) + vec3(0.0, time * 0.015, 0.0));
  float fiber2 = 0.0;
  if (detail > 0.5) {
    float fib2 = vnoise(vec3(cph * 9.6 + (n2 - 0.5) * 3.0, rho * 13.2 + (n1 - 0.5) * 2.4, sph * 9.6 - 1.7) + vec3(0.0, time * 0.02, 0.0));
    fiber2 = smoothstep(0.58, 0.88, fib2);
  }
  return DiskFast(fiber, fiber2, grain, smoothstep(0.60, 0.86, fib));
}
vec4 diskSample(vec3 p, float rho, vec3 rayDir, float time, float spin, float diskOuter,
                float bright, float fill, float q, int oct, float dust, float detail) {
  float rin = uAux.y;
  if (rho < rin || rho > diskOuter) return vec4(0.0);
  float x = rho / rin;
  float tn = diskTempNorm(x);
  if (tn < 0.002) return vec4(0.0);
  float rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);

  // Общее жёсткое вращение (omRef) непрерывно увлекает весь рисунок, а
  // ограниченный лаг остаётся только у дифференциальной части (om - omRef):
  // она не успевает намотать бесконечные параллельные полосы.
  float isr = inversesqrt(rho);
  float om = 0.70710678 * isr * isr * isr * (1.0 + 0.35 * spin);
  float omRef = uAux.z;
  float dom = om - omRef;
  float gPhase = uAux.w;

  // Крупный масштаб (цикл TURB_LIFE_SLOW).
  float phS = fract(time / TURB_LIFE_SLOW);
  float lagSA = phS * TURB_LIFE_SLOW;
  float lagSB = (phS - 1.0) * TURB_LIFE_SLOW;
  float wSB = phS * phS * (3.0 - 2.0 * phS);
  float wSA = 1.0 - wSB;
  float angSA = -(gPhase + dom * lagSA);
  float caSA = cos(angSA);
  float saSA = sin(angSA);
  float angSB = -(gPhase + dom * lagSB);
  float caSB = cos(angSB);
  float saSB = sin(angSB);
  // У стыка поколений вес одного из них близок к нулю: при |вес| < 0.004
  // второе поколение не считаем (вклад в шум меньше 0.4% — не виден).
  DiskLayer la;
  DiskLayer lb;
  if (wSA < 0.004) {
    lb = diskLayer(p.x * caSB - p.z * saSB, p.x * saSB + p.z * caSB, rho, time, oct, detail);
    la = lb;
  } else if (wSB < 0.004) {
    la = diskLayer(p.x * caSA - p.z * saSA, p.x * saSA + p.z * caSA, rho, time, oct, detail);
    lb = la;
  } else {
    la = diskLayer(p.x * caSA - p.z * saSA, p.x * saSA + p.z * caSA, rho, time, oct, detail);
    lb = diskLayer(p.x * caSB - p.z * saSB, p.x * saSB + p.z * caSB, rho, time, oct, detail);
  }

  float lane = wSA * la.lane + wSB * lb.lane;
  float turb = wSA * la.turb + wSB * lb.turb;
  float ringHi = wSA * la.ringHi + wSB * lb.ringHi;
  float ringLo = wSA * la.ringLo + wSB * lb.ringLo;
  float n1m = wSA * la.n1 + wSB * lb.n1;
  float n2m = wSA * la.n2 + wSB * lb.n2;

  // Мелкий масштаб (короткий цикл TURB_LIFE_FAST).
  float phF = fract(time / TURB_LIFE_FAST);
  float lagFA = phF * TURB_LIFE_FAST;
  float lagFB = (phF - 1.0) * TURB_LIFE_FAST;
  float wFB = phF * phF * (3.0 - 2.0 * phF);
  float wFA = 1.0 - wFB;
  float angFA = -(gPhase + dom * lagFA);
  float caFA = cos(angFA);
  float saFA = sin(angFA);
  float angFB = -(gPhase + dom * lagFB);
  float caFB = cos(angFB);
  float saFB = sin(angFB);
  DiskFast fa;
  DiskFast fb;
  if (wFA < 0.004) {
    fb = diskFast(p.x * caFB - p.z * saFB, p.x * saFB + p.z * caFB, rho, n1m, n2m, time, detail);
    fa = fb;
  } else if (wFB < 0.004) {
    fa = diskFast(p.x * caFA - p.z * saFA, p.x * saFA + p.z * caFA, rho, n1m, n2m, time, detail);
    fb = fa;
  } else {
    fa = diskFast(p.x * caFA - p.z * saFA, p.x * saFA + p.z * caFA, rho, n1m, n2m, time, detail);
    fb = diskFast(p.x * caFB - p.z * saFB, p.x * saFB + p.z * caFB, rho, n1m, n2m, time, detail);
  }

  float fiber = wFA * fa.fiber + wFB * fb.fiber;
  float grain = wFA * fa.grain + wFB * fb.grain;
  float knotS = wFA * fa.knot + wFB * fb.knot;

  float tex = 0.27 + 0.62 * lane + 0.56 * (turb - 0.5) + 0.24 * ringHi - 0.14 * ringLo + 0.26 * fiber;
  float fiber2 = 0.0;
  float spArm = 0.0;
  if (detail > 0.5) {
    fiber2 = wFA * fa.fiber2 + wFB * fb.fiber2;
    spArm = wSA * la.spArm + wSB * lb.spArm;
    tex = tex * (0.90 + 0.16 * spArm + 0.22 * fiber2) + 0.12 * spArm + 0.16 * fiber2;
  }
  tex = max(tex, 0.04) * (0.85 + 0.28 * grain);

  float dk = clamp(dust, 0.2, 2.0);
  float radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  float tauK = 2.9;
  if (detail > 0.5) tauK = 2.9 * (1.14 + 0.10 * spArm);
  float tau = tauK * (0.30 + 0.70 * dk) * tex * radial * pow(rin / rho, 0.35);
  float alphaE = 1.0 - exp(-tau);
  if (alphaE < 0.003) return vec4(0.0);
  // Тёмные пылевые прожилки вдоль колец: поглощают свет, не добавляя свечения.
  float vein = smoothstep(0.42, 0.90, ringLo) * (0.40 + 0.60 * (1.0 - smoothstep(0.28, 0.64, lane))) * (0.60 + 0.40 * (1.0 - fiber));
  float tauD = 1.15 * (0.55 + 0.45 * dk) * vein * radial * (1.0 - 0.45 * rn);
  float alpha = 1.0 - exp(-(tau + tauD));

  float freq = diskShift(p, rayDir, rho, spin);
  float tp = uAux.x;
  float tc0 = tn * tp * pow(freq, 0.72) * (1.0 + 0.05 * q);
  float kk = (x - 1.16) / 0.40;
  float knots = knotS * exp(-kk * kk);
  float tc = tc0 + 0.10 * knots;
  float emisMod = 0.80 + 0.34 * turb + 0.26 * fiber + 0.08 * ringHi;
  if (detail > 0.5) {
    tc += 0.07 * fiber2 * (1.0 - smoothstep(1.0, 2.6, x)) + 0.04 * spArm * (1.0 - smoothstep(0.9, 2.2, x));
    emisMod = 0.76 + 0.34 * turb + 0.20 * fiber + 0.08 * ringHi + 0.22 * fiber2 + 0.20 * spArm;
  }
  // Реализм: контрастные горячие сгустки в волокнах и тёмные прожилки в зазорах.
  float clumpSeed = 0.55 * turb + 0.32 * lane + 0.20 * fiber + 0.10 * ringHi;
  float clump = smoothstep(0.50, 0.82, clumpSeed) * (0.35 + 0.65 * smoothstep(0.02, 0.30, rn)) * (1.0 - smoothstep(0.55, 0.95, rn)) * (1.0 - 0.75 * vein);
  tc = tc * (1.0 - 0.09 * vein) + 0.08 * clump;
  emisMod = emisMod * (1.0 - 0.34 * vein) + 0.28 * clump;
  // Квазар: внутренний край диска горячее и синее.
  tc += 0.16 * q * (1.0 - smoothstep(1.0, 2.4, x));
  vec3 col0 = diskPalette(tc);
  vec3 col = mix(col0, col0 * vec3(0.84, 0.93, 1.16), q);
  float intenK = 0.66 + 0.28 * fill + 0.07 * q;
  float hotK = tp * (1.0 + 0.15 * q);
  float ik = (x - 1.08) / 0.13;
  float isco = 1.0 + 0.46 * exp(-ik * ik);
  float radE = tn * tn * sqrt(tn) + 0.14 * tn;
  float emis = 0.40 * bright * intenK * hotK * radE * pow(freq, 1.55) * (isco + 0.60 * knots) * emisMod;
  return vec4(col * emis * alphaE, alpha);
}
// Плотность мягкой атмосферы над диском для одного поколения турбулентности.
float diskGlowDens(vec3 p, float rho, float ang, float time, float hot, float detail) {
  float ca = cos(ang);
  float sa = sin(ang);
  float rx = p.x * ca - p.z * sa;
  float rz = p.x * sa + p.z * ca;
  float cph = rx / rho;
  float sph = rz / rho;
  float nz = vnoise(vec3(rx * 0.95, rho * 1.35 + time * 0.02, rz * 0.95));
  float band = 0.55 + 0.45 * sin(rho * 5.2 + 2.2 * cph + 1.8 * sph + 2.4 * nz);
  float dens = smoothstep(0.15, 0.85, band) * (0.45 + 0.55 * nz) * (0.84 + 0.16 * sin(rho * 8.3 + 2.0 * sph - 1.4 * cph + 3.0 * nz));
  // Мягкие вихревые слои: широкие закрученные волны плотности в атмосфере.
  float swirl = 0.5 + 0.5 * sin(rho * 2.7 - 1.5 * cph + 2.1 * sph + 1.8 * nz + 0.9 * sin(rho * 1.6 + 2.0 * cph));
  dens *= 0.82 + 0.34 * smoothstep(0.22, 0.88, swirl);
  if (detail > 0.5) {
    float band2 = 0.5 + 0.5 * sin(rho * 15.5 + 3.1 * cph - 2.4 * sph + 4.0 * nz + 0.8 * sin(rho * 21.0 - 3.0 * cph));
    dens *= (0.82 + 0.30 * smoothstep(0.30, 0.85, band2)) * (1.0 + 0.12 * hot);
  }
  return dens;
}
vec3 diskGlow(vec3 p, float rho, vec3 rayDir, float time, float spin, float diskOuter,
              float bright, float fill, float q, int oct, float dust, float detail) {
  float rin = uAux.y;
  if (rho < rin || rho > diskOuter) return vec3(0.0);
  float hA = 0.032 + 0.013 * rho;
  float yk = p.y / hA;
  if (abs(yk) > 3.0) return vec3(0.0);
  float x = rho / rin;
  float tn = diskTempNorm(x);
  if (tn < 0.002) return vec3(0.0);
  float rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);
  float radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  float isr = inversesqrt(rho);
  float om = 0.70710678 * isr * isr * isr * (1.0 + 0.35 * spin);
  float omRef = uAux.z;
  float dom = om - omRef;
  float gPhase = uAux.w;
  float ph = fract(time / TURB_LIFE_SLOW);
  float lagA = ph * TURB_LIFE_SLOW;
  float lagB = (ph - 1.0) * TURB_LIFE_SLOW;
  float wB = ph * ph * (3.0 - 2.0 * ph);
  float hx = (x - 1.12) / 0.30;
  float hot = exp(-hx * hx);
  float dens;
  if (wB < 0.004) {
    dens = diskGlowDens(p, rho, -(gPhase + dom * lagA), time, hot, detail);
  } else if (wB > 0.996) {
    dens = diskGlowDens(p, rho, -(gPhase + dom * lagB), time, hot, detail);
  } else {
    dens = (1.0 - wB) * diskGlowDens(p, rho, -(gPhase + dom * lagA), time, hot, detail)
         + wB * diskGlowDens(p, rho, -(gPhase + dom * lagB), time, hot, detail);
  }
  float freq = diskShift(p, rayDir, rho, spin);
  float tp = uAux.x;
  float tc = tn * tp * pow(freq, 0.72) * (1.0 + 0.05 * q);
  vec3 col0 = diskPalette(tc);
  vec3 col = mix(col0, col0 * vec3(0.84, 0.93, 1.16), q);
  float intenK = 0.66 + 0.28 * fill + 0.07 * q;
  float hotK = tp * (1.0 + 0.15 * q);
  float radE = tn * tn * sqrt(tn) + 0.14 * tn;
  float emis = 0.38 * bright * intenK * hotK * radE * pow(freq, 1.55);
  float dk = clamp(dust, 0.2, 2.0);
  float glowK = 0.34 + 0.12 * dk;
  if (detail > 0.5) {
    glowK *= 1.0 + 0.60 * hot;
  }
  return col * emis * radial * dens * exp(-yk * yk) * glowK;
}
// Релятивистские джеты квазара вдоль оси вращения (ось Y): узкий яркий
// позвоночник, мягкая оболочка с винтовыми волокнами, бегущие наружу сгустки-
// узлы (knots) и холодный фиолетово-голубой край. Интенсивность ∝ q.
vec3 jetSample(vec3 p, float rho, float time, float q) {
  if (q <= 0.002) return vec3(0.0);
  float ay = abs(p.y);
  if (ay < 0.75 || ay > 30.0) return vec3(0.0);
  float w = 0.105 + 0.072 * (ay - 0.75);
  float rc = rho / w;
  if (rc > 3.6) return vec3(0.0);
  float ang = atan(p.z, p.x);
  float flow = ay - 0.9 * time;
  float n1 = vnoise(vec3(p.x * 0.85, flow * 0.62, p.z * 0.85) + vec3(0.0, 11.3, 4.7));
  float n2 = vnoise(vec3(p.x * 2.1, flow * 1.35, p.z * 2.1) + vec3(5.2, 1.7, 9.1));
  float helix = ang * 2.0 + ay * 0.85 - time * 2.5 + 2.0 * n1;
  float strand = max(0.5 + 0.5 * sin(helix), 0.0);
  float filament = strand * strand * strand;
  float spine = exp(-rc * rc * 2.6);
  float sheath = exp(-rc * rc * 0.72);
  float dr = rc - 0.68;
  float limb = exp(-dr * dr * 5.5);
  float knotPh = ay * 1.05 - time * 1.25 + 1.5 * (n1 - 0.5);
  float knotS = max(0.5 + 0.5 * sin(knotPh), 0.0);
  float knotS2 = knotS * knotS;
  float knots = knotS2 * knotS2 * knotS2 * (0.4 + 0.6 * n2);
  float onset = smoothstep(0.75, 2.3, ay);
  float fall = exp(-ay * 0.11) * (1.0 - smoothstep(19.0, 30.0, ay));
  float inten = (spine * (0.82 + 0.30 * n1) + sheath * (0.22 + 0.20 * filament) +
    limb * 0.28 * filament + knots * (spine * 1.0 + sheath * 0.38)) * onset * fall;
  vec3 hotC = vec3(0.74, 0.86, 1.0);
  vec3 coldC = vec3(0.20, 0.40, 1.0);
  vec3 edgeC = vec3(0.44, 0.36, 1.0);
  vec3 col = mix(coldC, hotC, clamp(spine * 0.68 + knots * 0.45 + 0.08, 0.0, 1.0));
  col = mix(col, edgeC, clamp((rc - 0.55) * 0.6, 0.0, 0.55) * (1.0 - spine));
  return col * inten * q * 2.10;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uCamFwd + uCamRight * (ndc.x * uAspect * uTanH) + uCamUp * (ndc.y * uTanH));
  vec3 p = uCamPos;
  vec3 v = rd;
  vec3 L = cross(p, v);
  float h2 = dot(L, L);
  vec3 col = vec3(0.0);
  float trans = 1.0;
  bool captured = false;
  float shockR = 2.0 + uExplosion * 26.0;

  for (int i = 0; i < 320; i++) {
    if (i >= uSteps) break;
    float r2 = dot(p, p);
    float invR = inversesqrt(r2);
    float r = r2 * invR;
    if (r < 1.02) { captured = true; break; }
    if (r > 84.0 && dot(p, v) > 0.0) break;

    float dl = clamp(0.10 * r + 0.03, 0.05, 1.6 + 0.07 * max(r - 24.0, 0.0));
    if (r < 4.0) dl = min(dl, 0.05 + 0.035 * r);
    if (r < uDiskOuter + 2.0 && abs(p.y) < 2.0) dl = min(dl, 0.14 + 0.016 * r);
    if (uQuasar > 0.01 && abs(p.y) > 0.7 && abs(p.y) < 30.0 && length(p.xz) < 1.2 + 0.26 * abs(p.y)) {
      dl = min(dl, 0.28 + 0.024 * abs(p.y));
    }
    if (uExplosion > 0.001 && abs(r - shockR) < 1.6) dl = min(dl, 0.2);

    // Мягкое утолщение диска: слабое свечение атмосферы над плоскостью.
    if (abs(p.y) < 0.75) {
      float rhoA = length(p.xz);
      if (rhoA > 1.8 && rhoA < uDiskOuter) {
        float hA = 0.032 + 0.013 * rhoA;
        if (abs(p.y) < hA * 3.0) {
          dl = min(dl, max(hA * 0.6, 0.035));
          col += diskGlow(p, rhoA, normalize(v), uTime, uSpin, uDiskOuter, uDBright, uFill, uQuasar, uOctaves, uDust, uDetail) * dl * trans;
        }
      }
    }

    // Тонкий диск: аналитическое пересечение плоскости y = 0 на этом шаге.
    if (v.y * v.y > 1e-10) {
      float tc = -p.y / v.y;
      if (tc >= 0.0 && tc <= dl) {
        vec3 pc = p + v * tc;
        float rhoC = length(pc.xz);
        if (rhoC < uDiskOuter && rhoC > 1.0) {
          vec4 dsk = diskSample(pc, rhoC, normalize(v), uTime, uSpin, uDiskOuter, uDBright, uFill, uQuasar, uOctaves, uDust, uDetail);
          col += dsk.rgb * trans;
          trans *= 1.0 - dsk.a;
        }
      }
    }

    vec3 emit = vec3(0.0);
    if (uQuasar > 0.002) {
      float rhoP = length(p.xz);
      emit = jetSample(p, rhoP, uTime, uQuasar) * dl;
      // Горячая голубая корона у горизонта и подсветка полярной воронки.
      float q2 = uQuasar * uQuasar;
      float halo = exp(-r * 0.50) * 0.024 + exp(-r * 1.25) * 0.078;
      float polar = exp(-rhoP * rhoP * 0.9) * exp(-abs(p.y) * 0.55) * smoothstep(0.7, 1.7, abs(p.y));
      emit += vec3(0.50, 0.72, 1.0) * halo * uQuasar * dl;
      emit += vec3(0.62, 0.80, 1.0) * (polar * 0.09) * q2 * dl;
    }
    if (uExplosion > 0.001) {
      float shell = exp(-abs(r - shockR) * 5.0) * (1.0 - smoothstep(0.7, 1.0, uExplosion));
      emit += vec3(0.55, 0.76, 1.0) * shell * (0.35 + 0.65 * uQuasar) * 0.2 * dl;
    }
    col += emit * trans;
    if (trans < 0.003) break;

    float invR2 = invR * invR;
    vec3 a = -1.5 * h2 * p * (invR2 * invR2 * invR);
    v += a * dl;
    v += vec3(p.z, 0.0, -p.x) * (uSpin * 0.10 * dl / (r2 * r + 0.6));
    p += v * dl;
  }
  // Небо: запечённая HDR-кубокарта (мобильные профили) или аналитический skyProc
  // (десктоп и fallback); считаем только для лучей, где небо ещё заметно.
  if (!captured && trans > 0.0005) {
    vec3 skyDir = normalize(v);
    vec3 skyCol;
    if (uSkyOn > 0.5) {
      skyCol = texture(uSky, skyDir).rgb;
    } else {
      skyCol = skyProc(skyDir, uOctaves, uDetail);
    }
    col += skyCol * trans;
  }
  if (trans > 0.003) {
    col += photonRing(uCamPos, rd, h2, uSpin, uDBright, uFill, uQuasar, uDust, uDetail) * trans;
  }

  col *= uExposure * (1.0 + uFlash * 0.55);
  col += vec3(0.55, 0.7, 1.0) * uFlash * 0.2;
  col = aces(col);
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  vec2 cc = vUv - 0.5;
  float vd = length(vec2(cc.x * uAspect, cc.y));
  float vig = 1.0 - smoothstep(0.38, 1.08, vd);
  col *= mix(0.66, 1.0, vig);
  // Устойчивый хеш зерна: sin-хеш при больших uTime терял точность на GPU
  // и превращал шум в полосы; seed ограничен, координаты — пиксели канваса.
  float seed = floor(fract(uTime * 0.137 + 0.37) * 4096.0);
  float gn = hash31(vec3(gl_FragCoord.xy, seed)) - 0.5;
  col += vec3(gn * uGrain);
  col = mix(col, vec3(0.93, 0.96, 1.0), clamp((uFlash - 0.78) * 3.2, 0.0, 1.0));
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

  // Запекание неба: аналитическая формула main в 6 граней HDR-кубокарты.
  const bakeVert = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

  const bakeFrag = `#version 300 es
precision highp float;
precision highp int;
out vec4 fragColor;
in vec2 vUv;
// uBake: x = октавы, y = detail, z = грань (+X,-X,+Y,-Y,+Z,-Z).
uniform vec3 uBake;
float hash31(vec3 p) {
  vec3 q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec3 hash33(vec3 p) {
  vec3 q = fract(p * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}
float fbm(vec3 p, int oct) {
  float amp = 0.5;
  float sum = 0.0;
  int o = clamp(oct, 1, 6);
  for (int i = 0; i < 6; i++) {
    if (i >= o) break;
    sum += amp * vnoise(p);
    p = p * 2.03 + vec3(17.3, 9.1, 33.7);
    amp *= 0.52;
  }
  return sum;
}

// Звёзды в ячейках сетки: у каждой звезды своя яркость (степенное
// распределение — много слабых, мало ярких), радиус, цвет по температуре
// (голубовато-белые → белые → жёлтые → оранжевые → красноватые) и мягкий
// ореол у редких ярких «героев».
vec3 starField(vec2 uv, float density, float seed, float sizeK) {
  vec2 base = floor(uv);
  vec2 fuv = fract(uv);
  vec3 acc = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int k = -1; k <= 1; k++) {
      vec2 cell = base + vec2(float(k), float(j));
      vec3 h = hash33(vec3(cell, seed));
      if (h.x > density) continue;
      vec2 center = vec2(float(k) + 0.5, float(j) + 0.5) + (h.yz - 0.5) * 0.66;
      float d = length(fuv - center);
      float rad = (0.013 + 0.027 * h.y * h.y) * sizeK;
      float dd = d * d;
      float rr = rad * rad;
      float core = exp(-dd / rr);
      float hero = smoothstep(0.84, 0.995, h.z);
      float hz2 = h.z * h.z;
      float bright = hz2 * h.z * 2.8 + 0.12;
      float glow = 0.055 * exp(-dd / (rr * 5.0));
      float t = fract(h.y * 5.17 + h.z * 3.71 + seed * 0.137);
      vec3 tint = mix(vec3(0.64, 0.77, 1.00), vec3(0.93, 0.95, 1.00), smoothstep(0.00, 0.28, t));
      tint = mix(tint, vec3(1.00, 0.92, 0.78), smoothstep(0.28, 0.58, t));
      tint = mix(tint, vec3(1.00, 0.74, 0.52), smoothstep(0.58, 0.84, t));
      tint = mix(tint, vec3(1.00, 0.58, 0.40), smoothstep(0.84, 1.00, t));
      acc += tint * (core * (0.76 + 0.24 * core) + glow * (1.0 + 1.6 * hero)) * bright;
      acc += tint * hero * 0.30 * exp(-dd / (rr * 22.0));
    }
  }
  return acc;
}
vec3 starLayer(vec2 starUV, float scale, float density, float seed, float sizeK) {
  return starField(starUV * scale, density, seed, sizeK);
}
// Далёкая галактика: крошечный наклонный эллипс со слабым ядром в стороне от
// центра c; axis задаёт плоскость диска (перпендикулярен c), ratio — сжатие.
float galaxyGlow(vec3 dir, vec3 c, vec3 axis, float ratio, float size, float tilt) {
  vec3 t1 = normalize(cross(axis, c));
  vec3 t2 = cross(c, t1);
  float f0 = dot(dir, c);
  float ok = step(0.05, f0);
  float f = max(f0, 0.05);
  vec2 uv = vec2(dot(dir, t1), dot(dir, t2)) / f;
  float ct = cos(tilt), st = sin(tilt);
  uv = vec2(uv.x * ct - uv.y * st, uv.x * st + uv.y * ct);
  float rr = (uv.x * uv.x) / (size * size) + (uv.y * uv.y) / (size * size * ratio * ratio);
  return ok * (exp(-rr * 2.2) + 0.9 * exp(-rr * 12.0));
}
// Процедурное небо: тёмный холодный фон, наклонная полоса Млечного Пути с
// облаками, тёплым балджем в центре Галактики, тёмными пылевыми разломами,
// розовыми областями HII, слоями звёзд по цвету/яркости, парой шаровых
// скоплений и далёких галактик. Всё в мировых координатах: небо закреплено в
// мире и плавно плывёт при вращении камеры вокруг ЧД. oct/detail управляют
// числом октав шума и мелких слоёв (на слабых устройствах дешевле).
vec3 skyProc(vec3 dir, int oct, float detail) {
  vec3 col = vec3(0.00055, 0.00075, 0.0020);
  // Координаты звёздных слоёв общие для всех слоёв: один atan/asin/cos.
  float starLon = atan(dir.x, dir.z);
  float starLat = asin(clamp(dir.y, -1.0, 1.0));
  vec2 starUV = vec2(starLon * max(cos(starLat), 0.14), starLat);
  // Галактический базис: gc — направление на центр Галактики (в кадре по
  // умолчанию левее и выше ЧД), gn — полюс, gx — вдоль плоскости диска.
  vec3 gc = normalize(vec3(-0.674, -0.094, -0.733));
  vec3 gn = normalize(vec3(0.34, 0.84, -0.42));
  vec3 gx = normalize(cross(gn, gc));
  float h = clamp(dot(dir, gn), -1.0, 1.0);
  float lat2 = h * h;
  float dc = dot(dir, gc);
  float dx = dot(dir, gx);
  float lon = atan(dx, dc);
  float latb = asin(h);
  vec3 gp = vec3(dc, h, dx);
  float disc = exp(-lat2 / 0.020);
  float halo = exp(-lat2 / 0.085);
  // Балдж в центре Галактики (l = 0, b = 0), вытянут вдоль плоскости:
  // компактное яркое ядро (~3°), тёплый балдж (~8°) и слабое широкое гало.
  float bx = lon * sqrt(max(1.0 - lat2, 0.0)) * 0.82;
  float by = latb * 1.25;
  float bd2 = bx * bx + by * by;
  float bulge = exp(-bd2 / (2.0 * 0.125 * 0.125));
  float bcore = exp(-bd2 / (2.0 * 0.048 * 0.048));
  float bwide = exp(-bd2 / (2.0 * 0.34 * 0.34));
  // Анизотропный шум: по широте сжатее, чем вдоль плоскости, — облака и
  // пылевые прожилки вытягиваются вдоль галактического диска.
  vec3 q1 = vec3(gp.x, gp.y * 1.9, gp.z);
  vec3 q2 = vec3(gp.x, gp.y * 2.8, gp.z);
  float n1 = fbm(q1 * 2.5 + vec3(3.1, 1.7, 0.4), oct);
  float n2 = fbm(q1 * 5.3 + vec3(0.0, 5.2, 1.3), max(oct - 1, 1));
  float n3 = fbm(q2 * 6.6 + vec3(1.9, 0.3, 4.1), max(oct - 2, 2));
  float rift = smoothstep(0.43, 0.63, n3) * exp(-lat2 / 0.013);
  float riftCore = smoothstep(0.40, 0.62, 0.55 * n2 + 0.45 * n3) * exp(-lat2 / 0.007);
  float riftFine = 0.0;
  if (detail > 0.5) {
    float n4 = fbm(q2 * 12.4 + vec3(4.3, 2.1, 7.7), max(oct - 3, 2));
    riftFine = smoothstep(0.46, 0.66, n4) * exp(-lat2 / 0.008);
  }
  float dustK = (1.0 - 0.86 * rift) * (1.0 - 0.42 * riftCore) * (1.0 - 0.62 * riftFine);
  float dust2 = (1.0 - 0.70 * rift) * (1.0 - 0.62 * riftFine);
  // Облака Млечного Пути: холодные снаружи, тёплые и плотнее к балджу.
  float clouds = smoothstep(0.26, 0.78, 0.60 * n1 + 0.40 * n2);
  float cloud = disc * (0.22 + 0.95 * clouds);
  float warm = clamp(bcore * 1.20 + bulge * 0.35 + 0.18 * n2, 0.0, 1.0);
  vec3 mwCol = mix(vec3(0.14, 0.19, 0.36), vec3(0.60, 0.48, 0.33), warm);
  col += mwCol * cloud * dustK * (0.32 + 0.18 * bulge);
  col += vec3(0.06, 0.09, 0.19) * halo * (0.25 + 0.75 * n1) * 0.16;
  // Тёплый балдж/ядро с неоднородной фактурой и пылевыми полосами поверх.
  float tex = 0.55 + 0.75 * (0.55 * n1 + 0.45 * n2);
  vec3 bulgeCol = vec3(1.50, 0.84, 0.42) * (bulge * 0.30 + bcore * 0.58 + bwide * 0.022) * tex;
  bulgeCol *= (1.0 - 0.72 * rift) * (1.0 - 0.50 * riftCore) * (1.0 - 0.45 * riftFine);
  col += bulgeCol;
  // Розоватая дымка областей HII вдоль диска.
  float hii = smoothstep(0.55, 0.70, 0.55 * n2 + 0.45 * n3) * smoothstep(0.30, 0.72, n1) * disc * dust2;
  col += vec3(0.85, 0.28, 0.30) * hii * (0.060 + 0.040 * bulge);
  // Тёплая пылевая подсветка у плоскости.
  col += vec3(0.26, 0.14, 0.22) * exp(-lat2 / 0.012) * smoothstep(0.42, 0.85, n2) * dust2 * 0.075;
  // Звёзды: россыпь по всему небу + сгущение к диску (и меньше в пылевых
  // разломах), разные масштабы, яркости и цвета.
  float starBand = disc * (1.0 - 0.60 * rift) * (1.0 - 0.35 * riftCore);
  col += starLayer(starUV, 9.0, 0.19, 1.0, 0.92) * 1.18;
  col += starLayer(starUV, 23.0, 0.13, 7.0, 1.10) * 0.86;
  col += starLayer(starUV, 51.0, 0.075, 13.0, 1.32) * 0.58;
  col += starLayer(starUV, 37.0, 0.15, 29.0, 1.12) * (0.10 + 3.1 * starBand) * 0.62;
  if (detail > 0.5) {
    col += starLayer(starUV, 71.0, 0.10, 41.0, 1.12) * (0.12 + 2.2 * starBand) * 0.46;
  }
  // Пара шаровых скоплений в гало Галактики.
  float d1 = acos(clamp(dot(dir, normalize(vec3(0.054, 0.140, -0.988))), -1.0, 1.0));
  float d2 = acos(clamp(dot(dir, normalize(vec3(-0.713, -0.520, -0.478))), -1.0, 1.0));
  float u1 = d1 / 0.0055, v1 = d1 / 0.0150;
  float u2 = d2 / 0.0065, v2 = d2 / 0.0180;
  float gran = 0.55 + 0.45 * (0.55 * n2 + 0.45 * n3);
  col += vec3(0.95, 0.86, 0.70) * (exp(-u1 * u1) * 0.090 + exp(-v1 * v1) * 0.022 +
                                  exp(-u2 * u2) * 0.075 + exp(-v2 * v2) * 0.018) * gran;
  // Две далёкие слабые галактики в тёмных углах кадра по умолчанию.
  vec3 ga1 = normalize(vec3(0.164, -0.435, -0.883));
  vec3 ga2 = normalize(vec3(0.206, -0.114, -0.973));
  col += vec3(0.80, 0.84, 1.00) * galaxyGlow(dir, ga1, vec3(0.0, 1.0, 0.2), 0.36, 0.020, 0.85) * 0.050;
  col += vec3(0.95, 0.86, 0.76) * galaxyGlow(dir, ga2, vec3(0.3, 1.0, 0.0), 0.42, 0.013, -0.50) * 0.040;
  return col;
}

void main() {
  // vUv.y = 0 — низ FBO (строка 0 текстуры грани), t растёт вверх по FBO.
  // Направления согласованы с правилами выборки кубической карты в GL.
  float s = vUv.x * 2.0 - 1.0;
  float t = vUv.y * 2.0 - 1.0;
  int f = int(uBake.z + 0.5);
  vec3 d;
  if (f == 0) d = vec3(1.0, -t, -s);
  else if (f == 1) d = vec3(-1.0, -t, s);
  else if (f == 2) d = vec3(s, 1.0, t);
  else if (f == 3) d = vec3(s, -1.0, -t);
  else if (f == 4) d = vec3(s, -t, 1.0);
  else d = vec3(-s, -t, -1.0);
  fragColor = vec4(skyProc(normalize(d), int(uBake.x + 0.5), uBake.y), 1.0);
}`;

  window.BHGlsl = { sceneVert, sceneFrag, bakeVert, bakeFrag };
})();
