// WebGL2-рендерер (запасной путь, если WebGPU недоступен): один проход рейтрейсинга
// с тонким диском, фотонным кольцом, линзированным звёздным небом (на десктопе —
// аналитическим, на мобильных профилях — запечённая HDR-кубокарта) и вспышкой
// квазара + ACES/виньетка/зерно в шейдере.
(function () {
  'use strict';

  const QUALITY = {
    light: { dprCap: 1.0, scale: 0.6, steps: 64, octaves: 2, grain: 0.02, detail: 0 },
    medium: { dprCap: 1.5, scale: 0.8, steps: 110, octaves: 3, grain: 0.024, detail: 0 },
    heavy: { dprCap: 1.75, scale: 1.0, steps: 150, octaves: 4, grain: 0.028, detail: 0 }
  };
  // Десктопные профили (fine pointer, не мобильный UA): выше масштаб, больше
  // шагов и октав, детализированный визуал (detail = 1).
  const DESKTOP = {
    light: { dprCap: 1.0, scale: 0.6, steps: 80, octaves: 3, grain: 0.022, detail: 0 },
    medium: { dprCap: 1.75, scale: 0.9, steps: 130, octaves: 4, grain: 0.026, detail: 1 },
    heavy: { dprCap: 2.0, scale: 1.1, steps: 240, octaves: 6, grain: 0.028, detail: 1 }
  };
  function profileFor(key, desktop) {
    const table = desktop ? DESKTOP : QUALITY;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : table.heavy;
  }
  const UNIFORMS = [
    'uPixelSpan', 'uCamPos', 'uCamRight', 'uCamUp', 'uCamFwd', 'uTanH', 'uAspect',
    'uTime', 'uSpin', 'uDiskOuter', 'uDBright', 'uFill', 'uQuasar', 'uAux',
    'uFlash', 'uExplosion', 'uDust', 'uExposure', 'uGrain', 'uSeed', 'uSteps', 'uOctaves', 'uDetail', 'uSkyOn'
  ];
  // Порядок граней кубокарты для шейдера запекания: +X, -X, +Y, -Y, +Z, -Z.
  // (В WebGL2 перечисления идут парами: POSITIVE_X = 0x8515, NEGATIVE_X = 0x8516,
  // POSITIVE_Y = 0x8517, NEGATIVE_Y = 0x8518, POSITIVE_Z = 0x8519, NEGATIVE_Z = 0x851a.)
  const CUBE_TARGETS = [0x8515, 0x8516, 0x8517, 0x8518, 0x8519, 0x851a];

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

    const sceneProg = link(GL.sceneVert, GL.scene(opts.transients), 'scene');
    const U = {};
    for (const n of UNIFORMS) U[n] = gl.getUniformLocation(sceneProg, n);
    const emptyVao = gl.createVertexArray();

    // Таблица шума для vnoise: 64³ значений в [0,1) (R16F, repeat + linear).
    // Загружается один раз; тот же формат, что и в WebGPU-рендерере.
    const NOISE_N = 64;
    function makeNoise64() {
      const n = NOISE_N;
      const out = new Float32Array(n * n * n);
      const fract = function (x) { return x - Math.floor(x); };
      for (let z = 0; z < n; z++) {
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            let qx = fract(x * 0.1031), qy = fract(y * 0.1031), qz = fract(z * 0.1031);
            const d = qx * (qy + 33.33) + qy * (qz + 33.33) + qz * (qx + 33.33);
            qx += d; qy += d; qz += d;
            out[(z * n + y) * n + x] = fract((qx + qy) * qz);
          }
        }
      }
      return out;
    }
    const noiseTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, noiseTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R16F, NOISE_N, NOISE_N, NOISE_N, 0, gl.RED, gl.FLOAT, makeNoise64());
    gl.useProgram(sceneProg);
    gl.uniform1i(gl.getUniformLocation(sceneProg, 'uNoise'), 0);
    gl.uniform1i(gl.getUniformLocation(sceneProg, 'uSky'), 1);
    gl.bindTexture(gl.TEXTURE_3D, null);
    gl.activeTexture(gl.TEXTURE0);

    // Запекание неба в HDR-кубокарту (RGBA16F + мипы) только для мобильных
    // профилей (desktop = 0). В WebGL2 для рендера в RGBA16F нужно
    // EXT_color_buffer_float; без него или при ошибке шейдера — fallback на
    // аналитический skyProc в шейдере сцены (uSkyOn = 0), как на десктопе.
    const floatRT = !!gl.getExtension('EXT_color_buffer_float');
    let bakeProg = null, bakeU = null;
    // 1×1 кубическая текстура-заглушка: samplerCube в сцене всегда должен
    // указывать на полную текстуру, даже когда выбран fallback-ветка.
    const fallbackCube = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, fallbackCube);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    for (let f = 0; f < 6; f++) {
      gl.texImage2D(CUBE_TARGETS[f], 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    }
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(sceneProg);

    const stats = { skyOn: false, skySize: 0, skyMs: 0, skyOct: 0, skyDetail: 0, skyFallback: !floatRT };
    let skyTex = null, skyFbo = null, skyKey = '', skyOn = false;
    function destroySky() {
      if (skyTex) gl.deleteTexture(skyTex);
      if (skyFbo) gl.deleteFramebuffer(skyFbo);
      skyTex = null; skyFbo = null; skyOn = false;
    }
    function ensureSky() {
      // Компилируем запекание один раз и только при первом мобильном кадре.
      if (!isDesktop && !bakeProg && !stats.skyFallback) {
        try {
          bakeProg = link(GL.bakeVert, GL.bakeFrag, 'bake');
          bakeU = gl.getUniformLocation(bakeProg, 'uBake');
        } catch (e) {
          stats.skyFallback = true;
          if (typeof console !== 'undefined') console.warn('bh-webgl: bake shader:', (e && e.message) || e);
        }
      }
      if (!bakeProg || isDesktop) {
        if (skyOn || skyKey) {
          destroySky();
          skyKey = '';
          stats.skyOn = false; stats.skySize = 0; stats.skyOct = 0; stats.skyDetail = 0;
        }
        return;
      }
      const oct = Math.max(1, Math.min(6, q.octaves | 0));
      const detail = (q.detail || 0) > 0.5 ? 1 : 0;
      // Мобильные профили: light — 512, medium/heavy — 1024 (detail = 0).
      const size = qKey === 'light' ? 512 : 1024;
      const key = size + '/' + oct + '/' + detail;
      if (key === skyKey && skyTex && skyOn) return;
      destroySky();
      const t0 = performance.now();
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      for (let f = 0; f < 6; f++) {
        gl.texImage2D(CUBE_TARGETS[f], 0, gl.RGBA16F, size, size, 0, gl.RGBA, gl.HALF_FLOAT, null);
      }
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, size, size);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
      gl.useProgram(bakeProg);
      gl.bindVertexArray(emptyVao);
      let ok = true;
      for (let f = 0; f < 6; f++) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, CUBE_TARGETS[f], tex, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { ok = false; break; }
        gl.uniform3f(bakeU, oct, detail, f);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (ok) {
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
        gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
        gl.finish();
      }
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.useProgram(sceneProg);
      if (!ok) {
        gl.deleteFramebuffer(fbo); gl.deleteTexture(tex);
        skyKey = ''; stats.skyOn = false;
        return;
      }
      skyTex = tex; skyFbo = fbo; skyKey = key; skyOn = true;
      stats.skyOn = true; stats.skySize = size; stats.skyOct = oct; stats.skyDetail = detail;
      stats.skyMs = +(performance.now() - t0).toFixed(2);
    }

    let disposed = false;
    let qKey = 'heavy';
    let isDesktop = true;
    let q = QUALITY.heavy;
    let cw = 0, ch = 0;

    const onLost = typeof opts.onLost === 'function' ? opts.onLost : null;
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      if (!disposed && onLost) onLost('webgl context lost');
    }, false);

    function resize(w, h, dpr, qualityKey, desktop, renderScale) {
      const key = Object.prototype.hasOwnProperty.call(QUALITY, qualityKey) ? qualityKey : 'heavy';
      qKey = key; q = profileFor(key, desktop); isDesktop = !!desktop;
      const rs = Number(renderScale);
      const ds = (isFinite(rs) && rs > 0) ? Math.max(0.5, Math.min(1, rs)) : 1;
      const scale = Math.max(0.5, Math.min(dpr || 1, q.dprCap)) * q.scale * ds;
      const nw = Math.max(2, Math.round(w * scale));
      const nh = Math.max(2, Math.round(h * scale));
      if (nw === cw && nh === ch) return;
      cw = nw; ch = nh;
      canvas.width = nw; canvas.height = nh;
      gl.viewport(0, 0, nw, nh);
    }

    function render(f) {
      if (disposed || !f) return;
      ensureSky();
      const cam = f.camera;
      // Трассировка и движение диска используют Rs = 1. Переводим только
      // длины, сохраняя мировую камеру, направления лучей и ход времени.
      const invRs = 1 / f.mass;
      const outerRs = f.diskOuter * invRs;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);

      gl.useProgram(sceneProg);
      gl.uniform1f(U.uPixelSpan, 2 * cam.tanHalfFov * Math.hypot(...cam.pos) * invRs / ch);
      if (U.uCamPos) gl.uniform3f(U.uCamPos, cam.pos[0] * invRs, cam.pos[1] * invRs, cam.pos[2] * invRs);
      if (U.uCamRight) gl.uniform3f(U.uCamRight, cam.right[0], cam.right[1], cam.right[2]);
      if (U.uCamUp) gl.uniform3f(U.uCamUp, cam.up[0], cam.up[1], cam.up[2]);
      if (U.uCamFwd) gl.uniform3f(U.uCamFwd, cam.fwd[0], cam.fwd[1], cam.fwd[2]);
      if (U.uTanH) gl.uniform1f(U.uTanH, cam.tanHalfFov);
      if (U.uAspect) gl.uniform1f(U.uAspect, cam.aspect);
      if (U.uTime) gl.uniform1f(U.uTime, f.time);
      if (U.uSpin) gl.uniform1f(U.uSpin, f.spin);
      if (U.uDiskOuter) gl.uniform1f(U.uDiskOuter, outerRs);
      if (U.uDBright) gl.uniform1f(U.uDBright, f.diskBright);
      if (U.uFill) gl.uniform1f(U.uFill, f.fill);
      if (U.uQuasar) gl.uniform1f(U.uQuasar, f.quasar);
      const tp = Math.pow(Math.min(Math.max(f.diskTemp, 0.4), 2.0), 0.60);
      const rin = Math.max(2.8 - 1.1 * f.spin, 1.8);
      const omRef = 0.35355339 * (1.0 + 0.35 * f.spin) * (Math.pow(rin, -1.5) + Math.pow(outerRs, -1.5));
      const gTurns = omRef * f.time;
      const TAU = 6.283185307;
      if (U.uAux) gl.uniform4f(U.uAux, tp, rin, omRef, gTurns - TAU * Math.floor(gTurns / TAU));
      if (U.uFlash) gl.uniform1f(U.uFlash, f.flash);
      if (U.uExplosion) gl.uniform1f(U.uExplosion, f.explosion);
      if (U.uDust) gl.uniform1f(U.uDust, f.dust);
      if (U.uExposure) gl.uniform1f(U.uExposure, f.exposure);
      if (U.uGrain) gl.uniform1f(U.uGrain, q.grain);
      if (U.uSeed) gl.uniform1f(U.uSeed, 0);
      if (U.uSteps) gl.uniform1i(U.uSteps, q.steps);
      if (U.uOctaves) gl.uniform1i(U.uOctaves, q.octaves);
      if (U.uDetail) gl.uniform1f(U.uDetail, q.detail || 0);
      if (U.uSkyOn) gl.uniform1f(U.uSkyOn, skyOn ? 1 : 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, skyOn ? skyTex : fallbackCube);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, noiseTex);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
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
        destroySky();
        gl.deleteProgram(sceneProg);
        if (bakeProg) gl.deleteProgram(bakeProg);
        gl.deleteVertexArray(emptyVao);
        gl.deleteTexture(noiseTex);
        gl.deleteTexture(fallbackCube);
      } catch (e) {}
    }

    resize(2, 2, 1, 'heavy', 1);
    return { kind: 'webgl', info, resize, render, dispose, stats };
  }

  window.BHWebGL = { create, QUALITY, DESKTOP, profileFor };
})();
