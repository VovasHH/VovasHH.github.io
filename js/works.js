// Страница «Работы»: лента, фильтры и просмотрщик (лайтбокс) с плеером.
(function () {
  'use strict';

  const grid = document.getElementById('feed');
  const filtersEl = document.getElementById('filters');
  const statusEl = document.getElementById('feed-status');
  if (!grid || !filtersEl || !statusEl || !window.Site) return;

  const FILTERS = [
    { key: 'all', label: 'Все' },
    { key: 'edits', label: 'Эдиты' },
    { key: 'memes', label: 'Мемы' },
    { key: 'astro', label: 'Астрофото' }
  ];

  const state = { posts: [], visible: [], filter: 'all' };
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

  function buildFilters() {
    filtersEl.innerHTML = '';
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
      filtersEl.appendChild(btn);
    });
  }

  function renderFeed() {
    grid.innerHTML = '';
    state.visible.forEach((post, i) => {
      const card = Site.createCard(post, { tag: 'button', index: i });
      card.addEventListener('click', () => viewer.open(state.visible, i));
      grid.appendChild(card);
    });
    grid.hidden = state.visible.length === 0;

    if (state.posts.length === 0) {
      statusEl.hidden = false;
      statusEl.textContent = 'Пока нет работ — добавь первый пост через админку.';
    } else if (state.visible.length === 0) {
      statusEl.hidden = false;
      statusEl.textContent = 'В этой категории пока пусто.';
    } else {
      statusEl.hidden = true;
    }

    Site.initReveal(grid);
  }

  function setFilter(key) {
    if (state.filter === key) return;
    state.filter = key;
    filtersEl.querySelectorAll('.filter').forEach((b) => {
      const active = b.dataset.filter === key;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    updateVisible();
    renderFeed();
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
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
      filtersEl.querySelectorAll('.filter').forEach((b) => {
        const active = b.dataset.filter === 'all';
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      updateVisible();
      renderFeed();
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
    buildFilters();
    updateVisible();
    renderFeed();
    openFromHash();
  }

  init();
})();
