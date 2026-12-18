// WGSL-шейдеры симуляции чёрной дыры (WebGPU): геодезические лучи в метрике
// Шварцшильда с увлечением пространства, тонкий аккреционный диск с чёрнотельным
// свечением, доплеровским и гравитационным сдвигом, самозатенением и кольцами,
// линзированное звёздное небо с Млечным Путём, джеты и вспышка квазара,
// bloom/композит и compute-частицы пыли в плоскости диска.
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
  p5: vec4f,       // shadowRadiusNdc, resW, resH, activeParticles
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
      let rad = (0.019 + 0.036 * h.y * h.y) * sizeK;
      let core = exp(-d * d / (rad * rad));
      let glow = 0.09 * exp(-d * d / (rad * rad * 5.0));
      let bright = pow(h.z, 2.2) * 2.0 + 0.24;
      var tint = mix(vec3f(0.72, 0.82, 1.0), vec3f(1.0, 0.88, 0.72), fract(h.y * 7.1));
      tint = mix(tint, vec3f(1.0, 0.64, 0.42), step(0.93, h.z) * 0.7);
      acc += tint * (core + glow) * bright;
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

// Глубокое небо: тёмный фон, наклонная полоса Млечного Пути с тёмными
// пылевыми прожилками и тёплым ядром, звёзды разных цветов и яркости.
fn skyColor(dir: vec3f, oct: i32) -> vec3f {
  var col = vec3f(0.0013, 0.0018, 0.0040);
  let galN = normalize(vec3f(0.34, 0.84, -0.42));
  let gl = dot(dir, galN);
  let lat = abs(gl);
  let band = exp(-(lat * lat) / 0.030);
  let halo = exp(-(lat * lat) / 0.130);
  let p = dir * 2.6;
  let n1 = fbm(p + vec3f(3.1, 1.7, 0.0), oct);
  let n2 = fbm(p * 2.15 + vec3f(0.0, 5.2, 1.3), max(oct - 1, 1));
  let n3 = fbm(dir * 5.4 + vec3f(1.9, 0.3, 4.1), max(oct - 2, 1));
  let rift = smoothstep(0.44, 0.66, n3) * exp(-(lat * lat) / 0.012);
  let cloud = band * (0.30 + 0.95 * smoothstep(0.30, 0.80, n1));
  let core = exp(-(lat * lat) / 0.007);
  let mwCol = mix(vec3f(0.17, 0.23, 0.40), vec3f(0.52, 0.43, 0.30), clamp(core * 0.9 + 0.25 * n2, 0.0, 1.0));
  col += mwCol * cloud * (1.0 - 0.85 * rift) * 0.32;
  col += vec3f(0.10, 0.13, 0.22) * halo * (0.25 + 0.75 * n2) * 0.13;
  col += starLayer(dir, 11.0, 0.26, 1.0, 1.0) * 1.05;
  col += starLayer(dir, 27.0, 0.18, 7.0, 1.25) * 0.78;
  col += starLayer(dir, 59.0, 0.12, 13.0, 1.55) * 0.55;
  col += starLayer(dir, 43.0, 0.20, 29.0, 1.35) * (0.30 + 2.1 * band * (1.0 - 0.6 * rift)) * 0.62;
  return col;
}

// Тонкий аккреционный диск: вызывается в точке пересечения луча с плоскостью
// y = 0. Возвращает (излучение с учётом непрозрачности, альфа) для slab-модели:
// col += rgb * trans; trans *= 1 - a.
fn diskSample(p: vec3f, rayDir: vec3f, time: f32, spin: f32, diskOuter: f32,
              bright: f32, temp: f32, fill: f32, q: f32, oct: i32, dust: f32) -> vec4f {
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

  // Крупная турбулентность + тонкие концентрические полосы и волокна.
  let n1 = fbm(vec3f(rx * 0.70, rho * 0.50, rz * 0.70) + vec3f(1.7, 3.1, 0.4), oct);
  let n2 = fbm(vec3f(cph * 1.65 + 2.3, rho * 3.05 + (n1 - 0.5) * 1.7, sph * 1.65 - 1.1), max(oct - 1, 1));
  let lane = smoothstep(0.36, 0.68, n2);
  let turb = smoothstep(0.22, 0.80, n1);
  var tex = max(0.30 + 0.72 * lane + 0.62 * (turb - 0.5), 0.05);
  let grain = vnoise(vec3f(rx * 4.3, rho * 6.1, rz * 4.3) + vec3f(0.0, time * 0.015, 0.0));
  tex *= 0.86 + 0.28 * grain;

  // Оптическая толщина: плотнее внутри, прозрачнее в зазорах и у края.
  let dk = clamp(dust, 0.2, 2.0);
  let radial = smoothstep(0.0, 0.03, rn) * (1.0 - smoothstep(0.60, 1.0, rn));
  let tau = 2.9 * (0.30 + 0.70 * dk) * tex * radial * pow(rin / rho, 0.35);
  let alpha = 1.0 - exp(-tau);
  if (alpha < 0.003) { return vec4f(0.0); }

  // Чёрнотельное свечение: T^4-подобная яркость, цвет от наблюдаемой температуры.
  // Экспозиция откалибрована так, чтобы золото/оранжевый читались в середине
  // диска, а в белое уходили только ISCO и приближающаяся сторона.
  let freq = diskShift(p, rayDir, rho, spin);
  let tp = pow(clamp(temp, 0.4, 2.0), 0.60);
  let tc = tn * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  let col = diskPalette(tc);
  let intenK = 0.66 + 0.28 * fill + 0.05 * q;
  let hotK = tp * (1.0 + 0.18 * q);
  let isco = 1.0 + 0.42 * exp(-pow((x - 1.10) / 0.16, 2.0));
  let radE = pow(tn, 2.5) + 0.14 * tn;
  let emis = 0.38 * bright * intenK * hotK * radE * pow(freq, 1.55) * isco * (0.82 + 0.36 * turb);
  return vec4f(col * emis * alpha, alpha);
}

// Мягкое утолщение диска: слабое свечение «атмосферы» над плоскостью.
// Возвращает излучение на единицу длины луча (без поглощения).
fn diskGlow(p: vec3f, rayDir: vec3f, time: f32, spin: f32, diskOuter: f32,
            bright: f32, temp: f32, fill: f32, q: f32, oct: i32, dust: f32) -> vec3f {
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
  let radial = smoothstep(0.0, 0.03, rn) * (1.0 - smoothstep(0.60, 1.0, rn));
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
  let dens = smoothstep(0.15, 0.85, band) * (0.45 + 0.55 * nz);
  let freq = diskShift(p, rayDir, rho, spin);
  let tp = pow(clamp(temp, 0.4, 2.0), 0.60);
  let tc = tn * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  let col = diskPalette(tc);
  let intenK = 0.66 + 0.28 * fill + 0.05 * q;
  let hotK = tp * (1.0 + 0.18 * q);
  let radE = pow(tn, 2.5) + 0.14 * tn;
  let emis = 0.38 * bright * intenK * hotK * radE * pow(freq, 1.55);
  let dk = clamp(dust, 0.2, 2.0);
  let glowK = 0.30 + 0.12 * dk;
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

  var col = vec3f(0.0);
  var trans = 1.0;
  var captured = false;
  let shockR = 2.0 + explosion * 26.0;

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

    let vn = normalize(v);

    // Мягкое утолщение диска: слабое свечение атмосферы над плоскостью.
    if (abs(p.y) < 0.75) {
      let rhoA = length(p.xz);
      if (rhoA > 1.8 && rhoA < diskOuter) {
        let hA = 0.032 + 0.013 * rhoA;
        if (abs(p.y) < hA * 3.0) {
          dl = min(dl, max(hA * 0.6, 0.035));
          col += diskGlow(p, vn, time, spin, diskOuter, dBright, dTemp, fill, quasar, oct, dust) * dl * trans;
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
          let dsk = diskSample(pc, vn, time, spin, diskOuter, dBright, dTemp, fill, quasar, oct, dust);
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
    col += skyColor(normalize(v), oct) * trans;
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

  const PARTICLE = String.raw`
struct Part {
  pos: vec4f,
  vel: vec4f,
  info: vec4f, // size, seed, hue, life
};
@group(0) @binding(1) var<storage, read> parts: array<Part>;

struct POut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) col: vec3f,
  @location(2) seed: f32,
};

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> POut {
  var o: POut;
  let pt = parts[ii];
  let d = pt.pos.xyz - G.camPos.xyz;
  let z = dot(d, G.camFwd.xyz);
  let tanH = G.camPos.w;
  let aspect = G.camRight.w;
  let safeZ = max(z, 0.55);
  let ndcX = dot(d, G.camRight.xyz) / (safeZ * tanH * aspect);
  let ndcY = dot(d, G.camUp.xyz) / (safeZ * tanH);
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let c = corners[vi];
  let camDist = length(G.camPos.xyz);
  let sizeK = clamp(0.045 * camDist, 0.8, 4.5);
  let dimK = 1.0 / (1.0 + 0.20 * (sizeK - 1.0) * (sizeK - 1.0));
  // Яркость одной пылинки почти не зависит от качества: при малом числе
  // частиц слой просто реже, а не превращается в крупные яркие «конфетти».
  let countK = 0.30 * pow(10000.0 / max(G.p5.w, 1000.0), 0.22);
  let dustK = 0.72 + 0.28 * clamp(G.p2.z, 0.2, 2.0);
  let sizeW = pt.info.x * dustK * sizeK;
  let radius = min(sizeW / (safeZ * tanH), 0.018);

  // Пылинка — вытянутый вдоль скорости стрик; у внутреннего края ярче и белее.
  let r = length(pt.pos.xyz);
  let outer = G.p0.w;
  let heat = 1.0 - smoothstep(3.0, outer * 1.08, r);
  let speed = length(pt.vel.xyz);
  let vxN = dot(pt.vel.xyz, G.camRight.xyz);
  let vyN = dot(pt.vel.xyz, G.camUp.xyz);
  let tg = normalize(vec3f(-pt.pos.z, 0.0, pt.pos.x) + vec3f(0.0001, 0.0, 0.0001));
  let txN = dot(tg, G.camRight.xyz);
  let tyN = dot(tg, G.camUp.xyz);
  let vlen = sqrt(vxN * vxN + vyN * vyN);
  let tlen = max(sqrt(txN * txN + tyN * tyN), 0.0001);
  let useVel = smoothstep(0.01, 0.05, speed) * smoothstep(0.25, 0.6, vlen / max(speed, 0.0001));
  let dxs = mix(txN / tlen, vxN / max(vlen, 0.0001), useVel) * aspect;
  let dys = mix(tyN / tlen, vyN / max(vlen, 0.0001), useVel);
  let dlen = max(sqrt(dxs * dxs + dys * dys), 0.0001);
  let dir = vec2f(dxs / dlen, dys / dlen);
  let stretch = 1.05 + (0.55 + 1.70 * heat) * smoothstep(0.05, 0.28, speed);
  let rL = min(radius * stretch, 0.032);

  // Тень дыры прячет только то, что позади неё; пыль перед дырой видна,
  // пока не пересечёт фотонное кольцо и не погаснет.
  let zBH = -dot(G.camPos.xyz, G.camFwd.xyz);
  let dx = (ndcX - G.p4.z) * aspect;
  let dy = ndcY - G.p4.w;
  let sr = G.p5.x * 1.02;
  let hidden = ((dx * dx + dy * dy) < (sr * sr) && z > zBH + 0.5) || z < 0.2 || r < 1.55;
  let rW = select(radius, 0.0, hidden);
  let rLv = select(rL, 0.0, hidden);
  let offX = -dir.y * c.x * rW + dir.x * c.y * rLv;
  let offY = dir.x * c.x * rW + dir.y * c.y * rLv;
  o.pos = vec4f(ndcX + offX / aspect, ndcY + offY, 0.0, 1.0);
  o.uv = c;
  o.seed = pt.info.y;

  // Тёплая пыль диска: оранжево-золотая снаружи, белее у внутреннего края.
  let hueJit = 0.86 + 0.28 * pt.info.z;
  var col = mix(vec3f(1.32, 0.60, 0.22), vec3f(1.78, 1.32, 0.80), heat) * hueJit;
  col = mix(col, vec3f(1.85, 1.76, 1.62), smoothstep(0.58, 1.0, heat) * 0.45);
  let fade = (1.0 - smoothstep(135.0, 205.0, z)) * smoothstep(1.8, 6.0, safeZ) * (0.42 + 0.68 * pt.info.w);
  let plunge = smoothstep(1.75, 2.75, r);
  let hotBoost = 1.0 + 0.9 * heat * heat;
  let bright = (0.42 + 0.50 * G.p1.x) * (0.62 + 0.42 * G.p1.z) * (1.0 + 0.28 * G.p1.w + 0.9 * G.p4.y) * 0.45 * dimK * countK;
  let areaK = inverseSqrt(max(stretch, 1.0));
  o.col = col * bright * fade * plunge * hotBoost * areaK;
  return o;
}

@fragment fn fs(input: POut) -> @location(0) vec4f {
  let d2 = dot(input.uv, input.uv);
  if (d2 > 1.0) { discard; }
  let ph = input.seed * 6.2831853;
  let cx = input.uv.x;
  let cy = input.uv.y;
  let ac = exp(-cx * cx * 3.6);
  let al = exp(-cy * cy * 2.2) * (1.0 - smoothstep(0.55, 1.0, abs(cy)));
  let wob = 0.72 + 0.28 * sin(cx * 5.6 + ph) * cos(cy * 4.7 + ph * 1.7);
  let a = ac * al * wob * (1.0 - smoothstep(0.60, 1.0, d2));
  let col = input.col * a;
  if (dot(col, col) < 0.00000001) { discard; }
  return vec4f(col, 1.0);
}
`;

  const COMPUTE = String.raw`
struct Part {
  pos: vec4f,
  vel: vec4f,
  info: vec4f, // size, seed, hue, life
};
@group(0) @binding(1) var<storage, read_write> parts: array<Part>;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&parts)) { return; }
  var pt = parts[i];
  let dt = clamp(G.p4.x, 0.0, 0.4);
  if (dt <= 0.00001 && G.p4.y <= 0.001) { return; }

  var p = pt.pos.xyz;
  var v = pt.vel.xyz;
  var info = pt.info;
  let mu = 0.5;
  let axis = vec3f(0.0, 1.0, 0.0);
  let outer = G.p0.w;

  // Вспышка квазара: разовый импульс наружу вдоль плоскости диска.
  if (G.p4.y > 0.001) {
    let dir = normalize(vec3f(p.x, p.y * 0.35, p.z) + vec3f(0.0001, 0.0002, 0.0));
    let h = hash31(vec3f(info.y * 91.7 + p.x, info.z * 37.3 + p.z, G.p0.x + 3.7));
    v += dir * G.p4.y * (0.35 + 0.75 * h);
    v += cross(axis, p) * (0.12 * G.p4.y / (1.0 + 0.12 * dot(p, p)));
  }

  var r2 = max(dot(p, p), 0.25);
  var r = sqrt(r2);
  // притяжение к дыре (псевдоньютоновский потенциал)
  v += (-mu * p / (r2 * r + 0.05)) * dt;
  // увлечение вращением: подкручивает пыль в ту же сторону, что и диск
  v += vec3f(-p.z, 0.0, p.x) * (G.p0.z * 0.05 * dt / (r2 + 1.0));

  // Плоскость диска: вертикальное сплющивание и вязкое торможение —
  // пыль теряет момент и спирально уходит внутрь, к фотонному кольцу.
  if (r < outer * 1.6 && abs(p.y) < 1.5 + 0.07 * r) {
    let inK = 1.0 - smoothstep(4.0, outer * 1.45, r);
    v.y -= (p.y * 1.4 + v.y * 1.8) * dt * (0.35 + 0.45 * inK);
    let tang = vec3f(-p.z, 0.0, p.x);
    let tt = max(dot(tang, tang), 0.01);
    let visc = 0.004 + 0.030 * inK;
    v -= tang * (dot(v, tang) / tt) * visc * dt;
  }
  // За фотонным кольцом пыль стремительно проваливается и гаснет.
  if (r < 2.9) {
    let pl = 1.0 - smoothstep(1.6, 2.9, r);
    v *= exp(-dt * (1.0 + 5.0 * pl));
    v -= (p / r) * (1.6 * pl * dt);
  }
  v *= exp(-0.008 * dt);
  p += v * dt;

  r2 = dot(p, p);
  r = sqrt(r2);
  info.w -= dt * 0.0032;
  if (r < 1.85 || r > outer * 1.95 || info.w < 0.0) {
    let seed = vec3f(f32(i) * 0.137 + 0.31, info.y * 51.3 + 1.9, G.p0.x * 0.731 + 2.7);
    let h = hash33(seed);
    let h2 = hash33(seed + vec3f(11.7, 5.3, 9.1));
    // Новая пылинка приходит из внешней части плоскости диска.
    let rrMin = 4.2;
    let rrMax = outer * 1.10;
    let rr = rrMin * pow(rrMax / rrMin, h.y);
    let hgt = 0.03 + 0.013 * rr;
    let yy = (h2.x + h2.y - 1.0) * hgt;
    let ang = h.z * 6.2831853 + 0.5 * (h2.x - 0.5);
    let vcirc = sqrt(mu / rr) * (0.94 + 0.08 * fract(h.z * 7.7));
    p = vec3f(cos(ang) * rr, yy, sin(ang) * rr);
    v = vec3f(-sin(ang) * vcirc, (h2.z - 0.5) * 0.03, cos(ang) * vcirc);
    info.w = mix(0.55, 1.0, h2.y);
  }
  pt.pos = vec4f(p, pt.pos.w);
  pt.vel = vec4f(v, pt.vel.w);
  pt.info = info;
  parts[i] = pt;
}
`;

  window.BHWgsl = {
    scene: function () { return COMMON + VS + SCENE; },
    bright: function () { return COMMON + VS + BRIGHT; },
    blur: function () { return COMMON + VS + BLUR; },
    composite: function () { return COMMON + VS + COMPOSITE; },
    particle: function () { return COMMON + PARTICLE; },
    compute: function () { return COMMON + COMPUTE; }
  };
})();
