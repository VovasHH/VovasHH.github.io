// WebGPU-рендерер симуляции: полноэкранный рейтрейсинг чёрной дыры,
// процедурное небо в шейдере сцены и bloom-цепочка (bright → blur → blur)
// с композитом ACES, хромой и зерном.
(function () {
  'use strict';

  const SCENE_FORMAT = 'rgba16float';
  const QUALITY = {
    light: { dprCap: 1.0, scale: 0.5, steps: 64, octaves: 2, bloomIters: 1, bloomDiv: 5, bloomStrength: 0.65, grain: 0.02, detail: 0 },
    medium: { dprCap: 1.5, scale: 0.8, steps: 110, octaves: 3, bloomIters: 2, bloomDiv: 4, bloomStrength: 0.82, grain: 0.024, detail: 0 },
    heavy: { dprCap: 2.0, scale: 1.0, steps: 190, octaves: 4, bloomIters: 3, bloomDiv: 4, bloomStrength: 0.9, grain: 0.028, detail: 0 }
  };
  // Десктопные профили (fine pointer, не мобильный UA): больше шагов, октав,
  // суперсэмплинг и bloom, плюс детализированный визуал (detail = 1).
  const DESKTOP = {
    light: { dprCap: 1.0, scale: 0.85, steps: 96, octaves: 3, bloomIters: 2, bloomDiv: 4, bloomStrength: 0.72, grain: 0.022, detail: 0 },
    medium: { dprCap: 2.0, scale: 1.0, steps: 150, octaves: 4, bloomIters: 3, bloomDiv: 4, bloomStrength: 0.86, grain: 0.026, detail: 1 },
    heavy: { dprCap: 2.0, scale: 1.25, steps: 280, octaves: 6, bloomIters: 4, bloomDiv: 4, bloomStrength: 0.92, grain: 0.028, detail: 1 }
  };
  function profileFor(key, desktop) {
    const table = desktop ? DESKTOP : QUALITY;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : table.heavy;
  }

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

    const F = GPUShaderStage.FRAGMENT;
    const bglGlobals = device.createBindGroupLayout({
      label: 'bh-globals', entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }]
    });
    // Текстура + фильтрующий сэмплер: используется пост-обработкой (group 1).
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

    const layoutScene = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals] });
    const layoutPost = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals, bglTexture] });
    const layoutBlur = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals, bglTexture, bglDir] });
    const layoutComposite = device.createPipelineLayout({ bindGroupLayouts: [bglGlobals, bglComposite] });

    const pipelineScene = await device.createRenderPipelineAsync({
      label: 'bh-scene', layout: layoutScene,
      vertex: { module: modScene, entryPoint: 'vs' },
      fragment: { module: modScene, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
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

    // Globals: 11 vec4f = 176 байт (p0..p6: камера, параметры диска, шаг/окт, aux).
    const globalsBuf = device.createBuffer({ label: 'bh-globals', size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const globalsData = new Float32Array(44);
    const blurH = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const blurV = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

    const bgGlobals = device.createBindGroup({ layout: bglGlobals, entries: [{ binding: 0, resource: { buffer: globalsBuf } }] });
    const bgDirH = device.createBindGroup({ layout: bglDir, entries: [{ binding: 0, resource: { buffer: blurH } }] });
    const bgDirV = device.createBindGroup({ layout: bglDir, entries: [{ binding: 0, resource: { buffer: blurV } }] });

    let disposed = false;
    let qKey = 'heavy';
    let q = QUALITY.heavy;
    let canvasW = 0, canvasH = 0, sceneW = 0, sceneH = 0, bloomW = 0, bloomH = 0;
    let sceneTex = null, bloomA = null, bloomB = null;
    let sceneView = null, aView = null, bView = null;
    let bgBright = null, bgBlurH = null, bgBlurV = null, bgComposite = null;

    const onLost = typeof opts.onLost === 'function' ? opts.onLost : null;
    device.lost.then(function (info) {
      if (!disposed && onLost) onLost((info && (info.message || info.reason)) || 'device lost');
    }).catch(function () {});

    function destroyTextures() {
      if (sceneTex) sceneTex.destroy();
      if (bloomA) bloomA.destroy();
      if (bloomB) bloomB.destroy();
      sceneTex = bloomA = bloomB = null;
      sceneView = aView = bView = null;
    }

    function resize(w, h, dpr, qualityKey, desktop, renderScale) {
      const key = Object.prototype.hasOwnProperty.call(QUALITY, qualityKey) ? qualityKey : 'heavy';
      const cfg = profileFor(key, desktop);
      const cw = Math.max(2, Math.round(w * Math.max(0.5, Math.min(dpr || 1, cfg.dprCap))));
      const ch = Math.max(2, Math.round(h * Math.max(0.5, Math.min(dpr || 1, cfg.dprCap))));
      const rs = Number(renderScale);
      const ds = (isFinite(rs) && rs > 0) ? Math.max(0.5, Math.min(1, rs)) : 1;
      const sw = Math.max(2, Math.round(cw * cfg.scale * ds));
      const sh = Math.max(2, Math.round(ch * cfg.scale * ds));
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
      sceneView = sceneTex.createView(); aView = bloomA.createView(); bView = bloomB.createView();
      bgBright = device.createBindGroup({ layout: bglTexture, entries: [
        { binding: 0, resource: sceneView }, { binding: 1, resource: sampler }
      ] });
      bgBlurH = device.createBindGroup({ layout: bglTexture, entries: [
        { binding: 0, resource: aView }, { binding: 1, resource: sampler }
      ] });
      bgBlurV = device.createBindGroup({ layout: bglTexture, entries: [
        { binding: 0, resource: bView }, { binding: 1, resource: sampler }
      ] });
      bgComposite = device.createBindGroup({ layout: bglComposite, entries: [
        { binding: 0, resource: sceneView }, { binding: 1, resource: aView }, { binding: 2, resource: sampler }
      ] });
      const spread = 1.35;
      device.queue.writeBuffer(blurH, 0, new Float32Array([spread / bw, 0, 0, 0]));
      device.queue.writeBuffer(blurV, 0, new Float32Array([0, spread / bh, 0, 0]));
    }

    function render(f) {
      if (disposed || !f || !sceneTex || !sceneView) return;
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
      g[36] = f.shadow.r; g[37] = canvasW; g[38] = canvasH; g[39] = q.detail || 0;
      // aux: температура, внутренний край, опорная угловая скорость и её фаза.
      const tp = Math.pow(Math.min(Math.max(f.diskTemp, 0.4), 2.0), 0.60);
      const rin = Math.max(2.8 - 1.1 * f.spin, 1.8);
      const omRef = 0.35355339 * (1.0 + 0.35 * f.spin) * (Math.pow(rin, -1.5) + Math.pow(f.diskOuter, -1.5));
      const gTurns = omRef * f.time;
      const TAU = 6.283185307;
      g[40] = tp; g[41] = rin; g[42] = omRef; g[43] = gTurns - TAU * Math.floor(gTurns / TAU);
      device.queue.writeBuffer(globalsBuf, 0, g);

      let pass;
      const enc = device.createCommandEncoder();

      pass = enc.beginRenderPass({ colorAttachments: [{ view: sceneView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipelineScene);
      pass.setBindGroup(0, bgGlobals);
      pass.draw(3);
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
      try { globalsBuf.destroy(); blurH.destroy(); blurV.destroy(); } catch (e) {}
      try { device.destroy(); } catch (e) {}
    }

    let info = null;
    try { info = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description } : null; } catch (e) {}

    return { kind: 'webgpu', info, resize, render, dispose };
  }

  window.BHWebGPU = { create, QUALITY, DESKTOP, profileFor };
})();
