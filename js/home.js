// Главная страница: профиль (аватар, описание, ссылки), счётчик работ и блок «Избранные работы».
(function () {
  'use strict';

  const grid = document.getElementById('featured-grid');
  if (!grid || !window.Site) return;
  const viewer = Site.createLightbox ? Site.createLightbox() : null;
  const countEl = document.getElementById('post-count');
  const bioEl = document.getElementById('hero-bio');
  const avatarImg = document.getElementById('hero-avatar-img');
  const avatarWrap = document.querySelector('.hero-avatar');
  let avatarPaletteReq = 0;

  // Пока фото не загрузилось, .hero-avatar остаётся тёмной заглушкой; класс
  // is-ready проявляет фото, кольцо/подсветку и точки в цветах аватарки.
  function setAvatarReady(ready) {
    if (avatarWrap) avatarWrap.classList.toggle('is-ready', !!ready);
  }
  if (avatarImg) {
    avatarImg.addEventListener('load', () => {
      if (avatarImg.getAttribute('src')) setAvatarReady(true);
    });
    avatarImg.addEventListener('error', () => setAvatarReady(false));
  }

  function applyAvatarColors(colors) {
    if (!window.Site) return;
    if (Site.applySitePalette) Site.applySitePalette(colors);
    else if (Site.applyAvatarPalette && avatarWrap) Site.applyAvatarPalette(avatarWrap, colors);
  }

  // Если в profile.json палитра ещё не сохранена (старая аватарка), считаем
  // цвета прямо в браузере, чтобы свечение сразу подхватило аватарку.
  function applyProfilePalette(profile) {
    const saved = profile.avatarColors || [];
    if (saved.length) {
      applyAvatarColors(saved);
      return;
    }
    const req = ++avatarPaletteReq;
    const read = () => {
      if (!Site.colorsFromImage || !avatarImg) return;
      Site.colorsFromImage(avatarImg).then((colors) => {
        if (req !== avatarPaletteReq || !colors || !colors.length) return;
        applyAvatarColors(colors);
      }).catch(() => {});
    };
    if (avatarImg.complete && avatarImg.naturalWidth) read();
    else avatarImg.addEventListener('load', read, { once: true });
  }

  // Подставляет ссылку в кнопку соцсети. Пока ссылки нет — кнопка остаётся, но ничего не открывает.
  function applyLink(el, url) {
    if (!el) return;
    if (/^https?:\/\//i.test(url || '')) {
      el.href = url;
      el.target = '_blank';
      el.rel = 'noopener';
      el.classList.remove('is-empty');
      el.removeAttribute('title');
    } else {
      el.href = '#';
      el.removeAttribute('target');
      el.removeAttribute('rel');
      el.classList.add('is-empty');
      el.title = 'Ссылка пока не добавлена — укажи её в админке';
    }
  }

  async function applyProfile() {
    const profile = await Site.loadProfile();
    if (profile.bio && bioEl) bioEl.textContent = profile.bio;
    if (profile.avatar && avatarImg) {
      avatarImg.src = profile.avatar;
    }
    applyProfilePalette(profile);
    applyLink(document.getElementById('hero-tiktok'), profile.links.tiktok);
    applyLink(document.getElementById('hero-steam'), profile.links.steam);
  }

  async function applyPosts() {
    try {
      const posts = await Site.loadPosts();
      if (countEl) countEl.textContent = String(posts.length);

      const featured = posts.filter((p) => p.featured);
      const list = featured.slice(0, 3);
      grid.innerHTML = '';

      if (!list.length) {
        grid.replaceWith(Site.el('p', 'empty', 'В избранном пока нет работ.'));
        return;
      }

      list.forEach((post, i) => {
        const card = Site.createCard(post, { tag: 'button', index: i });
        card.addEventListener('click', () => {
          if (viewer) viewer.open(list, i);
        });
        grid.appendChild(card);
      });
      Site.initReveal(grid);
    } catch (err) {
      const status = Site.el('p', 'empty', 'Не удалось загрузить работы. Запусти сайт командой npm run dev и открой http://localhost:5173');
      grid.replaceWith(status);
    }
  }

  // Профиль и посты грузятся параллельно; если профиль не загрузился — остаётся текст из HTML.
  applyProfile().catch(() => {});
  applyPosts();
})();
