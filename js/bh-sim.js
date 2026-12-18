// Ядро симуляции чёрной дыры: время, фазы (idle → running → quasar), набор массы
// аккреционного диска, настройки и пресеты. Не зависит от рендера: отдаёт события
// (start/reset/quasar/settings) и параметры для шейдеров и HUD. Пыль — это
// непрерывная симуляция в рендерере: чёрная дыра сама затягивает её в диск.
(function () {
  'use strict';

  const BASE_DURATION = 900; // секунд симуляции на 1× при accel=1 до вспышки квазара
  const MAX_CLOUDS = 16;     // оставлено для совместимости старых данных, не используется

  const DEFAULTS = { mass: 1, spin: 0.35, dust: 1, brightness: 1, temperature: 1, accel: 1 };
  const LIMITS = {
    mass: [0.6, 1.8], spin: [0, 0.95], dust: [0.2, 2],
    brightness: [0.5, 1.8], temperature: [0.5, 1.8], accel: [0.25, 3]
  };
  const PRESETS = {
    gargantua: { label: 'Гаргантюа', mass: 1.2, spin: 0.42, dust: 1.15, brightness: 1, temperature: 0.92, accel: 1 },
    quasar: { label: 'Квазар', mass: 0.9, spin: 0.92, dust: 1.5, brightness: 1.25, temperature: 1.3, accel: 1.6 },
    minimal: { label: 'Минимал', mass: 0.7, spin: 0.12, dust: 0.45, brightness: 0.85, temperature: 0.85, accel: 1 }
  };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function sanitize(s) {
    for (const k in LIMITS) {
      if (s[k] === undefined) s[k] = DEFAULTS[k];
      s[k] = clamp(Number(s[k]) || DEFAULTS[k], LIMITS[k][0], LIMITS[k][1]);
    }
    return s;
  }

  function create(opts) {
    const settings = sanitize(Object.assign({}, DEFAULTS, (opts && opts.settings) || {}));

    const sim = {
      phase: 'idle', paused: false, timeScale: 1,
      fill: 0, simTime: 0, visualTime: 0, quasarT: 0,
      settings, events: [], baseDuration: BASE_DURATION
    };

    function baseRate() { return 1 / (BASE_DURATION / clamp(settings.accel, 0.25, 3)); }
    function pushEvent(ev) { sim.events.push(ev); }

    function startQuasar() {
      if (sim.phase === 'quasar') return;
      sim.fill = 1; sim.phase = 'quasar'; sim.quasarT = 0; sim.paused = false;
      pushEvent({ type: 'quasar', simTime: sim.simTime });
    }

    function addFill(amount) {
      if (sim.phase !== 'running') return;
      sim.fill = Math.min(1, sim.fill + amount);
      if (sim.fill >= 1) startQuasar();
    }

    sim.update = function (dtReal) {
      const dt = clamp(dtReal || 0, 0, 0.05);
      if (sim.phase === 'quasar') {
        sim.quasarT += dt;
        sim.visualTime += dt * 0.8;
        return;
      }
      if (sim.phase === 'idle') {
        sim.visualTime += dt * 0.6;
        return;
      }
      // running
      if (sim.paused) return;
      const dtSim = dt * sim.timeScale;
      sim.simTime += dtSim;
      sim.visualTime += dtSim;
      addFill(baseRate() * dtSim);
    };

    sim.start = function () {
      sim.fill = 0; sim.simTime = 0; sim.quasarT = 0; sim.paused = false;
      sim.phase = 'running';
      pushEvent({ type: 'start' });
    };

    sim.reset = function () {
      sim.phase = 'idle'; sim.fill = 0; sim.simTime = 0; sim.quasarT = 0; sim.paused = false;
      pushEvent({ type: 'reset' });
    };

    sim.triggerQuasar = function () {
      if (sim.phase === 'idle') sim.phase = 'running';
      startQuasar();
    };

    sim.applySettings = function (patch) {
      if (!patch) return;
      const next = sanitize(Object.assign({}, sim.settings, patch));
      Object.assign(sim.settings, next);
      pushEvent({ type: 'settings' });
    };

    sim.drainEvents = function () {
      const out = sim.events;
      sim.events = [];
      return out;
    };

    sim.etaRealSeconds = function () {
      const remainingSim = Math.max(0, 1 - sim.fill) / baseRate();
      return remainingSim / Math.max(0.01, sim.timeScale);
    };

    sim.baseFillRate = baseRate;

    return sim;
  }

  window.BHSim = { create, DEFAULTS, LIMITS, PRESETS, BASE_DURATION, MAX_CLOUDS };
})();
