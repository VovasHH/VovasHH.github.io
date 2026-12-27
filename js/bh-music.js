// Звук симуляции состоит из двух частей:
// 1) плейлист из content/tracks.json, играет по кругу.
//    Громкость треков выровнена по интегральной громкости (LUFS, EBU R128):
//    у каждой записи указаны lufs и peak (оценка пика в дБ),
//    а гейн считается автоматически под цель TARGET_LUFS с запасом по пику.
//    В покое трек идёт чистым (только усиление); при приближении камеры к чёрной
//    дыре на тракте музыки плавно закрывается lowpass и добавляется лёгкий подъём
//    низа — ощущение гравитации.
// 2) отдельный синтезируемый слой «звуков пространства» без шума и «пыли» —
//    только тональный синтез: низкий гул ЧД (растёт с близостью и массой),
//    орбитальный резонанс с эхом (реагирует на вращение камеры вокруг ЧД,
//    панорама следует направлению вращения) и «приливный» напор приближения
//    (зум к ЧД и от неё).
// Громкость музыки и громкость эффектов регулируются раздельно; «Звук» выключает
// оба слоя. Аудиофайл ленивый: элемент, граф и осцилляторы создаются при первом старте.
(function () {
  'use strict';

  const TARGET_LUFS = -14;       // общая цель выравнивания громкости, LUFS
  const TP_MAX_DB = -1;          // максимальный истинный пик после усиления, dBFS
  const FADE_IN = 1.2;
  const SWITCH_FADE_DOWN = 0.16; // затухание перед сменой трека, с
  const SWITCH_FADE_UP = 0.22;   // возврат громкости после старта нового трека, с
  const SWITCH_SAFETY_MS = 6000; // страховка, если новый трек так и не начал играть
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
    const spaceStoppers = [];
    // Отдельный лёгкий SFX-слой (варп и карта Галактики) на своём AudioContext:
    // основной ctx засыпает на автопаузе карты, а эти звуки должны идти.
    let sfxCtx = null, sfxMaster = null, sfxNoise = null, sfxNoiseWide = null;
    let sfxWarpNodes = null, sfxMapNodes = null;
    let sfxRetryBound = false;
    // Звук варпа временно выключен (звук карты и остальной SFX работают);
    // чтобы вернуть варп, достаточно поставить true.
    const WARP_SFX_ENABLED = false;
    let warpSfxOn = false, warpSfxLast = -1, warpSfxStage = '';
    let mapSfxOn = false, mapSfxLast = -1;
    const sfxStoppers = [];

    let started = false, muted = false, disposed = false, wantPlay = false;
    let retryBound = false, retryHandler = null;
    let musicVolume = 0.8, effectsVolume = 0.8;
    let lastUpdate = 0;
    // Плейлист (с рассчитанным гейном) и состояние переключения треков.
    const tracks = [];
    let trackIndex = 0, loadedIndex = -1, switching = false;
    let failedTracks = 0;
    let switchTimer = 0, switchSafety = 0;
    // Забираем только список. При медленной сети запуск симуляции и эффектов
    // не ждёт ответа, а сама музыка подключается с учётом текущей паузы.
    async function readPlaylist() {
      try {
        const res = await fetch(window.SITE_CONFIG.tracksPath, { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (disposed) return;
        for (const t of data.tracks) {
          if (!t || !/^audio\/[\w.-]+\.(mp3|m4a|flac|ogg)$/i.test(t.url)) continue;
          const href = /^https:\/\/(?:[\w-]+\.)*tiktok\.com\//i.test(t.href) ? t.href : '';
          tracks.push({ ...t, href, gain: gainForTrack(t) });
        }
        if (media && tracks.length) {
          loadTrack();
          applyMusicLevel(0.05, true);
          if (wantPlay) tryPlay();
        }
      } catch (err) {
        console.warn('Плейлист недоступен:', err.message);
      }
    }
    readPlaylist();
    // Сглаженные параметры: интенсивность, близость, орбита, направление,
    // скорость приближения и «вес» (масса) чёрной дыры.
    let cur = 0.34, proxCur = 0, orbitCur = 0, dirCur = 0, approachCur = 0, weightCur = 0.33;

    function AudioCtor() { return window.AudioContext || window.webkitAudioContext; }
    function now() { return ctx ? ctx.currentTime : 0; }
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
    // Гейн трека: приведение интегральной громкости к TARGET_LUFS, но не громче,
    // чем позволяет запас по истинному пику TP_MAX_DB (защита от клиппинга).
    function gainForTrack(tr) {
      let g = 1;
      if (tr && typeof tr.lufs === 'number' && isFinite(tr.lufs)) {
        g = Math.pow(10, (TARGET_LUFS - tr.lufs) / 20);
      }
      if (tr && typeof tr.peak === 'number' && isFinite(tr.peak)) {
        const lim = Math.pow(10, (TP_MAX_DB - tr.peak) / 20);
        if (lim < g) g = lim;
      }
      return clamp(g, 0.05, 4);
    }
    function currentTrack() { return tracks[trackIndex] || tracks[0] || { gain: 0.95 }; }
    function currentGain() { return currentTrack().gain; }
    function trackInfo(t) {
      return t ? {
        id: t.id, title: t.title, artist: t.artist, url: t.url,
        href: t.href, handle: t.handle, lufs: t.lufs, peak: t.peak, gain: t.gain
      } : null;
    }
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
    // Снимает запланированную автоматизацию и удерживает текущее значение параметра
    // на моменте t, чтобы старое затухание не перебило новый плавный переход.
    function holdParam(param, t) {
      if (!param) return;
      try {
        if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
        else {
          const curVal = Math.max(0.0001, param.value);
          param.cancelScheduledValues(t);
          param.setValueAtTime(curVal, t);
        }
      } catch (e) {}
    }
    function masterTarget() { return muted ? 0.0001 : 1.0; }
    function musicTarget() { return Math.max(0.0001, currentGain() * musicVolume); }
    function spaceFactor() {
      return 0.52 + 0.12 * proxCur + 0.10 * orbitCur;
    }
    function spaceTarget() { return Math.max(0.0001, effectsVolume * spaceFactor()); }
    function applyMaster(dur, forceRamp) {
      if (!ctx || !master) return;
      const t = now();
      if (!forceRamp && ctx.state !== 'running') snapMaster(masterTarget(), t);
      else writeMaster(masterTarget(), t, dur);
    }
    function applyMusicLevel(dur, hold) {
      if (!ctx) return;
      if (!musicGain) {
        // Экзотический браузер без MediaElementSource: громкость на элементе.
        if (media && !mediaSrc) {
          try { media.volume = clamp(currentGain() * musicVolume, 0, 1); } catch (e) {}
        }
        return;
      }
      if (switching) return; // во время смены трека громкостью управляет switchTo/finishSwitch
      const t = now();
      if (ctx.state !== 'running') {
        snapParam(musicGain.gain, musicTarget(), t);
        return;
      }
      if (hold) holdParam(musicGain.gain, t);
      ramp(musicGain.gain, musicTarget(), t, dur);
    }
    function fadeMusicOut(dur) {
      if (!ctx || !musicGain) return;
      const t = now();
      const g = musicGain.gain;
      holdParam(g, t);
      try { g.exponentialRampToValueAtTime(0.0001, t + dur); } catch (e) {}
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
    }

    // ---- SFX-слой: варп-переход и осмотр карты Галактики ----
    // Живёт на отдельном AudioContext и не зависит от suspend() основного
    // движка (карта и чистый варп ставят симуляцию на автопаузу). Громкость
    // подчиняется общей кнопке «Звук» и ползунку громкости эффектов.
    function sfxBuild() {
      if (!sfxCtx) return false;
      const c = sfxCtx;
      sfxMaster = c.createGain();
      sfxMaster.gain.value = 0.0001;
      try {
        const comp = c.createDynamicsCompressor();
        comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 3;
        comp.attack.value = 0.015; comp.release.value = 0.35;
        sfxMaster.connect(comp); comp.connect(c.destination);
      } catch (e) {
        try { sfxMaster.connect(c.destination); } catch (e2) { return false; }
      }
      const rate = c.sampleRate || 44100;
      const noiseLen = Math.max(2, Math.floor(rate * 2.4));
      sfxNoise = c.createBuffer(1, noiseLen, rate);
      const nd = sfxNoise.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      // Стерео-шум (независимые каналы) — для широкого «ветра» варпа.
      sfxNoiseWide = c.createBuffer(2, noiseLen, rate);
      for (let ch = 0; ch < 2; ch++) {
        const wd = sfxNoiseWide.getChannelData(ch);
        for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
      }
      sfxStoppers.length = 0;
      function osc(type, freq) {
        const o = c.createOscillator();
        o.type = type; o.frequency.value = freq; o.start();
        sfxStoppers.push(o);
        return o;
      }
      function loopNoise(offset) {
        const s = c.createBufferSource();
        s.buffer = sfxNoise; s.loop = true;
        if (offset) s.start(0, offset); else s.start();
        sfxStoppers.push(s);
        return s;
      }
      function loopWide() {
        const s = c.createBufferSource();
        s.buffer = sfxNoiseWide; s.loop = true; s.start();
        sfxStoppers.push(s);
        return s;
      }
      function gain(v) {
        const g = c.createGain(); g.gain.value = v; return g;
      }
      // 1. Варп: «разрыв пространства» — давление (саб + рокот), рвущаяся ткань
      // (два шумовых слоя с турбулентной модуляцией и гребенчатым эхом),
      // скоростной ветер и тихий тональный столб, уходящий вниз. Никаких
      // восходящих «моторных» свистов: на пике всё опускается, а не разгоняется.
      {
        const mix = gain(0.0001);
        mix.connect(sfxMaster);
        // Шина коротких акцентов на стыках фаз: гаснет вместе с варпом.
        const accent = gain(1.0);
        accent.connect(sfxMaster);

        // 1a. Давление: глубокий саб 62→30 Гц + низкочастотный рокот.
        const sub = osc('sine', 62);
        const subGain = gain(0.08);
        sub.connect(subGain); subGain.connect(mix);
        const rumbleSrc = loopNoise(0.31);
        const rumbleFilter = c.createBiquadFilter();
        rumbleFilter.type = 'lowpass'; rumbleFilter.frequency.value = 78; rumbleFilter.Q.value = 0.7;
        const rumbleGain = gain(0.22);
        rumbleSrc.connect(rumbleFilter); rumbleFilter.connect(rumbleGain); rumbleGain.connect(mix);

        // 1b. Ткань/разрыв: полосы 0.8–2 кГц и 2.8–5 кГц с неровной модуляцией
        // 8–13 Гц и коротким гребенчатым эхом (flanger), чтобы звук «рвался».
        const fabSrc1 = loopNoise(0.13);
        const fabFilter1 = c.createBiquadFilter();
        fabFilter1.type = 'bandpass'; fabFilter1.frequency.value = 820; fabFilter1.Q.value = 1.35;
        const fabGain1 = gain(0.12);
        fabSrc1.connect(fabFilter1); fabFilter1.connect(fabGain1);
        const fabSrc2 = loopNoise(0.57);
        const fabFilter2 = c.createBiquadFilter();
        fabFilter2.type = 'bandpass'; fabFilter2.frequency.value = 2800; fabFilter2.Q.value = 0.95;
        const fabGain2 = gain(0.04);
        fabSrc2.connect(fabFilter2); fabFilter2.connect(fabGain2);
        const fabAm = gain(0.55);
        fabGain1.connect(fabAm); fabGain2.connect(fabAm);
        const fabLfo1 = osc('sine', 8.1);
        const fabLfoG1 = gain(0.26);
        fabLfo1.connect(fabLfoG1); fabLfoG1.connect(fabAm.gain);
        const fabLfo2 = osc('sine', 12.7);
        const fabLfoG2 = gain(0.21);
        fabLfo2.connect(fabLfoG2); fabLfoG2.connect(fabAm.gain);
        const fabDry = gain(0.85);
        fabAm.connect(fabDry); fabDry.connect(mix);
        const fabDelay = c.createDelay(0.05);
        fabDelay.delayTime.value = 0.0062;
        const fabFb = gain(0.28);
        const fabWet = gain(0.5);
        fabAm.connect(fabDelay);
        fabDelay.connect(fabFb); fabFb.connect(fabDelay);
        fabDelay.connect(fabWet); fabWet.connect(mix);
        const fabSweep = osc('sine', 1.7);
        const fabSweepG = gain(0.0032);
        fabSweep.connect(fabSweepG); fabSweepG.connect(fabDelay.delayTime);

        // 1c. Скоростной ветер: широкий стерео-шум; на пике центр и резонанс
        // опускаются (не «набирает обороты»), сверху — воздушное шипение.
        const windSrc = loopWide();
        const windFilter = c.createBiquadFilter();
        windFilter.type = 'bandpass'; windFilter.frequency.value = 960; windFilter.Q.value = 0.8;
        const windGain = gain(0.09);
        windSrc.connect(windFilter); windFilter.connect(windGain); windGain.connect(mix);
        const hissSrc = loopNoise(0.83);
        const hissFilter = c.createBiquadFilter();
        hissFilter.type = 'bandpass'; hissFilter.frequency.value = 5400; hissFilter.Q.value = 0.7;
        const hissGain = gain(0.006);
        hissSrc.connect(hissFilter); hissFilter.connect(hissGain); hissGain.connect(mix);

        // 1d. Тональный столб: расстроенные синусы/треугольник, уходящие вниз.
        const colGain = gain(0.04);
        colGain.connect(mix);
        const colA = osc('sine', 164);
        const colB = osc('sine', 166.4);
        const colC = osc('triangle', 82);
        const colAG = gain(0.34), colBG = gain(0.27), colCG = gain(0.2);
        colA.connect(colAG); colAG.connect(colGain);
        colB.connect(colBG); colBG.connect(colGain);
        colC.connect(colCG); colCG.connect(colGain);

        sfxWarpNodes = {
          mix: mix, accent: accent, sub: sub, subGain: subGain,
          rumbleFilter: rumbleFilter, rumbleGain: rumbleGain,
          fabFilter1: fabFilter1, fabGain1: fabGain1,
          fabFilter2: fabFilter2, fabGain2: fabGain2,
          fabDelay: fabDelay, fabFb: fabFb, fabWet: fabWet,
          windFilter: windFilter, windGain: windGain, hissGain: hissGain,
          colA: colA, colB: colB, colC: colC, colGain: colGain
        };
      }
      // 2. Карта: спокойный эмбиент + отклик на вращение и наклон.
      {
        const mix = gain(0.0001);
        mix.connect(sfxMaster);
        // Эмбиент-пэд с медленным дыханием и лёгким космическим воздухом.
        const ambFilter = c.createBiquadFilter();
        ambFilter.type = 'lowpass'; ambFilter.frequency.value = 420; ambFilter.Q.value = 0.6;
        const ambGain = gain(0.55);
        ambFilter.connect(ambGain); ambGain.connect(mix);
        const pad = [
          [65.41, 'sine', 0.085], [98.0, 'triangle', 0.055],
          [130.81, 'sine', 0.04], [196.0, 'sine', 0.022]
        ];
        for (let i = 0; i < pad.length; i++) {
          const o = osc(pad[i][1], pad[i][0]);
          const g = gain(pad[i][2]);
          o.connect(g); g.connect(ambFilter);
        }
        const ambLfo = osc('sine', 0.07);
        const ambLfoGain = gain(0.014);
        ambLfo.connect(ambLfoGain); ambLfoGain.connect(ambGain.gain);
        const airSrc = loopNoise();
        const airFilter = c.createBiquadFilter();
        airFilter.type = 'bandpass'; airFilter.frequency.value = 720; airFilter.Q.value = 0.45;
        const airGain = gain(0.016);
        airSrc.connect(airFilter); airFilter.connect(airGain); airGain.connect(mix);

        // Вращение: шумовой + тональный резонанс, панорама по направлению.
        const pan = typeof c.createStereoPanner === 'function' ? c.createStereoPanner() : null;
        let rotDst = mix;
        if (pan) { pan.pan.value = 0; pan.connect(mix); rotDst = pan; }
        const rotSrc = loopNoise();
        const rotFilter = c.createBiquadFilter();
        rotFilter.type = 'bandpass'; rotFilter.frequency.value = 240; rotFilter.Q.value = 1.5;
        const rotNoiseGain = gain(0.0001);
        rotSrc.connect(rotFilter); rotFilter.connect(rotNoiseGain); rotNoiseGain.connect(rotDst);
        const rotMix = gain(1.0);
        const rotVoices = [[55.0, 'sawtooth', 0.26], [82.41, 'triangle', 0.18], [110.0, 'sawtooth', 0.08]];
        for (let i = 0; i < rotVoices.length; i++) {
          const o = osc(rotVoices[i][1], rotVoices[i][0]);
          const g = gain(rotVoices[i][2]);
          o.connect(g); g.connect(rotMix);
        }
        const rotToneFilter = c.createBiquadFilter();
        rotToneFilter.type = 'bandpass'; rotToneFilter.frequency.value = 210; rotToneFilter.Q.value = 2.4;
        const rotToneGain = gain(0.0001);
        rotMix.connect(rotToneFilter); rotToneFilter.connect(rotToneGain); rotToneGain.connect(rotDst);

        // Наклон/осмотр: мягкий воздушный шум, следующий за скоростью наклона.
        const tiltSrc = loopNoise();
        const tiltFilter = c.createBiquadFilter();
        tiltFilter.type = 'bandpass'; tiltFilter.frequency.value = 480; tiltFilter.Q.value = 0.75;
        const tiltGain = gain(0.0001);
        tiltSrc.connect(tiltFilter); tiltFilter.connect(tiltGain); tiltGain.connect(mix);

        sfxMapNodes = {
          mix: mix, ambGain: ambGain, airGain: airGain,
          rotFilter: rotFilter, rotNoiseGain: rotNoiseGain,
          rotToneFilter: rotToneFilter, rotToneGain: rotToneGain,
          pan: pan, tiltFilter: tiltFilter, tiltGain: tiltGain
        };
      }
      sfxApplyLevel(0.05);
      return true;
    }
    function sfxApplyLevel(tc) {
      if (!sfxCtx || !sfxMaster) return;
      const target = Math.max(0.0001, (muted ? 0 : 1) * effectsVolume * 0.9);
      ramp(sfxMaster.gain, target, sfxCtx.currentTime, tc > 0 ? tc : 0.05);
    }
    function sfxRetry() {
      if (!sfxCtx) return;
      if (sfxCtx.state === 'suspended' || sfxCtx.state === 'interrupted') {
        try {
          const p = sfxCtx.resume();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) {}
      }
    }
    function sfxBindRetry() {
      if (sfxRetryBound || disposed) return;
      sfxRetryBound = true;
      document.addEventListener('pointerdown', sfxRetry, true);
      document.addEventListener('keydown', sfxRetry, true);
      document.addEventListener('touchstart', sfxRetry, true);
    }
    function sfxUnbindRetry() {
      if (!sfxRetryBound) return;
      sfxRetryBound = false;
      document.removeEventListener('pointerdown', sfxRetry, true);
      document.removeEventListener('keydown', sfxRetry, true);
      document.removeEventListener('touchstart', sfxRetry, true);
    }
    function sfxEnsure() {
      if (disposed) return false;
      if (!sfxCtx) {
        const AC = AudioCtor();
        if (!AC) return false;
        try { sfxCtx = new AC({ latencyHint: 'interactive' }); }
        catch (e) { try { sfxCtx = new AC(); } catch (e2) { sfxCtx = null; return false; } }
        if (!sfxBuild()) {
          try { sfxCtx.close(); } catch (e) {}
          sfxCtx = null; sfxMaster = null; sfxNoise = null; sfxNoiseWide = null;
          sfxWarpNodes = null; sfxMapNodes = null; warpSfxStage = '';
          return false;
        }
      }
      if (sfxCtx.state === 'suspended' || sfxCtx.state === 'interrupted') {
        sfxRetry();
        sfxBindRetry();
      } else if (sfxRetryBound) {
        sfxUnbindRetry();
      }
      return true;
    }
    function sfxUnlock() {
      if (disposed) return false;
      const ok = sfxEnsure();
      if (ok) sfxApplyLevel(0.06);
      return ok;
    }
    // Короткий акцент на стыке фаз: «разрыв» при входе в чистый варп (шумовой
    // всплеск с резким спадом фильтра) и зеркальный обратный вдох на выходе.
    // Акценты идут через шину accent, которая гаснет вместе с варпом.
    function warpAccent(inhale) {
      if (!WARP_SFX_ENABLED) return;
      const c = sfxCtx, w = sfxWarpNodes;
      if (!c || !w || !sfxNoise) return;
      const t = c.currentTime + 0.004;
      const src = c.createBufferSource();
      src.buffer = sfxNoise; src.loop = true;
      const f = c.createBiquadFilter();
      f.type = 'bandpass';
      const g = c.createGain();
      src.connect(f); f.connect(g); g.connect(w.accent);
      let dur;
      try {
        // Шина могла остаться погашенной после отмены прошлого перехода.
        if (typeof w.accent.gain.cancelAndHoldAtTime === 'function') {
          w.accent.gain.cancelAndHoldAtTime(t);
        } else {
          w.accent.gain.cancelScheduledValues(t);
        }
        w.accent.gain.setValueAtTime(1.0, t);
        if (!inhale) {
          dur = 0.46;
          f.Q.value = 0.85;
          f.frequency.setValueAtTime(5400, t);
          f.frequency.exponentialRampToValueAtTime(480, t + 0.4);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(0.62, t + 0.014);
          g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        } else {
          dur = 0.56;
          f.Q.value = 1.1;
          f.frequency.setValueAtTime(420, t);
          f.frequency.exponentialRampToValueAtTime(5000, t + 0.46);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.5, t + 0.34);
          g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        }
        src.start(t); src.stop(t + dur + 0.03);
      } catch (e) {
        try { src.disconnect(); f.disconnect(); g.disconnect(); } catch (e2) {}
        return;
      }
      src.onended = function () {
        try { src.disconnect(); } catch (e) {}
        try { f.disconnect(); } catch (e) {}
        try { g.disconnect(); } catch (e) {}
      };
    }
    function sfxWarpSet(st) {
      if (!WARP_SFX_ENABLED) {
        // Варп-звук временно выключен: держим его шины в тишине, не трогая
        // остальной SFX-слой (карта, mute, громкость эффектов, sfxUnlock).
        if (sfxCtx && sfxWarpNodes) {
          const t = sfxCtx.currentTime;
          warpSfxOn = false; warpSfxLast = -1; warpSfxStage = '';
          ramp(sfxWarpNodes.mix.gain, 0.0001, t, 0.02);
          ramp(sfxWarpNodes.accent.gain, 0.0001, t, 0.02);
        }
        return;
      }
      const active = !!(st && st.active);
      if (!active && !sfxCtx) {
        warpSfxOn = false; warpSfxLast = -1; warpSfxStage = '';
        return;
      }
      if (!sfxCtx && !sfxEnsure()) return;
      const t = sfxCtx.currentTime;
      if (active === warpSfxOn && warpSfxLast >= 0 && t - warpSfxLast < 0.035) return;
      const wasOn = warpSfxOn;
      warpSfxOn = active; warpSfxLast = t;
      const w = sfxWarpNodes;
      if (!w) return;
      if (!active) {
        warpSfxStage = '';
        ramp(w.mix.gain, 0.0001, t, 0.12);
        ramp(w.accent.gain, 0.0001, t, 0.06);
        return;
      }
      if (!wasOn) warpSfxStage = '';
      const dirOut = st.dir === 'out';
      const stage = st.stage || '';
      const prevStage = warpSfxStage;
      warpSfxStage = stage;
      const p = clamp(num(st.p, 0, 0, 1), 0, 1);
      let drive = 0;
      if (!dirOut) {
        if (stage === 'depart') drive = 0.18 + 0.82 * p * p;
        else if (stage === 'warp') drive = 1;
        else drive = Math.pow(1 - p, 0.7);
      } else {
        if (stage === 'zoomIn') drive = 0.18 + 0.82 * p * p;
        else if (stage === 'warp') {
          const k = clamp((p - 0.55) / 0.45, 0, 1);
          drive = 1 - 0.38 * (k * k * (3 - 2 * k));
        } else drive = 0.62 * Math.pow(1 - p, 1.25);
      }
      drive = clamp(drive, 0, 1);
      ramp(w.accent.gain, 1.0, t, 0.03);
      // Стыки фаз: вход в чистый варп — «разрыв», выход — обратный вдох.
      if (stage !== prevStage && stage === 'warp') warpAccent(false);
      else if (stage !== prevStage && prevStage === 'warp') warpAccent(true);
      ramp(w.mix.gain, 0.0001 + 0.9 * drive, t, 0.07);
      // Давление: саб уходит вниз 62→30 Гц, рокот густеет.
      ramp(w.sub.frequency, 62 - 32 * drive, t, 0.09);
      ramp(w.subGain.gain, 0.08 + 0.065 * drive, t, 0.09);
      ramp(w.rumbleFilter.frequency, 78 + 92 * drive, t, 0.09);
      ramp(w.rumbleGain.gain, 0.22 + 0.24 * drive, t, 0.09);
      // Ткань: полосы раскрываются и рвутся сильнее, гребёнка короче и злее.
      ramp(w.fabFilter1.frequency, 820 + 1120 * drive, t, 0.09);
      ramp(w.fabGain1.gain, 0.12 + 0.08 * drive, t, 0.09);
      ramp(w.fabFilter2.frequency, 2800 + 2200 * drive, t, 0.09);
      ramp(w.fabGain2.gain, 0.04 + 0.04 * drive, t, 0.09);
      ramp(w.fabDelay.delayTime, 0.0062 + 0.0046 * drive, t, 0.09);
      ramp(w.fabFb.gain, 0.28 + 0.12 * drive, t, 0.09);
      ramp(w.fabWet.gain, 0.5 + 0.22 * drive, t, 0.09);
      // Ветер: на пике центр и резонанс ниже (не «набирает обороты»), шипение сверху.
      ramp(w.windFilter.frequency, 960 - 340 * drive, t, 0.09);
      ramp(w.windFilter.Q, 0.8 - 0.38 * drive, t, 0.09);
      ramp(w.windGain.gain, 0.09 + 0.13 * drive, t, 0.09);
      ramp(w.hissGain.gain, 0.006 + 0.024 * drive, t, 0.09);
      // Тональный столб: расстроенные голоса уходят на октаву вниз.
      const fall = Math.pow(0.5, drive);
      ramp(w.colA.frequency, 164 * fall, t, 0.1);
      ramp(w.colB.frequency, 166.4 * fall, t, 0.1);
      ramp(w.colC.frequency, 82 * fall, t, 0.1);
      ramp(w.colGain.gain, 0.04 + 0.032 * drive, t, 0.1);
    }
    function sfxMapSet(st) {
      const active = !!(st && st.active);
      if (!active && !sfxCtx) { mapSfxOn = false; mapSfxLast = -1; return; }
      if (!sfxCtx && !sfxEnsure()) return;
      if (active !== mapSfxOn) { mapSfxOn = active; mapSfxLast = -1; }
      const t = sfxCtx.currentTime;
      if (mapSfxLast >= 0 && t - mapSfxLast < 0.05) return;
      mapSfxLast = t;
      const m = sfxMapNodes;
      if (!m) return;
      if (!active) {
        ramp(m.mix.gain, 0.0001, t, 0.4);
        ramp(m.rotNoiseGain.gain, 0.0001, t, 0.15);
        ramp(m.rotToneGain.gain, 0.0001, t, 0.15);
        ramp(m.tiltGain.gain, 0.0001, t, 0.15);
        return;
      }
      ramp(m.mix.gain, 1.0, t, 0.45);
      const rv = num(st.rotVel, 0, -20, 20);
      const tv = num(st.tiltVel, 0, -20, 20);
      const rotI = clamp((Math.abs(rv) - 0.012) / 1.5, 0, 1);
      const tiltI = clamp((Math.abs(tv) - 0.008) / 0.9, 0, 1);
      ramp(m.rotNoiseGain.gain, 0.0001 + 0.145 * rotI, t, 0.12);
      ramp(m.rotFilter.frequency, 230 + 780 * rotI, t, 0.12);
      ramp(m.rotToneGain.gain, 0.0001 + 0.05 * rotI, t, 0.12);
      ramp(m.rotToneFilter.frequency, 190 + 430 * rotI, t, 0.12);
      ramp(m.tiltGain.gain, 0.0001 + 0.11 * tiltI, t, 0.12);
      ramp(m.tiltFilter.frequency, 430 + 360 * tiltI, t, 0.12);
      if (m.pan) ramp(m.pan.pan, clamp(rv * 0.32, -0.65, 0.65), t, 0.15);
    }
    function sfxDispose() {
      sfxUnbindRetry();
      for (let i = 0; i < sfxStoppers.length; i++) {
        try { sfxStoppers[i].stop(); } catch (e) {}
        try { sfxStoppers[i].disconnect(); } catch (e) {}
      }
      sfxStoppers.length = 0;
      if (sfxCtx) {
        const c = sfxCtx; sfxCtx = null;
        try {
          const p = c.close();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) {}
      }
      sfxMaster = null; sfxNoise = null; sfxNoiseWide = null;
      sfxWarpNodes = null; sfxMapNodes = null;
      warpSfxOn = false; warpSfxLast = -1; warpSfxStage = '';
      mapSfxOn = false; mapSfxLast = -1;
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

      // Один трек повторяется нативно, несколько — по очереди через ended.
      media = new window.Audio();
      media.preload = 'auto';
      media.autoplay = false;
      try { media.playsInline = true; } catch (e) {}
      try { media.setAttribute('playsinline', ''); } catch (e) {}
      media.addEventListener('error', function () {
        if (disposed || !media) return;
        if (switching) finishSwitch();
        if (++failedTracks < tracks.length) switchTo(trackIndex + 1);
      }, false);
      media.addEventListener('ended', function () {
        if (!disposed && !switching) switchTo(trackIndex + 1);
      }, false);
      media.addEventListener('playing', function () {
        failedTracks = 0;
        if (switching && loadedIndex === trackIndex) finishSwitch();
      }, false);
      loadTrack();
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
        try { media.volume = clamp(currentGain() * musicVolume, 0, 1); } catch (e) {}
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
      if (!media || disposed || !wantPlay || !tracks.length) return;
      let p = null;
      const requested = loadedIndex;
      try { p = media.play(); } catch (e) { p = null; }
      if (p && typeof p.catch === 'function') {
        p.catch(function (error) {
          if (requested !== loadedIndex || disposed || error.name === 'AbortError') return;
          if (wantPlay && error.name === 'NotAllowedError') bindRetry();
          if (switching) finishSwitch();
        });
      }
    }
    function loadTrack() {
      if (!media || !tracks.length) return;
      media.loop = tracks.length === 1;
      const tr = currentTrack();
      loadedIndex = trackIndex;
      try {
        media.src = tr.url;
        media.load();
      } catch (e) {}
    }
    function clearSwitchTimers() {
      if (switchTimer) { clearTimeout(switchTimer); switchTimer = 0; }
      if (switchSafety) { clearTimeout(switchSafety); switchSafety = 0; }
    }
    function finishSwitch() {
      clearSwitchTimers();
      if (!switching) return;
      switching = false;
      applyMusicLevel(SWITCH_FADE_UP, true);
    }
    function abortSwitch(restoreLevel) {
      clearSwitchTimers();
      if (!switching) return;
      switching = false;
      if (media && loadedIndex !== trackIndex) loadTrack();
      if (restoreLevel) applyMusicLevel(0.05, true);
    }
    // Переключение трека: при играющем звуке сначала плавно гасим музыку,
    // затем меняем источник и возвращаем громкость, когда новый трек заиграл.
    function switchTo(index) {
      if (disposed || tracks.length < 2) return false;
      const n = ((index % tracks.length) + tracks.length) % tracks.length;
      if (n === trackIndex) return false;
      trackIndex = n;
      if (!media) return true; // звук ещё не запускали — выбор запомнен
      const playingNow = started && wantPlay && !media.paused;
      if (!playingNow) {
        abortSwitch(false);
        if (loadedIndex !== trackIndex) loadTrack();
        applyMusicLevel(SWITCH_FADE_UP, true);
        if (wantPlay) tryPlay();
        return true;
      }
      // Возврат к треку, который уже звучит (быстрый «next → prev» или двойной
      // «next» в плейлисте из двух песен): отменяем запланированную смену и
      // сразу возвращаем громкость, не дожидаясь страховочного таймера.
      if (switching && loadedIndex === n && media.readyState >= 2) {
        clearSwitchTimers();
        switching = false;
        applyMusicLevel(SWITCH_FADE_UP, true);
        return true;
      }
      switching = true;
      clearSwitchTimers();
      if (ctx && ctx.state === 'running') fadeMusicOut(SWITCH_FADE_DOWN);
      switchTimer = setTimeout(function () {
        switchTimer = 0;
        if (disposed || !media) { switching = false; return; }
        if (loadedIndex !== trackIndex) loadTrack();
        if (wantPlay) {
          tryPlay();
          switchSafety = setTimeout(finishSwitch, SWITCH_SAFETY_MS);
        } else {
          finishSwitch();
        }
      }, Math.round(SWITCH_FADE_DOWN * 1000) + 20);
      return true;
    }

    function start() {
      if (disposed) return false;
      if (!ctx && !build()) return false;
      started = true;
      wantPlay = true;
      resumeCtx();
      if (sfxEnsure()) sfxApplyLevel(0.05);
      const t = now();
      applyMaster(FADE_IN, true);
      tryPlay();
      lastUpdate = t;
      return true;
    }

    function setMuted(m) {
      muted = !!m;
      applyMaster(0.2, false);
      if (!muted) sfxEnsure();
      sfxApplyLevel(0.12);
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
      sfxApplyLevel(0.08);
    }

    function update(info) {
      if (!ctx || !started || disposed) return;
      const t = ctx.currentTime;
      const dt = Math.min(0.3, Math.max(0, t - lastUpdate));
      lastUpdate = t;
      const target = info ? num(info.intensity, 0.34, 0, 1) : 0.34;
      const proxTarget = info ? num(info.prox, 0, 0, 1) : 0;
      const orbitTarget = info ? num(info.orbit, 0, 0, 1) : 0;
      const dirTarget = info ? num(info.orbitDir, 0, -1, 1) : 0;
      const apprTarget = info ? num(info.approach, 0, -1, 1) : 0;
      const weightTarget = info ? num(info.weight, 0.33, 0, 1) : 0.33;
      const kBase = Math.min(1, dt * 1.8 + 0.05);
      const kProx = Math.min(1, dt * 2.6 + 0.06);
      const kOrbit = Math.min(1, dt * 3.4 + 0.08);
      const kDir = Math.min(1, dt * 3.4 + 0.08);
      const kAppr = Math.min(1, dt * 3.2 + 0.06);
      const kWeight = Math.min(1, dt * 1.5 + 0.04);
      cur += (target - cur) * kBase;
      proxCur += (proxTarget - proxCur) * kProx;
      orbitCur += (orbitTarget - orbitCur) * kOrbit;
      dirCur += (dirTarget - dirCur) * kDir;
      approachCur += (apprTarget - approachCur) * kAppr;
      weightCur += (weightTarget - weightCur) * kWeight;
      const s = clamp(cur * 0.80, 0, 1);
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
      // У планет оставляем музыку и отклик камеры, без низкого гула ЧД.
      if (droneGain) ramp(droneGain.gain, info && info.solar ? 0.0001 : 0.085 + 0.20 * proxCur + 0.06 * weightCur + 0.03 * s, t, 0.4);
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

      // 5. Выход слоя пространства и панорама (только космос; музыка не панорамируется).
      if (spaceOut) ramp(spaceOut.gain, Math.max(0.0001, effectsVolume * spaceFactor()), t, 0.25);
      if (spacePan && spacePan.pan) ramp(spacePan.pan, clamp(0.58 * dirCur, -0.75, 0.75), t, 0.3);
      if (panDepth) ramp(panDepth.gain, 0.14 + 0.20 * orbitCur, t, 0.3);
      if (panLfo) ramp(panLfo.osc.frequency, 0.035 + 0.06 * orbitCur, t, 0.3);
    }

    function suspend() {
      wantPlay = false;
      unbindRetry();
      abortSwitch(true);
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
      if (sfxEnsure()) sfxApplyLevel(0.08);
      if (media && media.paused) tryPlay();
      applyMusicLevel(0.05);
      lastUpdate = now();
    }

    function dispose() {
      unbindRetry();
      sfxDispose();
      disposed = true; started = false; wantPlay = false;
      clearSwitchTimers();
      switching = false;
      loadedIndex = -1;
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
    }

    return {
      start, update, setMuted, setMusicVolume, setEffectsVolume, suspend, resume, dispose,
      sfxUnlock: sfxUnlock,
      sfxWarp: sfxWarpSet,
      sfxMap: sfxMapSet,
      next: function () { return switchTo(trackIndex + 1); },
      prev: function () { return switchTo(trackIndex - 1); },
      select: switchTo,
      get track() { return tracks.length ? trackInfo(currentTrack()) : null; },
      get trackIndex() { return trackIndex; },
      get trackCount() { return tracks.length; },
      get switching() { return switching; },
      get muted() { return muted; },
      get musicVolume() { return musicVolume; },
      get effectsVolume() { return effectsVolume; },
      get started() { return started; },
      get playing() {
        if (!(started && !disposed && wantPlay)) return false;
        if (switching) return true; // новый трек ещё грузится — островок не прячем
        return !!(media && !media.paused && !media.ended && media.readyState >= 2);
      },
      get supported() {
        return !!(AudioCtor() && typeof window.Audio === 'function' &&
          typeof document !== 'undefined' && document.createElement);
      },
      get state() { return ctx ? ctx.state : 'none'; },
      get sfxState() { return sfxCtx ? sfxCtx.state : 'none'; }
    };
  }

  window.BHMusic = { create };
})();
