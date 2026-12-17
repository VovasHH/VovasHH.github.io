// Страница «Работы»: лента, фильтры и просмотрщик (лайтбокс) с плеером.
(function () {
  'use strict';

  const grid = document.getElementById('feed');
  const filtersEl = document.getElementById('filters');
  const statusEl = document.getElementById('feed-status');
  const lb = document.getElementById('lightbox');
  if (!grid || !filtersEl || !statusEl || !lb || !window.Site) return;

  const lbMedia = document.getElementById('lb-media');
  const lbBadge = document.getElementById('lb-badge');
  const lbTitle = document.getElementById('lb-title');
  const lbDate = document.getElementById('lb-date');
  const lbDesc = document.getElementById('lb-desc');
  const lbTags = document.getElementById('lb-tags');
  const lbExt = document.getElementById('lb-ext');
  const btnClose = document.getElementById('lb-close');
  const btnPrev = document.getElementById('lb-prev');
  const btnNext = document.getElementById('lb-next');

  const FILTERS = [
    { key: 'all', label: 'Все' },
    { key: 'edits', label: 'Эдиты' },
    { key: 'memes', label: 'Мемы' },
    { key: 'astro', label: 'Астрофото' }
  ];

  const state = { posts: [], visible: [], filter: 'all', index: -1, open: false, lastFocus: null };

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
      card.addEventListener('click', () => openAt(i));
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

  // ---------- Лайтбокс ----------
  function stopMedia() {
    const video = lbMedia.querySelector('video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    lbMedia.innerHTML = '';
  }

  function renderLightbox() {
    const post = state.visible[state.index];
    if (!post) return;
    stopMedia();

    const tiktokId = post.type === 'video' && Site.tiktokPostId ? Site.tiktokPostId(post) : '';
    if (tiktokId) {
      // Ролик TikTok: официальный встроенный плеер внутри нашего окна.
      // Горизонтальные (orientation: "landscape") открываются в широкой рамке 16:9.
      const orientation = Site.tiktokOrientation ? Site.tiktokOrientation(post) : 'portrait';
      const wrap = Site.el('div', 'lb-embed' + (orientation === 'landscape' ? ' is-wide' : ''));
      const frame = document.createElement('iframe');
      frame.src = Site.tiktokEmbedUrl(tiktokId, { autoplay: true, loop: true });
      frame.title = post.title ? 'Видео TikTok: ' + post.title : 'Видео TikTok';
      frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share';
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      wrap.appendChild(frame);
      lbMedia.appendChild(wrap);
    } else if (post.type === 'video') {
      const video = document.createElement('video');
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.setAttribute('playsinline', '');
      if (post.poster) video.poster = post.poster;
      video.src = post.src;
      video.addEventListener('error', () => {
        lbMedia.innerHTML = '';
        lbMedia.appendChild(Site.el('p', 'lb-error', 'Видео не загрузилось. Проверь ссылку на файл.'));
      });
      lbMedia.appendChild(video);
    } else {
      const img = document.createElement('img');
      img.src = post.src;
      img.alt = post.title || '';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        lbMedia.innerHTML = '';
        lbMedia.appendChild(Site.el('p', 'lb-error', 'Картинка не загрузилась. Проверь путь к файлу.'));
      });
      lbMedia.appendChild(img);
    }

    lbBadge.className = 'badge cat-' + (post.category || 'edits');
    lbBadge.textContent = Site.CATEGORY_LABELS[post.category] || 'Работа';
    lbTitle.textContent = post.title || 'Без названия';
    lbDate.textContent = Site.formatDate(post.date);
    lbDesc.textContent = post.description || '';
    lbDesc.hidden = !post.description;

    lbTags.innerHTML = '';
    (post.tags || []).forEach((t) => lbTags.appendChild(Site.el('span', 'tag', '#' + t)));

    if (post.external) {
      lbExt.href = post.external;
      lbExt.hidden = false;
    } else {
      lbExt.hidden = true;
      lbExt.removeAttribute('href');
    }

    const many = state.visible.length > 1;
    btnPrev.classList.toggle('is-hidden', !many);
    btnNext.classList.toggle('is-hidden', !many);
  }

  function openAt(i) {
    if (!state.visible.length) return;
    state.index = (i + state.visible.length) % state.visible.length;
    if (!state.open) state.lastFocus = document.activeElement;
    renderLightbox();
    lb.classList.add('is-open');
    lb.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
    state.open = true;
    btnClose.focus({ preventScroll: true });
  }

  function closeLightbox() {
    if (!state.open) return;
    stopMedia();
    lb.classList.remove('is-open');
    lb.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
    state.open = false;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
      state.lastFocus.focus({ preventScroll: true });
    }
  }

  btnClose.addEventListener('click', closeLightbox);
  btnPrev.addEventListener('click', () => openAt(state.index - 1));
  btnNext.addEventListener('click', () => openAt(state.index + 1));
  lb.addEventListener('click', (e) => { if (e.target === lb) closeLightbox(); });

  document.addEventListener('keydown', (e) => {
    if (!state.open) return;
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') openAt(state.index - 1);
    else if (e.key === 'ArrowRight') openAt(state.index + 1);
  });

  // Открытие поста по ссылке вида works.html#post=ID (например, с главной).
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
    if (idx >= 0) openAt(idx);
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
