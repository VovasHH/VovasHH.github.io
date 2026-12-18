// WebGL2-рендерер (запасной путь, если WebGPU недоступен): один проход рейтрейсинга
// с тонким диском, линзированным небом и вспышкой квазара + аддитивные частицы-стрики
// пыли в плоскости диска (CPU-физика, gl.POINTS) и ACES/виньетка/зерно в шейдере.
(function () {
  'use strict';

  const MAX_PARTS = 5000;
  const QUALITY = {
    light: { dprCap: 1.0, scale: 0.6, steps: 64, octaves: 2, grain: 0.02, particles: 1000 },
    medium: { dprCap: 1.5, scale: 0.8, steps: 110, octaves: 3, grain: 0.024, particles: 2500 },
    heavy: { dprCap: 1.75, scale: 1.0, steps: 150, octaves: 4, grain: 0.028, particles: 5000 }
  };
  const TAU = Math.PI * 2;
  const UNIFORMS = [
    'uRes', 'uCamPos', 'uCamRight', 'uCamUp', 'uCamFwd', 'uTanH', 'uAspect',
    'uTime', 'uMass', 'uSpin', 'uDiskOuter', 'uDBright', 'uDTemp', 'uFill', 'uQuasar',
    'uFlash', 'uExplosion', 'uDust', 'uExposure', 'uGrain', 'uSeed', 'uSteps', 'uOctaves'
  ];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function mix(a, b, t) { return a + (b - a) * t; }

  async function create(canvas, opts) {
    opts = opts || {};
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: false
    });
    if (!gl) throw new Error('WebGL2 недоступен');
    const GL = window.BHGlsl;
    if (!GL) throw new Error('GLSL-шейдеры не загружены');

    function compile(type, src, label) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh) || 'unknown shader error';
        gl.deleteShader(sh);
        throw new Error(label + ' GLSL: ' + log);
      }
      return sh;
    }
    function link(vsSrc, fsSrc, label) {
      const vs = compile(gl.VERTEX_SHADER, vsSrc, label + '.vert');
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc, label + '.frag');
      const prog = gl.createProgram();
      gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(prog) || 'unknown link error';
        gl.deleteProgram(prog);
        throw new Error(label + ' link: ' + log);
      }
      return prog;
    }

    const sceneProg = link(GL.sceneVert, GL.sceneFrag, 'scene');
    const partProg = link(GL.particleVert, GL.particleFrag, 'particles');
    const U = {};
    for (const n of UNIFORMS) U[n] = gl.getUniformLocation(sceneProg, n);
    const aPosSize = gl.getAttribLocation(partProg, 'aPosSize');
    const aColor = gl.getAttribLocation(partProg, 'aColor');
    const aDir = gl.getAttribLocation(partProg, 'aDir');
    let maxPoint = 64;
    try {
      const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
      if (range && range[1] > 0) maxPoint = Math.min(128, Math.max(16, range[1]));
    } catch (e) {}

    const emptyVao = gl.createVertexArray();
    const partVao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const partData = new Float32Array(MAX_PARTS * 12);
    gl.bindVertexArray(partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, partData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(aPosSize);
    gl.vertexAttribPointer(aPosSize, 4, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 48, 16);
    gl.enableVertexAttribArray(aDir);
    gl.vertexAttribPointer(aDir, 4, gl.FLOAT, false, 48, 32);
    gl.bindVertexArray(null);

    const parts = [];
    for (let i = 0; i < MAX_PARTS; i++) {
      parts.push({ x: 8, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0.03, seed: 0, hue: 0.5, life: 0.7 });
    }

    // Пыль — тонкий слой в плоскости диска: та же раздача, что в WGSL-COMPUTE
    // и makeInitParticles (WebGPU): лог-равномерно от 4.2 до outer*1.10,
    // малая толщина, круговая скорость; пылинка живёт, пока не уйдёт за фотонное кольцо.
    let particleOuter = 11.6;
    function initParticle(p, outer) {
      const outR = outer || particleOuter || 11.6;
      const rrMin = 4.2, rrMax = outR * 1.10;
      if (rrMax <= rrMin * 1.02) { p.x = 5; p.y = 0; p.z = 0; p.vx = 0; p.vy = 0; p.vz = 0.3; p.size = 0.014; p.seed = 0; p.hue = 0.5; p.life = 1; return; }
      const rr = rrMin * Math.pow(rrMax / rrMin, Math.random());
      const hgt = 0.03 + 0.013 * rr;
      const y = (Math.random() + Math.random() - 1) * hgt;
      const ang = Math.random() * TAU + 0.5 * (Math.random() - 0.5);
      const vc = Math.sqrt(0.5 / rr) * (0.94 + 0.08 * Math.random());
      p.x = Math.cos(ang) * rr; p.y = y; p.z = Math.sin(ang) * rr;
      p.vx = -Math.sin(ang) * vc; p.vy = (Math.random() - 0.5) * 0.03; p.vz = Math.cos(ang) * vc;
      const sz = Math.random();
      p.size = 0.014 + 0.028 * sz * sz;
      p.seed = Math.random();
      p.hue = Math.random();
      p.life = 0.55 + Math.random() * 0.45;
    }
    let particleCount = 0;
    function resetParticles() {
      for (const p of parts) initParticle(p, particleOuter);
      particleCount = 0;
    }
    resetParticles();

    let disposed = false;
    let qKey = 'heavy';
    let q = QUALITY.heavy;
    let cw = 0, ch = 0;

    const onLost = typeof opts.onLost === 'function' ? opts.onLost : null;
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      if (!disposed && onLost) onLost('webgl context lost');
    }, false);

    function resize(w, h, dpr, qualityKey) {
      const key = QUALITY[qualityKey] ? qualityKey : 'heavy';
      qKey = key; q = QUALITY[key];
      const scale = Math.max(0.5, Math.min(dpr || 1, q.dprCap)) * q.scale;
      const nw = Math.max(2, Math.round(w * scale));
      const nh = Math.max(2, Math.round(h * scale));
      if (nw === cw && nh === ch) return;
      cw = nw; ch = nh;
      canvas.width = nw; canvas.height = nh;
      gl.viewport(0, 0, nw, nh);
    }

    function fract(x) { return x - Math.floor(x); }
    // Аналог WGSL hash31 — для импульса взрыва квазара.
    function hash31(x, y, z) {
      let qx = fract(x * 0.1031), qy = fract(y * 0.1031), qz = fract(z * 0.1031);
      const d = qx * (qy + 33.33) + qy * (qz + 33.33) + qz * (qx + 33.33);
      qx += d; qy += d; qz += d;
      return fract((qx + qy) * qz);
    }

    // Шаг физики частицы — та же модель, что в WGSL-COMPUTE: ньютоновское
    // притяжение, увлечение спином, сплющивание и вязкое торможение в плоскости
    // диска, plunge за фотонным кольцом и respawn из внешней части диска.
    function stepParticle(p, f, dt) {
      const burst = f.burst > 0.001 ? f.burst : 0;
      const outer = f.diskOuter;

      if (burst > 0) {
        const dx = p.x + 0.0001, dy = p.y * 0.35 + 0.0002, dz = p.z;
        const l = Math.hypot(dx, dy, dz) || 1;
        const h = hash31(p.seed * 91.7 + p.x, p.hue * 37.3 + p.z, f.time + 3.7);
        const b = burst * (0.35 + 0.75 * h);
        p.vx += (dx / l) * b; p.vy += (dy / l) * b; p.vz += (dz / l) * b;
        const c = 0.12 * burst / (1 + 0.12 * (p.x * p.x + p.y * p.y + p.z * p.z));
        p.vx += p.z * c; p.vz -= p.x * c;
      }

      let r2 = Math.max(p.x * p.x + p.y * p.y + p.z * p.z, 0.25);
      let r = Math.sqrt(r2);
      const gk = -0.5 * dt / (r2 * r + 0.05);
      p.vx += p.x * gk; p.vy += p.y * gk; p.vz += p.z * gk;
      // увлечение вращением: подкручивает пыль в ту же сторону, что и диск (-z, 0, x)
      const sk = f.spin * 0.05 * dt / (r2 + 1.0);
      p.vx += -p.z * sk; p.vz += p.x * sk;

      // Плоскость диска: вертикальное сплющивание и вязкое торможение.
      if (r < outer * 1.6 && Math.abs(p.y) < 1.5 + 0.07 * r) {
        const inK = 1 - smoothstep(4.0, outer * 1.45, r);
        const vd = (0.35 + 0.45 * inK) * dt;
        p.vy -= (p.y * 1.4 + p.vy * 1.8) * vd;
        const tt = Math.max(p.x * p.x + p.z * p.z, 0.01);
        const dotvt = -p.vx * p.z + p.vz * p.x;
        const visc = (0.004 + 0.030 * inK) * dt;
        const dragK = (dotvt / tt) * visc;
        p.vx += p.z * dragK; p.vz -= p.x * dragK;
      }
      // За фотонным кольцом пыль стремительно проваливается и гаснет.
      if (r < 2.9) {
        const pl = 1 - smoothstep(1.6, 2.9, r);
        const dampP = Math.exp(-dt * (1.0 + 5.0 * pl));
        p.vx *= dampP; p.vy *= dampP; p.vz *= dampP;
        const pk = 1.6 * pl * dt / r;
        p.vx -= p.x * pk; p.vy -= p.y * pk; p.vz -= p.z * pk;
      }
      const damp = Math.exp(-0.008 * dt);
      p.vx *= damp; p.vy *= damp; p.vz *= damp;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;

      p.life -= dt * 0.0032;
      r2 = p.x * p.x + p.y * p.y + p.z * p.z;
      r = Math.sqrt(r2);
      if (r < 1.85 || r > outer * 1.95 || p.life < 0) initParticle(p, outer);
    }

    function updateParticles(f) {
      if (f.diskOuter > 1) particleOuter = f.diskOuter;
      const active = Math.max(48, Math.min(MAX_PARTS, Math.round(q.particles * clamp(f.dust, 0.2, 2.0))));
      const dt = clamp(f.dtSim || 0, 0, 0.4);
      const h = canvas.height || 2;
      const cam = f.camera;
      const sh = f.shadow;
      const burst = f.burst || 0;
      if (dt > 0 || burst > 0.001) {
        for (let i = 0; i < active; i++) stepParticle(parts[i], f, dt);
      }
      // В WebGL2 частиц меньше, чем в WebGPU: держим яркость одной пылинки
      // почти постоянной, чтобы слой на «Лёгком» был просто реже, а не крупнее.
      const countK = 0.30 * Math.pow(5000 / Math.max(active, 1000), 0.22);
      const brightF = (0.42 + 0.50 * f.diskBright) * (0.62 + 0.42 * f.fill) * (1.0 + 0.28 * f.quasar + 0.9 * burst) * 0.45 * countK;
      const dustK = 0.72 + 0.28 * clamp(f.dust, 0.2, 2.0);
      const camDist = Math.hypot(cam.pos[0], cam.pos[1], cam.pos[2]);
      const sizeK = clamp(0.045 * camDist, 0.8, 4.5);
      const dimK = 1.0 / (1.0 + 0.20 * (sizeK - 1.0) * (sizeK - 1.0));
      const tanH = cam.tanHalfFov, aspect = cam.aspect;
      const outer = f.diskOuter;
      const sr = sh.r * 1.02, sr2 = sr * sr;
      const zBH = -(cam.pos[0] * cam.fwd[0] + cam.pos[1] * cam.fwd[1] + cam.pos[2] * cam.fwd[2]);
      let count = 0;
      for (let i = 0; i < active; i++) {
        const p = parts[i];
        const dx = p.x - cam.pos[0], dy = p.y - cam.pos[1], dz = p.z - cam.pos[2];
        const z = dx * cam.fwd[0] + dy * cam.fwd[1] + dz * cam.fwd[2];
        const safeZ = Math.max(z, 0.55);
        const ndcX = (dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2]) / (safeZ * tanH * aspect);
        const ndcY = (dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2]) / (safeZ * tanH);
        const r = Math.hypot(p.x, p.y, p.z);
        if (r < 1.55) continue;
        const ox = (ndcX - sh.x) * aspect, oy = ndcY - sh.y;
        // Тень дыры прячет только пыль позади неё; передняя видна до фотонного кольца.
        if (z < 0.2 || (ox * ox + oy * oy < sr2 && z > zBH + 0.5)) continue;
        const fade = (1.0 - smoothstep(135, 205, z)) * smoothstep(1.8, 6.0, safeZ) * (0.42 + 0.68 * p.life);
        if (fade <= 0.001) continue;

        const heat = 1 - smoothstep(3.0, outer * 1.08, r);
        const speed = Math.hypot(p.vx, p.vy, p.vz);
        const vxN = p.vx * cam.right[0] + p.vy * cam.right[1] + p.vz * cam.right[2];
        const vyN = p.vx * cam.up[0] + p.vy * cam.up[1] + p.vz * cam.up[2];
        let tgx = -p.z, tgz = p.x;
        const tgl = Math.hypot(tgx, tgz);
        if (tgl < 0.0001) { tgx = 0.0001; tgz = 0.0001; } else { tgx /= tgl; tgz /= tgl; }
        const txN = tgx * cam.right[0] + tgz * cam.right[2];
        const tyN = tgx * cam.up[0] + tgz * cam.up[2];
        const vlen = Math.hypot(vxN, vyN);
        const tlen = Math.max(Math.hypot(txN, tyN), 0.0001);
        const useVel = smoothstep(0.01, 0.05, speed) * smoothstep(0.25, 0.6, vlen / Math.max(speed, 0.0001));
        const dxs = mix(txN / tlen, vxN / Math.max(vlen, 0.0001), useVel) * aspect;
        const dys = mix(tyN / tlen, vyN / Math.max(vlen, 0.0001), useVel);
        const dlen = Math.max(Math.hypot(dxs, dys), 0.0001);
        const dirX = dxs / dlen, dirY = dys / dlen;

        const sizeW = p.size * dustK * sizeK;
        const radius = Math.min(sizeW / (safeZ * tanH), 0.018);
        const stretch = 1.05 + (0.55 + 1.70 * heat) * smoothstep(0.05, 0.28, speed);
        const rL = Math.min(radius * stretch, 0.032);
        let px = rL * h;
        if (px < 1.0) px = 1.0; else if (px > maxPoint) px = maxPoint;

        // Тёплая пыль диска: оранжево-золотая снаружи, белее у внутреннего края.
        const hueJit = 0.86 + 0.28 * p.hue;
        let cr = mix(1.32, 1.78, heat) * hueJit;
        let cg = mix(0.60, 1.32, heat) * hueJit;
        let cb = mix(0.22, 0.80, heat) * hueJit;
        const wMix = smoothstep(0.58, 1.0, heat) * 0.45;
        cr = mix(cr, 1.85, wMix); cg = mix(cg, 1.76, wMix); cb = mix(cb, 1.62, wMix);
        const plunge = smoothstep(1.75, 2.75, r);
        const hotBoost = 1 + 0.9 * heat * heat;
        const areaK = 1 / Math.sqrt(Math.max(stretch, 1));
        const k = brightF * dimK * fade * plunge * hotBoost * areaK;

        const o = count * 12;
        partData[o] = ndcX; partData[o + 1] = ndcY; partData[o + 2] = px; partData[o + 3] = 1.0;
        partData[o + 4] = cr * k; partData[o + 5] = cg * k; partData[o + 6] = cb * k; partData[o + 7] = 1.0;
        partData[o + 8] = dirX; partData[o + 9] = dirY; partData[o + 10] = rL / Math.max(radius, 0.00001); partData[o + 11] = p.seed;
        count++;
      }
      particleCount = count;
      if (count > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, partData.subarray(0, count * 12));
      }
    }

    function render(f) {
      if (disposed || !f) return;
      updateParticles(f);
      const cam = f.camera;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);

      gl.useProgram(sceneProg);
      if (U.uRes) gl.uniform2f(U.uRes, canvas.width, canvas.height);
      if (U.uCamPos) gl.uniform3f(U.uCamPos, cam.pos[0], cam.pos[1], cam.pos[2]);
      if (U.uCamRight) gl.uniform3f(U.uCamRight, cam.right[0], cam.right[1], cam.right[2]);
      if (U.uCamUp) gl.uniform3f(U.uCamUp, cam.up[0], cam.up[1], cam.up[2]);
      if (U.uCamFwd) gl.uniform3f(U.uCamFwd, cam.fwd[0], cam.fwd[1], cam.fwd[2]);
      if (U.uTanH) gl.uniform1f(U.uTanH, cam.tanHalfFov);
      if (U.uAspect) gl.uniform1f(U.uAspect, cam.aspect);
      if (U.uTime) gl.uniform1f(U.uTime, f.time);
      if (U.uMass) gl.uniform1f(U.uMass, f.mass);
      if (U.uSpin) gl.uniform1f(U.uSpin, f.spin);
      if (U.uDiskOuter) gl.uniform1f(U.uDiskOuter, f.diskOuter);
      if (U.uDBright) gl.uniform1f(U.uDBright, f.diskBright);
      if (U.uDTemp) gl.uniform1f(U.uDTemp, f.diskTemp);
      if (U.uFill) gl.uniform1f(U.uFill, f.fill);
      if (U.uQuasar) gl.uniform1f(U.uQuasar, f.quasar);
      if (U.uFlash) gl.uniform1f(U.uFlash, f.flash);
      if (U.uExplosion) gl.uniform1f(U.uExplosion, f.explosion);
      if (U.uDust) gl.uniform1f(U.uDust, f.dust);
      if (U.uExposure) gl.uniform1f(U.uExposure, f.exposure);
      if (U.uGrain) gl.uniform1f(U.uGrain, q.grain);
      if (U.uSeed) gl.uniform1f(U.uSeed, 0);
      if (U.uSteps) gl.uniform1i(U.uSteps, q.steps);
      if (U.uOctaves) gl.uniform1i(U.uOctaves, q.octaves);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (particleCount > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.useProgram(partProg);
        gl.bindVertexArray(partVao);
        gl.drawArrays(gl.POINTS, 0, particleCount);
        gl.disable(gl.BLEND);
      }
      gl.bindVertexArray(null);
    }

    let info = null;
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      info = { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
    } catch (e) {}

    function dispose() {
      disposed = true;
      try {
        gl.deleteProgram(sceneProg); gl.deleteProgram(partProg);
        gl.deleteBuffer(vbo); gl.deleteVertexArray(emptyVao); gl.deleteVertexArray(partVao);
      } catch (e) {}
    }

    resize(2, 2, 1, 'heavy');
    return { kind: 'webgl', info, resize, render, dispose, resetParticles };
  }

  window.BHWebGL = { create, QUALITY };
})();
