// WGSL-шейдеры симуляции чёрной дыры (WebGPU): геодезические лучи в метрике
// Шварцшильда с увлечением пространства, тонкий аккреционный диск с чёрнотельным
// свечением, доплеровским и гравитационным сдвигом, самозатенением и кольцами,
// линзированное процедурное звёздное небо (Млечный Путь, пыль, звёзды),
// джеты и гало квазара, bloom/композит.
(function () {
  'use strict';

  const COMMON = String.raw`
struct Globals {
  camPos: vec4f,   // xyz, tanHalfFov
  camRight: vec4f, // xyz, aspect
  camUp: vec4f,    // xyz, w = skyOn (1 — запечённая кубокарта, 0 — аналитика)
  camFwd: vec4f,   // xyz, unused
  p0: vec4f,       // time, mass, spin, diskOuter
  p1: vec4f,       // diskBrightness, diskTemperature, fill, quasar
  p2: vec4f,       // flash, explosion, dustDensity, exposure
  p3: vec4f,       // maxSteps, octaves, bloomStrength, grain
  p4: vec4f,       // dtSim, burstImpulse, shadowNdcX, shadowNdcY
  p5: vec4f,       // shadowRadiusNdc, resW, resH, detail
  p6: vec4f,       // tp, rin, omRef, gPhase
};
@group(0) @binding(0) var<uniform> G: Globals;
// Таблица шума 64³ (R16F, repeat + linear) создаётся рендерером один раз.
@group(0) @binding(1) var noiseTex: texture_3d<f32>;
@group(0) @binding(2) var noiseSamp: sampler;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

fn hash31(p: vec3f) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn hash33(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}

// Value-noise по 3D-текстуре: та же формула с smoothstep-весами, что и по
// восьми hash31, но вместо арифметики углов — одна выборка текстуры. Координата
// (floor(p) + u + 0.5) / 64 ставит линейную интерполяцию ровно на долю u
// (центры текселей — на полшага), repeat замыкает решётку по модулю 64.
fn vnoise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return textureSampleLevel(noiseTex, noiseSamp, (i + u + 0.5) * (1.0 / 64.0), 0.0).r;
}

fn fbm(p0: vec3f, oct: i32) -> f32 {
  var p = p0;
  var amp = 0.5;
  var sum = 0.0;
  let o = clamp(oct, 1, 6);
  for (var i = 0; i < 6; i = i + 1) {
    if (i >= o) { break; }
    sum += amp * vnoise(p);
    p = p * 2.03 + vec3f(17.3, 9.1, 33.7);
    amp *= 0.52;
  }
  return sum;
}

// Аналитический value-noise (как в main) и fbm для неба: рисунок облаков и
// пыли совпадает с main (координаты не замыкаются по модулю 64).
fn vnoiseA(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = hash31(i + vec3f(0.0, 0.0, 0.0));
  let n100 = hash31(i + vec3f(1.0, 0.0, 0.0));
  let n010 = hash31(i + vec3f(0.0, 1.0, 0.0));
  let n110 = hash31(i + vec3f(1.0, 1.0, 0.0));
  let n001 = hash31(i + vec3f(0.0, 0.0, 1.0));
  let n101 = hash31(i + vec3f(1.0, 0.0, 1.0));
  let n011 = hash31(i + vec3f(0.0, 1.0, 1.0));
  let n111 = hash31(i + vec3f(1.0, 1.0, 1.0));
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

fn fbmA(p0: vec3f, oct: i32) -> f32 {
  var p = p0;
  var amp = 0.5;
  var sum = 0.0;
  let o = clamp(oct, 1, 6);
  for (var i = 0; i < 6; i = i + 1) {
    if (i >= o) { break; }
    sum += amp * vnoiseA(p);
    p = p * 2.03 + vec3f(17.3, 9.1, 33.7);
    amp *= 0.52;
  }
  return sum;
}

fn aces(x: vec3f) -> vec3f {
  let a = x * (2.51 * x + 0.03);
  let b = x * (2.43 * x + 0.59) + 0.14;
  return clamp(a / b, vec3f(0.0), vec3f(1.0));
}

// Чёрнотельная палитра: от тёмно-оранжевого края через золото к тёплому
// белому и голубовато-белому в самых горячих внутренних областях.
fn diskPalette(t: f32) -> vec3f {
  let x = clamp(t, 0.0, 2.0);
  let c0 = vec3f(0.50, 0.065, 0.012);
  let c1 = vec3f(1.20, 0.28, 0.045);
  let c2 = vec3f(2.05, 0.82, 0.20);
  let c3 = vec3f(2.75, 1.72, 0.72);
  let c4 = vec3f(2.95, 2.62, 1.85);
  let c5 = vec3f(2.45, 2.65, 2.95);
  var col = mix(c0, c1, smoothstep(0.0, 0.30, x));
  col = mix(col, c2, smoothstep(0.26, 0.52, x));
  col = mix(col, c3, smoothstep(0.50, 0.76, x));
  col = mix(col, c4, smoothstep(0.76, 1.02, x));
  col = mix(col, c5, smoothstep(1.02, 1.45, x));
  return col;
}

// Внутренний край диска (ISCO, rs = 1): сжатие при prograde-вращении.
fn diskInner(spin: f32) -> f32 {
  return max(2.8 - 1.1 * spin, 1.8);
}

// Профиль Шакуры—Сюняева T(r) ∝ r^-3/4 (1 - sqrt(rin/r))^1/4, нормированный
// на максимум (r = 49/36 rin): x = rho / rin >= 1.
fn diskTempNorm(x: f32) -> f32 {
  let xi = max(x, 1.0);
  let s = inverseSqrt(xi);
  let t = s * sqrt(s) * sqrt(sqrt(max(7.0 * (1.0 - s), 0.0)));
  return t * 1.26;
}

// Наблюдаемый сдвиг частот: доплеровский фактор орбитального движения
// (умеренный, в духе «Интерстеллара») × гравитационное красное смещение.
// Приближение к камере даёт > 1 (ярче и белее), удаление — < 1 (тусклее и краснее).
fn diskShift(p: vec3f, rayDir: vec3f, rho: f32, spin: f32) -> f32 {
  let tang = normalize(vec3f(-p.z, 0.0, p.x) + vec3f(0.0001, 0.0, 0.0001));
  let beta = clamp(sqrt(0.5 / max(rho - 1.0, 0.65)) * (1.0 + 0.32 * spin), 0.0, 0.64);
  let gamma = inverseSqrt(1.0 - beta * beta);
  let dop = 1.0 / (gamma * (1.0 + dot(tang, rayDir) * beta));
  let grav = sqrt(max(1.0 - 1.0 / max(rho, 1.25), 0.04));
  return clamp(dop * grav, 0.30, 2.4);
}

// Тонкое фотонное кольцо: критическая кривая Шварцшильда b_c = 3√3/2 rs
// (прицельный параметр b = sqrt(h²)). Доплеровский сдвиг считается в точке
// наибольшего сближения луча с дырой — кольцо белеет и ярчает на стороне,
// где вещество диска движется к камере, и краснеет на противоположной.
fn photonRing(p0: vec3f, v0: vec3f, h2: f32, spin: f32, bright: f32,
              fill: f32, q: f32, dust: f32, detail: f32) -> vec3f {
  let b = sqrt(max(h2, 0.0));
  let bc = 2.602 + 0.018 * spin;
  if (abs(b - bc) > 0.36) { return vec3f(0.0); }
  let hi = detail > 0.5;
  let tp = G.p6.x;
  let w0 = 0.026 + 0.008 * tp;
  let w = select(w0, w0 * 0.84, hi);
  let db = (b - bc) / w;
  let core = exp(-db * db);
  let halo = exp(-db * db * 0.085);
  let dsub = (b - bc - 0.092) / (w * 0.52);
  let sub = exp(-dsub * dsub);
  if (core + 0.22 * halo + 0.30 * sub < 0.002) { return vec3f(0.0); }
  let vn = normalize(v0);
  let tca = -dot(p0, vn);
  let pca = normalize(p0 + vn * tca + vec3f(0.00001, 0.0, 0.0));
  let vca = normalize(cross(cross(p0, vn), pca) + vec3f(0.0, 0.00001, 0.0));
  let tang = normalize(cross(vec3f(0.0, 1.0, 0.0), pca) + vec3f(0.00001, 0.0, 0.00001));
  let beta = clamp(1.0 * (1.0 + 0.32 * spin), 0.0, 0.64);
  let gam = inverseSqrt(1.0 - beta * beta);
  let dop = 1.0 / (gam * (1.0 + dot(tang, vca) * beta));
  let freq = clamp(dop * 0.86, 0.38, 2.3);
  let tc = 1.10 * tp * pow(freq, 0.72) * (1.0 + 0.05 * q);
  let col0 = diskPalette(tc);
  let col = mix(col0, col0 * vec3f(0.84, 0.93, 1.16), q);
  let intenK = 0.66 + 0.28 * fill + 0.07 * q;
  let hotK = tp * (1.0 + 0.15 * q);
  let dk = clamp(dust, 0.2, 2.0);
  let ringK = 0.26 + 0.10 * dk;
  let emis = 0.46 * bright * intenK * hotK * pow(freq, 1.85) * ringK;
  var shape = core * 1.30 + halo * 0.14 + sub * 0.34;
  if (hi) {
    // ПК: второе субкольцо (n = 2) и лёгкая азимутальная неоднородность —
    // кольцо тоньше и чётче, с горячими сгустками на приближающейся стороне.
    let dsub2 = (b - bc - 0.185) / (w * 0.40);
    let sub2 = exp(-dsub2 * dsub2);
    let ang = atan2(pca.z, pca.x);
    let hot = 1.0 + 0.11 * sin(ang * 2.0 + 0.6) + 0.05 * sin(ang * 5.0 - 1.1);
    shape = (core * 1.42 + halo * 0.13 + sub * 0.36 + sub2 * 0.17) * hot;
  }
  return col * emis * shape;
}

// Звёзды в ячейках сетки: у каждой звезды своя яркость (степенное
// распределение — много слабых, мало ярких), радиус, цвет по температуре
// (голубовато-белые → белые → жёлтые → оранжевые → красноватые) и мягкий
// ореол у редких ярких «героев».
fn starField(uv: vec2f, density: f32, seed: f32, sizeK: f32) -> vec3f {
  let base = floor(uv);
  let fuv = fract(uv);
  var acc = vec3f(0.0);
  for (var j = -1; j <= 1; j = j + 1) {
    for (var k = -1; k <= 1; k = k + 1) {
      let cell = base + vec2f(f32(k), f32(j));
      let h = hash33(vec3f(cell, seed));
      if (h.x > density) { continue; }
      let center = vec2f(f32(k) + 0.5, f32(j) + 0.5) + (vec2f(h.y, h.z) - 0.5) * 0.66;
      let d = length(fuv - center);
      let rad = (0.013 + 0.027 * h.y * h.y) * sizeK;
      let dd = d * d;
      let rr = rad * rad;
      let core = exp(-dd / rr);
      let hero = smoothstep(0.84, 0.995, h.z);
      let hz2 = h.z * h.z;
      let bright = hz2 * h.z * 2.8 + 0.12;
      let glow = 0.055 * exp(-dd / (rr * 5.0));
      let t = fract(h.y * 5.17 + h.z * 3.71 + seed * 0.137);
      var tint = mix(vec3f(0.64, 0.77, 1.00), vec3f(0.93, 0.95, 1.00), smoothstep(0.00, 0.28, t));
      tint = mix(tint, vec3f(1.00, 0.92, 0.78), smoothstep(0.28, 0.58, t));
      tint = mix(tint, vec3f(1.00, 0.74, 0.52), smoothstep(0.58, 0.84, t));
      tint = mix(tint, vec3f(1.00, 0.58, 0.40), smoothstep(0.84, 1.00, t));
      acc += tint * (core * (0.76 + 0.24 * core) + glow * (1.0 + 1.6 * hero)) * bright;
      acc += tint * hero * 0.30 * exp(-dd / (rr * 22.0));
    }
  }
  return acc;
}

fn starLayer(starUV: vec2f, scale: f32, density: f32, seed: f32, sizeK: f32) -> vec3f {
  return starField(starUV * scale, density, seed, sizeK);
}

// Далёкая галактика: крошечный наклонный эллипс со слабым ядром в стороне от
// центра c; axis задаёт плоскость диска (перпендикулярен c), ratio — сжатие.
fn galaxyGlow(dir: vec3f, c: vec3f, axis: vec3f, ratio: f32, size: f32, tilt: f32) -> f32 {
  let t1 = normalize(cross(axis, c));
  let t2 = cross(c, t1);
  let f0 = dot(dir, c);
  let ok = step(0.05, f0);
  let f = max(f0, 0.05);
  var uv = vec2f(dot(dir, t1), dot(dir, t2)) / f;
  let ct = cos(tilt);
  let st = sin(tilt);
  uv = vec2f(uv.x * ct - uv.y * st, uv.x * st + uv.y * ct);
  let rr = (uv.x * uv.x) / (size * size) + (uv.y * uv.y) / (size * size * ratio * ratio);
  return ok * (exp(-rr * 2.2) + 0.9 * exp(-rr * 12.0));
}

// Процедурное небо: тёмный холодный фон, наклонная полоса Млечного Пути с
// облаками, тёплым балджем в центре Галактики, тёмными пылевыми разломами,
// розовыми областями HII, слоями звёзд по цвету/яркости, парой шаровых
// скоплений и далёких галактик. Всё в мировых координатах: небо закреплено в
// мире и плавно плывёт при вращении камеры вокруг ЧД. oct/detail управляют
// числом октав шума и мелких слоёв (на слабых устройствах дешевле).
fn skyProc(dir: vec3f, oct: i32, detail: f32) -> vec3f {
  var col = vec3f(0.00055, 0.00075, 0.0020);
  // Координаты звёздных слоёв общие для всех слоёв: один atan2/asin/cos.
  let starLon = atan2(dir.x, dir.z);
  let starLat = asin(clamp(dir.y, -1.0, 1.0));
  let starUV = vec2f(starLon * max(cos(starLat), 0.14), starLat);
  // Галактический базис: gc — направление на центр Галактики (в кадре по
  // умолчанию левее и выше ЧД), gn — полюс, gx — вдоль плоскости диска.
  let gc = normalize(vec3f(-0.674, -0.094, -0.733));
  let gn = normalize(vec3f(0.34, 0.84, -0.42));
  let gx = normalize(cross(gn, gc));
  let h = clamp(dot(dir, gn), -1.0, 1.0);
  let lat2 = h * h;
  let dc = dot(dir, gc);
  let dx = dot(dir, gx);
  let lon = atan2(dx, dc);
  let latb = asin(h);
  let gp = vec3f(dc, h, dx);
  let disc = exp(-lat2 / 0.020);
  let halo = exp(-lat2 / 0.085);
  // Балдж в центре Галактики (l = 0, b = 0), вытянут вдоль плоскости:
  // компактное яркое ядро (~3°), тёплый балдж (~8°) и слабое широкое гало.
  let bx = lon * sqrt(max(1.0 - lat2, 0.0)) * 0.82;
  let by = latb * 1.25;
  let bd2 = bx * bx + by * by;
  let bulge = exp(-bd2 / (2.0 * 0.125 * 0.125));
  let bcore = exp(-bd2 / (2.0 * 0.048 * 0.048));
  let bwide = exp(-bd2 / (2.0 * 0.34 * 0.34));
  // Анизотропный шум: по широте сжатее, чем вдоль плоскости, — облака и
  // пылевые прожилки вытягиваются вдоль галактического диска.
  let q1 = vec3f(gp.x, gp.y * 1.9, gp.z);
  let q2 = vec3f(gp.x, gp.y * 2.8, gp.z);
  let n1 = fbmA(q1 * 2.5 + vec3f(3.1, 1.7, 0.4), oct);
  let n2 = fbmA(q1 * 5.3 + vec3f(0.0, 5.2, 1.3), max(oct - 1, 1));
  let n3 = fbmA(q2 * 6.6 + vec3f(1.9, 0.3, 4.1), max(oct - 2, 2));
  let rift = smoothstep(0.43, 0.63, n3) * exp(-lat2 / 0.013);
  let riftCore = smoothstep(0.40, 0.62, 0.55 * n2 + 0.45 * n3) * exp(-lat2 / 0.007);
  var riftFine = 0.0;
  if (detail > 0.5) {
    let n4 = fbmA(q2 * 12.4 + vec3f(4.3, 2.1, 7.7), max(oct - 3, 2));
    riftFine = smoothstep(0.46, 0.66, n4) * exp(-lat2 / 0.008);
  }
  let dustK = (1.0 - 0.86 * rift) * (1.0 - 0.42 * riftCore) * (1.0 - 0.62 * riftFine);
  let dust2 = (1.0 - 0.70 * rift) * (1.0 - 0.62 * riftFine);
  // Облака Млечного Пути: холодные снаружи, тёплые и плотнее к балджу.
  let clouds = smoothstep(0.26, 0.78, 0.60 * n1 + 0.40 * n2);
  let cloud = disc * (0.22 + 0.95 * clouds);
  let warm = clamp(bcore * 1.20 + bulge * 0.35 + 0.18 * n2, 0.0, 1.0);
  let mwCol = mix(vec3f(0.14, 0.19, 0.36), vec3f(0.60, 0.48, 0.33), warm);
  col += mwCol * cloud * dustK * (0.32 + 0.18 * bulge);
  col += vec3f(0.06, 0.09, 0.19) * halo * (0.25 + 0.75 * n1) * 0.16;
  // Тёплый балдж/ядро с неоднородной фактурой и пылевыми полосами поверх.
  let tex = 0.55 + 0.75 * (0.55 * n1 + 0.45 * n2);
  var bulgeCol = vec3f(1.50, 0.84, 0.42) * (bulge * 0.30 + bcore * 0.58 + bwide * 0.022) * tex;
  bulgeCol *= (1.0 - 0.72 * rift) * (1.0 - 0.50 * riftCore) * (1.0 - 0.45 * riftFine);
  col += bulgeCol;
  // Розоватая дымка областей HII вдоль диска.
  let hii = smoothstep(0.55, 0.70, 0.55 * n2 + 0.45 * n3) * smoothstep(0.30, 0.72, n1) * disc * dust2;
  col += vec3f(0.85, 0.28, 0.30) * hii * (0.060 + 0.040 * bulge);
  // Тёплая пылевая подсветка у плоскости.
  col += vec3f(0.26, 0.14, 0.22) * exp(-lat2 / 0.012) * smoothstep(0.42, 0.85, n2) * dust2 * 0.075;
  // Звёзды: россыпь по всему небу + сгущение к диску (и меньше в пылевых
  // разломах), разные масштабы, яркости и цвета.
  let starBand = disc * (1.0 - 0.60 * rift) * (1.0 - 0.35 * riftCore);
  col += starLayer(starUV, 9.0, 0.19, 1.0, 0.92) * 1.18;
  col += starLayer(starUV, 23.0, 0.13, 7.0, 1.10) * 0.86;
  col += starLayer(starUV, 51.0, 0.075, 13.0, 1.32) * 0.58;
  col += starLayer(starUV, 37.0, 0.15, 29.0, 1.12) * (0.10 + 3.1 * starBand) * 0.62;
  if (detail > 0.5) {
    col += starLayer(starUV, 71.0, 0.10, 41.0, 1.12) * (0.12 + 2.2 * starBand) * 0.46;
  }
  // Пара шаровых скоплений в гало Галактики.
  let d1 = acos(clamp(dot(dir, normalize(vec3f(0.054, 0.140, -0.988))), -1.0, 1.0));
  let d2 = acos(clamp(dot(dir, normalize(vec3f(-0.713, -0.520, -0.478))), -1.0, 1.0));
  let u1 = d1 / 0.0055;
  let v1 = d1 / 0.0150;
  let u2 = d2 / 0.0065;
  let v2 = d2 / 0.0180;
  let gran = 0.55 + 0.45 * (0.55 * n2 + 0.45 * n3);
  col += vec3f(0.95, 0.86, 0.70) * (exp(-u1 * u1) * 0.090 + exp(-v1 * v1) * 0.022 +
                                  exp(-u2 * u2) * 0.075 + exp(-v2 * v2) * 0.018) * gran;
  // Две далёкие слабые галактики в тёмных углах кадра по умолчанию.
  let ga1 = normalize(vec3f(0.164, -0.435, -0.883));
  let ga2 = normalize(vec3f(0.206, -0.114, -0.973));
  col += vec3f(0.80, 0.84, 1.00) * galaxyGlow(dir, ga1, vec3f(0.0, 1.0, 0.2), 0.36, 0.020, 0.85) * 0.050;
  col += vec3f(0.95, 0.86, 0.76) * galaxyGlow(dir, ga2, vec3f(0.3, 1.0, 0.0), 0.42, 0.013, -0.50) * 0.040;
  return col;
}

// Турбулентность диска живёт ограниченное время. Два поколения со сдвигом по
// фазе плавно сменяют друг друга, поэтому дифференциальное кеплеровское
// вращение не накапливает закрутку: «пышные» волокна и сгустки сохраняются на
// любой длительности, а смена поколения в точке совпадения лагов не даёт скачка.
// Крупные сгустки и кольца живут дольше, тонкие волокна и зерно — меньше,
// чтобы на середине цикла смешение слоёв не съедало мелкую фактуру.
const TURB_LIFE_SLOW: f32 = 6.0;
const TURB_LIFE_FAST: f32 = 1.5;
const TAU: f32 = 6.283185307;

struct DiskLayer {
  lane: f32,
  turb: f32,
  ringHi: f32,
  ringLo: f32,
  spArm: f32,
  n1: f32,
  n2: f32
};
struct DiskFast {
  fiber: f32,
  fiber2: f32,
  grain: f32,
  knot: f32
};

// Крупный масштаб: турбулентные сгустки, кольца и спиральные волны.
// Координаты уже повёрнуты на ограниченный лаг, поэтому рисунок не вырождается
// в параллельные полосы. Абсолютное время даёт только равномерное «кипение»
// (сдвиг в пространстве шума), без дифференциального сдвига.
fn diskLayer(rx: f32, rz: f32, rho: f32, time: f32, oct: i32, detail: f32) -> DiskLayer {
  let cph = rx / rho;
  let sph = rz / rho;
  let n1 = fbm(vec3f(rx * 0.70, rho * 0.50, rz * 0.70) + vec3f(1.7, 3.1, 0.4) + vec3f(time * 0.030, time * 0.018, -time * 0.036), oct);
  let n2 = fbm(vec3f(cph * 1.65 + 2.3, rho * 3.05 + (n1 - 0.5) * 1.7, sph * 1.65 - 1.1) + vec3f(time * 0.041, time * 0.023, -time * 0.035), max(oct - 1, 1));
  let lane = smoothstep(0.36, 0.68, n2);
  let turb = smoothstep(0.22, 0.80, n1);
  let ringPh = rho * 9.2 + (n1 - 0.5) * 4.4 + 1.1 * sin(cph * 2.0 + sph * 2.0 + rho * 3.1);
  let rings = 0.5 + 0.5 * sin(ringPh);
  let ringHi = smoothstep(0.58, 0.96, rings);
  let ringLo = 1.0 - smoothstep(0.04, 0.42, rings);
  var spArm = 0.0;
  if (detail > 0.5) {
    // ПК: закрученные двухрукавные спиральные волны плотности.
    let spA = 3.6 * log(rho) + 1.8 * (n1 - 0.5) + 0.5 * sin(rho * 1.9);
    let spiral = 0.5 + 0.5 * (2.0 * cph * sph * cos(spA) + (cph * cph - sph * sph) * sin(spA));
    spArm = smoothstep(0.50, 0.94, spiral);
  }
  return DiskLayer(lane, turb, ringHi, ringLo, spArm, n1, n2);
}

// Мелкий масштаб: тонкие волокна, второй слой волокон и зерно. Смещение
// варпа берётся из уже смешанных крупных полей n1/n2, поэтому фактура остаётся
// связной, а собственное вращение волокон ограничено коротким циклом.
fn diskFast(rx: f32, rz: f32, rho: f32, n1: f32, n2: f32, time: f32, detail: f32) -> DiskFast {
  let cph = rx / rho;
  let sph = rz / rho;
  let fib = vnoise(vec3f(cph * 5.2 + (n2 - 0.5) * 2.2, rho * 7.8 + (n1 - 0.5) * 1.8, sph * 5.2 + 0.9) + vec3f(0.0, time * 0.012, 0.0));
  let fiber = smoothstep(0.54, 0.86, fib);
  let grain = vnoise(vec3f(rx * 4.3, rho * 6.1, rz * 4.3) + vec3f(0.0, time * 0.015, 0.0));
  var fiber2 = 0.0;
  if (detail > 0.5) {
    let fib2 = vnoise(vec3f(cph * 9.6 + (n2 - 0.5) * 3.0, rho * 13.2 + (n1 - 0.5) * 2.4, sph * 9.6 - 1.7) + vec3f(0.0, time * 0.02, 0.0));
    fiber2 = smoothstep(0.58, 0.88, fib2);
  }
  return DiskFast(fiber, fiber2, grain, smoothstep(0.60, 0.86, fib));
}

// Тонкий аккреционный диск: вызывается в точке пересечения луча с плоскостью
// y = 0. Возвращает (излучение с учётом непрозрачности, альфа) для slab-модели:
// col += rgb * trans; trans *= 1 - a.
fn diskSample(p: vec3f, rho: f32, rayDir: vec3f, time: f32, spin: f32, diskOuter: f32,
              bright: f32, fill: f32, q: f32, oct: i32, dust: f32, detail: f32) -> vec4f {
  let rin = G.p6.y;
  if (rho < rin || rho > diskOuter) { return vec4f(0.0); }
  let x = rho / rin;
  let tn = diskTempNorm(x);
  if (tn < 0.002) { return vec4f(0.0); }
  let rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);

  // Общее жёсткое вращение (omRef) непрерывно увлекает весь рисунок, а
  // ограниченный лаг остаётся только у дифференциальной части (om - omRef):
  // она не успевает намотать бесконечные параллельные полосы.
  let isr = inverseSqrt(rho);
  let om = 0.70710678 * isr * isr * isr * (1.0 + 0.35 * spin);
  let omRef = G.p6.z;
  let dom = om - omRef;
  let gPhase = G.p6.w;

  // Крупный масштаб (цикл TURB_LIFE_SLOW).
  let phS = fract(time / TURB_LIFE_SLOW);
  let lagSA = phS * TURB_LIFE_SLOW;
  let lagSB = (phS - 1.0) * TURB_LIFE_SLOW;
  let wSB = phS * phS * (3.0 - 2.0 * phS);
  let wSA = 1.0 - wSB;
  let angSA = -(gPhase + dom * lagSA);
  let caSA = cos(angSA);
  let saSA = sin(angSA);
  let angSB = -(gPhase + dom * lagSB);
  let caSB = cos(angSB);
  let saSB = sin(angSB);
  // У стыка поколений вес одного из них близок к нулю: при |вес| < 0.004
  // второе поколение не считаем (вклад в шум меньше 0.4% — не виден).
  var la: DiskLayer;
  var lb: DiskLayer;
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

  let lane = wSA * la.lane + wSB * lb.lane;
  let turb = wSA * la.turb + wSB * lb.turb;
  let ringHi = wSA * la.ringHi + wSB * lb.ringHi;
  let ringLo = wSA * la.ringLo + wSB * lb.ringLo;
  let n1m = wSA * la.n1 + wSB * lb.n1;
  let n2m = wSA * la.n2 + wSB * lb.n2;

  // Мелкий масштаб (короткий цикл TURB_LIFE_FAST).
  let phF = fract(time / TURB_LIFE_FAST);
  let lagFA = phF * TURB_LIFE_FAST;
  let lagFB = (phF - 1.0) * TURB_LIFE_FAST;
  let wFB = phF * phF * (3.0 - 2.0 * phF);
  let wFA = 1.0 - wFB;
  let angFA = -(gPhase + dom * lagFA);
  let caFA = cos(angFA);
  let saFA = sin(angFA);
  let angFB = -(gPhase + dom * lagFB);
  let caFB = cos(angFB);
  let saFB = sin(angFB);
  var fa: DiskFast;
  var fb: DiskFast;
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

  let fiber = wFA * fa.fiber + wFB * fb.fiber;
  let grain = wFA * fa.grain + wFB * fb.grain;
  let knotS = wFA * fa.knot + wFB * fb.knot;

  var tex = 0.27 + 0.62 * lane + 0.56 * (turb - 0.5) + 0.24 * ringHi - 0.14 * ringLo + 0.26 * fiber;
  var fiber2 = 0.0;
  var spArm = 0.0;
  if (detail > 0.5) {
    fiber2 = wFA * fa.fiber2 + wFB * fb.fiber2;
    spArm = wSA * la.spArm + wSB * lb.spArm;
    tex = tex * (0.90 + 0.16 * spArm + 0.22 * fiber2) + 0.12 * spArm + 0.16 * fiber2;
  }
  tex = max(tex, 0.04) * (0.85 + 0.28 * grain);

  // Оптическая толщина: плотнее внутри, прозрачнее в зазорах и у края.
  let dk = clamp(dust, 0.2, 2.0);
  let radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  var tauK = 2.9;
  if (detail > 0.5) { tauK = 2.9 * (1.14 + 0.10 * spArm); }
  let tau = tauK * (0.30 + 0.70 * dk) * tex * radial * pow(rin / rho, 0.35);
  let alphaE = 1.0 - exp(-tau);
  if (alphaE < 0.003) { return vec4f(0.0); }
  // Тёмные пылевые прожилки вдоль колец: поглощают свет, не добавляя свечения.
  let vein = smoothstep(0.42, 0.90, ringLo) * (0.40 + 0.60 * (1.0 - smoothstep(0.28, 0.64, lane))) * (0.60 + 0.40 * (1.0 - fiber));
  let tauD = 1.15 * (0.55 + 0.45 * dk) * vein * radial * (1.0 - 0.45 * rn);
  let alpha = 1.0 - exp(-(tau + tauD));

  // Чёрнотельное свечение: T^4-подобная яркость, цвет от наблюдаемой температуры.
  // Экспозиция откалибрована так, чтобы золото/оранжевый читались в середине
  // диска, а в белое уходили только ISCO и приближающаяся сторона.
  let freq = diskShift(p, rayDir, rho, spin);
  let tp = G.p6.x;
  let tc0 = tn * tp * pow(freq, 0.72) * (1.0 + 0.05 * q);
  // Горячие сгустки у ISCO: плотные волокна у внутреннего края разогреты сильнее.
  let kk = (x - 1.16) / 0.40;
  let knots = knotS * exp(-kk * kk);
  var tc = tc0 + 0.10 * knots;
  var emisMod = 0.80 + 0.34 * turb + 0.26 * fiber + 0.08 * ringHi;
  if (detail > 0.5) {
    tc += 0.07 * fiber2 * (1.0 - smoothstep(1.0, 2.6, x)) + 0.04 * spArm * (1.0 - smoothstep(0.9, 2.2, x));
    emisMod = 0.76 + 0.34 * turb + 0.20 * fiber + 0.08 * ringHi + 0.22 * fiber2 + 0.20 * spArm;
  }
  // Реализм: контрастные горячие сгустки в волокнах и тёмные прожилки в зазорах.
  let clumpSeed = 0.55 * turb + 0.32 * lane + 0.20 * fiber + 0.10 * ringHi;
  let clump = smoothstep(0.50, 0.82, clumpSeed) * (0.35 + 0.65 * smoothstep(0.02, 0.30, rn)) * (1.0 - smoothstep(0.55, 0.95, rn)) * (1.0 - 0.75 * vein);
  tc = tc * (1.0 - 0.09 * vein) + 0.08 * clump;
  emisMod = emisMod * (1.0 - 0.34 * vein) + 0.28 * clump;
  // Квазар: внутренний край диска горячее и синее.
  tc += 0.16 * q * (1.0 - smoothstep(1.0, 2.4, x));
  let col0 = diskPalette(tc);
  let col = mix(col0, col0 * vec3f(0.84, 0.93, 1.16), q);
  let intenK = 0.66 + 0.28 * fill + 0.07 * q;
  let hotK = tp * (1.0 + 0.15 * q);
  let ik = (x - 1.08) / 0.13;
  let isco = 1.0 + 0.46 * exp(-ik * ik);
  let radE = tn * tn * sqrt(tn) + 0.14 * tn;
  let emis = 0.40 * bright * intenK * hotK * radE * pow(freq, 1.55) * (isco + 0.60 * knots) * emisMod;
  return vec4f(col * emis * alphaE, alpha);
}

// Плотность мягкой атмосферы над диском для одного поколения турбулентности.
fn diskGlowDens(p: vec3f, rho: f32, ang: f32, time: f32, hot: f32, detail: f32) -> f32 {
  let ca = cos(ang);
  let sa = sin(ang);
  let rx = p.x * ca - p.z * sa;
  let rz = p.x * sa + p.z * ca;
  let cph = rx / rho;
  let sph = rz / rho;
  let nz = vnoise(vec3f(rx * 0.95, rho * 1.35 + time * 0.02, rz * 0.95));
  let band = 0.55 + 0.45 * sin(rho * 5.2 + 2.2 * cph + 1.8 * sph + 2.4 * nz);
  var dens = smoothstep(0.15, 0.85, band) * (0.45 + 0.55 * nz) * (0.84 + 0.16 * sin(rho * 8.3 + 2.0 * sph - 1.4 * cph + 3.0 * nz));
  // Мягкие вихревые слои: широкие закрученные волны плотности в атмосфере.
  let swirl = 0.5 + 0.5 * sin(rho * 2.7 - 1.5 * cph + 2.1 * sph + 1.8 * nz + 0.9 * sin(rho * 1.6 + 2.0 * cph));
  dens *= 0.82 + 0.34 * smoothstep(0.22, 0.88, swirl);
  if (detail > 0.5) {
    // ПК: мелкая струйчатость атмосферы и разогретая внутренняя корона.
    let band2 = 0.5 + 0.5 * sin(rho * 15.5 + 3.1 * cph - 2.4 * sph + 4.0 * nz + 0.8 * sin(rho * 21.0 - 3.0 * cph));
    dens *= (0.82 + 0.30 * smoothstep(0.30, 0.85, band2)) * (1.0 + 0.12 * hot);
  }
  return dens;
}

// Мягкое утолщение диска: слабое свечение «атмосферы» над плоскостью.
// Возвращает излучение на единицу длины луча (без поглощения).
fn diskGlow(p: vec3f, rho: f32, rayDir: vec3f, time: f32, spin: f32, diskOuter: f32,
            bright: f32, fill: f32, q: f32, oct: i32, dust: f32, detail: f32) -> vec3f {
  let rin = G.p6.y;
  if (rho < rin || rho > diskOuter) { return vec3f(0.0); }
  let hA = 0.032 + 0.013 * rho;
  let yk = p.y / hA;
  if (abs(yk) > 3.0) { return vec3f(0.0); }
  let x = rho / rin;
  let tn = diskTempNorm(x);
  if (tn < 0.002) { return vec3f(0.0); }
  let rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);
  let radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  let isr = inverseSqrt(rho);
  let om = 0.70710678 * isr * isr * isr * (1.0 + 0.35 * spin);
  let omRef = G.p6.z;
  let dom = om - omRef;
  let gPhase = G.p6.w;
  let ph = fract(time / TURB_LIFE_SLOW);
  let lagA = ph * TURB_LIFE_SLOW;
  let lagB = (ph - 1.0) * TURB_LIFE_SLOW;
  let wB = ph * ph * (3.0 - 2.0 * ph);
  let hx = (x - 1.12) / 0.30;
  let hot = exp(-hx * hx);
  var dens: f32;
  if (wB < 0.004) {
    dens = diskGlowDens(p, rho, -(gPhase + dom * lagA), time, hot, detail);
  } else if (wB > 0.996) {
    dens = diskGlowDens(p, rho, -(gPhase + dom * lagB), time, hot, detail);
  } else {
    dens = (1.0 - wB) * diskGlowDens(p, rho, -(gPhase + dom * lagA), time, hot, detail)
         + wB * diskGlowDens(p, rho, -(gPhase + dom * lagB), time, hot, detail);
  }
  let freq = diskShift(p, rayDir, rho, spin);
  let tp = G.p6.x;
  let tc = tn * tp * pow(freq, 0.72) * (1.0 + 0.05 * q);
  let col0 = diskPalette(tc);
  let col = mix(col0, col0 * vec3f(0.84, 0.93, 1.16), q);
  let intenK = 0.66 + 0.28 * fill + 0.07 * q;
  let hotK = tp * (1.0 + 0.15 * q);
  let radE = tn * tn * sqrt(tn) + 0.14 * tn;
  let emis = 0.38 * bright * intenK * hotK * radE * pow(freq, 1.55);
  let dk = clamp(dust, 0.2, 2.0);
  var glowK = 0.34 + 0.12 * dk;
  if (detail > 0.5) {
    glowK *= 1.0 + 0.60 * hot;
  }
  return col * emis * radial * dens * exp(-yk * yk) * glowK;
}

// Релятивистские джеты квазара вдоль оси вращения (ось Y): узкий яркий
// позвоночник, мягкая оболочка с винтовыми волокнами, бегущие наружу сгустки-
// узлы (knots) и холодный фиолетово-голубой край. Интенсивность ∝ q.
fn jetSample(p: vec3f, rho: f32, time: f32, q: f32) -> vec3f {
  if (q <= 0.002) { return vec3f(0.0); }
  let ay = abs(p.y);
  if (ay < 0.75 || ay > 30.0) { return vec3f(0.0); }
  let w = 0.105 + 0.072 * (ay - 0.75);
  let rc = rho / w;
  if (rc > 3.6) { return vec3f(0.0); }
  let ang = atan2(p.z, p.x);
  let flow = ay - 0.9 * time;
  let n1 = vnoise(vec3f(p.x * 0.85, flow * 0.62, p.z * 0.85) + vec3f(0.0, 11.3, 4.7));
  let n2 = vnoise(vec3f(p.x * 2.1, flow * 1.35, p.z * 2.1) + vec3f(5.2, 1.7, 9.1));
  let helix = ang * 2.0 + ay * 0.85 - time * 2.5 + 2.0 * n1;
  let strand = max(0.5 + 0.5 * sin(helix), 0.0);
  let filament = strand * strand * strand;
  let spine = exp(-rc * rc * 2.6);
  let sheath = exp(-rc * rc * 0.72);
  let dr = rc - 0.68;
  let limb = exp(-dr * dr * 5.5);
  let knotPh = ay * 1.05 - time * 1.25 + 1.5 * (n1 - 0.5);
  let knotS = max(0.5 + 0.5 * sin(knotPh), 0.0);
  let knotS2 = knotS * knotS;
  let knots = knotS2 * knotS2 * knotS2 * (0.4 + 0.6 * n2);
  let onset = smoothstep(0.75, 2.3, ay);
  let fall = exp(-ay * 0.11) * (1.0 - smoothstep(19.0, 30.0, ay));
  let inten = (spine * (0.82 + 0.30 * n1) + sheath * (0.22 + 0.20 * filament) +
    limb * 0.28 * filament + knots * (spine * 1.0 + sheath * 0.38)) * onset * fall;
  let hotC = vec3f(0.74, 0.86, 1.0);
  let coldC = vec3f(0.20, 0.40, 1.0);
  let edgeC = vec3f(0.44, 0.36, 1.0);
  var col = mix(coldC, hotC, clamp(spine * 0.68 + knots * 0.45 + 0.08, 0.0, 1.0));
  col = mix(col, edgeC, clamp((rc - 0.55) * 0.6, 0.0, 0.55) * (1.0 - spine));
  return col * inten * q * 2.10;
}
`;

  const VS = String.raw`
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  let x = f32((vi << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vi & 2u) * 2.0 - 1.0;
  var o: VOut;
  o.pos = vec4f(x, y, 0.0, 1.0);
  o.uv = vec2f(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return o;
}
`;

  const SCENE = String.raw`
@group(0) @binding(3) var skyTex: texture_cube<f32>;
@group(0) @binding(4) var skySamp: sampler;

@fragment fn fs(input: VOut) -> @location(0) vec4f {
  let ndc = vec2f(input.uv.x * 2.0 - 1.0, 1.0 - input.uv.y * 2.0);
  let tanH = G.camPos.w;
  let aspect = G.camRight.w;
  let rd = normalize(G.camFwd.xyz + G.camRight.xyz * (ndc.x * aspect * tanH) + G.camUp.xyz * (ndc.y * tanH));
  var p = G.camPos.xyz;
  var v = rd;
  let L = cross(p, v);
  let h2 = dot(L, L);

  let time = G.p0.x;
  let spin = G.p0.z;
  let diskOuter = G.p0.w;
  let dBright = G.p1.x;
  let fill = G.p1.z;
  let quasar = G.p1.w;
  let explosion = G.p2.y;
  let dust = G.p2.z;
  let steps = i32(clamp(G.p3.x, 16.0, 320.0));
  let oct = i32(clamp(G.p3.y, 1.0, 6.0));
  let detail = G.p5.w;

  var col = vec3f(0.0);
  var trans = 1.0;
  var captured = false;
  let shockR = 2.0 + explosion * 26.0;

  for (var i = 0; i < 320; i = i + 1) {
    if (i >= steps) { break; }
    let r2 = dot(p, p);
    let invR = inverseSqrt(r2);
    let r = r2 * invR;
    if (r < 1.02) { captured = true; break; }
    if (r > 84.0 && dot(p, v) > 0.0) { break; }

    var dl = clamp(0.10 * r + 0.03, 0.05, 1.6 + 0.07 * max(r - 24.0, 0.0));
    if (r < 4.0) { dl = min(dl, 0.05 + 0.035 * r); }
    if (r < diskOuter + 2.0 && abs(p.y) < 2.0) { dl = min(dl, 0.14 + 0.016 * r); }
    if (quasar > 0.01 && abs(p.y) > 0.7 && abs(p.y) < 30.0 && length(p.xz) < 1.2 + 0.26 * abs(p.y)) {
      dl = min(dl, 0.28 + 0.024 * abs(p.y));
    }
    if (explosion > 0.001 && abs(r - shockR) < 1.6) { dl = min(dl, 0.2); }

    // Мягкое утолщение диска: слабое свечение атмосферы над плоскостью.
    if (abs(p.y) < 0.75) {
      let rhoA = length(p.xz);
      if (rhoA > 1.8 && rhoA < diskOuter) {
        let hA = 0.032 + 0.013 * rhoA;
        if (abs(p.y) < hA * 3.0) {
          dl = min(dl, max(hA * 0.6, 0.035));
          col += diskGlow(p, rhoA, normalize(v), time, spin, diskOuter, dBright, fill, quasar, oct, dust, detail) * dl * trans;
        }
      }
    }

    // Тонкий диск: аналитическое пересечение плоскости y = 0 на этом шаге.
    if (v.y * v.y > 1e-10) {
      let tc = -p.y / v.y;
      if (tc >= 0.0 && tc <= dl) {
        let pc = p + v * tc;
        let rhoC = length(pc.xz);
        if (rhoC < diskOuter && rhoC > 1.0) {
          let dsk = diskSample(pc, rhoC, normalize(v), time, spin, diskOuter, dBright, fill, quasar, oct, dust, detail);
          col += dsk.rgb * trans;
          trans *= 1.0 - dsk.a;
        }
      }
    }

    var emit = vec3f(0.0);
    if (quasar > 0.002) {
      let rhoP = length(p.xz);
      emit = jetSample(p, rhoP, time, quasar) * dl;
      // Горячая голубая корона у горизонта и подсветка полярной воронки.
      let q2 = quasar * quasar;
      let halo = exp(-r * 0.50) * 0.024 + exp(-r * 1.25) * 0.078;
      let polar = exp(-rhoP * rhoP * 0.9) * exp(-abs(p.y) * 0.55) * smoothstep(0.7, 1.7, abs(p.y));
      emit += vec3f(0.50, 0.72, 1.0) * halo * quasar * dl;
      emit += vec3f(0.62, 0.80, 1.0) * (polar * 0.09) * q2 * dl;
    }
    if (explosion > 0.001) {
      let shell = exp(-abs(r - shockR) * 5.0) * (1.0 - smoothstep(0.7, 1.0, explosion));
      emit += vec3f(0.55, 0.76, 1.0) * shell * (0.35 + 0.65 * quasar) * 0.2 * dl;
    }
    col += emit * trans;
    if (trans < 0.003) { break; }

    // Геодезическая: ньютоновское приближение Шварцшильда в rs=1
    let invR2 = invR * invR;
    let a = -1.5 * h2 * p * (invR2 * invR2 * invR);
    v += a * dl;
    // увлечение пространства вращением дыры (небольшая поправка)
    v += vec3f(p.z, 0.0, -p.x) * (spin * 0.10 * dl / (r2 * r + 0.6));
    p += v * dl;
  }

  // Небо: запечённая HDR-кубокарта (мобильные профили, один сэмпл по направлению
  // луча) или аналитический skyProc (десктоп и fallback). Ветка по G.camUp.w
  // однородна (uniform), поэтому textureSample вне неоднородного потока.
  let needSky = !captured && trans > 0.0005;
  let skyDir = normalize(v);
  var skyCol = vec3f(0.0);
  if (G.camUp.w > 0.5) {
    skyCol = textureSample(skyTex, skySamp, skyDir).rgb;
  } else if (needSky) {
    skyCol = skyProc(skyDir, oct, detail);
  }
  // Небо и фотонное кольцо считаем только для лучей, где они ещё заметны.
  if (needSky) {
    col += skyCol * trans;
  }
  if (trans > 0.003) {
    col += photonRing(G.camPos.xyz, rd, h2, spin, dBright, fill, quasar, dust, detail) * trans;
  }
  return vec4f(max(col, vec3f(0.0)), 1.0);
}
`;

  const BRIGHT = String.raw`
@group(1) @binding(0) var sceneTex: texture_2d<f32>;
@group(1) @binding(1) var samp: sampler;

@fragment fn fs(input: VOut) -> @location(0) vec4f {
  let c = textureSampleLevel(sceneTex, samp, input.uv, 0.0).rgb;
  let lum = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  let k = max(lum - 0.82, 0.0) / max(lum, 0.0001);
  return vec4f(min(c * k, vec3f(14.0)), 1.0);
}
`;

  const BLUR = String.raw`
@group(1) @binding(0) var srcTex: texture_2d<f32>;
@group(1) @binding(1) var samp: sampler;
@group(2) @binding(0) var<uniform> dirU: vec4f;

@fragment fn fs(input: VOut) -> @location(0) vec4f {
  let d = dirU.xy;
  let uv = input.uv;
  var c = textureSampleLevel(srcTex, samp, uv, 0.0).rgb * 0.2270270270;
  c += textureSampleLevel(srcTex, samp, uv + d * 1.3846153846, 0.0).rgb * 0.3162162162;
  c += textureSampleLevel(srcTex, samp, uv - d * 1.3846153846, 0.0).rgb * 0.3162162162;
  c += textureSampleLevel(srcTex, samp, uv + d * 3.2307692308, 0.0).rgb * 0.0702702703;
  c += textureSampleLevel(srcTex, samp, uv - d * 3.2307692308, 0.0).rgb * 0.0702702703;
  return vec4f(c, 1.0);
}
`;

  const COMPOSITE = String.raw`
@group(1) @binding(0) var sceneTex: texture_2d<f32>;
@group(1) @binding(1) var bloomTex: texture_2d<f32>;
@group(1) @binding(2) var samp: sampler;

@fragment fn fs(input: VOut) -> @location(0) vec4f {
  let aspect = G.camRight.w;
  let res = vec2f(G.p5.y, G.p5.z);
  let time = G.p0.x;
  let flash = clamp(G.p2.x, 0.0, 1.0);
  let explosion = clamp(G.p2.y, 0.0, 1.0);
  let exposure = G.p2.w;
  let bloomStrength = G.p3.z;
  let grain = G.p3.w;

  var uv = input.uv;
  let cc = uv - 0.5;
  let ca = vec2f(cc.x * aspect, cc.y);
  let r = length(ca);
  let ringR = 0.06 + explosion * 0.95;
  let rd = (r - ringR) / 0.055;
  let ring = exp(-rd * rd) * (1.0 - smoothstep(0.68, 1.0, explosion));
  let pulse = smoothstep(0.0, 0.06, explosion) * (1.0 - smoothstep(0.15, 0.85, explosion)) * (1.0 - smoothstep(0.15, 0.95, r));
  let dirC = normalize(ca + vec2f(0.00001, 0.0));
  let wob = dirC * (ring * 0.015 + pulse * 0.006);
  uv += vec2f(wob.x / aspect, wob.y);
  let cc2 = uv - 0.5;
  let chroma = 0.0012 + 0.0048 * (flash + 0.45 * explosion * (1.0 - smoothstep(0.0, 1.0, explosion)));
  let uvR = 0.5 + cc2 * (1.0 + chroma);
  let uvB = 0.5 + cc2 * (1.0 - chroma * 0.9);
  let lo = vec2f(0.001);
  let hi = vec2f(0.999);
  let colR = textureSampleLevel(sceneTex, samp, clamp(uvR, lo, hi), 0.0).r;
  let colG = textureSampleLevel(sceneTex, samp, clamp(uv, lo, hi), 0.0).g;
  let colB = textureSampleLevel(sceneTex, samp, clamp(uvB, lo, hi), 0.0).b;
  var col = vec3f(colR, colG, colB);

  let bloom = textureSampleLevel(bloomTex, samp, clamp(uv, lo, hi), 0.0).rgb;
  var streak = vec3f(0.0);
  var wsum = 0.0;
  for (var i = 1; i <= 5; i = i + 1) {
    let fi = f32(i);
    let off = fi * 0.018;
    let w = exp(-fi * 0.55);
    let s1 = textureSampleLevel(bloomTex, samp, clamp(uv + vec2f(off, 0.0), lo, hi), 0.0).rgb;
    let s2 = textureSampleLevel(bloomTex, samp, clamp(uv - vec2f(off, 0.0), lo, hi), 0.0).rgb;
    streak += (s1 + s2) * w;
    wsum += 2.0 * w;
  }
  streak = streak / wsum;
  let anam = mix(0.16, 0.55, explosion);
  col += bloom * bloomStrength + streak * vec3f(0.55, 0.72, 1.0) * bloomStrength * anam;
  col *= exposure * (1.0 + flash * 0.55);
  col += vec3f(0.55, 0.7, 1.0) * flash * 0.2 * (0.4 + bloom);
  col = aces(col);
  col = pow(max(col, vec3f(0.0)), vec3f(1.0 / 2.2));

  let vd = length(vec2f(cc.x * aspect, cc.y));
  let vig = 1.0 - smoothstep(0.38, 1.08, vd);
  col *= mix(0.66, 1.0, vig);

  // Устойчивый хеш зерна: sin-хеш при больших time терял точность на GPU
  // и превращал шум в полосы; seed ограничен, координаты — пиксели канваса.
  let seed = floor(fract(time * 0.137 + 0.37) * 4096.0);
  let gn = hash31(vec3f(input.pos.xy, seed)) - 0.5;
  col += vec3f(gn * grain);
  col = mix(col, vec3f(0.93, 0.96, 1.0), clamp((flash - 0.78) * 3.2, 0.0, 1.0));
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

  const BAKE = String.raw`// Аналитический шум и небо из main (запекание кубокарты).
fn hash31(p: vec3f) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn hash33(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}

fn vnoise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = hash31(i + vec3f(0.0, 0.0, 0.0));
  let n100 = hash31(i + vec3f(1.0, 0.0, 0.0));
  let n010 = hash31(i + vec3f(0.0, 1.0, 0.0));
  let n110 = hash31(i + vec3f(1.0, 1.0, 0.0));
  let n001 = hash31(i + vec3f(0.0, 0.0, 1.0));
  let n101 = hash31(i + vec3f(1.0, 0.0, 1.0));
  let n011 = hash31(i + vec3f(0.0, 1.0, 1.0));
  let n111 = hash31(i + vec3f(1.0, 1.0, 1.0));
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

fn fbm(p0: vec3f, oct: i32) -> f32 {
  var p = p0;
  var amp = 0.5;
  var sum = 0.0;
  let o = clamp(oct, 1, 6);
  for (var i = 0; i < 6; i = i + 1) {
    if (i >= o) { break; }
    sum += amp * vnoise(p);
    p = p * 2.03 + vec3f(17.3, 9.1, 33.7);
    amp *= 0.52;
  }
  return sum;
}

// Звёзды в ячейках сетки: у каждой звезды своя яркость (степенное
// распределение — много слабых, мало ярких), радиус, цвет по температуре
// (голубовато-белые → белые → жёлтые → оранжевые → красноватые) и мягкий
// ореол у редких ярких «героев».
fn starField(uv: vec2f, density: f32, seed: f32, sizeK: f32) -> vec3f {
  let base = floor(uv);
  let fuv = fract(uv);
  var acc = vec3f(0.0);
  for (var j = -1; j <= 1; j = j + 1) {
    for (var k = -1; k <= 1; k = k + 1) {
      let cell = base + vec2f(f32(k), f32(j));
      let h = hash33(vec3f(cell, seed));
      if (h.x > density) { continue; }
      let center = vec2f(f32(k) + 0.5, f32(j) + 0.5) + (vec2f(h.y, h.z) - 0.5) * 0.66;
      let d = length(fuv - center);
      let rad = (0.013 + 0.027 * h.y * h.y) * sizeK;
      let dd = d * d;
      let rr = rad * rad;
      let core = exp(-dd / rr);
      let hero = smoothstep(0.84, 0.995, h.z);
      let hz2 = h.z * h.z;
      let bright = hz2 * h.z * 2.8 + 0.12;
      let glow = 0.055 * exp(-dd / (rr * 5.0));
      let t = fract(h.y * 5.17 + h.z * 3.71 + seed * 0.137);
      var tint = mix(vec3f(0.64, 0.77, 1.00), vec3f(0.93, 0.95, 1.00), smoothstep(0.00, 0.28, t));
      tint = mix(tint, vec3f(1.00, 0.92, 0.78), smoothstep(0.28, 0.58, t));
      tint = mix(tint, vec3f(1.00, 0.74, 0.52), smoothstep(0.58, 0.84, t));
      tint = mix(tint, vec3f(1.00, 0.58, 0.40), smoothstep(0.84, 1.00, t));
      acc += tint * (core * (0.76 + 0.24 * core) + glow * (1.0 + 1.6 * hero)) * bright;
      acc += tint * hero * 0.30 * exp(-dd / (rr * 22.0));
    }
  }
  return acc;
}

fn starLayer(starUV: vec2f, scale: f32, density: f32, seed: f32, sizeK: f32) -> vec3f {
  return starField(starUV * scale, density, seed, sizeK);
}

// Далёкая галактика: крошечный наклонный эллипс со слабым ядром в стороне от
// центра c; axis задаёт плоскость диска (перпендикулярен c), ratio — сжатие.
fn galaxyGlow(dir: vec3f, c: vec3f, axis: vec3f, ratio: f32, size: f32, tilt: f32) -> f32 {
  let t1 = normalize(cross(axis, c));
  let t2 = cross(c, t1);
  let f0 = dot(dir, c);
  let ok = step(0.05, f0);
  let f = max(f0, 0.05);
  var uv = vec2f(dot(dir, t1), dot(dir, t2)) / f;
  let ct = cos(tilt);
  let st = sin(tilt);
  uv = vec2f(uv.x * ct - uv.y * st, uv.x * st + uv.y * ct);
  let rr = (uv.x * uv.x) / (size * size) + (uv.y * uv.y) / (size * size * ratio * ratio);
  return ok * (exp(-rr * 2.2) + 0.9 * exp(-rr * 12.0));
}

// Процедурное небо: тёмный холодный фон, наклонная полоса Млечного Пути с
// облаками, тёплым балджем в центре Галактики, тёмными пылевыми разломами,
// розовыми областями HII, слоями звёзд по цвету/яркости, парой шаровых
// скоплений и далёких галактик. Всё в мировых координатах: небо закреплено в
// мире и плавно плывёт при вращении камеры вокруг ЧД. oct/detail управляют
// числом октав шума и мелких слоёв (на слабых устройствах дешевле).
fn skyProc(dir: vec3f, oct: i32, detail: f32) -> vec3f {
  var col = vec3f(0.00055, 0.00075, 0.0020);
  // Координаты звёздных слоёв общие для всех слоёв: один atan2/asin/cos.
  let starLon = atan2(dir.x, dir.z);
  let starLat = asin(clamp(dir.y, -1.0, 1.0));
  let starUV = vec2f(starLon * max(cos(starLat), 0.14), starLat);
  // Галактический базис: gc — направление на центр Галактики (в кадре по
  // умолчанию левее и выше ЧД), gn — полюс, gx — вдоль плоскости диска.
  let gc = normalize(vec3f(-0.674, -0.094, -0.733));
  let gn = normalize(vec3f(0.34, 0.84, -0.42));
  let gx = normalize(cross(gn, gc));
  let h = clamp(dot(dir, gn), -1.0, 1.0);
  let lat2 = h * h;
  let dc = dot(dir, gc);
  let dx = dot(dir, gx);
  let lon = atan2(dx, dc);
  let latb = asin(h);
  let gp = vec3f(dc, h, dx);
  let disc = exp(-lat2 / 0.020);
  let halo = exp(-lat2 / 0.085);
  // Балдж в центре Галактики (l = 0, b = 0), вытянут вдоль плоскости:
  // компактное яркое ядро (~3°), тёплый балдж (~8°) и слабое широкое гало.
  let bx = lon * sqrt(max(1.0 - lat2, 0.0)) * 0.82;
  let by = latb * 1.25;
  let bd2 = bx * bx + by * by;
  let bulge = exp(-bd2 / (2.0 * 0.125 * 0.125));
  let bcore = exp(-bd2 / (2.0 * 0.048 * 0.048));
  let bwide = exp(-bd2 / (2.0 * 0.34 * 0.34));
  // Анизотропный шум: по широте сжатее, чем вдоль плоскости, — облака и
  // пылевые прожилки вытягиваются вдоль галактического диска.
  let q1 = vec3f(gp.x, gp.y * 1.9, gp.z);
  let q2 = vec3f(gp.x, gp.y * 2.8, gp.z);
  let n1 = fbm(q1 * 2.5 + vec3f(3.1, 1.7, 0.4), oct);
  let n2 = fbm(q1 * 5.3 + vec3f(0.0, 5.2, 1.3), max(oct - 1, 1));
  let n3 = fbm(q2 * 6.6 + vec3f(1.9, 0.3, 4.1), max(oct - 2, 2));
  let rift = smoothstep(0.43, 0.63, n3) * exp(-lat2 / 0.013);
  let riftCore = smoothstep(0.40, 0.62, 0.55 * n2 + 0.45 * n3) * exp(-lat2 / 0.007);
  var riftFine = 0.0;
  if (detail > 0.5) {
    let n4 = fbm(q2 * 12.4 + vec3f(4.3, 2.1, 7.7), max(oct - 3, 2));
    riftFine = smoothstep(0.46, 0.66, n4) * exp(-lat2 / 0.008);
  }
  let dustK = (1.0 - 0.86 * rift) * (1.0 - 0.42 * riftCore) * (1.0 - 0.62 * riftFine);
  let dust2 = (1.0 - 0.70 * rift) * (1.0 - 0.62 * riftFine);
  // Облака Млечного Пути: холодные снаружи, тёплые и плотнее к балджу.
  let clouds = smoothstep(0.26, 0.78, 0.60 * n1 + 0.40 * n2);
  let cloud = disc * (0.22 + 0.95 * clouds);
  let warm = clamp(bcore * 1.20 + bulge * 0.35 + 0.18 * n2, 0.0, 1.0);
  let mwCol = mix(vec3f(0.14, 0.19, 0.36), vec3f(0.60, 0.48, 0.33), warm);
  col += mwCol * cloud * dustK * (0.32 + 0.18 * bulge);
  col += vec3f(0.06, 0.09, 0.19) * halo * (0.25 + 0.75 * n1) * 0.16;
  // Тёплый балдж/ядро с неоднородной фактурой и пылевыми полосами поверх.
  let tex = 0.55 + 0.75 * (0.55 * n1 + 0.45 * n2);
  var bulgeCol = vec3f(1.50, 0.84, 0.42) * (bulge * 0.30 + bcore * 0.58 + bwide * 0.022) * tex;
  bulgeCol *= (1.0 - 0.72 * rift) * (1.0 - 0.50 * riftCore) * (1.0 - 0.45 * riftFine);
  col += bulgeCol;
  // Розоватая дымка областей HII вдоль диска.
  let hii = smoothstep(0.55, 0.70, 0.55 * n2 + 0.45 * n3) * smoothstep(0.30, 0.72, n1) * disc * dust2;
  col += vec3f(0.85, 0.28, 0.30) * hii * (0.060 + 0.040 * bulge);
  // Тёплая пылевая подсветка у плоскости.
  col += vec3f(0.26, 0.14, 0.22) * exp(-lat2 / 0.012) * smoothstep(0.42, 0.85, n2) * dust2 * 0.075;
  // Звёзды: россыпь по всему небу + сгущение к диску (и меньше в пылевых
  // разломах), разные масштабы, яркости и цвета.
  let starBand = disc * (1.0 - 0.60 * rift) * (1.0 - 0.35 * riftCore);
  col += starLayer(starUV, 9.0, 0.19, 1.0, 0.92) * 1.18;
  col += starLayer(starUV, 23.0, 0.13, 7.0, 1.10) * 0.86;
  col += starLayer(starUV, 51.0, 0.075, 13.0, 1.32) * 0.58;
  col += starLayer(starUV, 37.0, 0.15, 29.0, 1.12) * (0.10 + 3.1 * starBand) * 0.62;
  if (detail > 0.5) {
    col += starLayer(starUV, 71.0, 0.10, 41.0, 1.12) * (0.12 + 2.2 * starBand) * 0.46;
  }
  // Пара шаровых скоплений в гало Галактики.
  let d1 = acos(clamp(dot(dir, normalize(vec3f(0.054, 0.140, -0.988))), -1.0, 1.0));
  let d2 = acos(clamp(dot(dir, normalize(vec3f(-0.713, -0.520, -0.478))), -1.0, 1.0));
  let u1 = d1 / 0.0055;
  let v1 = d1 / 0.0150;
  let u2 = d2 / 0.0065;
  let v2 = d2 / 0.0180;
  let gran = 0.55 + 0.45 * (0.55 * n2 + 0.45 * n3);
  col += vec3f(0.95, 0.86, 0.70) * (exp(-u1 * u1) * 0.090 + exp(-v1 * v1) * 0.022 +
                                  exp(-u2 * u2) * 0.075 + exp(-v2 * v2) * 0.018) * gran;
  // Две далёкие слабые галактики в тёмных углах кадра по умолчанию.
  let ga1 = normalize(vec3f(0.164, -0.435, -0.883));
  let ga2 = normalize(vec3f(0.206, -0.114, -0.973));
  col += vec3f(0.80, 0.84, 1.00) * galaxyGlow(dir, ga1, vec3f(0.0, 1.0, 0.2), 0.36, 0.020, 0.85) * 0.050;
  col += vec3f(0.95, 0.86, 0.76) * galaxyGlow(dir, ga2, vec3f(0.3, 1.0, 0.0), 0.42, 0.013, -0.50) * 0.040;
  return col;
}
// Запекание неба: 6 граней HDR-кубокарты (RGBA16F). Uniform: (oct, detail, face, 0).
// Выбор грани и направление — по правилам кубической карты (OpenGL/WebGPU).
@group(0) @binding(0) var<uniform> B: vec4f;

struct BakeOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex fn vs(@builtin(vertex_index) vi: u32) -> BakeOut {
  let x = f32((vi << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vi & 2u) * 2.0 - 1.0;
  var o: BakeOut;
  o.pos = vec4f(x, y, 0.0, 1.0);
  o.uv = vec2f(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return o;
}

@fragment fn fs(input: BakeOut) -> @location(0) vec4f {
  let s = input.uv.x * 2.0 - 1.0;
  let t = input.uv.y * 2.0 - 1.0;
  let f = i32(B.z);
  var d = vec3f(0.0);
  if (f == 0) { d = vec3f(1.0, -t, -s); }
  else if (f == 1) { d = vec3f(-1.0, -t, s); }
  else if (f == 2) { d = vec3f(s, 1.0, t); }
  else if (f == 3) { d = vec3f(s, -1.0, -t); }
  else if (f == 4) { d = vec3f(s, -t, 1.0); }
  else { d = vec3f(-s, -t, -1.0); }
  return vec4f(skyProc(normalize(d), i32(B.x), B.y), 1.0);
}
`;

  const MIP = String.raw`
// Даунсэмпл мипа кубокарты: одна выборка 2×2 (линейная) из предыдущего мипа.
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;

struct MipOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex fn vs(@builtin(vertex_index) vi: u32) -> MipOut {
  let x = f32((vi << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vi & 2u) * 2.0 - 1.0;
  var o: MipOut;
  o.pos = vec4f(x, y, 0.0, 1.0);
  o.uv = vec2f(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return o;
}

@fragment fn fs(input: MipOut) -> @location(0) vec4f {
  let c = textureSampleLevel(srcTex, srcSamp, input.uv, 0.0).rgb;
  return vec4f(c, 1.0);
}
`;

  window.BHWgsl = {
    scene: function () { return COMMON + VS + SCENE; },
    bright: function () { return COMMON + VS + BRIGHT; },
    blur: function () { return COMMON + VS + BLUR; },
    composite: function () { return COMMON + VS + COMPOSITE; },
    bake: function () { return BAKE; },
    mip: function () { return MIP; }
  };
})();
