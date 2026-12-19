// Ядро симуляции чёрной дыры: бесконечное время, пауза, настройки, вид
// («Чёрная дыра» / «Квазар») и пресеты. Не зависит от рендера: отдаёт события
// (start/reset/settings) и параметры для шейдеров и HUD. Пыль — это
// непрерывная симуляция в рендерере: чёрная дыра сама затягивает её в диск.
(function () {
  'use strict';

  const DEFAULTS = { mass: 1, spin: 0.35, dust: 1, brightness: 1, temperature: 1, quasar: 0 };
  const LIMITS = {
    mass: [0.6, 1.8], spin: [0, 0.95], dust: [0.2, 2],
    brightness: [0.5, 1.8], temperature: [0.5, 1.8], quasar: [0, 1]
  };
  const PRESETS = {
    gargantua: { label: 'Гаргантюа', mass: 1.2, spin: 0.42, dust: 1.15, brightness: 1, temperature: 0.92, quasar: 0 },
    quasar: { label: 'Квазар', mass: 0.9, spin: 0.92, dust: 1.5, brightness: 1.25, temperature: 1.3, quasar: 1 },
    minimal: { label: 'Минимал', mass: 0.7, spin: 0.12, dust: 0.45, brightness: 0.85, temperature: 0.85, quasar: 0 }
  };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function sanitize(s) {
    for (const k in LIMITS) {
      let v = Number(s[k]);
      if (s[k] === undefined || s[k] === null || !isFinite(v)) v = DEFAULTS[k];
      if (k === 'quasar') s[k] = v >= 0.5 ? 1 : 0;
      else s[k] = clamp(v, LIMITS[k][0], LIMITS[k][1]);
    }
    return s;
  }

  function create(opts) {
    const settings = sanitize(Object.assign({}, DEFAULTS, (opts && opts.settings) || {}));

    const sim = {
      phase: 'idle', paused: false, timeScale: 1,
      simTime: 0, visualTime: 0,
      settings, events: []
    };

    function pushEvent(ev) { sim.events.push(ev); }

    sim.update = function (dtReal) {
      const dt = clamp(dtReal || 0, 0, 0.05);
      if (sim.phase === 'idle') {
        sim.visualTime += dt * 0.6;
        return;
      }
      if (sim.paused) return;
      const dtSim = dt * sim.timeScale;
      sim.simTime += dtSim;
      sim.visualTime += dtSim;
    };

    sim.start = function () {
      sim.simTime = 0; sim.paused = false;
      sim.phase = 'running';
      pushEvent({ type: 'start', simTime: sim.simTime });
    };

    sim.reset = function () {
      sim.phase = 'idle'; sim.simTime = 0; sim.paused = false;
      pushEvent({ type: 'reset' });
    };

    sim.applySettings = function (patch) {
      if (!patch) return;
      const next = sanitize(Object.assign({}, sim.settings, patch));
      Object.assign(sim.settings, next);
      pushEvent({ type: 'settings' });
    };

    sim.resetSettings = function () {
      Object.assign(sim.settings, DEFAULTS);
      pushEvent({ type: 'settings' });
      return sim.settings;
    };

    sim.drainEvents = function () {
      const out = sim.events;
      sim.events = [];
      return out;
    };

    return sim;
  }

  window.BHSim = { create, DEFAULTS, LIMITS, PRESETS };
})();
