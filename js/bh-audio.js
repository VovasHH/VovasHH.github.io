// Процедурный звук симуляции: спокойный эмбиент в духе «Интерстеллара»
// (низкие и средние органные дроны, тиканье, воздушный шум, шиммер) и
// кульминационный взрыв квазара. Всё синтезируется через WebAudio — без
// аудиофайлов. Звуков захвата/броска пыли нет: пыль ведёт себя физично и тихо.
(function () {
  'use strict';

  function create() {
    let ctx = null, master = null, comp = null, organGain = null, filter = null;
    let windGain = null, subGain = null, shimmerGain = null, shimmerOscA = null, shimmerOscB = null;
    let noiseBuffer = null, started = false, muted = false, disposed = false;
    let nextTick = 0, tickCount = 0, lastUpdate = 0, cur = 0;
    const voices = [];
    const MASTER_LEVEL = 0.72;

    function build() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try { ctx = new AC({ latencyHint: 'playback' }); } catch (e) { try { ctx = new AC(); } catch (e2) { ctx = null; return false; } }
      master = ctx.createGain();
      master.gain.value = 0.0001;
      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12; comp.knee.value = 18; comp.ratio.value = 4;
      comp.attack.value = 0.012; comp.release.value = 0.55;
      master.connect(comp); comp.connect(ctx.destination);

      // Белый шум для ветра и взрыва
      noiseBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2.4), ctx.sampleRate);
      const nd = noiseBuffer.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

      // Органный дрон: низкие и среднечастотные голоса с лёгким расстроем.
      // Средние частоты важны, чтобы звук был слышен и на динамиках телефона.
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass'; filter.frequency.value = 520; filter.Q.value = 0.65;
      organGain = ctx.createGain(); organGain.gain.value = 0.0001;
      filter.connect(organGain); organGain.connect(master);

      const chord = [
        [36.71, 'sine', 0.14], [55.0, 'sine', 0.17], [82.41, 'triangle', 0.11],
        [110.0, 'sine', 0.09], [146.83, 'triangle', 0.075], [164.81, 'sine', 0.05],
        [220.0, 'triangle', 0.06], [293.66, 'sine', 0.045], [440.0, 'sine', 0.03]
      ];
      for (const [freq, type, gainVal] of chord) {
        const g = ctx.createGain(); g.gain.value = gainVal * 0.5;
        g.connect(filter);
        for (const det of [-4.5, 4.5]) {
          const o = ctx.createOscillator();
          o.type = type; o.frequency.value = freq; o.detune.value = det;
          o.connect(g); o.start();
          voices.push(o);
        }
      }

      // Медленное дыхание фильтра
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.055;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 150;
      lfo.connect(lfoGain); lfoGain.connect(filter.frequency); lfo.start();
      voices.push(lfo);

      // Ветер / космический шум: полоса около 850 Гц, слышна на любых динамиках
      const windSrc = ctx.createBufferSource(); windSrc.buffer = noiseBuffer; windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter(); windFilter.type = 'bandpass'; windFilter.frequency.value = 850; windFilter.Q.value = 0.45;
      windGain = ctx.createGain(); windGain.gain.value = 0.0001;
      windSrc.connect(windFilter); windFilter.connect(windGain); windGain.connect(master); windSrc.start();

      // Саб-бас
      subGain = ctx.createGain(); subGain.gain.value = 0.0001;
      subGain.connect(master);
      const subOsc = ctx.createOscillator(); subOsc.type = 'sine'; subOsc.frequency.value = 36.71;
      subOsc.connect(subGain); subOsc.start(); voices.push(subOsc);

      // Шиммер-нарастание перед квазаром
      const shFilter = ctx.createBiquadFilter(); shFilter.type = 'highpass'; shFilter.frequency.value = 700;
      shimmerGain = ctx.createGain(); shimmerGain.gain.value = 0.0001;
      shFilter.connect(shimmerGain); shimmerGain.connect(master);
      shimmerOscA = ctx.createOscillator(); shimmerOscA.type = 'sawtooth'; shimmerOscA.frequency.value = 196;
      shimmerOscB = ctx.createOscillator(); shimmerOscB.type = 'triangle'; shimmerOscB.frequency.value = 293.66;
      shimmerOscA.connect(shFilter); shimmerOscB.connect(shFilter);
      shimmerOscA.start(); shimmerOscB.start(); voices.push(shimmerOscA, shimmerOscB);
      return true;
    }

    function now() { return ctx ? ctx.currentTime : 0; }
    function ramp(param, value, time, tc) {
      try { param.setTargetAtTime(value, Math.max(0, time), tc); } catch (e) {}
    }

    function tone(freq, dur, vol, type, slideTo, when, dest) {
      if (!ctx) return;
      const t = when === undefined ? ctx.currentTime + 0.01 : when;
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(dest || master);
      o.start(t); o.stop(t + dur + 0.06);
    }

    function noiseBurst(dur, vol, f0, f1, when, type, q) {
      if (!ctx || !noiseBuffer) return;
      const t = when === undefined ? ctx.currentTime + 0.01 : when;
      const src = ctx.createBufferSource(); src.buffer = noiseBuffer; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = type || 'lowpass'; f.Q.value = q || 0.7;
      f.frequency.setValueAtTime(f0, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(master);
      src.start(t); src.stop(t + dur + 0.1);
    }

    function tickTime(strong) {
      const t = ctx.currentTime + 0.01;
      tone(strong ? 2093 : 1760, 0.05, strong ? 0.068 : 0.044, 'sine', 0, t);
      if (strong) tone(1046.5, 0.09, 0.03, 'triangle', 0, t);
      // короткий мягкий щелчок механизма
      tone(620, 0.022, strong ? 0.026 : 0.017, 'square', 0, t);
    }

    function resumeCtx() {
      if (ctx && ctx.state === 'suspended') {
        try { const p = ctx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
      }
    }

    function start() {
      if (disposed) return false;
      if (!ctx && !build()) return false;
      resumeCtx();
      started = true;
      const t = now();
      if (master) {
        try {
          master.gain.cancelScheduledValues(t);
          master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), t);
          master.gain.exponentialRampToValueAtTime(muted ? 0.0001 : MASTER_LEVEL, t + 1.8);
        } catch (e) {}
      }
      if (organGain) {
        try {
          organGain.gain.cancelScheduledValues(t);
          organGain.gain.setValueAtTime(Math.max(0.0001, organGain.gain.value), t);
          organGain.gain.exponentialRampToValueAtTime(0.5, t + 2.2);
        } catch (e) {}
      }
      nextTick = t + 0.6;
      lastUpdate = t;
      return true;
    }

    function setMuted(m) {
      muted = !!m;
      if (ctx && master) {
        const t = now();
        try {
          master.gain.cancelScheduledValues(t);
          master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), t);
          master.gain.exponentialRampToValueAtTime(muted ? 0.0001 : MASTER_LEVEL, t + 0.25);
        } catch (e) {}
      }
    }

    function update(info) {
      if (!ctx || !started || disposed) return;
      resumeCtx();
      if (ctx.state !== 'running') return;
      const t = ctx.currentTime;
      const dt = Math.min(0.25, Math.max(0, t - lastUpdate));
      lastUpdate = t;
      const target = info && typeof info.intensity === 'number' ? Math.max(0, Math.min(1, info.intensity)) : 0.1;
      cur += (target - cur) * Math.min(1, dt * 2.2);
      const paused = !!(info && info.paused);
      if (filter) ramp(filter.frequency, 340 + 1050 * cur * cur + 780 * cur * cur * cur, t, 0.35);
      if (organGain) ramp(organGain.gain, paused ? 0.30 : 0.52 + 0.30 * cur, t, 0.4);
      if (windGain) ramp(windGain.gain, paused ? 0.018 : 0.028 + 0.06 * cur, t, 0.5);
      if (subGain) ramp(subGain.gain, paused ? 0.055 : 0.11 + 0.08 * cur, t, 0.4);
      const sh = Math.max(0, Math.min(1, (cur - 0.72) / 0.28));
      if (shimmerGain) ramp(shimmerGain.gain, paused ? 0.0001 : 0.0001 + sh * sh * 0.065, t, 0.3);
      if (shimmerOscA) ramp(shimmerOscA.frequency, 196 + 96 * sh, t, 0.4);
      if (shimmerOscB) ramp(shimmerOscB.frequency, 293.66 + 150 * sh, t, 0.4);

      if (paused) {
        nextTick = t + 0.5;
        return;
      }
      const interval = Math.max(0.36, 1.15 - 0.62 * cur);
      if (nextTick < t) nextTick = t + 0.05;
      let guard = 0;
      while (nextTick < t + 0.14 && guard < 4) {
        tickTime(tickCount % 4 === 0);
        tickCount++;
        nextTick += interval;
        guard++;
      }
    }

    function burst() {
      if (!ctx || !started || disposed) return;
      resumeCtx();
      const t = ctx.currentTime + 0.02;
      tone(68, 3.0, 0.6, 'sine', 22, t);
      tone(102, 1.5, 0.32, 'triangle', 34, t);
      noiseBurst(3.4, 0.40, 2400, 110, t, 'lowpass', 0.8);
      noiseBurst(1.2, 0.22, 5200, 600, t, 'bandpass', 0.7);
      noiseBurst(0.8, 0.14, 420, 2600, t, 'bandpass', 0.9);
      const ch = [392, 523.25, 659.25, 783.99, 1046.5, 1318.5, 1568];
      for (let i = 0; i < ch.length; i++) {
        tone(ch[i], 2.6 + i * 0.25, 0.05 - i * 0.0038, i % 2 ? 'sine' : 'triangle', 0, t + i * 0.025);
        tone(ch[i] * 1.006, 2.2, 0.026, 'sine', 0, t + i * 0.025 + 0.01);
      }
      try {
        if (organGain) {
          organGain.gain.cancelScheduledValues(t);
          organGain.gain.setValueAtTime(Math.max(0.0001, organGain.gain.value), t);
          organGain.gain.exponentialRampToValueAtTime(0.82, t + 0.18);
          organGain.gain.exponentialRampToValueAtTime(0.55, t + 4.5);
        }
      } catch (e) {}
    }

    function suspend() {
      if (ctx && ctx.state === 'running') { try { const p = ctx.suspend(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
    }
    function resume() {
      if (ctx && started && ctx.state === 'suspended') {
        try {
          const p = ctx.resume();
          if (p && p.then) p.then(function () { lastUpdate = ctx.currentTime; nextTick = ctx.currentTime + 0.35; }).catch(function () {});
        } catch (e) {}
      }
    }
    function dispose() {
      disposed = true; started = false;
      for (const v of voices) { try { v.stop(); } catch (e) {} }
      if (ctx) { try { ctx.close(); } catch (e) {} ctx = null; }
    }

    return {
      start, update, setMuted, burst, suspend, resume, dispose,
      get muted() { return muted; },
      get started() { return started; },
      get supported() { return !!(window.AudioContext || window.webkitAudioContext); },
      get state() { return ctx ? ctx.state : 'none'; }
    };
  }

  window.BHAudio = { create };
})();
