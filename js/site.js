// Общие функции для всех страниц: загрузка постов, карточки, меню, анимации появления.
(function () {
  'use strict';

  const CATEGORY_LABELS = { edits: 'Эдиты', memes: 'Мемы', astro: 'Астрофото' };
  const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(String(iso) + 'T00:00:00');
    return Number.isNaN(d.getTime()) ? String(iso) : dateFmt.format(d);
  }

  // Читает content/posts.json и возвращает массив постов (свежие сверху).
  async function loadPosts() {
    const res = await fetch('content/posts.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const posts = Array.isArray(data) ? data : (data && Array.isArray(data.posts) ? data.posts : []);
    return posts
      .filter((p) => p && p.id)
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }

  // Читает content/profile.json — аватарку, описание и ссылки для первого экрана главной.
  // Запрос кэшируется на время жизни страницы, чтобы главная и общая палитра не
  // скачивали profile.json дважды.
  let profileRequest = null;
  async function fetchProfile() {
    const res = await fetch('content/profile.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const p = (await res.json()) || {};
    const links = p.links || {};
    const avatarColors = Array.isArray(p.avatarColors)
      ? p.avatarColors.map(normalizeColor).filter(Boolean).slice(0, 3)
      : [];
    return {
      bio: typeof p.bio === 'string' ? p.bio : '',
      avatar: typeof p.avatar === 'string' ? p.avatar : '',
      avatarColors: avatarColors,
      links: {
        tiktok: typeof links.tiktok === 'string' ? links.tiktok : '',
        steam: typeof links.steam === 'string' ? links.steam : ''
      }
    };
  }
  function loadProfile() {
    if (!profileRequest) {
      profileRequest = fetchProfile().catch((err) => {
        profileRequest = null;
        throw err;
      });
    }
    return profileRequest;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  const PLAY_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M9 6.2v11.6L18 12z"/></svg>';

  // Создаёт карточку работы. options: { tag: 'button'|'a', href, index }
  function createCard(post, options) {
    const opts = options || {};
    const card = el(opts.tag === 'a' ? 'a' : 'button', 'card reveal');
    if (card.tagName === 'BUTTON') card.type = 'button';
    if (opts.href) card.href = opts.href;
    card.dataset.id = post.id || '';
    if (opts.index != null) card.style.transitionDelay = Math.min(opts.index * 70, 420) + 'ms';
    card.setAttribute('aria-label', (CATEGORY_LABELS[post.category] || 'Работа') + ': ' + (post.title || ''));

    const media = el('div', 'card-media');
    const thumb = post.type === 'video' ? post.poster : post.src;
    if (thumb) {
      const img = document.createElement('img');
      img.src = thumb;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => img.remove());
      media.appendChild(img);
    }
    card.appendChild(media);
    card.appendChild(el('div', 'card-shade'));

    const badge = el('span', 'badge card-badge cat-' + (post.category || 'edits'), CATEGORY_LABELS[post.category] || 'Работа');
    card.appendChild(badge);

    if (post.type === 'video') {
      const play = el('span', 'card-play');
      play.innerHTML = PLAY_ICON;
      card.appendChild(play);
    }

    const info = el('div', 'card-info');
    info.appendChild(el('h3', 'card-title', post.title || 'Без названия'));
    info.appendChild(el('p', 'card-meta', formatDate(post.date)));
    card.appendChild(info);

    return card;
  }

  // Шапка: подсветка активного пункта и мобильное меню.
  function initHeader() {
    const header = document.querySelector('.site-header');
    if (!header) return;

    const page = document.body.dataset.page;
    if (page) {
      const link = header.querySelector('[data-nav="' + page + '"]');
      if (link) link.setAttribute('aria-current', 'page');
    }

    const toggle = header.querySelector('.nav-toggle');
    const nav = header.querySelector('.nav');
    if (!toggle || !nav) return;

    const close = () => {
      header.classList.remove('nav-open');
      toggle.setAttribute('aria-expanded', 'false');
    };
    toggle.addEventListener('click', () => {
      const open = header.classList.toggle('nav-open');
      toggle.setAttribute('aria-expanded', String(open));
    });
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    document.addEventListener('click', (e) => { if (!header.contains(e.target)) close(); });
  }

  // Ссылки-заглушки (href="#") не должны прокручивать страницу наверх.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href="#"]');
    if (a) e.preventDefault();
  });

  // Плавное появление блоков с классом .reveal при прокрутке.
  function initReveal(root) {
    const nodes = (root || document).querySelectorAll('.reveal:not(.in)');
    if (!nodes.length) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !('IntersectionObserver' in window)) {
      nodes.forEach((n) => n.classList.add('in'));
      return;
    }

    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });

    nodes.forEach((n) => io.observe(n));
  }

  // ---------- Палитра аватарки ----------
  // Свечение, кольцо и точки вокруг аватарки на главной повторяют её
  // собственные цвета: из картинки выбираются 3 самых выразительных
  // доминирующих цвета. Если цветов нет — остаётся фирменная палитра.
  const AVATAR_FALLBACK = ['#8b5cf6', '#22d3ee', '#f472b6'];

  function normalizeColor(value) {
    const s = String(value || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) {
      return '#' + s.slice(1).split('').map((ch) => ch + ch).join('').toLowerCase();
    }
    return '';
  }

  function hexToRgb(hex) {
    const s = normalizeColor(hex);
    if (!s) return null;
    return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
  }

  function rgbToHex(r, g, b) {
    const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  function hslToRgb(h, s, l) {
    h = ((h % 1) + 1) % 1;
    if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [
      Math.round(hue(h + 1 / 3) * 255),
      Math.round(hue(h) * 255),
      Math.round(hue(h - 1 / 3) * 255)
    ];
  }

  function hueDistance(a, b) {
    const d = Math.abs(a - b) % 1;
    return Math.min(d, 1 - d);
  }

  // Извлекает 3 доминирующих выразительных цвета из canvas (k-means).
  function extractPalette(canvas) {
    const size = 64;
    const small = document.createElement('canvas');
    small.width = small.height = size;
    const ctx = small.getContext('2d', { willReadFrequently: true });
    if (!ctx) return AVATAR_FALLBACK.slice();
    ctx.drawImage(canvas, 0, 0, size, size);
    let data;
    try {
      data = ctx.getImageData(0, 0, size, size).data;
    } catch (e) {
      // Чужой домен / canvas «испорчен» — палитру не посчитать.
      return null;
    }

    const pixels = [];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const hsl = rgbToHsl(r, g, b);
      const h = hsl[0], s = hsl[1], l = hsl[2];
      if (l < 0.04 || l > 0.97) continue;
      // Серые пиксели почти не влияют на подсветку — она должна быть цветной.
      const weight = 0.12 + s * 1.6 + (1 - Math.abs(l - 0.5) * 2) * 0.45;
      pixels.push([r, g, b, weight, h, s, l]);
    }
    if (pixels.length < 16) return AVATAR_FALLBACK.slice();

    // K-means: старт с самого насыщенного пикселя, далее farthest-point.
    const K = 5;
    let seed = 0;
    for (let i = 1; i < pixels.length; i++) {
      if (pixels[i][5] > pixels[seed][5]) seed = i;
    }
    const centers = [[pixels[seed][0], pixels[seed][1], pixels[seed][2]]];
    while (centers.length < K) {
      let best = -1, bestD = -1;
      for (let i = 0; i < pixels.length; i += 2) {
        const p = pixels[i];
        let d = Infinity;
        for (let k = 0; k < centers.length; k++) {
          const dr = p[0] - centers[k][0], dg = p[1] - centers[k][1], db = p[2] - centers[k][2];
          const dd = dr * dr + dg * dg + db * db;
          if (dd < d) d = dd;
        }
        if (d > bestD) { bestD = d; best = i; }
      }
      if (best < 0 || bestD <= 0) break;
      const p = pixels[best];
      centers.push([p[0], p[1], p[2]]);
    }

    for (let iter = 0; iter < 8; iter++) {
      const sums = centers.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < pixels.length; i++) {
        const p = pixels[i];
        let bi = 0, bd = Infinity;
        for (let k = 0; k < centers.length; k++) {
          const dr = p[0] - centers[k][0], dg = p[1] - centers[k][1], db = p[2] - centers[k][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bd) { bd = d; bi = k; }
        }
        const s = sums[bi];
        s[0] += p[0] * p[3]; s[1] += p[1] * p[3]; s[2] += p[2] * p[3]; s[3] += p[3];
      }
      for (let k = 0; k < centers.length; k++) {
        const s = sums[k];
        if (s[3] > 0) centers[k] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
      }
    }

    const clusters = centers.map(() => ({ w: 0, r: 0, g: 0, b: 0 }));
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      let bi = 0, bd = Infinity;
      for (let k = 0; k < centers.length; k++) {
        const dr = p[0] - centers[k][0], dg = p[1] - centers[k][1], db = p[2] - centers[k][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bd) { bd = d; bi = k; }
      }
      const cl = clusters[bi];
      cl.w += p[3]; cl.r += p[0] * p[3]; cl.g += p[1] * p[3]; cl.b += p[2] * p[3];
    }

    clusters.sort((a, b) => b.w - a.w);
    const total = clusters.reduce((sum, cl) => sum + cl.w, 0) || 1;
    const picked = [];
    for (const cl of clusters) {
      if (cl.w / total < 0.01) continue;
      const hsl = rgbToHsl(cl.r / cl.w, cl.g / cl.w, cl.b / cl.w);
      const h = hsl[0], s = hsl[1], l = hsl[2];
      if (s < 0.14) continue;
      // Подтягиваем цвет к яркому сочному виду — для свечения на тёмном фоне.
      const glowS = Math.min(0.92, Math.max(0.52, s));
      const glowL = Math.min(0.62, Math.max(0.42, l));
      if (picked.some((p) => hueDistance(p.h, h) < 0.055 && Math.abs(p.l - glowL) < 0.12)) continue;
      const rgb = hslToRgb(h, glowS, glowL);
      picked.push({ h: h, l: glowL, hex: rgbToHex(rgb[0], rgb[1], rgb[2]) });
      if (picked.length === 3) break;
    }

    if (!picked.length) return AVATAR_FALLBACK.slice();
    const base = picked[0];
    const derived = [
      { h: (base.h + 0.085) % 1, s: 0.72, l: Math.min(0.7, base.l + 0.12) },
      { h: (base.h + 0.915) % 1, s: 0.66, l: Math.max(0.4, base.l - 0.08) }
    ];
    for (let i = 0; i < derived.length && picked.length < 3; i++) {
      const d = derived[i];
      const rgb = hslToRgb(d.h, d.s, d.l);
      const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
      if (!picked.some((p) => p.hex === hex)) picked.push({ h: d.h, l: d.l, hex: hex });
    }
    while (picked.length < 3) picked.push({ hex: AVATAR_FALLBACK[picked.length] });
    return picked.slice(0, 3).map((p) => p.hex);
  }

  function colorsFromCanvas(canvas) {
    if (!canvas) return null;
    try { return extractPalette(canvas); } catch (e) { return null; }
  }

  // Считает палитру по уже загруженной картинке (img или ImageBitmap).
  function colorsFromImage(img) {
    if (!img) return Promise.resolve(null);
    try {
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h) return Promise.resolve(null);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 96, 96);
      return Promise.resolve(extractPalette(canvas));
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function resolvePalette(colors) {
    const list = (Array.isArray(colors) ? colors : []).map(hexToRgb).filter(Boolean);
    while (list.length < 3) {
      list.push(hexToRgb(AVATAR_FALLBACK[list.length]) || [139, 92, 246]);
    }
    return list.slice(0, 3);
  }

  // Ставит CSS-переменные --av-1..3 (RGB-триплеты) на элемент аватарки.
  function applyAvatarPalette(el, colors) {
    if (!el) return;
    const list = resolvePalette(colors);
    for (let i = 0; i < 3; i++) {
      el.style.setProperty('--av-' + (i + 1), list[i].join(' '));
    }
  }

  // Глобальная палитра сайта: --grad и свечения фирменных кнопок на всех
  // страницах строятся из тех же --av-1..3, что кольцо и подсветка аватарки.
  // Для кнопок цвета сортируются от тёмного к светлому, чтобы на широкой
  // кнопке не было провала яркости к правому краю.
  function applySitePalette(colors) {
    applyAvatarPalette(document.documentElement, colors);
    const stops = resolvePalette(colors)
      .sort((a, b) => (0.299 * a[0] + 0.587 * a[1] + 0.114 * a[2]) -
        (0.299 * b[0] + 0.587 * b[1] + 0.114 * b[2]))
      .map((c, i) => 'rgb(' + c.join(' ') + ') ' + (i * 50) + '%')
      .join(', ');
    document.documentElement.style.setProperty('--grad-btn', 'linear-gradient(105deg, ' + stops + ')');
  }

  // Загружает палитру для всех страниц: из profile.json, а если её там ещё нет —
  // считает по картинке аватарки. Без палитры остаётся запасной градиент из :root.
  function loadSitePalette() {
    return loadProfile().then((profile) => {
      if (profile.avatarColors && profile.avatarColors.length) {
        applySitePalette(profile.avatarColors);
        return profile.avatarColors;
      }
      if (!profile.avatar || !colorsFromImage) return null;
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          colorsFromImage(img).then((colors) => {
            if (colors && colors.length) applySitePalette(colors);
            resolve(colors && colors.length ? colors : null);
          }).catch(() => resolve(null));
        };
        img.onerror = () => resolve(null);
        img.src = profile.avatar;
      });
    }).catch(() => null);
  }

  // ---------- Общий лайтбокс (главная и страница работ) ----------
  // Разметка #lightbox должна быть на странице (index.html / works.html).
  // Для видео с originalSrc сначала играет сжатый src, а кнопка «Оригинал»
  // переключает на полное качество с сохранением позиции и воспроизведения.
  function createLightbox(options) {
    const opts = options || {};
    const lb = document.getElementById('lightbox');
    if (!lb) return null;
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
    if (!lbMedia || !btnClose || !btnPrev || !btnNext) return null;

    const state = { posts: [], index: 0, open: false, lastFocus: null };

    // Системный «Назад» на телефоне должен закрывать просмотрщик, а не уводить
    // со страницы: при открытии добавляем шаг истории с тем же URL и меткой
    // текущей загрузки (она отличает шаг, оставшийся от прошлой загрузки).
    const LB_HISTORY_KEY = '__vovashLightbox';
    const lbToken = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    let lastOpen = null;
    let closingByUi = false;
    function ownsHistory() {
      const s = window.history.state;
      return !!(s && s[LB_HISTORY_KEY] === lbToken);
    }

    function stopMedia() {
      const video = lbMedia.querySelector('video');
      if (video) {
        video._lbStopped = true;
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      lbMedia.innerHTML = '';
    }

    function showVideoError() {
      stopMedia();
      lbMedia.appendChild(el('p', 'lb-error', 'Видео не загрузилось. Проверь ссылку на файл.'));
    }

    function buildQualityButton(video, post, onFatal) {
      if (!post.originalSrc || post.originalSrc === post.src) return null;
      const btn = el('button', 'lb-quality');
      btn.type = 'button';
      btn.textContent = 'Оригинал';
      btn.setAttribute('aria-pressed', 'false');
      btn.title = 'Включить оригинальное качество';
      btn.setAttribute('aria-label', 'Качество: сжатое. Включить оригинальное качество');
      let originalOn = false;
      let switching = false;

      const updateButton = () => {
        btn.classList.toggle('is-active', originalOn);
        btn.setAttribute('aria-pressed', String(originalOn));
        btn.textContent = 'Оригинал';
        btn.title = originalOn ? 'Переключить на сжатое качество' : 'Включить оригинальное качество';
        btn.setAttribute('aria-label', originalOn
          ? 'Качество: оригинал. Переключить на сжатое'
          : 'Качество: сжатое. Включить оригинальное качество');
      };

      const switchTo = (useOriginal) => {
        if (switching) return;
        switching = true;
        video._lbSwitching = true;
        video.autoplay = false;
        btn.disabled = true;
        btn.textContent = 'Загрузка…';
        const time = video.currentTime || 0;
        const wasPlaying = !video.paused && !video.ended;
        const rate = video.playbackRate || 1;
        const muted = video.muted;
        const volume = video.volume;
        const nextSrc = useOriginal ? post.originalSrc : post.src;
        const prevSrc = useOriginal ? post.src : post.originalSrc;
        let done = false;
        let timer = 0;

        const restoreProps = () => {
          video.muted = muted;
          video.volume = volume;
          video.playbackRate = rate;
        };
        const seekToTime = () => {
          try {
            const d = video.duration;
            video.currentTime = Number.isFinite(d) && d > 0 ? Math.min(time, Math.max(0, d - 0.05)) : time;
          } catch (e) { /* оставляем как есть */ }
        };
        const playIfNeeded = () => {
          if (!wasPlaying) return;
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        };
        const cleanup = () => {
          video.removeEventListener('loadedmetadata', onReady);
          video.removeEventListener('error', onFailed);
          clearTimeout(timer);
        };

        function onReady() {
          if (done) return;
          done = true;
          cleanup();
          video._lbSwitching = false;
          seekToTime();
          restoreProps();
          playIfNeeded();
          switching = false;
          btn.disabled = false;
          originalOn = useOriginal;
          updateButton();
        }

        function onFailed() {
          if (done) return;
          done = true;
          cleanup();
          // Возвращаем прежний источник и позицию; если не загрузится и он —
          // покажем общее сообщение об ошибке видео.
          let backDone = false;
          const finishBack = (ok) => {
            if (backDone) return;
            backDone = true;
            video.removeEventListener('loadedmetadata', onBackReady);
            video.removeEventListener('error', onBackError);
            video._lbSwitching = false;
            if (!ok) { onFatal(); return; }
            seekToTime();
            restoreProps();
            playIfNeeded();
            switching = false;
            btn.disabled = false;
            updateButton();
            btn.title = 'Не удалось загрузить это качество';
            btn.setAttribute('aria-label', btn.title);
          };
          function onBackReady() { finishBack(true); }
          function onBackError() { finishBack(false); }
          video.addEventListener('loadedmetadata', onBackReady);
          video.addEventListener('error', onBackError);
          video.src = prevSrc;
          video.load();
        }

        video.addEventListener('loadedmetadata', onReady);
        video.addEventListener('error', onFailed);
        timer = setTimeout(onFailed, 30000);
        video.src = nextSrc;
        video.load();
      };

      btn.addEventListener('click', () => switchTo(!originalOn));
      return btn;
    }

    function renderLightbox() {
      const post = state.posts[state.index];
      if (!post) return;
      stopMedia();

      if (post.type === 'video') {
        const video = document.createElement('video');
        video.controls = true;
        video.autoplay = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.setAttribute('playsinline', '');
        if (post.poster) video.poster = post.poster;
        video.src = post.src;
        video.addEventListener('error', () => {
          if (video._lbStopped || video._lbSwitching) return;
          showVideoError();
        });
        const quality = buildQualityButton(video, post, showVideoError);
        lbMedia.appendChild(video);
        if (quality) lbMedia.appendChild(quality);
      } else {
        const img = document.createElement('img');
        img.src = post.src;
        img.alt = post.title || '';
        img.decoding = 'async';
        img.addEventListener('error', () => {
          lbMedia.innerHTML = '';
          lbMedia.appendChild(el('p', 'lb-error', 'Картинка не загрузилась. Проверь путь к файлу.'));
        });
        lbMedia.appendChild(img);
      }

      if (lbBadge) {
        lbBadge.className = 'badge cat-' + (post.category || 'edits');
        lbBadge.textContent = CATEGORY_LABELS[post.category] || 'Работа';
      }
      if (lbTitle) lbTitle.textContent = post.title || 'Без названия';
      if (lbDate) lbDate.textContent = formatDate(post.date);
      if (lbDesc) {
        lbDesc.textContent = post.description || '';
        lbDesc.hidden = !post.description;
      }
      if (lbTags) {
        lbTags.innerHTML = '';
        (post.tags || []).forEach((t) => lbTags.appendChild(el('span', 'tag', '#' + t)));
      }
      if (lbExt) {
        if (post.external) {
          lbExt.href = post.external;
          lbExt.hidden = false;
        } else {
          lbExt.hidden = true;
          lbExt.removeAttribute('href');
        }
      }

      const many = state.posts.length > 1;
      btnPrev.classList.toggle('is-hidden', !many);
      btnNext.classList.toggle('is-hidden', !many);
    }

    function openAt(i) {
      const n = state.posts.length;
      if (!n) return;
      state.index = ((i % n) + n) % n;
      renderLightbox();
      if (state.open && opts.onChange) opts.onChange(state.index, state.posts[state.index]);
    }

    function showOpen(posts, index) {
      state.posts = posts;
      if (!state.open) state.lastFocus = document.activeElement;
      openAt(index | 0);
      lb.classList.add('is-open');
      lb.setAttribute('aria-hidden', 'false');
      document.body.classList.add('no-scroll');
      state.open = true;
      if (opts.onOpen) opts.onOpen(state.index, state.posts[state.index]);
      // Фокус переносим на следующий кадр: сразу после добавления is-open слой
      // ещё вычисляется как visibility:hidden из-за перехода, и focus() не срабатывает.
      // Поэтому пробуем в каждом кадре, пока кнопка не станет видимой и не получит фокус.
      let focusTries = 0;
      const focusClose = () => {
        if (!state.open) return;
        btnClose.focus({ preventScroll: true });
        if (document.activeElement !== btnClose && ++focusTries < 30) {
          if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(focusClose);
          else setTimeout(focusClose, 16);
        }
      };
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(focusClose);
      else setTimeout(focusClose, 0);
    }

    function open(posts, index) {
      const list = Array.isArray(posts) ? posts.slice() : [];
      if (!list.length) return;
      if (!state.open) {
        // Отдельный шаг истории на каждый показ: «Назад» закроет просмотрщик,
        // а не уйдёт со страницы. Если pushState недоступен — показываем без
        // шага истории, закрытие отработает как раньше.
        try {
          if (typeof history.pushState === 'function') {
            const prev = history.state && typeof history.state === 'object' ? history.state : {};
            const next = Object.assign({}, prev);
            next[LB_HISTORY_KEY] = lbToken;
            history.pushState(next, '', location.href);
          }
        } catch (e) { /* работаем без шага истории */ }
      }
      showOpen(list, index);
    }

    function finalizeClose() {
      if (!state.open) return;
      stopMedia();
      lb.classList.remove('is-open');
      lb.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('no-scroll');
      state.open = false;
      lastOpen = { posts: state.posts, index: state.index };
      if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
        state.lastFocus.focus({ preventScroll: true });
      }
      if (opts.onClose) opts.onClose();
    }

    // Закрытие крестиком / Esc / кликом по фону: если просмотрщик сидит на
    // собственном шаге истории, сначала убираем этот шаг, а окончательно
    // закрываемся в popstate — так не остаётся лишнего «пустого» шага.
    function close() {
      if (!state.open) return;
      if (ownsHistory() && !closingByUi) {
        closingByUi = true;
        history.back();
        return;
      }
      if (closingByUi) return;
      finalizeClose();
    }

    // Навигация по истории: уход с открытого шага (назад или вперёд) закрывает
    // просмотрщик без повторного history.back(); возврат вперёд на наш шаг
    // снова показывает последний открытый пост.
    window.addEventListener('popstate', () => {
      if (state.open) {
        closingByUi = false;
        finalizeClose();
      } else if (ownsHistory() && lastOpen) {
        showOpen(lastOpen.posts, lastOpen.index);
      }
    });

    btnClose.addEventListener('click', close);
    btnPrev.addEventListener('click', () => openAt(state.index - 1));
    btnNext.addEventListener('click', () => openAt(state.index + 1));
    lb.addEventListener('click', (e) => { if (e.target === lb) close(); });
    document.addEventListener('keydown', (e) => {
      if (!state.open) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') openAt(state.index - 1);
      else if (e.key === 'ArrowRight') openAt(state.index + 1);
    });

    return { open: open, openAt: openAt, close: close, isOpen: () => state.open };
  }

  window.Site = {
    CATEGORY_LABELS, formatDate, loadPosts, loadProfile, el, createCard, initReveal, createLightbox,
    normalizeColor, colorsFromCanvas, colorsFromImage, applyAvatarPalette, applySitePalette, loadSitePalette
  };
  initHeader();
  loadSitePalette();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initReveal());
  } else {
    initReveal();
  }
})();
