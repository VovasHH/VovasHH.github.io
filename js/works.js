// Страница «Работы»: лента, фильтры, листы-страницы и просмотрщик (лайтбокс).
// Середина закреплена на один экран, поэтому работы, не влезшие на лист,
// выносятся на дополнительные листы-сцены (.scene.scene--sheet): каждый лист
// раскрывается своим порталом (см. js/cosmic-edge.js). Число работ на лист
// считается по фактической высоте сетки: строки × колонки.
(function () {
  'use strict';

  const grid = document.getElementById('feed');
  const filtersEl = document.getElementById('filters');
  const statusEl = document.getElementById('feed-status');
  if (!grid || !filtersEl || !statusEl || !window.Site) return;

  const firstSheet = grid.closest('.scene');
  const mainEl = (firstSheet && firstSheet.parentNode) || document.querySelector('main');

  const FILTERS = [
    { key: 'all', label: 'Все' },
    { key: 'edits', label: 'Эдиты' },
    { key: 'memes', label: 'Мемы' },
    { key: 'astro', label: 'Астрофото' }
  ];

  const state = {
    posts: [],
    visible: [],
    filter: 'all',
    perSheet: 3,
    pages: 1,
    loaded: false
  };
  const extraSheets = [];
  const viewer = Site.createLightbox({
    onClose: function () {
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    }
  });
  if (!viewer) return;

  function updateVisible() {
    state.visible = state.filter === 'all'
      ? state.posts.slice()
      : state.posts.filter((p) => p.category === state.filter);
  }

  // Кнопки фильтров одинаковы на первом и дополнительных листах: те же
  // категории, счётчики, активный класс и aria-pressed; клик с любого листа
  // переключает фильтр и возвращает к началу работ (первый лист, scene 1).
  function fillFilters(container) {
    container.innerHTML = '';
    FILTERS.forEach((f) => {
      const count = f.key === 'all' ? state.posts.length : state.posts.filter((p) => p.category === f.key).length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter' + (state.filter === f.key ? ' is-active' : '');
      btn.dataset.filter = f.key;
      btn.setAttribute('aria-pressed', String(state.filter === f.key));
      btn.appendChild(document.createTextNode(f.label));
      btn.appendChild(Site.el('span', 'count', String(count)));
      btn.addEventListener('click', () => setFilter(f.key));
      container.appendChild(btn);
    });
  }

  function buildFilters() {
    fillFilters(filtersEl);
  }

  function syncFilterButtons() {
    document.querySelectorAll('.works-section .filters .filter').forEach((b) => {
      const active = b.dataset.filter === state.filter;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  // Высота раскладки сцен: на телефоне это 100lvh (как в cosmic-edge.js),
  // поэтому скрытие/появление панели Chrome (меняет только innerHeight) не
  // считается изменением размера: листы не пересобираются, CosmicEdge не
  // перезапускается и скролл не прыгает в начало сцены. На компе — innerHeight.
  function layoutHeight() {
    const fallback = window.innerHeight || document.documentElement.clientHeight || 1;
    const handheld = window.matchMedia('(pointer: coarse)').matches && (window.innerWidth || 0) <= 1024;
    if (!handheld) return fallback;
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:100vh;visibility:hidden;pointer-events:none;contain:strict;';
    probe.style.height = '100lvh';
    (document.body || document.documentElement).appendChild(probe);
    const h = probe.getBoundingClientRect().height || probe.offsetHeight;
    probe.remove();
    return h > 0 ? Math.ceil(h) : fallback;
  }

  // Сколько работ помещается на один закреплённый лист: колонки берём из
  // вычисленного grid-template-columns (на десктопе 3, на узком экране 2),
  // высоту карточки — из её пропорции 4/5, а доступную высоту — из высоты
  // раскладки минус отступы листа и фильтры с их нижним отступом. Блок
  // «фильтры + сетка» стоит по центру, поэтому фактический верх сетки зависит
  // от числа строк и для расчёта не годится (иначе при пустой сетке
  // получается самореференция и заниженное число строк).
  function measurePerSheet() {
    if (!firstSheet || !grid) return 3;
    const wasHidden = grid.hidden;
    grid.hidden = false;
    const cs = window.getComputedStyle(grid);
    const tracks = (cs.gridTemplateColumns || '').split(/\s+/).filter((v) => v && v !== 'none');
    const cols = Math.max(1, tracks.length || 3);
    const colGap = parseFloat(cs.columnGap) || parseFloat(cs.gap) || 20;
    const rowGap = parseFloat(cs.rowGap) || parseFloat(cs.gap) || colGap;
    const gridWidth = grid.clientWidth || grid.getBoundingClientRect().width || 0;
    const colW = Math.max(1, (gridWidth - colGap * (cols - 1)) / cols);
    const cardH = colW * 5 / 4;

    const ws = grid.closest('.works-section');
    const wsStyle = ws ? window.getComputedStyle(ws) : null;
    const topPad = wsStyle ? (parseFloat(wsStyle.paddingTop) || 0) : 0;
    const bottomPad = wsStyle ? (parseFloat(wsStyle.paddingBottom) || 0) : 0;
    let filtersH = 0;
    if (filtersEl && !filtersEl.hidden && ws && ws.contains(filtersEl)) {
      const fStyle = window.getComputedStyle(filtersEl);
      if (fStyle.display !== 'none') {
        filtersH = filtersEl.offsetHeight + (parseFloat(fStyle.marginTop) || 0) + (parseFloat(fStyle.marginBottom) || 0);
      }
    }
    // Высота раскладки (на телефоне 100lvh, как у сцен), а не innerHeight:
    // панель Chrome не должна менять число работ на листе. Живой замер, а не
    // clientHeight сцены: при resize --vh ещё может хранить старую высоту.
    const sheetH = layoutHeight() || firstSheet.clientHeight || 1;
    const avail = sheetH - topPad - bottomPad - filtersH;

    let rows = Math.floor((avail + rowGap) / (cardH + rowGap));
    if (!isFinite(rows) || rows < 1) rows = 1;
    if (rows > 3) rows = 3;
    grid.hidden = wasHidden;
    return Math.max(1, rows * cols);
  }

  function appendCards(container, from, to) {
    for (let i = from; i < to; i++) {
      const card = Site.createCard(state.visible[i], { tag: 'button', index: i });
      card.addEventListener('click', () => viewer.open(state.visible, i));
      container.appendChild(card);
    }
  }

  function clearExtraSheets() {
    for (let i = 0; i < extraSheets.length; i++) {
      const s = extraSheets[i];
      if (s && s.parentNode) s.parentNode.removeChild(s);
    }
    extraSheets.length = 0;
  }

  function createExtraSheet(pageIndex) {
    const scene = document.createElement('section');
    scene.className = 'scene scene--sheet';
    scene.dataset.seed = String(11 + 6 * pageIndex);
    scene.setAttribute('aria-label', 'Лента работ — лист ' + (pageIndex + 1));

    const body = document.createElement('div');
    body.className = 'scene-body';

    const section = document.createElement('section');
    section.className = 'container works-section works-section--more';

    // Копия блока фильтров без дублирования id="filters".
    const filters = document.createElement('div');
    filters.className = 'filters';
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Фильтр по категориям');
    fillFilters(filters);

    const feed = document.createElement('div');
    feed.className = 'feed-grid';

    section.appendChild(filters);
    section.appendChild(feed);
    body.appendChild(section);
    scene.appendChild(body);
    return { scene, feed, filters };
  }

  function syncEdge(scene, preserve) {
    const ce = window.CosmicEdge;
    if (!ce || typeof ce.refresh !== 'function') return;
    const opts = {};
    if (scene !== undefined && scene !== null) opts.scene = scene;
    // preserve: после resize остаться на том же месте сцены/портала, а не
    // прыгать в начало спокойного диапазона.
    if (preserve) opts.preserve = true;
    ce.refresh(opts);
  }

  // Пересобирает листы под текущий фильтр и размер окна.
  // target — индекс сцены для CosmicEdge.refresh (0 — старт, 1 — первый лист…).
  function renderPages(target, preserve) {
    clearExtraSheets();
    grid.innerHTML = '';
    grid.hidden = false;

    state.perSheet = measurePerSheet();
    const n = state.visible.length;
    state.pages = Math.max(1, Math.ceil(n / state.perSheet));

    const firstCount = Math.min(n, state.perSheet);
    appendCards(grid, 0, firstCount);
    grid.hidden = n === 0;

    if (state.posts.length === 0) {
      statusEl.hidden = false;
      statusEl.textContent = 'Пока нет работ — добавь первый пост через админку.';
    } else if (n === 0) {
      statusEl.hidden = false;
      statusEl.textContent = 'В этой категории пока пусто.';
    } else {
      statusEl.hidden = true;
    }
    Site.initReveal(grid);

    const track = mainEl ? mainEl.querySelector('.portal-track') : null;
    for (let p = 1; p < state.pages; p++) {
      const built = createExtraSheet(p);
      const from = p * state.perSheet;
      const to = Math.min(n, from + state.perSheet);
      appendCards(built.feed, from, to);
      if (mainEl) mainEl.insertBefore(built.scene, track || null);
      extraSheets.push(built.scene);
      Site.initReveal(built.feed);
    }

    // Все копии фильтров (первый лист и дополнительные) держим синхронными.
    syncFilterButtons();
    syncEdge(target, preserve);
  }

  function setFilter(key) {
    if (state.filter === key) {
      // Уже выбранный фильтр на дополнительном листе: не пересобираем ленту,
      // а возвращаемся в спокойную зону первого листа работ (scene 1).
      syncEdge(1);
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      return;
    }
    state.filter = key;
    syncFilterButtons();
    updateVisible();
    renderPages(1);
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  // Пересборка при ресайзе/загрузке шрифтов: остаёмся на той же сцене
  // (старт → старт, лист → тот же лист или последний, подвал → подвал).
  // keepScene — сцена, снятая в момент resize до того, как браузер сожмёт
  // scrollY под старую высоту --vh (иначе подвал выглядит как последний лист).
  function rebuildKeepingScene(keepScene, preserve) {
    if (!state.loaded) return;
    const ce = window.CosmicEdge;
    const cur = keepScene !== undefined && keepScene !== null
      ? keepScene
      : (ce && typeof ce.currentScene === 'function' ? ce.currentScene() : 0);
    const oldPages = state.pages;
    const wasStart = cur <= 0;
    const wasFooter = !wasStart && cur > oldPages;
    const nextPages = Math.max(1, Math.ceil(state.visible.length / measurePerSheet()));
    let target;
    if (wasStart) target = 0;
    else if (wasFooter) target = nextPages + 1;
    else target = Math.min(cur, nextPages);
    renderPages(target, preserve);
  }

  // Пересборка листов должна успеть раньше, чем CosmicEdge обработает resize
  // (у него задержка 120 мс): иначе он пересчитает трек под старым числом
  // сцен, и текущая сцена (особенно подвал) определится неверно.
  let resizeTimer = 0;
  let lastW = 0;
  let lastH = 0;
  let pendingScene = null;
  function onResize() {
    const w0 = window.innerWidth || 0;
    const h0 = layoutHeight();
    // Скрытие/появление панели Chrome меняет только innerHeight, а ширина и
    // 100lvh-раскладка остаются прежними — ничего не пересобираем.
    if (w0 === lastW && h0 === lastH) return;
    const ce = window.CosmicEdge;
    if (pendingScene === null && ce && typeof ce.currentScene === 'function') {
      pendingScene = ce.currentScene();
    }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      const keep = pendingScene;
      pendingScene = null;
      const w = window.innerWidth || 0;
      const h = layoutHeight();
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      if (!state.loaded) return;
      // Число работ на лист не изменилось — сетка переложится сама (CSS Grid),
      // пересобирать карточки и порталы незачем; CosmicEdge сам обновит
      // геометрию и сохранит позицию (preserve).
      if (measurePerSheet() === state.perSheet) return;
      rebuildKeepingScene(keep, true);
    }, 80);
  }

  // ---------- Просмотр поста по ссылке works.html#post=ID ----------
  function openFromHash() {
    const m = /^#post=(.+)$/.exec(location.hash || '');
    if (!m) return;
    let id = '';
    try { id = decodeURIComponent(m[1]); } catch (e) { return; }
    let idx = state.visible.findIndex((p) => p.id === id);
    if (idx === -1) {
      if (!state.posts.some((p) => p.id === id)) return;
      state.filter = 'all';
      syncFilterButtons();
      updateVisible();
      renderPages(1);
      idx = state.visible.findIndex((p) => p.id === id);
    }
    if (idx >= 0) viewer.open(state.visible, idx);
  }

  async function init() {
    try {
      state.posts = await Site.loadPosts();
    } catch (err) {
      filtersEl.hidden = true;
      statusEl.hidden = false;
      statusEl.textContent = 'Не удалось загрузить работы. Запусти сайт командой npm run dev и открой http://localhost:5173';
      return;
    }
    state.loaded = true;
    buildFilters();
    updateVisible();
    lastW = window.innerWidth || 0;
    lastH = layoutHeight();
    renderPages(0);
    openFromHash();
  }

  window.addEventListener('resize', onResize);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { rebuildKeepingScene(undefined, true); }).catch(function () {});
  }

  init();
})();
