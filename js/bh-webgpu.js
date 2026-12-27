// WebGPU-рендерер симуляции: полноэкранный рейтрейсинг чёрной дыры,
// небо (на десктопе — аналитическое в шейдере сцены, на мобильных профилях —
// запечённая HDR-кубокарта) и bloom-цепочка (bright → blur → blur)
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
    const modBake = await compile(device, W.bake(), 'bake');
    const modMip = await compile(device, W.mip(), 'mip');

    const F = GPUShaderStage.FRAGMENT;
    // Группа 0: uniform-параметры кадра + таблица шума 64³ для vnoise +
    // кубокарта неба (binding 3/4; на десктопе — заглушка 1×1).
    const bglGlobals = device.createBindGroupLayout({
      label: 'bh-globals', entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 2, visibility: F, sampler: { type: 'filtering' } },
        { binding: 3, visibility: F, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 4, visibility: F, sampler: { type: 'filtering' } }
      ]
    });
    const bglFace = device.createBindGroupLayout({
      label: 'bh-bake-face', entries: [{ binding: 0, visibility: F, buffer: { type: 'uniform' } }]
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
    const layoutBake = device.createPipelineLayout({ bindGroupLayouts: [bglFace] });
    const layoutMip = device.createPipelineLayout({ bindGroupLayouts: [bglTexture] });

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
    const pipelineBake = await device.createRenderPipelineAsync({
      label: 'bh-bake', layout: layoutBake,
      vertex: { module: modBake, entryPoint: 'vs' },
      fragment: { module: modBake, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' }
    });
    const pipelineMip = await device.createRenderPipelineAsync({
      label: 'bh-mip', layout: layoutMip,
      vertex: { module: modMip, entryPoint: 'vs' },
      fragment: { module: modMip, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' }
    });

    // Globals: 11 vec4f = 176 байт (p0..p6: камера, параметры диска, шаг/окт, aux).
    const globalsBuf = device.createBuffer({ label: 'bh-globals', size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const globalsData = new Float32Array(44);
    const blurH = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const blurV = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

    // Таблица шума для vnoise: 64³ значений в [0,1) (R16F, repeat + linear).
    // Строка 128 байт дополняется до 256 байт — требование выравнивания
    // раскладки данных текстуры.
    const NOISE_N = 64;
    const NOISE_ROW = 256;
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
    const f32One = new Float32Array(1);
    const u32One = new Uint32Array(f32One.buffer);
    function toHalf(v) {
      f32One[0] = v;
      const x = u32One[0];
      const e = ((x >> 23) & 0xff) - 112; // (exp - 127) + 15
      if (e <= 0) return 0;               // < 2^-14 — пренебрежимо для шума
      if (e >= 31) return 0x7c00;
      return (e << 10) + (((x & 0x7fffff) + 0x1000) >> 13);
    }
    const noiseSrc = makeNoise64();
    const noiseRowHalf = NOISE_ROW / 2;
    const noiseHalf = new Uint16Array(noiseRowHalf * NOISE_N * NOISE_N);
    for (let z = 0; z < NOISE_N; z++) {
      for (let y = 0; y < NOISE_N; y++) {
        const src = (z * NOISE_N + y) * NOISE_N;
        const dst = (z * NOISE_N + y) * noiseRowHalf;
        for (let x = 0; x < NOISE_N; x++) noiseHalf[dst + x] = toHalf(noiseSrc[src + x]);
      }
    }
    const noiseTex = device.createTexture({
      label: 'bh-noise', size: [NOISE_N, NOISE_N, NOISE_N], dimension: '3d', format: 'r16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    device.queue.writeTexture(
      { texture: noiseTex }, noiseHalf,
      { bytesPerRow: NOISE_ROW, rowsPerImage: NOISE_N },
      { width: NOISE_N, height: NOISE_N, depthOrArrayLayers: NOISE_N }
    );
    const noiseSampler = device.createSampler({
      magFilter: 'linear', minFilter: 'linear',
      addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat'
    });
    const noiseView = noiseTex.createView();
    const skySampler = device.createSampler({
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge'
    });
    const faceBufs = [];
    const bgFace = [];
    for (let i = 0; i < 6; i++) {
      const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      faceBufs.push(buf);
      bgFace.push(device.createBindGroup({ layout: bglFace, entries: [{ binding: 0, resource: { buffer: buf } }] }));
    }
    let bgGlobals = null;
    const bgDirH = device.createBindGroup({ layout: bglDir, entries: [{ binding: 0, resource: { buffer: blurH } }] });
    const bgDirV = device.createBindGroup({ layout: bglDir, entries: [{ binding: 0, resource: { buffer: blurV } }] });

    // Кубокарта неба (6 граней RGBA16F + мипы) нужна только мобильным профилям
    // (desktop = 0): создаётся/перезапекается в первом render() при смене профиля.
    // На десктопе небо считается аналитически в шейдере сцены (skyOn = 0), а для
    // биндинга используется заглушка 1×1 — кубокарта не создаётся и не запекается.
    const dummySky = device.createTexture({
      label: 'bh-sky-dummy', size: [1, 1, 6], format: SCENE_FORMAT,
      usage: GPUTextureUsage.TEXTURE_BINDING
    });
    const dummySkyView = dummySky.createView({ dimension: 'cube' });
    let skyTex = null, skyView = null, skyKey = '', sharedSky = null;
    let skySize = 0, skyLevels = 0;
    const stats = { skyOn: false, skySize: 0, skyLevels: 0, skySubmitMs: 0, skyDone: null };
    function destroySky() {
      if (skyTex) { try { skyTex.destroy(); } catch (e) {} }
      skyTex = null; skyView = null; sharedSky = null; skySize = 0; skyLevels = 0;
    }
    function bindGlobals(skyResource) {
      bgGlobals = device.createBindGroup({ layout: bglGlobals, entries: [
        { binding: 0, resource: { buffer: globalsBuf } },
        { binding: 1, resource: noiseView },
        { binding: 2, resource: noiseSampler },
        { binding: 3, resource: skyResource },
        { binding: 4, resource: skySampler }
      ] });
    }
    function ensureSky() {
      if (isDesktop) {
        if (skyKey !== 'desktop' || !bgGlobals) {
          destroySky();
          skyKey = 'desktop';
          bindGlobals(dummySkyView);
          stats.skyOn = false; stats.skySize = 0; stats.skyLevels = 0; stats.skySubmitMs = 0; stats.skyDone = null;
        }
        return;
      }
      const oct = Math.max(1, Math.min(6, q.octaves | 0));
      const detail = (q.detail || 0) > 0.5 ? 1 : 0;
      // Мобильные профили: light — 512, medium/heavy — 1024 (detail = 0).
      const size = qKey === 'light' ? 512 : 1024;
      const key = size + '/' + oct + '/' + detail;
      if (key === skyKey && skyView && bgGlobals) return;
      destroySky();
      const t0 = performance.now();
      skyKey = key;
      skySize = size;
      skyLevels = Math.floor(Math.log2(size)) + 1;
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
      skyTex = device.createTexture({ label: 'bh-sky-cube', size: [size, size, 6], format: SCENE_FORMAT, usage, mipLevelCount: skyLevels });
      skyView = skyTex.createView({ dimension: 'cube' });
      sharedSky = { view: skyView, sampler: skySampler, size };
      bindGlobals(skyView);
      for (let f = 0; f < 6; f++) device.queue.writeBuffer(faceBufs[f], 0, new Float32Array([oct, detail, f, 0]));
      const enc = device.createCommandEncoder();
      const clear = { r: 0, g: 0, b: 0, a: 1 };
      for (let f = 0; f < 6; f++) {
        const view = skyTex.createView({ dimension: '2d', baseArrayLayer: f, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 });
        const pass = enc.beginRenderPass({ colorAttachments: [{ view, clearValue: clear, loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipelineBake);
        pass.setBindGroup(0, bgFace[f]);
        pass.draw(3);
        pass.end();
      }
      for (let l = 1; l < skyLevels; l++) {
        for (let f = 0; f < 6; f++) {
          const srcV = skyTex.createView({ dimension: '2d', baseArrayLayer: f, arrayLayerCount: 1, baseMipLevel: l - 1, mipLevelCount: 1 });
          const dstV = skyTex.createView({ dimension: '2d', baseArrayLayer: f, arrayLayerCount: 1, baseMipLevel: l, mipLevelCount: 1 });
          const bg = device.createBindGroup({ layout: bglTexture, entries: [{ binding: 0, resource: srcV }, { binding: 1, resource: sampler }] });
          const pass = enc.beginRenderPass({ colorAttachments: [{ view: dstV, clearValue: clear, loadOp: 'clear', storeOp: 'store' }] });
          pass.setPipeline(pipelineMip);
          pass.setBindGroup(0, bg);
          pass.draw(3);
          pass.end();
        }
      }
      device.queue.submit([enc.finish()]);
      stats.skyOn = true; stats.skySize = size; stats.skyLevels = skyLevels;
      stats.skySubmitMs = +(performance.now() - t0).toFixed(2);
      stats.skyDone = device.queue.onSubmittedWorkDone();
    }

    let disposed = false;
    let qKey = 'heavy';
    let isDesktop = true;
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
      qKey = key; q = cfg; isDesktop = !!desktop;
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
      ensureSky();
      const cam = f.camera;
      const g = globalsData;
      g[0] = cam.pos[0]; g[1] = cam.pos[1]; g[2] = cam.pos[2]; g[3] = cam.tanHalfFov;
      g[4] = cam.right[0]; g[5] = cam.right[1]; g[6] = cam.right[2]; g[7] = cam.aspect;
      g[8] = cam.up[0]; g[9] = cam.up[1]; g[10] = cam.up[2]; g[11] = stats.skyOn ? 1 : 0;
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
      destroySky();
      try { globalsBuf.destroy(); blurH.destroy(); blurV.destroy(); noiseTex.destroy(); dummySky.destroy(); } catch (e) {}
      try { for (const b of faceBufs) b.destroy(); } catch (e) {}
      try { device.destroy(); } catch (e) {}
    }

    let info = null;
    try { info = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description } : null; } catch (e) {}

    // Устройство, кубокарта и сэмплер принадлежат ЧД. Вторая сцена
    // запрашивает актуальный view даже при смене качества вдали от ЧД.
    function getSkyCube() {
      if (isDesktop) return null;
      ensureSky();
      return sharedSky;
    }
    return { kind: 'webgpu', info, device, resize, render, dispose, stats, getSkyCube };
  }

  window.BHWebGPU = { create, QUALITY, DESKTOP, profileFor };
})();
