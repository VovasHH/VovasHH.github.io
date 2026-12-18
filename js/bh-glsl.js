// GLSL ES 3.00 (WebGL2) — запасной рендер: те же геодезические лучи, тонкий
// аккреционный диск с чёрнотельным свечением, доплером/гравитацией и
// самозатенением, линзированное небо с Млечным Путём, фотонное кольцо,
// джеты и вспышка квазара в одном проходе + ACES/виньетка/зерно.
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
out vec4 fragColor;
in vec2 vUv;

uniform vec2 uRes;
uniform vec3 uCamPos, uCamRight, uCamUp, uCamFwd;
uniform float uTanH, uAspect;
uniform float uTime, uMass, uSpin, uDiskOuter, uDBright, uDTemp, uFill, uQuasar;
uniform float uFlash, uExplosion, uDust, uExposure, uGrain, uSeed, uDetail;
uniform int uSteps, uOctaves;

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
  float t = pow(1.0 / xi, 0.75) * pow(max(7.0 * (1.0 - sqrt(1.0 / xi)), 0.0), 0.25);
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
vec3 photonRing(vec3 p0, vec3 v0, float h2, float spin, float bright, float temp,
                float fill, float q, float dust, float detail) {
  float b = sqrt(max(h2, 0.0));
  float bc = 2.602 + 0.018 * spin;
  if (abs(b - bc) > 0.36) return vec3(0.0);
  bool hi = detail > 0.5;
  float tp = pow(clamp(temp, 0.4, 2.0), 0.60);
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
  float tc = 1.10 * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  vec3 col = diskPalette(tc);
  float intenK = 0.66 + 0.28 * fill + 0.05 * q;
  float hotK = tp * (1.0 + 0.18 * q);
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
      float rad = (0.015 + 0.030 * h.y * h.y) * sizeK;
      float core = exp(-d * d / (rad * rad));
      float glow = 0.075 * exp(-d * d / (rad * rad * 4.2));
      float bright = pow(h.z, 2.8) * 2.6 + 0.16;
      vec3 tint = mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.88, 0.72), fract(h.y * 7.1));
      tint = mix(tint, vec3(1.0, 0.64, 0.42), step(0.93, h.z) * 0.7);
      acc += tint * (core * (0.72 + 0.28 * core) + glow) * bright;
    }
  }
  return acc;
}
vec3 starLayer(vec3 dir, float scale, float density, float seed, float sizeK) {
  float lon = atan(dir.x, dir.z);
  float lat = asin(clamp(dir.y, -1.0, 1.0));
  float cl = max(cos(lat), 0.14);
  return starField(vec2(lon * cl * scale, lat * scale), density, seed, sizeK);
}
vec3 skyColor(vec3 dir, int oct, float detail) {
  vec3 col = vec3(0.0009, 0.0012, 0.0028);
  vec3 galN = normalize(vec3(0.34, 0.84, -0.42));
  float gl = dot(dir, galN);
  float lat = abs(gl);
  float lat2 = lat * lat;
  float band = exp(-lat2 / 0.026);
  float halo = exp(-lat2 / 0.120);
  vec3 p = dir * 2.6;
  float n1 = fbm(p + vec3(3.1, 1.7, 0.0), oct);
  float n2 = fbm(p * 2.15 + vec3(0.0, 5.2, 1.3), max(oct - 1, 1));
  float n3 = fbm(dir * 5.4 + vec3(1.9, 0.3, 4.1), max(oct - 2, 1));
  float rift = smoothstep(0.44, 0.66, n3) * exp(-lat2 / 0.010);
  float riftB = 0.0;
  if (detail > 0.5) {
    float n4 = fbm(dir * 11.5 + vec3(4.3, 2.1, 7.7), max(oct - 3, 2));
    riftB = smoothstep(0.46, 0.70, n4) * exp(-lat2 / 0.007);
  }
  float dustK = (1.0 - 0.90 * rift) * (1.0 - 0.72 * riftB);
  float dust2 = (1.0 - 0.80 * rift) * (1.0 - 0.72 * riftB);
  float clouds = smoothstep(0.28, 0.80, 0.62 * n1 + 0.38 * n2);
  float cloud = band * (0.20 + 0.95 * clouds);
  float core = exp(-lat2 / 0.0055) * smoothstep(0.25, 0.85, 0.55 * n1 + 0.45 * n2 + 0.15);
  vec3 mwCol = mix(vec3(0.13, 0.18, 0.36), vec3(0.62, 0.50, 0.34), clamp(core * 1.1 + 0.22 * n2, 0.0, 1.0));
  col += mwCol * cloud * dustK * 0.34;
  col += vec3(0.26, 0.14, 0.24) * exp(-lat2 / 0.012) * smoothstep(0.45, 0.85, n2) * dust2 * 0.085;
  col += vec3(0.07, 0.10, 0.20) * halo * (0.25 + 0.75 * n1) * 0.14;
  col += starLayer(dir, 9.0, 0.20, 1.0, 0.92) * 1.15;
  col += starLayer(dir, 23.0, 0.12, 7.0, 1.12) * 0.80;
  col += starLayer(dir, 51.0, 0.075, 13.0, 1.35) * 0.55;
  col += starLayer(dir, 37.0, 0.15, 29.0, 1.15) * (0.14 + 2.5 * band * (1.0 - 0.65 * rift)) * 0.62;
  if (detail > 0.5) {
    col += starLayer(dir, 71.0, 0.10, 41.0, 1.12) * 0.42;
  }
  return col;
}
vec4 diskSample(vec3 p, vec3 rayDir, float time, float spin, float diskOuter,
                float bright, float temp, float fill, float q, int oct, float dust, float detail) {
  float rho = length(p.xz);
  float rin = diskInner(spin);
  if (rho < rin || rho > diskOuter) return vec4(0.0);
  float x = rho / rin;
  float tn = diskTempNorm(x);
  if (tn < 0.002) return vec4(0.0);
  float rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);

  float om = 0.70710678 * pow(rho, -1.5) * (1.0 + 0.35 * spin);
  float ang = -om * time;
  float ca = cos(ang);
  float sa = sin(ang);
  float rx = p.x * ca - p.z * sa;
  float rz = p.x * sa + p.z * ca;
  float cph = rx / rho;
  float sph = rz / rho;

  float n1 = fbm(vec3(rx * 0.70, rho * 0.50, rz * 0.70) + vec3(1.7, 3.1, 0.4), oct);
  float n2 = fbm(vec3(cph * 1.65 + 2.3, rho * 3.05 + (n1 - 0.5) * 1.7, sph * 1.65 - 1.1), max(oct - 1, 1));
  float lane = smoothstep(0.36, 0.68, n2);
  float turb = smoothstep(0.22, 0.80, n1);
  float ringPh = rho * 9.2 + (n1 - 0.5) * 4.4 + 1.1 * sin(cph * 2.0 + sph * 2.0 + rho * 3.1);
  float rings = 0.5 + 0.5 * sin(ringPh);
  float ringHi = smoothstep(0.58, 0.96, rings);
  float ringLo = 1.0 - smoothstep(0.04, 0.42, rings);
  float fib = vnoise(vec3(cph * 5.2 + (n2 - 0.5) * 2.2, rho * 7.8 + (n1 - 0.5) * 1.8, sph * 5.2 + 0.9) + vec3(0.0, time * 0.012, 0.0));
  float fiber = smoothstep(0.54, 0.86, fib);
  float grain = vnoise(vec3(rx * 4.3, rho * 6.1, rz * 4.3) + vec3(0.0, time * 0.015, 0.0));
  float tex = 0.27 + 0.62 * lane + 0.56 * (turb - 0.5) + 0.24 * ringHi - 0.14 * ringLo + 0.26 * fiber;
  float fiber2 = 0.0;
  float spArm = 0.0;
  if (detail > 0.5) {
    // ПК: спиральные волны плотности и второй, более тонкий слой волокон.
    float spA = 3.6 * log(rho) + 1.8 * (n1 - 0.5) + 0.5 * sin(rho * 1.9);
    float spiral = 0.5 + 0.5 * (2.0 * cph * sph * cos(spA) + (cph * cph - sph * sph) * sin(spA));
    spArm = smoothstep(0.50, 0.94, spiral);
    float fib2 = vnoise(vec3(cph * 9.6 + (n2 - 0.5) * 3.0, rho * 13.2 + (n1 - 0.5) * 2.4, sph * 9.6 - 1.7) + vec3(0.0, time * 0.02, 0.0));
    fiber2 = smoothstep(0.58, 0.88, fib2);
    tex = tex * (0.90 + 0.16 * spArm + 0.22 * fiber2) + 0.12 * spArm + 0.16 * fiber2;
  }
  tex = max(tex, 0.04) * (0.85 + 0.28 * grain);

  float dk = clamp(dust, 0.2, 2.0);
  float radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  float tauK = 2.9;
  if (detail > 0.5) tauK = 2.9 * (1.14 + 0.10 * spArm);
  float tau = tauK * (0.30 + 0.70 * dk) * tex * radial * pow(rin / rho, 0.35);
  float alpha = 1.0 - exp(-tau);
  if (alpha < 0.003) return vec4(0.0);

  float freq = diskShift(p, rayDir, rho, spin);
  float tp = pow(clamp(temp, 0.4, 2.0), 0.60);
  float tc0 = tn * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  float kk = (x - 1.16) / 0.40;
  float knots = smoothstep(0.60, 0.86, fib) * exp(-kk * kk);
  float tc = tc0 + 0.10 * knots;
  float emisMod = 0.80 + 0.34 * turb + 0.26 * fiber + 0.08 * ringHi;
  if (detail > 0.5) {
    tc += 0.07 * fiber2 * (1.0 - smoothstep(1.0, 2.6, x)) + 0.04 * spArm * (1.0 - smoothstep(0.9, 2.2, x));
    emisMod = 0.76 + 0.34 * turb + 0.20 * fiber + 0.08 * ringHi + 0.22 * fiber2 + 0.20 * spArm;
  }
  vec3 col = diskPalette(tc);
  float intenK = 0.66 + 0.28 * fill + 0.05 * q;
  float hotK = tp * (1.0 + 0.18 * q);
  float ik = (x - 1.08) / 0.13;
  float isco = 1.0 + 0.46 * exp(-ik * ik);
  float radE = pow(tn, 2.5) + 0.14 * tn;
  float emis = 0.40 * bright * intenK * hotK * radE * pow(freq, 1.55) * (isco + 0.60 * knots) * emisMod;
  return vec4(col * emis * alpha, alpha);
}
vec3 diskGlow(vec3 p, vec3 rayDir, float time, float spin, float diskOuter,
              float bright, float temp, float fill, float q, int oct, float dust, float detail) {
  float rho = length(p.xz);
  float rin = diskInner(spin);
  if (rho < rin || rho > diskOuter) return vec3(0.0);
  float hA = 0.032 + 0.013 * rho;
  float yk = p.y / hA;
  if (abs(yk) > 3.0) return vec3(0.0);
  float x = rho / rin;
  float tn = diskTempNorm(x);
  if (tn < 0.002) return vec3(0.0);
  float rn = clamp((rho - rin) / max(diskOuter - rin, 0.1), 0.0, 1.0);
  float radial = smoothstep(0.0, 0.016, rn) * (1.0 - smoothstep(0.58, 1.0, rn));
  float om = 0.70710678 * pow(rho, -1.5) * (1.0 + 0.35 * spin);
  float ax = -om * time;
  float ca = cos(ax);
  float sa = sin(ax);
  float rx = p.x * ca - p.z * sa;
  float rz = p.x * sa + p.z * ca;
  float cph = rx / rho;
  float sph = rz / rho;
  float nz = vnoise(vec3(rx * 0.95, rho * 1.35 + time * 0.02, rz * 0.95));
  float band = 0.55 + 0.45 * sin(rho * 5.2 + 2.2 * cph + 1.8 * sph + 2.4 * nz);
  float dens = smoothstep(0.15, 0.85, band) * (0.45 + 0.55 * nz) * (0.84 + 0.16 * sin(rho * 8.3 + 2.0 * sph - 1.4 * cph + 3.0 * nz));
  float freq = diskShift(p, rayDir, rho, spin);
  float tp = pow(clamp(temp, 0.4, 2.0), 0.60);
  float tc = tn * tp * pow(freq, 0.72) * (1.0 + 0.04 * q);
  vec3 col = diskPalette(tc);
  float intenK = 0.66 + 0.28 * fill + 0.05 * q;
  float hotK = tp * (1.0 + 0.18 * q);
  float radE = pow(tn, 2.5) + 0.14 * tn;
  float emis = 0.38 * bright * intenK * hotK * radE * pow(freq, 1.55);
  float dk = clamp(dust, 0.2, 2.0);
  float glowK = 0.34 + 0.12 * dk;
  if (detail > 0.5) {
    float band2 = 0.5 + 0.5 * sin(rho * 15.5 + 3.1 * cph - 2.4 * sph + 4.0 * nz + 0.8 * sin(rho * 21.0 - 3.0 * cph));
    float hx = (x - 1.12) / 0.30;
    float hot = exp(-hx * hx);
    dens *= (0.82 + 0.30 * smoothstep(0.30, 0.85, band2)) * (1.0 + 0.12 * hot);
    glowK *= 1.0 + 0.60 * hot;
  }
  return col * emis * radial * dens * exp(-yk * yk) * glowK;
}
vec3 jetSample(vec3 p, float time, float q) {
  if (q <= 0.002) return vec3(0.0);
  float ay = abs(p.y);
  if (ay < 0.9 || ay > 28.0) return vec3(0.0);
  float rho = length(p.xz);
  float halfW = 0.13 + 0.075 * (ay - 0.9);
  if (rho > halfW * 3.4) return vec3(0.0);
  float ang = atan(p.z, p.x);
  float helix = ang * 2.0 + p.y * 0.9 - time * 2.4;
  float kn = vnoise(vec3(p.x * 0.7, ay * 0.55, p.z * 0.7) + vec3(0.0, time * 0.5, 0.0));
  float n = 0.55 + 0.45 * sin(helix + 2.5 * kn);
  float core = exp(-(rho * rho) / (halfW * halfW) * 1.6);
  float fall = exp(-ay * 0.16) * smoothstep(0.9, 2.6, ay);
  vec3 col = mix(vec3(0.32, 0.52, 1.0), vec3(0.95, 0.85, 1.0), core);
  return col * core * n * fall * q * 2.2;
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
  vec3 ringCol = photonRing(p, v, h2, uSpin, uDBright, uDTemp, uFill, uQuasar, uDust, uDetail);

  for (int i = 0; i < 320; i++) {
    if (i >= uSteps) break;
    float r2 = dot(p, p);
    float r = sqrt(r2);
    if (r < 1.02) { captured = true; break; }
    if (r > 84.0 && dot(p, v) > 0.0) break;

    float dl = clamp(0.10 * r + 0.03, 0.05, 1.6 + 0.07 * max(r - 24.0, 0.0));
    if (r < 4.0) dl = min(dl, 0.05 + 0.035 * r);
    if (r < uDiskOuter + 2.0 && abs(p.y) < 2.0) dl = min(dl, 0.14 + 0.016 * r);
    if (uQuasar > 0.01 && abs(p.y) > 0.8 && abs(p.y) < 28.0 && length(p.xz) < 2.2 + 0.16 * abs(p.y)) {
      dl = min(dl, 0.34 + 0.03 * abs(p.y));
    }
    if (uExplosion > 0.001 && abs(r - shockR) < 1.6) dl = min(dl, 0.2);

    // Мягкое утолщение диска: слабое свечение атмосферы над плоскостью.
    if (abs(p.y) < 0.75) {
      float rhoA = length(p.xz);
      if (rhoA > 1.8 && rhoA < uDiskOuter) {
        float hA = 0.032 + 0.013 * rhoA;
        if (abs(p.y) < hA * 3.0) {
          dl = min(dl, max(hA * 0.6, 0.035));
          col += diskGlow(p, normalize(v), uTime, uSpin, uDiskOuter, uDBright, uDTemp, uFill, uQuasar, uOctaves, uDust, uDetail) * dl * trans;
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
          vec4 dsk = diskSample(pc, normalize(v), uTime, uSpin, uDiskOuter, uDBright, uDTemp, uFill, uQuasar, uOctaves, uDust, uDetail);
          col += dsk.rgb * trans;
          trans *= 1.0 - dsk.a;
        }
      }
    }

    vec3 emit = jetSample(p, uTime, uQuasar) * dl;
    if (uQuasar > 0.002) {
      float halo = exp(-r * 0.55) * 0.032 + exp(-r * 1.35) * 0.075;
      emit += vec3(0.68, 0.82, 1.0) * halo * uQuasar * uQuasar * dl;
    }
    if (uExplosion > 0.001) {
      float shell = exp(-abs(r - shockR) * 5.0) * (1.0 - smoothstep(0.7, 1.0, uExplosion));
      emit += vec3(0.55, 0.76, 1.0) * shell * (0.35 + 0.65 * uQuasar) * 0.2 * dl;
    }
    col += emit * trans;
    if (trans < 0.003) break;

    vec3 a = -1.5 * h2 * p / (r2 * r2 * r);
    v += a * dl;
    v += cross(vec3(0.0, 1.0, 0.0), p) * (uSpin * 0.10 * dl / (r2 * r + 0.6));
    p += v * dl;
  }
  if (!captured) col += skyColor(normalize(v), uOctaves, uDetail) * trans;
  col += ringCol * trans;

  col *= uExposure * (1.0 + uFlash * 0.55);
  col += vec3(0.55, 0.7, 1.0) * uFlash * 0.2;
  col = aces(col);
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  vec2 cc = vUv - 0.5;
  float vd = length(vec2(cc.x * uAspect, cc.y));
  float vig = 1.0 - smoothstep(0.38, 1.08, vd);
  col *= mix(0.66, 1.0, vig);
  float gn = fract(sin(dot(vUv * uRes + vec2(uTime * 13.7, uTime * 7.3), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += vec3(gn * uGrain);
  col = mix(col, vec3(0.93, 0.96, 1.0), clamp((uFlash - 0.78) * 3.2, 0.0, 1.0));
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

  window.BHGlsl = { sceneVert, sceneFrag };
})();
