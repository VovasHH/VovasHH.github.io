// WebGPU-рендерер симуляции: полноэкранный рейтрейсинг чёрной дыры, compute-частицы
// пыли в плоскости диска, bloom-цепочка (bright → blur → blur) и композит с ACES,
// хромой и зерном.
(function () {
  'use strict';

  const MAX_PARTS = 60000;
  const SCENE_FORMAT = 'rgba16float';
  const QUALITY = {
    light: { dprCap: 1.0, scale: 0.5, steps: 64, octaves: 2, bloomIters: 1, bloomDiv: 5, bloomStrength: 0.65, particleFrac: 0.14, grain: 0.02 },
    medium: { dprCap: 1.5, scale: 0.8, steps: 110, octaves: 3, bloomIters: 2, bloomDiv: 4, bloomStrength: 0.82, particleFrac: 0.40, grain: 0.024 },
    heavy: { dprCap: 2.0, scale: 1.0, steps: 190, octaves: 4, bloomIters: 3, bloomDiv: 4, bloomStrength: 0.9, particleFrac: 0.85, grain: 0.028 }
  };
  const TAU = Math.PI * 2;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeInitParticles(seed) {
    const rng = mulberry32(seed);
    const out = new Float32Array(MAX_PARTS * 12);
    for (let i = 0; i < MAX_PARTS; i++) {
      const o = i * 12;
      // Пыль — тонкий слой в плоскости диска: лог-равномерно от 4.2 до
      // внешнего края (outer*1.10), малая толщина, круговая скорость.
      const outer = 9.0 + 2.6 * 1.0;
      const rrMin = 4.2, rrMax = outer * 1.10;
      const rr = rrMin * Math.pow(rrMax / rrMin, rng());
      const hgt = 0.03 + 0.013 * rr;
      const yy = (rng() + rng() - 1) * hgt;
      const ang = rng() * TAU + 0.5 * (rng() - 0.5);
      const vc = Math.sqrt(0.5 / rr) * (0.94 + 0.08 * rng());
      const sz = rng();
      out[o] = Math.cos(ang) * rr; out[o + 1] = yy; out[o + 2] = Math.sin(ang) * rr; out[o + 3] = 0;
      out[o + 4] = -Math.sin(ang) * vc; out[o + 5] = (rng() - 0.5) * 0.03; out[o + 6] = Math.cos(ang) * vc; out[o + 7] = 0;
      out[o + 8] = 0.014 + 0.028 * sz * sz;
      out[o + 9] = rng();
      out[o + 10] = rng();
      out[o + 11] = 0.55 + rng() * 0.45;
    }
    return out;
  }

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  async function compile(device, code, label) {
    const mod = device.createShaderModule({ code, label });
    if (mod.getCompilationInfo) {
      const info = await mod.getCompilationInfo();
      const errs = (info.messages || []).filter(function (m) { return m.type === 'error'; });
      if (errs.length) {
        throw new Error(label + ' WGSL: ' + errs.map(function (m) { return m.lineNum + ':' + m.linePos + ' ' + m.message; }).join(' | '));
      }
    }
    return mod;
  }

  async function create(canvas, opts) {
    opts = opts || {};
    if (typeof navigator === 'undefined' || !navigator.gpu) throw new Error('WebGPU недоступен');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU-адаптер не найден');
    const device = await adapter.requestDevice();
    const canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('canvas.getContext("webgpu") недоступен');
    ctx.configure({ device, format: canvasFormat, alphaMode: 'opaque' });

    const W = window.BHWgsl;
    if (!W) throw new Error('Шейдеры WGSL не загружены');
    const modScene = await compile(device, W.scene(), 'scene');
    const modBright = await compile(device, W.bright(), 'bright');
    const modBlur = await compile(device, W.blur(), 'blur');
    const modComposite = await compile(device, W.composite(), 'composite');
    const modParticle = await compile(device, W.particle(), 'particle');
    const modCompute = await compile(device, W.compute(), 'compute');

    const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const F = GPUShaderStage.FRAGMENT;
    const C = GPUShaderStage.COMPUTE;
    const bglGlobals = device.createBindGroupLayout({
      label: 'bh-globals', entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }]
    });
    const bglTexture = device.createBindGroupLayout({
      label: 'bh-tex', entries: [
        { binding: 0, visibility: F, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: F, sampler: { type: 'filtering' } }
      ]
    });
    const bglComposite = device.createBindGroupLayout({
      label: 'bh-composite-tex', entries: [
        { binding: 0, visibility: F, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: F, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: F, sampler: { type: 'filtering' } }
      ]
    });
    const bglDir = device.createBindGroupLayout({
      label: 'bh-blur-dir', entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
    });
    const bglParticle = device.createBindGroupLayout({
      label: 'bh-particle', entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }
      ]
    });
    const bglCompute = device.createBindGroupLayout({
      label: 'bh-compute', entries: [
        { binding: 0, visibility: C, buffer: { type: 'uniform' } },
        { binding: 1, visibility: C, buffer: { type: 'storage' } }
      ]
    });

    const layoutScene = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals] });
    const layoutPost = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals, bglTexture] });
    const layoutBlur = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals, bglTexture, bglDir] });
    const layoutComposite = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals, bglComposite] });
    const layoutParticle = device.createPipelineLayout({ bindGroupLayouts: [bglParticle] });
    const layoutCompute = device.createPipelineLayout({ bindGroupLayouts: [bglCompute] });

    const additive = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
    };

    const pipelineScene = await device.createRenderPipelineAsync({
      label: 'bh-scene', layout: layoutScene,
      vertex: { module: modScene, entryPoint: 'vs' },
      fragment: { module: modScene, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' }
    });
    const pipelineParticle = await device.createRenderPipelineAsync({
      label: 'bh-particles', layout: layoutParticle,
      vertex: { module: modParticle, entryPoint: 'vs' },
      fragment: { module: modParticle, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT, blend: additive }] },
      primitive: { topology: 'triangle-list' }
    });
    const pipelineBright = await device.createRenderPipelineAsync({
      label: 'bh-bright', layout: layoutPost,
      vertex: { module: modBright, entryPoint: 'vs' },
      fragment: { module: modBright, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' }
    });
    const pipelineBlur = await device.createRenderPipelineAsync({
      label: 'bh-blur', layout: layoutBlur,
      vertex: { module: modBlur, entryPoint: 'vs' },
      fragment: { module: modBlur, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' }
    });
    const pipelineComposite = await device.createRenderPipelineAsync({
      label: 'bh-composite', layout: layoutComposite,
      vertex: { module: modComposite, entryPoint: 'vs' },
      fragment: { module: modComposite, entryPoint: 'fs', targets: [{ format: canvasFormat }] },
      primitive: { topology: 'triangle-list' }
    });
    const pipelineCompute = await device.createComputePipelineAsync({
      label: 'bh-compute', layout: layoutCompute, compute: { module: modCompute, entryPoint: 'main' }
    });

    const globalsBuf = device.createBuffer({ label: 'bh-globals', size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const globalsData = new Float32Array(40);
    const partsBuf = device.createBuffer({ label: 'bh-parts', size: MAX_PARTS * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const blurH = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const blurV = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

    const bgGlobals = device.createBindGroup({ layout: bglGlobals, entries: [{ binding: 0, resource: { buffer: globalsBuf } }] });
    const bgParticle = device.createBindGroup({ layout: bglParticle, entries: [
      { binding: 0, resource: { buffer: globalsBuf } }, { binding: 1, resource: { buffer: partsBuf } }
    ] });
    const bgCompute = device.createBindGroup({ layout: bglCompute, entries: [
      { binding: 0, resource: { buffer: globalsBuf } }, { binding: 1, resource: { buffer: partsBuf } }
    ] });
    const bgDirH = device.createBindGroup({ layout: bglDir, entries: [{ binding: 0, resource: { buffer: blurH } }] });
    const bgDirV = device.createBindGroup({ layout: bglDir, entries: [{ binding: 0, resource: { buffer: blurV } }] });

    let disposed = false;
    let qKey = 'heavy';
    let q = QUALITY.heavy;
    let canvasW = 0, canvasH = 0, sceneW = 0, sceneH = 0, bloomW = 0, bloomH = 0;
    let sceneTex = null, bloomA = null, bloomB = null;
    let bgBright = null, bgBlurH = null, bgBlurV = null, bgComposite = null;

    const onLost = typeof opts.onLost === 'function' ? opts.onLost : null;
    device.lost.then(function (info) {
      if (!disposed && onLost) onLost((info && (info.message || info.reason)) || 'device lost');
    }).catch(function () {});

    function uploadParticles(seed) {
      const data = makeInitParticles(seed);
      device.queue.writeBuffer(partsBuf, 0, data, 0, data.length);
    }
    uploadParticles(20261218);

    function destroyTextures() {
      if (sceneTex) sceneTex.destroy();
      if (bloomA) bloomA.destroy();
      if (bloomB) bloomB.destroy();
      sceneTex = bloomA = bloomB = null;
    }

    function resize(w, h, dpr, qualityKey) {
      const key = QUALITY[qualityKey] ? qualityKey : 'heavy';
      const cfg = QUALITY[key];
      const cw = Math.max(2, Math.round(w * Math.max(0.5, Math.min(dpr || 1, cfg.dprCap))));
      const ch = Math.max(2, Math.round(h * Math.max(0.5, Math.min(dpr || 1, cfg.dprCap))));
      const sw = Math.max(2, Math.round(cw * cfg.scale));
      const sh = Math.max(2, Math.round(ch * cfg.scale));
      const bw = Math.max(2, Math.ceil(sw / cfg.bloomDiv));
      const bh = Math.max(2, Math.ceil(sh / cfg.bloomDiv));
      qKey = key; q = cfg;
      if (sceneTex && cw === canvasW && ch === canvasH && sw === sceneW && sh === sceneH && bw === bloomW && bh === bloomH) return;
      canvasW = cw; canvasH = ch; sceneW = sw; sceneH = sh; bloomW = bw; bloomH = bh;
      canvas.width = cw; canvas.height = ch;
      destroyTextures();
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
      sceneTex = device.createTexture({ size: [sw, sh, 1], format: SCENE_FORMAT, usage });
      bloomA = device.createTexture({ size: [bw, bh, 1], format: SCENE_FORMAT, usage });
      bloomB = device.createTexture({ size: [bw, bh, 1], format: SCENE_FORMAT, usage });
      const sv = sceneTex.createView(), av = bloomA.createView(), bv = bloomB.createView();
      bgBright = device.createBindGroup({ layout: bglTexture, entries: [
        { binding: 0, resource: sv }, { binding: 1, resource: sampler }
      ] });
      bgBlurH = device.createBindGroup({ layout: bglTexture, entries: [
        { binding: 0, resource: av }, { binding: 1, resource: sampler }
      ] });
      bgBlurV = device.createBindGroup({ layout: bglTexture, entries: [
        { binding: 0, resource: bv }, { binding: 1, resource: sampler }
      ] });
      bgComposite = device.createBindGroup({ layout: bglComposite, entries: [
        { binding: 0, resource: sv }, { binding: 1, resource: av }, { binding: 2, resource: sampler }
      ] });
      const spread = 1.35;
      device.queue.writeBuffer(blurH, 0, new Float32Array([spread / bw, 0, 0, 0]));
      device.queue.writeBuffer(blurV, 0, new Float32Array([0, spread / bh, 0, 0]));
    }

    function render(f) {
      if (disposed || !f || !sceneTex) return;
      const cam = f.camera;
      const g = globalsData;
      g[0] = cam.pos[0]; g[1] = cam.pos[1]; g[2] = cam.pos[2]; g[3] = cam.tanHalfFov;
      g[4] = cam.right[0]; g[5] = cam.right[1]; g[6] = cam.right[2]; g[7] = cam.aspect;
      g[8] = cam.up[0]; g[9] = cam.up[1]; g[10] = cam.up[2]; g[11] = 0;
      g[12] = cam.fwd[0]; g[13] = cam.fwd[1]; g[14] = cam.fwd[2]; g[15] = 0;
      g[16] = f.time; g[17] = f.mass; g[18] = f.spin; g[19] = f.diskOuter;
      g[20] = f.diskBright; g[21] = f.diskTemp; g[22] = f.fill; g[23] = f.quasar;
      g[24] = f.flash; g[25] = f.explosion; g[26] = f.dust; g[27] = f.exposure;
      g[28] = q.steps; g[29] = q.octaves; g[30] = q.bloomStrength; g[31] = q.grain;
      g[32] = f.dtSim; g[33] = f.burst; g[34] = f.shadow.x; g[35] = f.shadow.y;
      g[36] = f.shadow.r; g[37] = canvasW; g[38] = canvasH;
      const active = Math.max(200, Math.min(MAX_PARTS, Math.round(MAX_PARTS * q.particleFrac * clamp(f.dust, 0.2, 2.0))));
      g[39] = active;
      device.queue.writeBuffer(globalsBuf, 0, g);

      let pass;
      const enc = device.createCommandEncoder();
      const comp = enc.beginComputePass();
      comp.setPipeline(pipelineCompute);
      comp.setBindGroup(0, bgCompute);
      comp.dispatchWorkgroups(Math.ceil(active / 64));
      comp.end();

      const sceneView = sceneTex.createView();
      const aView = bloomA.createView();
      const bView = bloomB.createView();

      pass = enc.beginRenderPass({ colorAttachments: [{ view: sceneView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipelineScene);
      pass.setBindGroup(0, bgGlobals);
      pass.draw(3);
      pass.end();

      pass = enc.beginRenderPass({ colorAttachments: [{ view: sceneView, loadOp: 'load', storeOp: 'store' }] });
      pass.setPipeline(pipelineParticle);
      pass.setBindGroup(0, bgParticle);
      pass.draw(6, active, 0, 0);
      pass.end();

      pass = enc.beginRenderPass({ colorAttachments: [{ view: aView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipelineBright);
      pass.setBindGroup(0, bgGlobals);
      pass.setBindGroup(1, bgBright);
      pass.draw(3);
      pass.end();

      for (let i = 0; i < q.bloomIters; i++) {
        pass = enc.beginRenderPass({ colorAttachments: [{ view: bView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipelineBlur);
        pass.setBindGroup(0, bgGlobals);
        pass.setBindGroup(1, bgBlurH);
        pass.setBindGroup(2, bgDirH);
        pass.draw(3);
        pass.end();
        pass = enc.beginRenderPass({ colorAttachments: [{ view: aView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipelineBlur);
        pass.setBindGroup(0, bgGlobals);
        pass.setBindGroup(1, bgBlurV);
        pass.setBindGroup(2, bgDirV);
        pass.draw(3);
        pass.end();
      }

      let outView;
      try { outView = ctx.getCurrentTexture().createView(); } catch (e) { return; }
      pass = enc.beginRenderPass({ colorAttachments: [{ view: outView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipelineComposite);
      pass.setBindGroup(0, bgGlobals);
      pass.setBindGroup(1, bgComposite);
      pass.draw(3);
      pass.end();
      device.queue.submit([enc.finish()]);
    }

    function dispose() {
      disposed = true;
      destroyTextures();
      try { partsBuf.destroy(); globalsBuf.destroy(); blurH.destroy(); blurV.destroy(); } catch (e) {}
      try { device.destroy(); } catch (e) {}
    }

    let info = null;
    try { info = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description } : null; } catch (e) {}

    return {
      kind: 'webgpu', info,
      resize, render, dispose,
      resetParticles: function () { uploadParticles((Math.random() * 1e9) | 0); }
    };
  }

  window.BHWebGPU = { create, QUALITY };
})();
