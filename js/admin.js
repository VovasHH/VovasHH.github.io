// Админка: публикация постов прямо в GitHub-репозиторий через API.
// Токен хранится только в localStorage этого браузера.
(function () {
  'use strict';

  const cfg = window.SITE_CONFIG || {};
  const API = 'https://api.github.com';
  const TOKEN_KEY = 'portfolio_github_token';
  const MAX_VIDEO_MB = 45;
  const CATEGORY_LABELS = { edits: 'Эдиты', memes: 'Мемы', astro: 'Астрофото' };

  const $ = (id) => document.getElementById(id);
  const setupEl = $('admin-setup');
  const loginEl = $('admin-login');
  const appEl = $('admin-app');
  const tokenForm = $('token-form');
  const tokenInput = $('token-input');
  const loginMsg = $('login-msg');
  const logoutBtn = $('logout-btn');
  const postForm = $('post-form');
  const postMsg = $('post-msg');
  const publishBtn = $('publish-btn');
  const fileInput = $('f-file');
  const urlInput = $('f-url');
  const typeSelect = $('f-type');
  const previewEl = $('admin-preview');
  const postsList = $('admin-posts');
  const repoLabel = $('repo-label');
  const branchLabel = $('branch-label');
  // Профиль на главной
  const profileForm = $('profile-form');
  const profileMsg = $('profile-msg');
  const profileSaveBtn = $('profile-save');
  const avatarInput = $('p-avatar');
  const avatarImg = $('profile-avatar-img');
  const bioInput = $('p-bio');
  const tiktokInput = $('p-tiktok');
  const steamInput = $('p-steam');

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    posts: [],
    mediaBlob: null,
    mediaExt: '',
    posterBlob: null,
    previewUrl: '',
    busy: false,
    // профиль
    profile: null,
    profileSha: null,
    avatarBlob: null,
    avatarPreviewUrl: ''
  };

  // ---------- Утилиты ----------
  function show(el, on) { if (el) el.hidden = !on; }

  function setMsg(el, text, kind) {
    el.textContent = text || '';
    el.classList.toggle('is-ok', kind === 'ok');
    el.classList.toggle('is-error', kind === 'error');
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' Б';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' КБ';
    return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
  }

  function bytesToB64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function utf8ToB64(text) { return bytesToB64(new TextEncoder().encode(text)); }
  function b64ToUtf8(b64) {
    const binary = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function blobToB64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result);
        resolve(s.slice(s.indexOf(',') + 1));
      };
      reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
      reader.readAsDataURL(blob);
    });
  }

  function slugify(text) {
    const map = {
      а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
      к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
      х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
    };
    return String(text || '').toLowerCase().split('').map((ch) => (map[ch] !== undefined ? map[ch] : ch)).join('')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  // ---------- GitHub API ----------
  async function api(path, options) {
    const opts = Object.assign({ method: 'GET' }, options || {});
    opts.headers = Object.assign({
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + state.token,
      'X-GitHub-Api-Version': '2022-11-28'
    }, opts.headers || {});
    if (opts.body && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);

    let res;
    try {
      res = await fetch(API + path, opts);
    } catch (e) {
      const err = new Error('Нет соединения с GitHub. Проверь интернет и попробуй ещё раз.');
      err.network = true;
      throw err;
    }

    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }

    if (!res.ok) {
      const err = new Error((data && data.message) || ('GitHub ответил ошибкой ' + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function repoPath() {
    return '/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo);
  }
  function contentsUrl(path) {
    return repoPath() + '/contents/' + path.split('/').map(encodeURIComponent).join('/');
  }
  function fetchRepo() { return api(repoPath()); }

  async function fetchPostsFile() {
    const data = await api(contentsUrl(cfg.postsPath) + '?ref=' + encodeURIComponent(cfg.branch));
    let parsed;
    try {
      parsed = JSON.parse(b64ToUtf8(data.content));
    } catch (e) {
      throw new Error('content/posts.json повреждён: не удалось разобрать JSON');
    }
    const posts = Array.isArray(parsed) ? parsed : (parsed && parsed.posts) || [];
    return { sha: data.sha, posts };
  }

  async function putFile(path, base64Content, message, sha) {
    const body = { message: message, content: base64Content, branch: cfg.branch };
    if (sha) body.sha = sha;
    return api(contentsUrl(path), { method: 'PUT', body: body });
  }

  async function deleteFile(path, message) {
    const info = await api(contentsUrl(path) + '?ref=' + encodeURIComponent(cfg.branch));
    return api(contentsUrl(path), { method: 'DELETE', body: { message: message, sha: info.sha, branch: cfg.branch } });
  }

  function friendlyError(err) {
    if (err && err.network) return err.message;
    const status = err && err.status;
    if (status === 401) return 'GitHub не принял токен (401). Выйди и вставь токен заново.';
    if (status === 403) return 'Нет прав на запись (403). Проверь, что у токена есть доступ Contents: Read and write к этому репозиторию.';
    if (status === 404) return 'GitHub не нашёл репозиторий или файл (404). Проверь owner, repo и ветку в js/config.js.';
    if (status === 422) return 'GitHub отклонил файл (422): возможно, он слишком большой или имя уже занято.';
    return (err && err.message) ? err.message : 'Что-то пошло не так.';
  }

  // ---------- Обработка медиа ----------
  function resetPreview() {
    if (state.previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = '';
    }
    previewEl.innerHTML = '';
    previewEl.hidden = true;
  }

  function showPreview(blob, kind, note) {
    resetPreview();
    state.previewUrl = URL.createObjectURL(blob);
    const node = document.createElement(kind === 'video' ? 'video' : 'img');
    if (kind === 'video') {
      node.muted = true;
      node.controls = true;
      node.playsInline = true;
    }
    node.src = state.previewUrl;
    previewEl.appendChild(node);
    const caption = document.createElement('div');
    caption.className = 'admin-preview-note';
    caption.textContent = note;
    previewEl.appendChild(caption);
    previewEl.hidden = false;
  }

  async function loadImage(file) {
    if ('createImageBitmap' in window) {
      try { return await createImageBitmap(file); } catch (e) { /* пробуем через Image */ }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось открыть картинку')); };
      img.src = url;
    });
  }

  // Сжимает картинку в WebP (максимум 1600px по длинной стороне) — сайт остаётся быстрым.
  // opts.square — обрезать по центру до квадрата (для аватарки), opts.maxSide — максимальная сторона.
  async function compressImage(file, opts) {
    const o = opts || {};
    const img = await loadImage(file);
    const w0 = img.width || img.naturalWidth;
    const h0 = img.height || img.naturalHeight;
    let sx = 0, sy = 0, sw = w0, sh = h0;
    if (o.square) {
      const side = Math.min(w0, h0);
      sx = (w0 - side) / 2;
      sy = (h0 - side) / 2;
      sw = sh = side;
    }
    const maxSide = o.maxSide || 1600;
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    if (img.close) img.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85));
    if (!blob) throw new Error('Браузер не смог сжать картинку в WebP');
    return blob;
  }

  // Делает обложку для видео из первого удачного кадра.
  function makeVideoPoster(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.setAttribute('playsinline', '');
      video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';
      document.body.appendChild(video);

      let finished = false;
      const finish = (blob) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        video.remove();
        resolve(blob || null);
      };
      const timer = setTimeout(() => finish(null), 4500);

      const capture = () => {
        try {
          const vw = video.videoWidth, vh = video.videoHeight;
          if (!vw || !vh) { finish(null); return; }
          const scale = Math.min(1, 1280 / Math.max(vw, vh));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(vw * scale);
          canvas.height = Math.round(vh * scale);
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => finish(blob), 'image/webp', 0.8);
        } catch (e) { finish(null); }
      };

      video.addEventListener('loadeddata', () => {
        try { video.currentTime = Math.min(0.4, Math.max(0, (video.duration || 1) * 0.1)); }
        catch (e) { capture(); }
      }, { once: true });
      video.addEventListener('seeked', capture, { once: true });
      video.addEventListener('error', () => finish(null), { once: true });
      video.src = url;
    });
  }

  async function onFileChange() {
    const file = fileInput.files && fileInput.files[0];
    resetPreview();
    state.mediaBlob = null;
    state.posterBlob = null;
    state.mediaExt = '';
    setMsg(postMsg, '');
    if (!file) return;

    const isVideo = file.type.indexOf('video/') === 0 || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
    const isImage = file.type.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif|avif)$/i.test(file.name);
    if (!isVideo && !isImage) {
      setMsg(postMsg, 'Это не картинка и не видео. Подходят jpg, png, webp, gif, mp4, webm.', 'error');
      fileInput.value = '';
      return;
    }

    typeSelect.value = isVideo ? 'video' : 'image';
    urlInput.value = '';

    try {
      if (isImage) {
        setMsg(postMsg, 'Сжимаю картинку в WebP…');
        const blob = await compressImage(file);
        state.mediaBlob = blob;
        state.mediaExt = '.webp';
        showPreview(blob, 'image', 'WebP · ' + fmtSize(blob.size) + ' — будет загружено в ' + cfg.mediaDir + '/');
        setMsg(postMsg, '');
      } else {
        if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
          setMsg(postMsg, 'Видео весит ' + fmtSize(file.size) + ' — это больше лимита ' + MAX_VIDEO_MB + ' МБ. Сожми его (например, в CapCut или HandBrake) и выбери снова.', 'error');
          fileInput.value = '';
          return;
        }
        state.mediaBlob = file;
        const m = /\.([a-z0-9]+)$/i.exec(file.name);
        let ext = (m ? m[1] : 'mp4').toLowerCase();
        if (ext === 'm4v') ext = 'mp4';
        if (ext === 'jpeg') ext = 'jpg';
        state.mediaExt = '.' + ext;

        setMsg(postMsg, 'Делаю обложку из кадра…');
        const poster = await makeVideoPoster(file);
        state.posterBlob = poster;
        showPreview(file, 'video', 'Видео · ' + fmtSize(file.size) + (poster
          ? ' · обложка ' + fmtSize(poster.size) + ' сгенерирована автоматически'
          : ' · обложку сделать не вышло, карточка будет с градиентом'));
        setMsg(postMsg, '');
      }
    } catch (err) {
      state.mediaBlob = null;
      state.posterBlob = null;
      resetPreview();
      setMsg(postMsg, (err && err.message) || 'Не удалось обработать файл', 'error');
      fileInput.value = '';
    }
  }

  function resetForm() {
    postForm.reset();
    fileInput.value = '';
    state.mediaBlob = null;
    state.posterBlob = null;
    state.mediaExt = '';
    resetPreview();
  }

  function renderAdminPosts() {
    postsList.innerHTML = '';
    if (!state.posts.length) {
      const empty = document.createElement('li');
      empty.className = 'admin-empty';
      empty.textContent = 'Постов пока нет.';
      postsList.appendChild(empty);
      return;
    }
    state.posts.forEach((post) => {
      const li = document.createElement('li');

      const info = document.createElement('div');
      info.className = 'admin-post-info';
      const title = document.createElement('div');
      title.className = 'admin-post-title';
      title.textContent = post.title || 'Без названия';
      const meta = document.createElement('div');
      meta.className = 'admin-post-meta';
      meta.textContent = (CATEGORY_LABELS[post.category] || post.category || '') + ' · ' + (post.date || '') + (post.featured ? ' · ★ избранное' : '');
      info.appendChild(title);
      info.appendChild(meta);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn-danger';
      del.textContent = 'Удалить';
      del.addEventListener('click', () => removePost(post));

      li.appendChild(info);
      li.appendChild(del);
      postsList.appendChild(li);
    });
  }

  async function refreshPosts() {
    const data = await fetchPostsFile();
    state.posts = data.posts;
    renderAdminPosts();
  }

  // ---------- Профиль на главной (аватарка, описание, ссылки) ----------
  function normalizeProfile(p) {
    const src = p || {};
    const links = src.links || {};
    return {
      bio: typeof src.bio === 'string' ? src.bio : '',
      avatar: typeof src.avatar === 'string' ? src.avatar : '',
      links: {
        tiktok: typeof links.tiktok === 'string' ? links.tiktok : '',
        steam: typeof links.steam === 'string' ? links.steam : ''
      }
    };
  }

  async function fetchProfileFile() {
    try {
      const data = await api(contentsUrl(cfg.profilePath) + '?ref=' + encodeURIComponent(cfg.branch));
      let parsed = null;
      try { parsed = JSON.parse(b64ToUtf8(data.content)); } catch (e) { parsed = null; }
      return { sha: data.sha, profile: normalizeProfile(parsed) };
    } catch (err) {
      // В репозитории ещё нет profile.json — создадим его при первом сохранении.
      if (err.status === 404) return { sha: null, profile: normalizeProfile(null) };
      throw err;
    }
  }

  function renderAvatarPreview(url) {
    avatarImg.src = url || 'content/media/avatar-placeholder.webp';
  }

  function renderProfileForm(profile) {
    bioInput.value = profile.bio || '';
    tiktokInput.value = (profile.links && profile.links.tiktok) || '';
    steamInput.value = (profile.links && profile.links.steam) || '';
    renderAvatarPreview(profile.avatar);
  }

  function clearAvatarChoice() {
    if (state.avatarPreviewUrl) {
      URL.revokeObjectURL(state.avatarPreviewUrl);
      state.avatarPreviewUrl = '';
    }
    state.avatarBlob = null;
  }

  async function refreshProfile() {
    const data = await fetchProfileFile();
    state.profile = data.profile;
    state.profileSha = data.sha;
    clearAvatarChoice();
    avatarInput.value = '';
    renderProfileForm(data.profile);
  }

  async function onAvatarChange() {
    const file = avatarInput.files && avatarInput.files[0];
    setMsg(profileMsg, '');
    clearAvatarChoice();
    if (!file) {
      renderAvatarPreview(state.profile && state.profile.avatar);
      return;
    }
    const isImage = file.type.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif|avif)$/i.test(file.name);
    if (!isImage) {
      setMsg(profileMsg, 'Нужна картинка: jpg, png, webp, gif или avif.', 'error');
      avatarInput.value = '';
      return;
    }
    try {
      setMsg(profileMsg, 'Готовлю аватарку…');
      const blob = await compressImage(file, { square: true, maxSide: 1024 });
      state.avatarBlob = blob;
      state.avatarPreviewUrl = URL.createObjectURL(blob);
      renderAvatarPreview(state.avatarPreviewUrl);
      setMsg(profileMsg, 'Новая аватарка готова (' + fmtSize(blob.size) + '). Нажми «Сохранить профиль».');
    } catch (err) {
      clearAvatarChoice();
      avatarInput.value = '';
      renderAvatarPreview(state.profile && state.profile.avatar);
      setMsg(profileMsg, (err && err.message) || 'Не удалось обработать картинку', 'error');
    }
  }

  async function saveProfile() {
    if (state.busy) return;

    const bio = bioInput.value.trim();
    const tiktok = tiktokInput.value.trim();
    const steam = steamInput.value.trim();

    if (!bio) { setMsg(profileMsg, 'Напиши пару слов о себе — это текст под аватаркой.', 'error'); bioInput.focus(); return; }
    if (tiktok && !/^https?:\/\//i.test(tiktok)) { setMsg(profileMsg, 'Ссылка на TikTok должна начинаться с http:// или https://', 'error'); tiktokInput.focus(); return; }
    if (steam && !/^https?:\/\//i.test(steam)) { setMsg(profileMsg, 'Ссылка на Steam должна начинаться с http:// или https://', 'error'); steamInput.focus(); return; }

    state.busy = true;
    profileSaveBtn.disabled = true;

    try {
      const current = await fetchProfileFile();
      const currentProfile = normalizeProfile(current.profile);
      let avatarPath = currentProfile.avatar;
      const stamp = Date.now().toString(36);

      if (state.avatarBlob) {
        avatarPath = cfg.mediaDir + '/avatar-' + stamp + '.webp';
        setMsg(profileMsg, 'Загружаю аватарку (' + fmtSize(state.avatarBlob.size) + ')…');
        await putFile(avatarPath, await blobToB64(state.avatarBlob), 'avatar: обновление профиля');
      }

      const profile = {
        bio: bio,
        avatar: avatarPath,
        links: { tiktok: tiktok, steam: steam }
      };

      setMsg(profileMsg, 'Сохраняю профиль…');
      await putFile(cfg.profilePath, utf8ToB64(JSON.stringify(profile, null, 2) + '\n'), 'profile: обновление главной', current.sha || undefined);

      // Старую аватарку удаляем, если она лежала в content/media и уже не нужна.
      const prefix = cfg.mediaDir + '/';
      if (state.avatarBlob && currentProfile.avatar && currentProfile.avatar !== avatarPath && currentProfile.avatar.indexOf(prefix) === 0) {
        try { await deleteFile(currentProfile.avatar, 'delete old avatar'); } catch (e) { /* не критично */ }
      }

      const data = await fetchProfileFile();
      state.profile = data.profile;
      state.profileSha = data.sha;
      clearAvatarChoice();
      avatarInput.value = '';
      renderProfileForm(data.profile);
      setMsg(profileMsg, 'Готово! Профиль обновлён. На сайте изменения появятся после обновления GitHub Pages (~1 минута).', 'ok');
    } catch (err) {
      setMsg(profileMsg, friendlyError(err), 'error');
    } finally {
      state.busy = false;
      profileSaveBtn.disabled = false;
    }
  }

  async function publish() {
    if (state.busy) return;

    const title = $('f-title').value.trim();
    const category = $('f-category').value;
    const type = typeSelect.value;
    const url = urlInput.value.trim();
    const description = $('f-desc').value.trim();
    const tags = $('f-tags').value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 8);
    const featured = $('f-featured').checked;
    const external = $('f-external').value.trim();

    if (!title) { setMsg(postMsg, 'Введи заголовок.', 'error'); $('f-title').focus(); return; }
    if (!state.mediaBlob && !url) { setMsg(postMsg, 'Выбери файл или вставь ссылку на медиа.', 'error'); return; }
    if (url && !/^https?:\/\//i.test(url)) { setMsg(postMsg, 'Ссылка на медиа должна начинаться с http:// или https://', 'error'); return; }
    if (external && !/^https?:\/\//i.test(external)) { setMsg(postMsg, 'Ссылка на оригинал должна начинаться с http:// или https://', 'error'); return; }

    state.busy = true;
    publishBtn.disabled = true;

    try {
      const stamp = Date.now().toString(36);
      const slug = slugify(title) || 'post';
      const baseName = slug + '-' + stamp;
      let mediaPath = '';
      let posterPath = '';

      if (state.mediaBlob) {
        mediaPath = cfg.mediaDir + '/' + baseName + state.mediaExt;
        setMsg(postMsg, 'Загружаю медиа (' + fmtSize(state.mediaBlob.size) + ')…');
        await putFile(mediaPath, await blobToB64(state.mediaBlob), 'media: ' + title);

        if (state.posterBlob) {
          posterPath = cfg.mediaDir + '/' + baseName + '-poster.webp';
          setMsg(postMsg, 'Загружаю обложку…');
          await putFile(posterPath, await blobToB64(state.posterBlob), 'poster: ' + title);
        }
      }

      const post = {
        id: slug + '-' + stamp,
        title: title,
        description: description,
        category: category,
        type: type,
        src: state.mediaBlob ? mediaPath : url,
        poster: posterPath,
        tags: tags,
        date: new Date().toISOString().slice(0, 10),
        featured: featured,
        external: external
      };

      setMsg(postMsg, 'Публикую пост…');
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        const current = await fetchPostsFile();
        const posts = [post].concat(current.posts.filter((p) => p.id !== post.id));
        try {
          await putFile(cfg.postsPath, utf8ToB64(JSON.stringify({ posts: posts }, null, 2) + '\n'), 'post: ' + title, current.sha);
          saved = true;
        } catch (err) {
          if ((err.status === 409 || err.status === 422) && attempt < 2) continue;
          throw err;
        }
      }
      if (!saved) throw new Error('Не удалось обновить posts.json (конфликт версий). Попробуй ещё раз.');

      await refreshPosts();
      resetForm();
      setMsg(postMsg, 'Готово! Пост опубликован. GitHub Pages обновит сайт примерно через минуту.', 'ok');
    } catch (err) {
      setMsg(postMsg, friendlyError(err), 'error');
    } finally {
      state.busy = false;
      publishBtn.disabled = false;
    }
  }

  async function removePost(post) {
    if (state.busy) return;
    if (!window.confirm('Удалить пост «' + (post.title || 'Без названия') + '»? Сайт изменится после обновления GitHub Pages.')) return;

    state.busy = true;
    try {
      setMsg(postMsg, 'Удаляю пост…');
      const current = await fetchPostsFile();
      const posts = current.posts.filter((p) => p.id !== post.id);
      await putFile(cfg.postsPath, utf8ToB64(JSON.stringify({ posts: posts }, null, 2) + '\n'), 'delete post: ' + (post.title || post.id), current.sha);

      // Удаляем файлы медиа, только если на них больше никто не ссылается.
      const stillUsed = (p) => posts.some((x) => x.src === p || x.poster === p);
      const prefix = cfg.mediaDir + '/';
      const toDelete = [post.src, post.poster].filter((p) => p && p.indexOf(prefix) === 0 && !stillUsed(p));
      for (const p of toDelete) {
        try { await deleteFile(p, 'delete media: ' + (post.title || post.id)); } catch (e) { /* не критично */ }
      }

      state.posts = posts;
      renderAdminPosts();
      setMsg(postMsg, 'Пост удалён. Сайт обновится через ~минуту.', 'ok');
    } catch (err) {
      setMsg(postMsg, friendlyError(err), 'error');
    } finally {
      state.busy = false;
    }
  }

  // ---------- Вход и запуск ----------
  async function enterApp() {
    let repo;
    try {
      repo = await fetchRepo();
    } catch (err) {
      if (err.status === 401) throw new Error('Токен не подошёл (401). Проверь, что скопировал его целиком.');
      if (err.status === 404) throw new Error('Репозиторий ' + cfg.owner + '/' + cfg.repo + ' не найден или токен не имеет к нему доступа (404).');
      throw err;
    }
    repoLabel.textContent = repo.full_name || (cfg.owner + '/' + cfg.repo);
    branchLabel.textContent = cfg.branch;
    await Promise.all([refreshPosts(), refreshProfile()]);
    show(loginEl, false);
    show(appEl, true);
  }

  async function boot() {
    if (!cfg.owner || !cfg.repo) {
      show(setupEl, true);
      show(loginEl, false);
      show(appEl, false);
      return;
    }
    show(setupEl, false);
    if (!state.token) {
      show(loginEl, true);
      show(appEl, false);
      return;
    }
    show(loginEl, false);
    try {
      await enterApp();
    } catch (err) {
      localStorage.removeItem(TOKEN_KEY);
      state.token = '';
      show(appEl, false);
      show(loginEl, true);
      setMsg(loginMsg, friendlyError(err), 'error');
    }
  }

  tokenForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = tokenInput.value.trim();
    if (!token) return;
    const btn = tokenForm.querySelector('button[type="submit"]');
    btn.disabled = true;
    setMsg(loginMsg, 'Проверяю токен…');
    state.token = token;
    try {
      await enterApp();
      localStorage.setItem(TOKEN_KEY, token);
      tokenInput.value = '';
      setMsg(loginMsg, '');
      setMsg(postMsg, '');
      setMsg(profileMsg, '');
    } catch (err) {
      state.token = '';
      localStorage.removeItem(TOKEN_KEY);
      setMsg(loginMsg, friendlyError(err), 'error');
    } finally {
      btn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', () => {
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    state.posts = [];
    clearAvatarChoice();
    show(appEl, false);
    show(loginEl, true);
    setMsg(postMsg, '');
    setMsg(profileMsg, '');
    setMsg(loginMsg, 'Ты вышел. Токен удалён из этого браузера.');
  });

  avatarInput.addEventListener('change', onAvatarChange);

  profileForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveProfile();
  });

  fileInput.addEventListener('change', onFileChange);

  urlInput.addEventListener('input', () => {
    if (urlInput.value.trim()) {
      fileInput.value = '';
      state.mediaBlob = null;
      state.posterBlob = null;
      state.mediaExt = '';
      resetPreview();
    }
  });

  postForm.addEventListener('submit', (e) => {
    e.preventDefault();
    publish();
  });

  boot();
})();
