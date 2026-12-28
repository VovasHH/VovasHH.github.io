// Ядро симуляции чёрной дыры: бесконечное время, пауза, настройки и пресеты.
// Не зависит от рендера: отдаёт события (start/reset/settings) и параметры
// для шейдеров и HUD. Пыль — это непрерывная симуляция в рендерере:
// чёрная дыра сама затягивает её в диск.
(function () {
  'use strict';

  const DEFAULTS = { mass: 1, spin: 0.35, dust: 1, brightness: 1, temperature: 1 };
  // В мировых координатах радиус Шварцшильда равен множителю массы.
  const DISK_RADIUS = 11.6; // внешний край в радиусах Шварцшильда
  const LIMITS = {
    mass: [0.6, 1.8], spin: [0, 0.95], dust: [0.2, 2],
    brightness: [0.5, 1.8], temperature: [0.5, 1.8]
  };
  const PRESETS = {
    gargantua: { label: 'Гаргантюа', mass: 1.2, spin: 0.42, dust: 1.15, brightness: 1, temperature: 0.92 },
    minimal: { label: 'Минимал', mass: 0.7, spin: 0.12, dust: 0.45, brightness: 0.85, temperature: 0.85 }
  };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  // Проекция центра профиля photonRing из WGSL/GLSL. Прицельный параметр
  // b = dist * sin(угол луча), экранная координата пропорциональна tan(угол).
  function shadowRadius(mass, spin, dist, tanHalfFov) {
    const b = (2.602 + 0.018 * spin) * mass;
    return b / (tanHalfFov * Math.sqrt(Math.max(dist * dist - b * b, 1e-8)));
  }

  function sanitize(s) {
    for (const k in LIMITS) {
      let v = Number(s[k]);
      if (s[k] === undefined || s[k] === null || !isFinite(v)) v = DEFAULTS[k];
      s[k] = clamp(v, LIMITS[k][0], LIMITS[k][1]);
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

  window.BHSim = { create, DEFAULTS, LIMITS, PRESETS, DISK_RADIUS, shadowRadius };
})();
