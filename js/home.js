// Главная страница: профиль (аватар, описание, ссылки), счётчик работ и блок «Избранные работы».
(function () {
  'use strict';

  const grid = document.getElementById('featured-grid');
  if (!grid || !window.Site) return;
  const countEl = document.getElementById('post-count');
  const bioEl = document.getElementById('hero-bio');
  const avatarImg = document.getElementById('hero-avatar-img');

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
    applyLink(document.getElementById('hero-tiktok'), profile.links.tiktok);
    applyLink(document.getElementById('hero-steam'), profile.links.steam);
  }

  async function applyPosts() {
    try {
      const posts = await Site.loadPosts();
      if (countEl) countEl.textContent = String(posts.length);

      const featured = posts.filter((p) => p.featured);
      const list = (featured.length ? featured : posts).slice(0, 3);
      grid.innerHTML = '';

      if (!list.length) {
        grid.remove();
        return;
      }

      list.forEach((post, i) => {
        const card = Site.createCard(post, {
          tag: 'a',
          href: 'works.html#post=' + encodeURIComponent(post.id),
          index: i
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
