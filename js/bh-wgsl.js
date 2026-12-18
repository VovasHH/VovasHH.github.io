// WGSL-шейдеры симуляции чёрной дыры (WebGPU): геодезические лучи в метрике
// Шварцшильда с увлечением пространства, тонкий аккреционный диск с чёрнотельным
// свечением, доплеровским и гравитационным сдвигом, самозатенением и кольцами,
// линзированное звёздное небо с Млечным Путём, джеты и вспышка квазара,
// bloom/композит.
(function () {
  'use strict';

  const COMMON = String.raw`
struct Globals {
  camPos: vec4f,   // xyz, tanHalfFov
  camRight: vec4f, // xyz, aspect
  camUp: vec4f,    // xyz, unused
  camFwd: vec4f,   // xyz, unused
  p0: vec4f,       // time, mass, spin, diskOuter
  p1: vec4f,       // diskBrightness, diskTemperature, fill, quasar
  p2: vec4f,       // flash, explosion, dustDensity, exposure
  p3: vec4f,       // maxSteps, octaves, bloomStrength, grain
  p4: vec4f,       // dtSim, burstImpulse, shadowNdcX, shadowNdcY
  p5: vec4f,       // shadowRadiusNdc, resW, resH, unused
};
@group(0) @binding(0) var<uniform> G: Globals;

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
  let t = pow(1.0 / xi, 0.75) * pow(max(7.0 * (1.0 - sqrt(1.0 / xi)), 0.0), 0.25);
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
fn photonRing(p0: vec3f, v0: vec3f, h2: f32, spin: f32, bright: f32, temp: f32,
              fill: f32, q: f32, dust: f32, detail: f32) -> vec3f {
  let b = sqrt(max(h2, 0.0));
  let bc = 2.602 + 0.018 * spin;
  if (abs(b - bc) > 0.36) { return vec3f(0.0); }
  let hi = detail > 0.5;
  let tp = pow(clamp(temp, 0.4, 2.0), 0.60);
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
  let tc = 1.10 * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  let col = diskPalette(tc);
  let intenK = 0.66 + 0.28 * fill + 0.05 * q;
  let hotK = tp * (1.0 + 0.18 * q);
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
      let rad = (0.015 + 0.030 * h.y * h.y) * sizeK;
      let core = exp(-d * d / (rad * rad));
      let glow = 0.075 * exp(-d * d / (rad * rad * 4.2));
      let bright = pow(h.z, 2.8) * 2.6 + 0.16;
      var tint = mix(vec3f(0.72, 0.82, 1.0), vec3f(1.0, 0.88, 0.72), fract(h.y * 7.1));
      tint = mix(tint, vec3f(1.0, 0.64, 0.42), step(0.93, h.z) * 0.7);
      acc += tint * (core * (0.72 + 0.28 * core) + glow) * bright;
    }
  }
  return acc;
}

fn starLayer(dir: vec3f, scale: f32, density: f32, seed: f32, sizeK: f32) -> vec3f {
  let lon = atan2(dir.x, dir.z);
  let lat = asin(clamp(dir.y, -1.0, 1.0));
  let cl = max(cos(lat), 0.14);
  return starField(vec2f(lon * cl * scale, lat * scale), density, seed, sizeK);
}

// Глубокое небо: почти чёрный фон, наклонная полоса Млечного Пути с
// облаками, тёмными пылевыми прожилками и тёплым ядром, редкие звёзды
// разных цветов и яркости (без «снега» из мелкой крупы). На ПК (detail = 1) —
// второй слой мелких прожилок и россыпь далёких слабых звёзд.
fn skyColor(dir: vec3f, oct: i32, detail: f32) -> vec3f {
  var col = vec3f(0.0009, 0.0012, 0.0028);
  let galN = normalize(vec3f(0.34, 0.84, -0.42));
  let gl = dot(dir, galN);
  let lat = abs(gl);
  let lat2 = lat * lat;
  let band = exp(-lat2 / 0.026);
  let halo = exp(-lat2 / 0.120);
  let p = dir * 2.6;
  let n1 = fbm(p + vec3f(3.1, 1.7, 0.0), oct);
  let n2 = fbm(p * 2.15 + vec3f(0.0, 5.2, 1.3), max(oct - 1, 1));
  let n3 = fbm(dir * 5.4 + vec3f(1.9, 0.3, 4.1), max(oct - 2, 1));
  let rift = smoothstep(0.44, 0.66, n3) * exp(-lat2 / 0.010);
  var riftB = 0.0;
  if (detail > 0.5) {
    let n4 = fbm(dir * 11.5 + vec3f(4.3, 2.1, 7.7), max(oct - 3, 2));
    riftB = smoothstep(0.46, 0.70, n4) * exp(-lat2 / 0.007);
  }
  let dustK = (1.0 - 0.90 * rift) * (1.0 - 0.72 * riftB);
  let dust2 = (1.0 - 0.80 * rift) * (1.0 - 0.72 * riftB);
  let clouds = smoothstep(0.28, 0.80, 0.62 * n1 + 0.38 * n2);
  let cloud = band * (0.20 + 0.95 * clouds);
  let core = exp(-lat2 / 0.0055) * smoothstep(0.25, 0.85, 0.55 * n1 + 0.45 * n2 + 0.15);
  let mwCol = mix(vec3f(0.13, 0.18, 0.36), vec3f(0.62, 0.50, 0.34), clamp(core * 1.1 + 0.22 * n2, 0.0, 1.0));
  col += mwCol * cloud * dustK * 0.34;
  col += vec3f(0.26, 0.14, 0.24) * exp(-lat2 / 0.012) * smoothstep(0.45, 0.85, n2) * dust2 * 0.085;
  col += vec3f(0.07, 0.10, 0.20) * halo * (0.25 + 0.75 * n1) * 0.14;
  col += starLayer(dir, 9.0, 0.20, 1.0, 0.92) * 1.15;
  col += starLayer(dir, 23.0, 0.12, 7.0, 1.12) * 0.80;
  col += starLayer(dir, 51.0, 0.075, 13.0, 1.35) * 0.55;
  col += starLayer(dir, 37.0, 0.15, 29.0, 1.15) * (0.14 + 2.5 * band * (1.0 - 0.65 * rift)) * 0.62;
  if (detail > 0.5) {
    col += starLayer(dir, 71.0, 0.10, 41.0, 1.12) * 0.42;
  }
  return col;
}

// Тонкий аккреционный диск: вызывается в точке пересечения луча с плоскостью
// y = 0. Возвращает (излучение с учётом непрозрачности, альфа) для slab-модели:
// col += rgb * trans; trans *= 1 - a.
fn diskSample(p: vec3f, rayDir: vec3f, time: f32, spin: f32, diskOuter: f32,
              bright: f32, temp: f32, fill: f32, q: f32, oct: i32, dust: f32, detail: f32) -> vec4f {
  let rho = length(p.xz);
  let rin = diskInner(spin);
  if (rho < rin || rho > diskOuter) { return vec4f(0.0); }
  let x = rho / rin;
  let tn = diskTempNorm(x);
  if (tn < 0.002) { return vec4f(0.0); }
  let rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);

  // Коротирующие координаты: дифференциальное кеплеровское вращение.
  let om = 0.70710678 * pow(rho, -1.5) * (1.0 + 0.35 * spin);
  let ang = -om * time;
  let ca = cos(ang);
  let sa = sin(ang);
  let rx = p.x * ca - p.z * sa;
  let rz = p.x * sa + p.z * ca;
  let cph = rx / rho;
  let sph = rz / rho;

  // Крупная турбулентность, концентрические кольца, тонкие волокна и зерно.
  let n1 = fbm(vec3f(rx * 0.70, rho * 0.50, rz * 0.70) + vec3f(1.7, 3.1, 0.4), oct);
  let n2 = fbm(vec3f(cph * 1.65 + 2.3, rho * 3.05 + (n1 - 0.5) * 1.7, sph * 1.65 - 1.1), max(oct - 1, 1));
  let lane = smoothstep(0.36, 0.68, n2);
  let turb = smoothstep(0.22, 0.80, n1);
  let ringPh = rho * 9.2 + (n1 - 0.5) * 4.4 + 1.1 * sin(cph * 2.0 + sph * 2.0 + rho * 3.1);
  let rings = 0.5 + 0.5 * sin(ringPh);
  let ringHi = smoothstep(0.58, 0.96, rings);
  let ringLo = 1.0 - smoothstep(0.04, 0.42, rings);
  let fib = vnoise(vec3f(cph * 5.2 + (n2 - 0.5) * 2.2, rho * 7.8 + (n1 - 0.5) * 1.8, sph * 5.2 + 0.9) + vec3f(0.0, time * 0.012, 0.0));
  let fiber = smoothstep(0.54, 0.86, fib);
  let grain = vnoise(vec3f(rx * 4.3, rho * 6.1, rz * 4.3) + vec3f(0.0, time * 0.015, 0.0));
  var tex = 0.27 + 0.62 * lane + 0.56 * (turb - 0.5) + 0.24 * ringHi - 0.14 * ringLo + 0.26 * fiber;
  var fiber2 = 0.0;
  var spArm = 0.0;
  if (detail > 0.5) {
    // ПК: закрученные двухрукавные спиральные волны плотности и второй, более
    // тонкий слой волокон — диск плотнее, контрастнее и «тканевее».
    let spA = 3.6 * log(rho) + 1.8 * (n1 - 0.5) + 0.5 * sin(rho * 1.9);
    let spiral = 0.5 + 0.5 * (2.0 * cph * sph * cos(spA) + (cph * cph - sph * sph) * sin(spA));
    spArm = smoothstep(0.50, 0.94, spiral);
    let fib2 = vnoise(vec3f(cph * 9.6 + (n2 - 0.5) * 3.0, rho * 13.2 + (n1 - 0.5) * 2.4, sph * 9.6 - 1.7) + vec3f(0.0, time * 0.02, 0.0));
    fiber2 = smoothstep(0.58, 0.88, fib2);
    tex = tex * (0.90 + 0.16 * spArm + 0.22 * fiber2) + 0.12 * spArm + 0.16 * fiber2;
  }
  tex = max(tex, 0.04) * (0.85 + 0.28 * grain);

  // Оптическая толщина: плотнее внутри, прозрачнее в зазорах и у края.
  let dk = clamp(dust, 0.2, 2.0);
  let radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  var tauK = 2.9;
  if (detail > 0.5) { tauK = 2.9 * (1.14 + 0.10 * spArm); }
  let tau = tauK * (0.30 + 0.70 * dk) * tex * radial * pow(rin / rho, 0.35);
  let alpha = 1.0 - exp(-tau);
  if (alpha < 0.003) { return vec4f(0.0); }

  // Чёрнотельное свечение: T^4-подобная яркость, цвет от наблюдаемой температуры.
  // Экспозиция откалибрована так, чтобы золото/оранжевый читались в середине
  // диска, а в белое уходили только ISCO и приближающаяся сторона.
  let freq = diskShift(p, rayDir, rho, spin);
  let tp = pow(clamp(temp, 0.4, 2.0), 0.60);
  let tc0 = tn * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  // Горячие сгустки у ISCO: плотные волокна у внутреннего края разогреты сильнее.
  let kk = (x - 1.16) / 0.40;
  let knots = smoothstep(0.60, 0.86, fib) * exp(-kk * kk);
  var tc = tc0 + 0.10 * knots;
  var emisMod = 0.80 + 0.34 * turb + 0.26 * fiber + 0.08 * ringHi;
  if (detail > 0.5) {
    tc += 0.07 * fiber2 * (1.0 - smoothstep(1.0, 2.6, x)) + 0.04 * spArm * (1.0 - smoothstep(0.9, 2.2, x));
    emisMod = 0.76 + 0.34 * turb + 0.20 * fiber + 0.08 * ringHi + 0.22 * fiber2 + 0.20 * spArm;
  }
  let col = diskPalette(tc);
  let intenK = 0.66 + 0.28 * fill + 0.05 * q;
  let hotK = tp * (1.0 + 0.18 * q);
  let ik = (x - 1.08) / 0.13;
  let isco = 1.0 + 0.46 * exp(-ik * ik);
  let radE = pow(tn, 2.5) + 0.14 * tn;
  let emis = 0.40 * bright * intenK * hotK * radE * pow(freq, 1.55) * (isco + 0.60 * knots) * emisMod;
  return vec4f(col * emis * alpha, alpha);
}

// Мягкое утолщение диска: слабое свечение «атмосферы» над плоскостью.
// Возвращает излучение на единицу длины луча (без поглощения).
fn diskGlow(p: vec3f, rayDir: vec3f, time: f32, spin: f32, diskOuter: f32,
            bright: f32, temp: f32, fill: f32, q: f32, oct: i32, dust: f32, detail: f32) -> vec3f {
  let rho = length(p.xz);
  let rin = diskInner(spin);
  if (rho < rin || rho > diskOuter) { return vec3f(0.0); }
  let hA = 0.032 + 0.013 * rho;
  let yk = p.y / hA;
  if (abs(yk) > 3.0) { return vec3f(0.0); }
  let x = rho / rin;
  let tn = diskTempNorm(x);
  if (tn < 0.002) { return vec3f(0.0); }
  let rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);
  let radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  let om = 0.70710678 * pow(rho, -1.5) * (1.0 + 0.35 * spin);
  let ax = -om * time;
  let ca = cos(ax);
  let sa = sin(ax);
  let rx = p.x * ca - p.z * sa;
  let rz = p.x * sa + p.z * ca;
  let cph = rx / rho;
  let sph = rz / rho;
  let nz = vnoise(vec3f(rx * 0.95, rho * 1.35 + time * 0.02, rz * 0.95));
  let band = 0.55 + 0.45 * sin(rho * 5.2 + 2.2 * cph + 1.8 * sph + 2.4 * nz);
  var dens = smoothstep(0.15, 0.85, band) * (0.45 + 0.55 * nz) * (0.84 + 0.16 * sin(rho * 8.3 + 2.0 * sph - 1.4 * cph + 3.0 * nz));
  let freq = diskShift(p, rayDir, rho, spin);
  let tp = pow(clamp(temp, 0.4, 2.0), 0.60);
  let tc = tn * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  let col = diskPalette(tc);
  let intenK = 0.66 + 0.28 * fill + 0.05 * q;
  let hotK = tp * (1.0 + 0.18 * q);
  let radE = pow(tn, 2.5) + 0.14 * tn;
  let emis = 0.38 * bright * intenK * hotK * radE * pow(freq, 1.55);
  let dk = clamp(dust, 0.2, 2.0);
  var glowK = 0.34 + 0.12 * dk;
  if (detail > 0.5) {
    // ПК: мелкая струйчатость атмосферы и разогретая внутренняя корона.
    let band2 = 0.5 + 0.5 * sin(rho * 15.5 + 3.1 * cph - 2.4 * sph + 4.0 * nz + 0.8 * sin(rho * 21.0 - 3.0 * cph));
    let hx = (x - 1.12) / 0.30;
    let hot = exp(-hx * hx);
    dens *= (0.82 + 0.30 * smoothstep(0.30, 0.85, band2)) * (1.0 + 0.12 * hot);
    glowK *= 1.0 + 0.60 * hot;
  }
  return col * emis * radial * dens * exp(-yk * yk) * glowK;
}

fn jetSample(p: vec3f, time: f32, q: f32, oct: i32) -> vec3f {
  if (q <= 0.002) { return vec3f(0.0); }
  let ay = abs(p.y);
  if (ay < 0.9 || ay > 28.0) { return vec3f(0.0); }
  let rho = length(p.xz);
  let halfW = 0.13 + 0.075 * (ay - 0.9);
  if (rho > halfW * 3.4) { return vec3f(0.0); }
  let ang = atan2(p.z, p.x);
  let helix = ang * 2.0 + p.y * 0.9 - time * 2.4;
  let kn = vnoise(vec3f(p.x * 0.7, ay * 0.55, p.z * 0.7) + vec3f(0.0, time * 0.5, 0.0));
  let n = 0.55 + 0.45 * sin(helix + 2.5 * kn);
  let core = exp(-(rho * rho) / (halfW * halfW) * 1.6);
  let fall = exp(-ay * 0.16) * smoothstep(0.9, 2.6, ay);
  let col = mix(vec3f(0.32, 0.52, 1.0), vec3f(0.95, 0.85, 1.0), core);
  return col * core * n * fall * q * 2.2;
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
  let dTemp = G.p1.y;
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
  let ringCol = photonRing(p, v, h2, spin, dBright, dTemp, fill, quasar, dust, detail);

  for (var i = 0; i < 320; i = i + 1) {
    if (i >= steps) { break; }
    let r2 = dot(p, p);
    let r = sqrt(r2);
    if (r < 1.02) { captured = true; break; }
    if (r > 84.0 && dot(p, v) > 0.0) { break; }

    var dl = clamp(0.10 * r + 0.03, 0.05, 1.6 + 0.07 * max(r - 24.0, 0.0));
    if (r < 4.0) { dl = min(dl, 0.05 + 0.035 * r); }
    if (r < diskOuter + 2.0 && abs(p.y) < 2.0) { dl = min(dl, 0.14 + 0.016 * r); }
    if (quasar > 0.01 && abs(p.y) > 0.8 && abs(p.y) < 28.0 && length(p.xz) < 2.2 + 0.16 * abs(p.y)) {
      dl = min(dl, 0.34 + 0.03 * abs(p.y));
    }
    if (explosion > 0.001 && abs(r - shockR) < 1.6) { dl = min(dl, 0.2); }

    // Мягкое утолщение диска: слабое свечение атмосферы над плоскостью.
    if (abs(p.y) < 0.75) {
      let rhoA = length(p.xz);
      if (rhoA > 1.8 && rhoA < diskOuter) {
        let hA = 0.032 + 0.013 * rhoA;
        if (abs(p.y) < hA * 3.0) {
          dl = min(dl, max(hA * 0.6, 0.035));
          col += diskGlow(p, normalize(v), time, spin, diskOuter, dBright, dTemp, fill, quasar, oct, dust, detail) * dl * trans;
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
          let dsk = diskSample(pc, normalize(v), time, spin, diskOuter, dBright, dTemp, fill, quasar, oct, dust, detail);
          col += dsk.rgb * trans;
          trans *= 1.0 - dsk.a;
        }
      }
    }

    var emit = jetSample(p, time, quasar, oct) * dl;
    if (quasar > 0.002) {
      let halo = exp(-r * 0.55) * 0.032 + exp(-r * 1.35) * 0.075;
      emit += vec3f(0.68, 0.82, 1.0) * halo * quasar * quasar * dl;
    }
    if (explosion > 0.001) {
      let shell = exp(-abs(r - shockR) * 5.0) * (1.0 - smoothstep(0.7, 1.0, explosion));
      emit += vec3f(0.55, 0.76, 1.0) * shell * (0.35 + 0.65 * quasar) * 0.2 * dl;
    }
    col += emit * trans;
    if (trans < 0.003) { break; }

    // Геодезическая: ньютоновское приближение Шварцшильда в rs=1
    let a = -1.5 * h2 * p / (r2 * r2 * r);
    v += a * dl;
    // увлечение пространства вращением дыры (небольшая поправка)
    v += cross(vec3f(0.0, 1.0, 0.0), p) * (spin * 0.10 * dl / (r2 * r + 0.6));
    p += v * dl;
  }

  if (!captured) {
    col += skyColor(normalize(v), oct, detail) * trans;
  }
  col += ringCol * trans;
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
  let ring = exp(-pow((r - ringR) / 0.055, 2.0)) * (1.0 - smoothstep(0.68, 1.0, explosion));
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

  let gn = fract(sin(dot(input.uv * res + vec2f(time * 13.7, time * 7.3), vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += vec3f(gn * grain);
  col = mix(col, vec3f(0.93, 0.96, 1.0), clamp((flash - 0.78) * 3.2, 0.0, 1.0));
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

  window.BHWgsl = {
    scene: function () { return COMMON + VS + SCENE; },
    bright: function () { return COMMON + VS + BRIGHT; },
    blur: function () { return COMMON + VS + BLUR; },
    composite: function () { return COMMON + VS + COMPOSITE; }
  };
})();
