// WebGL2-рендерер (запасной путь, если WebGPU недоступен): один проход рейтрейсинга
// с тонким диском, фотонным кольцом, линзированным процедурным звёздным небом
// (Млечный Путь, пыль, звёзды) и вспышкой квазара + ACES/виньетка/зерно в шейдере.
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
    'uRes', 'uCamPos', 'uCamRight', 'uCamUp', 'uCamFwd', 'uTanH', 'uAspect',
    'uTime', 'uMass', 'uSpin', 'uDiskOuter', 'uDBright', 'uFill', 'uQuasar', 'uAux',
    'uFlash', 'uExplosion', 'uDust', 'uExposure', 'uGrain', 'uSeed', 'uSteps', 'uOctaves', 'uDetail'
  ];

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
    const U = {};
    for (const n of UNIFORMS) U[n] = gl.getUniformLocation(sceneProg, n);
    const emptyVao = gl.createVertexArray();

    let disposed = false;
    let qKey = 'heavy';
    let q = QUALITY.heavy;
    let cw = 0, ch = 0;

    const onLost = typeof opts.onLost === 'function' ? opts.onLost : null;
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      if (!disposed && onLost) onLost('webgl context lost');
    }, false);

    function resize(w, h, dpr, qualityKey, desktop, renderScale) {
      const key = Object.prototype.hasOwnProperty.call(QUALITY, qualityKey) ? qualityKey : 'heavy';
      qKey = key; q = profileFor(key, desktop);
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
      if (U.uFill) gl.uniform1f(U.uFill, f.fill);
      if (U.uQuasar) gl.uniform1f(U.uQuasar, f.quasar);
      const tp = Math.pow(Math.min(Math.max(f.diskTemp, 0.4), 2.0), 0.60);
      const rin = Math.max(2.8 - 1.1 * f.spin, 1.8);
      const omRef = 0.35355339 * (1.0 + 0.35 * f.spin) * (Math.pow(rin, -1.5) + Math.pow(f.diskOuter, -1.5));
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
        gl.deleteProgram(sceneProg);
        gl.deleteVertexArray(emptyVao);
      } catch (e) {}
    }

    resize(2, 2, 1, 'heavy');
    return { kind: 'webgl', info, resize, render, dispose };
  }

  window.BHWebGL = { create, QUALITY, DESKTOP, profileFor };
})();
