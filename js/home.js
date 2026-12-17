// Главная страница: счётчик работ и блок «Избранные работы».
(function () {
  'use strict';

  const grid = document.getElementById('featured-grid');
  if (!grid || !window.Site) return;
  const countEl = document.getElementById('post-count');

  async function init() {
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

  init();
})();
