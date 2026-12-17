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
  async function loadProfile() {
    const res = await fetch('content/profile.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const p = (await res.json()) || {};
    const links = p.links || {};
    return {
      bio: typeof p.bio === 'string' ? p.bio : '',
      avatar: typeof p.avatar === 'string' ? p.avatar : '',
      links: {
        tiktok: typeof links.tiktok === 'string' ? links.tiktok : '',
        steam: typeof links.steam === 'string' ? links.steam : ''
      }
    };
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  const PLAY_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z" fill="currentColor"/></svg>';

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

  window.Site = { CATEGORY_LABELS, formatDate, loadPosts, loadProfile, el, createCard, initReveal };
  initHeader();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initReveal());
  } else {
    initReveal();
  }
})();
