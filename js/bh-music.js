// Звук симуляции состоит из двух частей:
// 1) трек «Sorrow» (audio/sorrow.flac). В покое идёт чистым (только усиление);
//    при приближении камеры к чёрной дыре на тракте музыки плавно закрывается
//    lowpass и добавляется лёгкий подъём низа — ощущение гравитации.
// 2) отдельный синтезируемый слой «звуков пространства» без шума и «пыли» —
//    только тональный синтез: низкий гул ЧД (растёт с близостью и массой),
//    орбитальный резонанс с эхом (реагирует на вращение камеры вокруг ЧД,
//    панорама следует направлению вращения), «приливный» напор приближения
//    (зум к ЧД и от неё) и тональные высокие обертоны квазара.
// Громкость музыки и громкость эффектов регулируются раздельно; «Звук» выключает
// оба слоя. Аудиофайл ленивый: элемент, граф и осцилляторы создаются при первом старте.
(function () {
  'use strict';

  const TRACK_URL = 'audio/sorrow.flac';
  const TRACK_LEVEL = 0.95;
  const FADE_IN = 1.2;
  const MUSIC_OPEN_HZ = 20000;
  const MUSIC_CLOSE_HZ = 1900;

  function create() {
    let ctx = null;
    let media = null, mediaSrc = null;
    let master = null, musicGain = null, musicFilter = null, musicShelf = null;
    // Слой пространства
    let spaceOut = null, spaceComp = null, spacePan = null, panLfo = null, panDepth = null;
    let droneFilter = null, droneGain = null, droneLfo = null;
    const droneOscs = [];
    let orbitMix = null, orbitFilter = null, orbitDry = null, orbitDelay = null, orbitWet = null;
    let orbitFb = null, orbitFbTone = null, orbitLfo = null, orbitLfoDepth = null;
    let pullMix = null, pullFilter = null, pullGain = null;
    const pullOscs = [];
    let shimmerFilter = null, shimmerGain = null, shimmerLfo = null;
    const spaceStoppers = [];

    let started = false, muted = false, disposed = false, wantPlay = false;
    let retryBound = false, retryHandler = null;
    let musicVolume = 0.8, effectsVolume = 0.8;
    let lastUpdate = 0;
    // Сглаженные параметры: интенсивность, квазар, близость, орбита, направление,
    // скорость приближения и «вес» (масса) чёрной дыры.
    let cur = 0.34, qCur = 0, proxCur = 0, orbitCur = 0, dirCur = 0, approachCur = 0, weightCur = 0.33;

    function AudioCtor() { return window.AudioContext || window.webkitAudioContext; }
    function now() { return ctx ? ctx.currentTime : 0; }
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
    function num(v, fallback, a, b) {
      return typeof v === 'number' && isFinite(v) ? clamp(v, a, b) : fallback;
    }
    function ramp(param, value, t, tc) {
      if (!param) return;
      try { param.setTargetAtTime(value, Math.max(0, t), tc); } catch (e) {}
    }

    function writeMaster(target, t, dur) {
      if (!master) return;
      const g = master.gain;
      const v = Math.max(0.0001, target);
      try {
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(t);
        else {
          const curVal = Math.max(0.0001, g.value);
          g.cancelScheduledValues(t);
          g.setValueAtTime(curVal, t);
        }
        if (dur > 0.03) g.exponentialRampToValueAtTime(v, t + dur);
        else g.setValueAtTime(v, t);
      } catch (e) {}
    }
    function snapMaster(target, t) {
      if (!master) return;
      try {
        master.gain.cancelScheduledValues(t);
        master.gain.setValueAtTime(Math.max(0.0001, target), t);
      } catch (e) {}
    }
    function snapParam(param, value, t) {
      if (!param) return;
      try {
        param.cancelScheduledValues(t);
        param.setValueAtTime(Math.max(0.0001, value), t);
      } catch (e) {}
    }
    function masterTarget() { return muted ? 0.0001 : 1.0; }
    function musicTarget() { return Math.max(0.0001, TRACK_LEVEL * musicVolume); }
    function spaceFactor() {
      return 0.52 + 0.12 * proxCur + 0.10 * orbitCur + 0.12 * qCur;
    }
    function spaceTarget() { return Math.max(0.0001, effectsVolume * spaceFactor()); }
    function applyMaster(dur, forceRamp) {
      if (!ctx || !master) return;
      const t = now();
      if (!forceRamp && ctx.state !== 'running') snapMaster(masterTarget(), t);
      else writeMaster(masterTarget(), t, dur);
    }
    function applyMusicLevel(dur) {
      if (!ctx || !musicGain) return;
      const t = now();
      if (ctx.state !== 'running') snapParam(musicGain.gain, musicTarget(), t);
      else ramp(musicGain.gain, musicTarget(), t, dur);
    }
    function applyEffectsLevel(dur) {
      if (!ctx || !spaceOut) return;
      const t = now();
      if (ctx.state !== 'running') snapParam(spaceOut.gain, spaceTarget(), t);
      else ramp(spaceOut.gain, spaceTarget(), t, dur);
    }

    function addLfo(type, freq, depth, target) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = depth;
      o.connect(g);
      g.connect(target);
      o.start();
      spaceStoppers.push(o);
      return { osc: o, depth: g };
    }

    function buildSpace() {
      // Сумма слоёв -> панорама (только космос) -> компрессор слоя -> выход.
      spacePan = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : ctx.createGain();
      panLfo = addLfo('sine', 0.05, 0.16, spacePan.pan || spacePan.gain);
      panDepth = panLfo.depth;
      spaceComp = ctx.createDynamicsCompressor();
      try {
        spaceComp.threshold.value = -18; spaceComp.knee.value = 16; spaceComp.ratio.value = 3.5;
        spaceComp.attack.value = 0.02; spaceComp.release.value = 0.5;
      } catch (e) {}
      spaceOut = ctx.createGain();
      spaceOut.gain.value = spaceTarget();
      const sum = ctx.createGain();
      sum.gain.value = 1.0;
      sum.connect(spacePan);
      spacePan.connect(spaceComp);
      spaceComp.connect(spaceOut);
      spaceOut.connect(master);

      // 1. Гравитационный гул ЧД: саб + слышимые на динамиках телефона обертоны.
      //    Громкость и глубина растут при приближении к ЧД и с её массой.
      droneFilter = ctx.createBiquadFilter();
      droneFilter.type = 'lowpass'; droneFilter.frequency.value = 260; droneFilter.Q.value = 0.9;
      droneGain = ctx.createGain(); droneGain.gain.value = 0.12;
      droneFilter.connect(droneGain); droneGain.connect(sum);
      droneLfo = addLfo('sine', 0.045, 0.03, droneGain.gain);
      const droneVoices = [
        [32, 'sine', 0.26], [48, 'sine', 0.10], [64, 'triangle', 0.10],
        [96, 'sine', 0.06], [128, 'triangle', 0.035], [192, 'sine', 0.018]
      ];
      for (let i = 0; i < droneVoices.length; i++) {
        const v = droneVoices[i];
        const o = ctx.createOscillator(); o.type = v[1]; o.frequency.value = v[0];
        const g = ctx.createGain(); g.gain.value = v[2];
        o.connect(g); g.connect(droneFilter); o.start();
        spaceStoppers.push(o); droneOscs.push(o);
      }

      // 2. Орбитальный резонанс: тональный кластер через резонансный полосовой
      //    фильтр и модулируемое эхо. Звучит при вращении камеры вокруг ЧД.
      orbitMix = ctx.createGain(); orbitMix.gain.value = 1.0;
      const orbitVoices = [
        [52, 'sawtooth', 0.26], [78.2, 'sawtooth', 0.12],
        [104.5, 'triangle', 0.16], [130.6, 'sawtooth', 0.07]
      ];
      for (let i = 0; i < orbitVoices.length; i++) {
        const v = orbitVoices[i];
        const o = ctx.createOscillator(); o.type = v[1]; o.frequency.value = v[0];
        const g = ctx.createGain(); g.gain.value = v[2];
        o.connect(g); g.connect(orbitMix); o.start();
        spaceStoppers.push(o);
      }
      orbitFilter = ctx.createBiquadFilter();
      orbitFilter.type = 'bandpass'; orbitFilter.frequency.value = 230; orbitFilter.Q.value = 1.8;
      orbitMix.connect(orbitFilter);
      orbitDry = ctx.createGain(); orbitDry.gain.value = 0.0015;
      orbitFilter.connect(orbitDry); orbitDry.connect(sum);
      orbitDelay = ctx.createDelay(1.2); orbitDelay.delayTime.value = 0.36;
      orbitFbTone = ctx.createBiquadFilter();
      orbitFbTone.type = 'lowpass'; orbitFbTone.frequency.value = 1400; orbitFbTone.Q.value = 0.5;
      orbitFb = ctx.createGain(); orbitFb.gain.value = 0.15;
      orbitFilter.connect(orbitDelay);
      orbitDelay.connect(orbitFbTone); orbitFbTone.connect(orbitFb); orbitFb.connect(orbitDelay);
      orbitWet = ctx.createGain(); orbitWet.gain.value = 0.001;
      orbitDelay.connect(orbitWet); orbitWet.connect(sum);
      orbitLfo = addLfo('sine', 0.05, 0.03, orbitDelay.delayTime);
      orbitLfoDepth = orbitLfo.depth;

      // 3. Приближение: «приливный» напор — низкочастотный тон с затягом по высоте,
      //    растёт при движении камеры к ЧД и стихает при отдалении.
      pullMix = ctx.createGain(); pullMix.gain.value = 1.0;
      const pullVoices = [[42, 'sine', 0.24], [84, 'triangle', 0.11], [168, 'sawtooth', 0.035]];
      for (let i = 0; i < pullVoices.length; i++) {
        const v = pullVoices[i];
        const o = ctx.createOscillator(); o.type = v[1]; o.frequency.value = v[0];
        const g = ctx.createGain(); g.gain.value = v[2];
        o.connect(g); g.connect(pullMix); o.start();
        spaceStoppers.push(o); pullOscs.push(o);
      }
      pullFilter = ctx.createBiquadFilter();
      pullFilter.type = 'lowpass'; pullFilter.frequency.value = 160; pullFilter.Q.value = 1.1;
      pullMix.connect(pullFilter);
      pullGain = ctx.createGain(); pullGain.gain.value = 0.0015;
      pullFilter.connect(pullGain); pullGain.connect(sum);

      // 4. Квазар: тональные высокие обертоны (без шума), проявляются при quasarMix → 1.
      const shimmerMix = ctx.createGain(); shimmerMix.gain.value = 1.0;
      const shimmerVoices = [
        [587.33, 0.050], [880.0, 0.045], [1174.66, 0.034],
        [1318.51, 0.030], [1760.0, 0.022], [2349.32, 0.012]
      ];
      for (let i = 0; i < shimmerVoices.length; i++) {
        const v = shimmerVoices[i];
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = v[0];
        try { o.detune.value = (i - 2.5) * 4; } catch (e) {}
        const g = ctx.createGain(); g.gain.value = v[1];
        o.connect(g); g.connect(shimmerMix); o.start();
        spaceStoppers.push(o);
      }
      shimmerFilter = ctx.createBiquadFilter();
      shimmerFilter.type = 'highpass'; shimmerFilter.frequency.value = 420; shimmerFilter.Q.value = 0.6;
      shimmerMix.connect(shimmerFilter);
      shimmerGain = ctx.createGain(); shimmerGain.gain.value = 0.0004;
      shimmerFilter.connect(shimmerGain); shimmerGain.connect(sum);
      shimmerLfo = addLfo('sine', 0.08, 0.003, shimmerGain.gain);
    }

    function build() {
      const AC = AudioCtor();
      if (!AC || typeof window.Audio !== 'function') return false;
      try { ctx = new AC({ latencyHint: 'playback' }); }
      catch (e) { try { ctx = new AC(); } catch (e2) { ctx = null; return false; } }

      // Мастер-громкость: общая для музыки и слоя пространства (mute + fade-in).
      master = ctx.createGain();
      master.gain.value = 0.0001;
      master.connect(ctx.destination);

      // Трек: потоковый FLAC с бесконечным повтором.
      media = new window.Audio();
      media.preload = 'auto';
      media.loop = true;
      media.autoplay = false;
      try { media.playsInline = true; } catch (e) {}
      try { media.setAttribute('playsinline', ''); } catch (e) {}
      media.src = TRACK_URL;
      media.addEventListener('error', function () {}, false);
      try { mediaSrc = ctx.createMediaElementSource(media); }
      catch (e) { mediaSrc = null; }

      if (mediaSrc) {
        // Тракт музыки: в покое прозрачный (lowpass 20 кГц, подъём низа 0 дБ).
        // При приближении к ЧД фильтр плавно закрывается, а низ слегка усиливается.
        musicShelf = ctx.createBiquadFilter();
        musicShelf.type = 'lowshelf'; musicShelf.frequency.value = 100; musicShelf.gain.value = 0;
        musicFilter = ctx.createBiquadFilter();
        musicFilter.type = 'lowpass'; musicFilter.frequency.value = MUSIC_OPEN_HZ; musicFilter.Q.value = 0.7;
        musicGain = ctx.createGain();
        musicGain.gain.value = musicTarget();
        mediaSrc.connect(musicShelf);
        musicShelf.connect(musicFilter);
        musicFilter.connect(musicGain);
        musicGain.connect(master);
        buildSpace();
      } else {
        // Экзотический браузер без MediaElementSource: трек играет напрямую.
        try { media.volume = 0.72; } catch (e) {}
      }
      return true;
    }

    function resumeCtx() {
      if (!ctx) return;
      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        try {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) {}
      }
    }

    function unbindRetry() {
      if (retryHandler) {
        document.removeEventListener('pointerdown', retryHandler, true);
        document.removeEventListener('keydown', retryHandler, true);
        document.removeEventListener('touchstart', retryHandler, true);
      }
      retryBound = false;
      retryHandler = null;
    }
    function bindRetry() {
      if (retryBound || disposed) return;
      retryBound = true;
      retryHandler = function () {
        unbindRetry();
        if (wantPlay && !disposed) tryPlay();
      };
      document.addEventListener('pointerdown', retryHandler, true);
      document.addEventListener('keydown', retryHandler, true);
      document.addEventListener('touchstart', retryHandler, true);
    }
    function tryPlay() {
      if (!media || disposed || !wantPlay) return;
      let p = null;
      try { p = media.play(); } catch (e) { p = null; }
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          if (wantPlay && !disposed) bindRetry();
        });
      }
    }

    function start() {
      if (disposed) return false;
      if (!ctx && !build()) return false;
      started = true;
      wantPlay = true;
      resumeCtx();
      const t = now();
      applyMaster(FADE_IN, true);
      tryPlay();
      lastUpdate = t;
      return true;
    }

    function setMuted(m) {
      muted = !!m;
      applyMaster(0.2, false);
    }

    function setMusicVolume(v) {
      const n = Number(v);
      if (!isFinite(n)) return;
      musicVolume = clamp(n, 0, 1);
      applyMusicLevel(0.08);
    }

    function setEffectsVolume(v) {
      const n = Number(v);
      if (!isFinite(n)) return;
      effectsVolume = clamp(n, 0, 1);
      applyEffectsLevel(0.08);
    }

    function update(info) {
      if (!ctx || !started || disposed) return;
      const t = ctx.currentTime;
      const dt = Math.min(0.3, Math.max(0, t - lastUpdate));
      lastUpdate = t;
      const target = info ? num(info.intensity, 0.34, 0, 1) : 0.34;
      const qTarget = info ? num(info.quasar, 0, 0, 1) : 0;
      const proxTarget = info ? num(info.prox, 0, 0, 1) : 0;
      const orbitTarget = info ? num(info.orbit, 0, 0, 1) : 0;
      const dirTarget = info ? num(info.orbitDir, 0, -1, 1) : 0;
      const apprTarget = info ? num(info.approach, 0, -1, 1) : 0;
      const weightTarget = info ? num(info.weight, 0.33, 0, 1) : 0.33;
      const kBase = Math.min(1, dt * 1.8 + 0.05);
      const kQ = Math.min(1, dt * 1.6 + 0.05);
      const kProx = Math.min(1, dt * 2.6 + 0.06);
      const kOrbit = Math.min(1, dt * 3.4 + 0.08);
      const kDir = Math.min(1, dt * 3.4 + 0.08);
      const kAppr = Math.min(1, dt * 3.2 + 0.06);
      const kWeight = Math.min(1, dt * 1.5 + 0.04);
      cur += (target - cur) * kBase;
      qCur += (qTarget - qCur) * kQ;
      proxCur += (proxTarget - proxCur) * kProx;
      orbitCur += (orbitTarget - orbitCur) * kOrbit;
      dirCur += (dirTarget - dirCur) * kDir;
      approachCur += (apprTarget - approachCur) * kAppr;
      weightCur += (weightTarget - weightCur) * kWeight;
      const s = clamp(cur * 0.80 + qCur * 0.22, 0, 1);
      const apprPos = Math.max(0, approachCur);
      const apprNeg = Math.max(0, -approachCur);

      // 1. Музыка: в покое прозрачна; при приближении закрывается lowpass и растёт низ.
      if (musicFilter) {
        const depth = clamp(proxCur + 0.10 * apprPos, 0, 1);
        ramp(musicFilter.frequency, MUSIC_OPEN_HZ * Math.pow(MUSIC_CLOSE_HZ / MUSIC_OPEN_HZ, depth), t, 0.25);
        ramp(musicFilter.Q, 0.7 + 0.9 * proxCur + 0.35 * apprPos, t, 0.25);
      }
      if (musicShelf) ramp(musicShelf.gain, 5.0 * proxCur, t, 0.25);

      // 2. Гул ЧД: глубина и громкость растут с близостью и массой; тон слегка проседает.
      if (droneGain) ramp(droneGain.gain, 0.085 + 0.20 * proxCur + 0.06 * weightCur + 0.03 * s, t, 0.4);
      if (droneFilter) ramp(droneFilter.frequency, 220 + 150 * proxCur + 80 * weightCur + 60 * s, t, 0.4);
      if (droneLfo) ramp(droneLfo.osc.frequency, 0.038 + 0.018 * s, t, 0.5);
      for (let i = 0; i < droneOscs.length; i++) ramp(droneOscs[i].detune, -90 * proxCur, t, 0.5);

      // 3. Орбитальный резонанс: звучит при вращении камеры, затухает при остановке.
      if (orbitFilter) {
        ramp(orbitFilter.frequency, 190 + 500 * orbitCur + 140 * proxCur + 60 * apprPos, t, 0.22);
        ramp(orbitFilter.Q, 1.8 + 4.2 * orbitCur + 0.8 * apprPos, t, 0.22);
      }
      if (orbitDry) ramp(orbitDry.gain, 0.0015 + 0.50 * orbitCur + 0.05 * apprPos, t, 0.2);
      if (orbitWet) ramp(orbitWet.gain, 0.001 + 0.38 * orbitCur, t, 0.22);
      if (orbitFb) ramp(orbitFb.gain, 0.15 + 0.25 * orbitCur, t, 0.22);
      if (orbitLfo) ramp(orbitLfo.osc.frequency, 0.05 + 0.05 * orbitCur, t, 0.3);
      if (orbitLfoDepth) ramp(orbitLfoDepth.gain, 0.03 + 0.04 * orbitCur, t, 0.3);

      // 4. Приближение: «приливный» напор растёт при движении к ЧД, тембр открывается.
      if (pullGain) ramp(pullGain.gain, 0.0015 + 0.13 * proxCur + 0.13 * apprPos + 0.04 * apprNeg, t, 0.22);
      if (pullFilter) ramp(pullFilter.frequency, 150 + 520 * proxCur + 300 * apprPos + 90 * apprNeg, t, 0.22);
      for (let i = 0; i < pullOscs.length; i++) ramp(pullOscs[i].detune, 85 * approachCur, t, 0.25);

      // 5. Квазар: тональные высокие обертоны вместо шумового шиммера.
      if (shimmerGain) ramp(shimmerGain.gain, 0.0004 + 0.22 * qCur * (0.55 + 0.45 * proxCur) + 0.045 * qCur * orbitCur, t, 0.35);
      if (shimmerFilter) ramp(shimmerFilter.frequency, 420 + 260 * qCur, t, 0.4);
      if (shimmerLfo) ramp(shimmerLfo.osc.frequency, 0.08 + 0.05 * qCur, t, 0.4);

      // 6. Выход слоя пространства и панорама (только космос; музыка не панорамируется).
      if (spaceOut) ramp(spaceOut.gain, Math.max(0.0001, effectsVolume * spaceFactor()), t, 0.25);
      if (spacePan && spacePan.pan) ramp(spacePan.pan, clamp(0.58 * dirCur, -0.75, 0.75), t, 0.3);
      if (panDepth) ramp(panDepth.gain, 0.14 + 0.20 * orbitCur, t, 0.3);
      if (panLfo) ramp(panLfo.osc.frequency, 0.035 + 0.06 * orbitCur, t, 0.3);
    }

    function suspend() {
      wantPlay = false;
      unbindRetry();
      if (media) { try { media.pause(); } catch (e) {} }
      if (ctx && (ctx.state === 'running' || ctx.state === 'interrupted')) {
        try {
          const p = ctx.suspend();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) {}
      }
    }

    function resume() {
      if (!ctx || !started || disposed) return;
      wantPlay = true;
      resumeCtx();
      if (media && media.paused) tryPlay();
      lastUpdate = now();
    }

    function dispose() {
      unbindRetry();
      disposed = true; started = false; wantPlay = false;
      if (media) {
        try { media.pause(); } catch (e) {}
        try { media.removeAttribute('src'); media.load(); } catch (e) {}
        media = null; mediaSrc = null;
      }
      for (let i = 0; i < spaceStoppers.length; i++) {
        try { spaceStoppers[i].stop(); } catch (e) {}
        try { spaceStoppers[i].disconnect(); } catch (e) {}
      }
      spaceStoppers.length = 0;
      droneOscs.length = 0; pullOscs.length = 0;
      if (ctx) {
        const c = ctx; ctx = null;
        try {
          const p = c.close();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) {}
      }
      master = null; musicGain = null; musicFilter = null; musicShelf = null;
      spaceOut = null; spacePan = null; spaceComp = null;
      orbitMix = null; orbitFilter = null; orbitDry = null; orbitDelay = null; orbitWet = null;
      orbitFb = null; orbitFbTone = null; orbitLfo = null; orbitLfoDepth = null;
      pullMix = null; pullFilter = null; pullGain = null;
      shimmerFilter = null; shimmerGain = null; shimmerLfo = null;
    }

    return {
      start, update, setMuted, setMusicVolume, setEffectsVolume, suspend, resume, dispose,
      get muted() { return muted; },
      get musicVolume() { return musicVolume; },
      get effectsVolume() { return effectsVolume; },
      get started() { return started; },
      get supported() {
        return !!(AudioCtor() && typeof window.Audio === 'function' &&
          typeof document !== 'undefined' && document.createElement);
      },
      get state() { return ctx ? ctx.state : 'none'; }
    };
  }

  window.BHMusic = { create };
})();
