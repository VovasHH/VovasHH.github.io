// Админка: публикация постов прямо в GitHub-репозиторий через API.
// Токен хранится только в localStorage этого браузера.
(function () {
  'use strict';

  const cfg = window.SITE_CONFIG || {};
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  const demo = local && new URLSearchParams(location.search).get('demo') === '1';
  const sessionFiles = new Map();
  const mediaUrl = (path) => sessionFiles.get(path) || path;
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
  const compress = $('f-compress');
  const posterInput = $('f-poster');
  const posterMsg = $('poster-msg');
  const postsMsg = $('posts-msg');
  const postsList = $('admin-posts');
  const repoLabel = $('repo-label');
  const branchLabel = $('branch-label');
  // Профиль на главной
  const profileForm = $('profile-form');
  const profileMsg = $('profile-msg');
  const profileSaveBtn = $('profile-save');
  const avatarInput = $('p-avatar');
  const avatarBtn = $('p-avatar-btn');
  const avatarImg = $('profile-avatar-img');
  const bioInput = $('p-bio');
  const tiktokInput = $('p-tiktok');
  const steamInput = $('p-steam');
  // Окно обрезки аватарки
  const cropDialog = $('avatar-crop-dialog');
  const cropStage = $('crop-stage');
  const cropCanvas = $('crop-canvas');
  const cropZoom = $('crop-zoom');
  const cropZoomLabel = $('crop-zoom-label');
  const cropRotateBtn = $('crop-rotate');
  const cropResetBtn = $('crop-reset');
  const cropCancelBtn = $('crop-cancel');
  const cropCloseBtn = $('crop-close');
  const cropApplyBtn = $('crop-apply');
  const cropMsg = $('crop-msg');

  const state = {
    token: demo ? '' : localStorage.getItem(TOKEN_KEY) || '',
    posts: [],
    editing: null,
    autoPoster: null,
    posterUrl: '',
    posterBusy: false,
    mediaBlob: null,
    mediaExt: '',
    posterBlob: null,
    originalBlob: null,
    originalExt: '',
    previewUrl: '',
    processingMedia: false,
    videoCancel: null,
    busy: false,
    // профиль
    profile: null,
    profileSha: null,
    avatarBlob: null,
    avatarPreviewUrl: '',
    avatarColors: null,
    crop: null
  };
  let paletteReq = 0;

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
    if (demo) throw new Error('В локальной копии GitHub отключён.');
    const opts = Object.assign({ method: 'GET' }, options || {});
    opts.headers = Object.assign({
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + state.token,
      'X-GitHub-Api-Version': '2022-11-28'
    }, opts.headers || {});
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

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

  async function readJson(path, ref = cfg.branch) {
    if (demo) {
      const response = await fetch(path, { cache: 'no-store' });
      if (!response.ok) throw new Error('Не удалось открыть ' + path);
      return response.json();
    }
    const data = await api(contentsUrl(path) + '?ref=' + encodeURIComponent(ref));
    try { return JSON.parse(b64ToUtf8(data.content)); }
    catch { throw new Error('Не удалось прочитать ' + path); }
  }

  async function readList(key, ref) {
    const json = await readJson(cfg[key + 'Path'], ref);
    const items = Array.isArray(json) ? json : json?.[key];
    if (!Array.isArray(items) || items.some(item => !item?.id) ||
        new Set(items.map(item => item.id)).size !== items.length) {
      throw new Error('Проверь структуру и ID в ' + cfg[key + 'Path']);
    }
    return items;
  }

  function lock(value) {
    state.busy = value;
    appEl.inert = value;
    appEl.setAttribute('aria-busy', String(value));
  }

  function savedText(text) {
    return text + (demo ? ' Только в этой вкладке до перезагрузки.' : ' GitHub Pages обновится примерно через минуту.');
  }

  // Публикуем список, новые файлы и удаление старых одним обновлением ветки.
  // При конфликте ни один из новых объектов не станет частью сайта.
  async function saveList(key, before, after, uploads, message) {
    const isPost = key === 'posts';
    const dir = (isPost ? cfg.mediaDir : cfg.audioDir) + '/';
    const files = list => list.flatMap(item => isPost
      ? [item.src, item.poster, item.originalSrc] : [item.url]);
    const kept = new Set(files(after));
    const removed = [...new Set(files(before))].filter(path =>
      typeof path === 'string' && path.startsWith(dir) &&
      /^[\w-]+\.[\w]+$/.test(path.slice(dir.length)) && !kept.has(path));
    // Пока Pages обновляется, показываем выбранные файлы прямо из вкладки.
    function updatePreviews() {
      for (const [path, blob] of uploads) {
        if (!path.includes('-original.')) sessionFiles.set(path, URL.createObjectURL(blob));
      }
      for (const path of removed) {
        if (kept.has(path)) continue;
        if (sessionFiles.has(path)) URL.revokeObjectURL(sessionFiles.get(path));
        sessionFiles.delete(path);
      }
    }
    if (demo) return updatePreviews();
    const base = repoPath();
    const branch = encodeURIComponent(cfg.branch);
    const head = await api(base + '/commits/' + branch);
    const current = await readList(key, head.sha);
    const conflict = 'Версия на GitHub изменилась. Обнови страницу перед повторным сохранением.';
    if (JSON.stringify(before) !== JSON.stringify(current)) throw new Error(conflict);
    if (removed.length) {
      const [profile, other] = await Promise.all([
        readJson(cfg.profilePath, head.sha), readList(isPost ? 'tracks' : 'posts', head.sha)
      ]);
      kept.add(profile.avatar);
      for (const item of other) {
        for (const value of [item.url, item.src, item.poster, item.originalSrc]) kept.add(value);
      }
    }
    const entry = (path, data) => ({ path, mode: '100644', type: 'blob', ...data });
    const tree = [entry(cfg[key + 'Path'], { content: JSON.stringify({ [key]: after }, null, 2) + '\n' })];
    for (const path of removed) {
      if (!kept.has(path)) tree.push(entry(path, { sha: null }));
    }
    const create = (what, body) => api(base + '/git/' + what, { method: 'POST', body });
    for (const [path, blob] of uploads) {
      const file = await create('blobs', { content: await blobToB64(blob), encoding: 'base64' });
      tree.push(entry(path, { sha: file.sha }));
    }
    const snapshot = await create('trees', { base_tree: head.commit.tree.sha, tree });
    const commit = await create('commits', { message, tree: snapshot.sha, parents: [head.sha] });
    try {
      await api(base + '/git/refs/heads/' + branch, {
        method: 'PATCH', body: { sha: commit.sha, force: false }
      });
    } catch (err) {
      if (err.status === 409 || err.status === 422) throw new Error(conflict);
      throw err;
    }
    updatePreviews();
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

  const music = window.AdminMusic.create({
    cfg, $, fmtSize, setMsg, friendlyError, slugify, lock, readList, saveList, savedText, mediaUrl,
    isBusy: () => state.busy
  });

  // ---------- Обработка медиа ----------
  function resetPreview() {
    if (state.previewBlob) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = '';
    state.previewBlob = false;
    previewEl.innerHTML = '';
    previewEl.hidden = true;
  }

  function showPreview(source, kind, note) {
    resetPreview();
    state.previewBlob = source instanceof Blob;
    state.previewUrl = state.previewBlob ? URL.createObjectURL(source) : mediaUrl(source);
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

  function updateCard() {
    const root = $('card-preview');
    root.replaceChildren();
    if (!state.previewUrl) return;
    const card = Site.createCard({
      type: typeSelect.value, src: state.previewUrl, poster: state.posterUrl,
      category: $('f-category').value, title: $('f-title').value || 'Название работы',
      date: $('f-date').value || today()
    });
    card.classList.remove('reveal');
    card.tabIndex = -1;
    card.inert = true;
    root.appendChild(card);
  }

  function updateOptions() {
    const video = typeSelect.value === 'video';
    const file = fileInput.files[0];
    typeSelect.disabled = !!file;
    show($('compress-options'), video && (!!file || (!state.editing && !urlInput.value)));
    $('compress-hint').textContent = compress.checked
      ? 'MP4 до 1280 px, 30 кадров/с. Оригинал останется доступен в плеере.'
      : 'Загрузится только исходный файл, без перекодирования.';
    show($('poster-options'), video && !!state.previewUrl);
    show($('poster-restore'), !!state.editing?.poster && state.posterPath !== state.editing.poster);
    updateCard();
  }

  let posterJob = 0;
  function setPoster(blob, path, text) {
    if (state.posterBlob) URL.revokeObjectURL(state.posterUrl);
    state.posterBlob = blob;
    state.posterPath = path;
    state.posterUrl = blob ? URL.createObjectURL(blob) : mediaUrl(path || '');
    setMsg(posterMsg, text);
    updateOptions();
  }

  function resetPoster() {
    posterJob++;
    state.posterBusy = false;
    state.autoPoster = null;
    posterInput.value = '';
    setPoster(null, '', '');
  }

  async function choosePoster(mode, file) {
    const run = ++posterJob;
    state.posterBusy = true;
    const video = previewEl.querySelector('video');
    try {
      setMsg(posterMsg, 'Готовлю обложку…');
      let blob, note;
      if (mode === 'image') {
        blob = await compressImage(file, { maxSide: 1280 });
        note = 'Своя картинка';
      } else if (mode === 'frame') {
        if (!video || video.readyState < 2 || video.seeking) throw new Error('Дождись загрузки кадра.');
        video.pause();
        note = 'Кадр на ' + video.currentTime.toFixed(2) + ' с';
        blob = await videoFrame(video);
      } else {
        blob = state.autoPoster || await makeVideoPoster(state.previewUrl);
        if (run === posterJob) state.autoPoster = blob;
        note = 'Автоматическая обложка';
      }
      if (run !== posterJob) return;
      if (!blob) throw new Error('Кадр недоступен. Загрузи картинку отдельно.');
      setPoster(blob, '', note + ' · ' + fmtSize(blob.size));
    } catch (err) {
      if (run === posterJob) setMsg(posterMsg, err.name === 'SecurityError'
        ? 'Сайт видео запрещает копировать кадры. Загрузи свою картинку.' : err.message, 'error');
    } finally {
      if (run === posterJob) state.posterBusy = false;
    }
  }

  async function loadImage(file) {
    if ('createImageBitmap' in window) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* пробуем через Image */ }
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

  function videoFrame(video) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(1, 1280 / Math.max(vw, vh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vw * scale);
    canvas.height = Math.round(vh * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.8));
  }

  // Отдельное видео для автокадра не меняет позицию в предпросмотре.
  function makeVideoPoster(url) {
    return new Promise((resolve) => {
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
        video.removeAttribute('src');
        video.load();
        video.remove();
        resolve(blob || null);
      };
      const timer = setTimeout(() => finish(null), 4500);

      const capture = async () => {
        try {
          finish(await videoFrame(video));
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

  // Готовит настройки аудио для перекодирования в AAC 128 кбит/с.
  // WebCodecs-энкодер AAC поддерживает только 44.1/48 кГц, поэтому нестандартную
  // частоту приводим к 48 кГц, а многоканальный звук — к стерео.
  async function videoAudioOptions(MB, input) {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return undefined;
    const opts = { codec: 'aac', quality: new MB.Quality({ bitrate: 128000 }) };
    try {
      const channels = await track.getNumberOfChannels();
      if (channels > 2) opts.numberOfChannels = 2;
      const rate = await track.getSampleRate();
      if (rate !== 44100 && rate !== 48000) opts.sampleRate = 48000;
    } catch (e) { /* оставляем параметры исходной дорожки */ }
    return opts;
  }

  // Перекодирует видео в MP4 H.264/AAC через WebCodecs и Mediabunny.
  // Длинная сторона — до 1280 px, 30 fps, адаптивный битрейт 0.9–3.2 Мбит/с,
  // звук AAC 128 кбит/с. Транскодирование покадровое (не запись в реальном
  // времени), поэтому картинка и звук не разъезжаются; faststart помогает
  // плееру начинать воспроизведение сразу. job.cancel() прерывает сжатие,
  // при отмене промис резолвится в null. Если браузер не умеет WebCodecs,
  // промис отклоняется — админка загрузит оригинальный файл.
  async function compressVideo(file, job, onProgress) {
    const MB = window.Mediabunny;
    if (!MB || typeof window.VideoEncoder !== 'function' || typeof window.AudioEncoder !== 'function') {
      throw new Error('Браузер не умеет сжимать видео (нет WebCodecs)');
    }

    const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
    let conversion = null;
    let timer = 0;
    let timedOut = false;
    let cancelRequested = false;

    try {
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) throw new Error('В файле нет видеодорожки');
      const dw = await vt.getDisplayWidth();
      const dh = await vt.getDisplayHeight();
      if (!(dw > 0 && dh > 0)) throw new Error('Не удалось определить размеры видео');

      const scale = Math.min(1, 1280 / Math.max(dw, dh));
      const W = Math.max(2, Math.round((dw * scale) / 2) * 2);
      const H = Math.max(2, Math.round((dh * scale) / 2) * 2);
      const bits = Math.round(Math.max(900000, Math.min(3200000, W * H * 2.8)));

      const at = await input.getPrimaryAudioTrack();
      const audio = at ? await videoAudioOptions(MB, input) : undefined;
      if (job.cancelled) return null;

      const target = new MB.BufferTarget();
      const output = new MB.Output({
        format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target,
      });

      conversion = await MB.Conversion.init({
        input,
        output,
        tracks: 'primary',
        video: {
          codec: 'avc',
          width: W,
          height: H,
          fit: 'fill',
          frameRate: 30,
          quality: new MB.Quality({ bitrate: bits, bitrateMode: 'variable' }),
          keyFrameInterval: 3,
        },
        audio,
        showWarnings: false,
      });

      if (job.cancelled) return null;
      const used = conversion.utilizedTracks;
      const hasVideo = used.some((t) => t.type === 'video');
      const hasAudio = used.some((t) => t.type === 'audio');
      if (!conversion.isValid || !hasVideo || (at && !hasAudio)) {
        throw new Error('Не удалось перекодировать видео в H.264/AAC');
      }

      job.cancel = () => {
        if (cancelRequested) return;
        cancelRequested = true;
        conversion.cancel().catch(() => {});
      };

      const duration = await input.computeDuration().catch(() => 0);
      if (job.cancelled) return null;
      timer = setTimeout(() => {
        timedOut = true;
        if (job.cancel) job.cancel();
      }, Math.max(120000, duration * 15000));

      conversion.onProgress = (p) => {
        if (job.cancelled || timedOut || !onProgress) return;
        onProgress(Math.max(0, Math.min(1, p)));
      };

      try {
        await conversion.execute();
      } catch (err) {
        if (timedOut) throw new Error('Сжатие заняло слишком много времени');
        if (job.cancelled || (err && err.name === 'ConversionCanceledError')) return null;
        throw err;
      }
      if (timedOut) throw new Error('Сжатие заняло слишком много времени');
      if (job.cancelled) return null;

      const buf = target.buffer;
      if (!buf || !buf.byteLength) throw new Error('Получился пустой файл');
      return {
        blob: new Blob([buf], { type: 'video/mp4' }),
        ext: '.mp4',
        width: W,
        height: H,
      };
    } finally {
      if (timer) clearTimeout(timer);
      job.cancel = null;
      try { input.dispose(); } catch (e) { /* ignore */ }
    }
  }

  let mediaJobId = 0;

  function cancelMediaJob() {
    mediaJobId++;
    setMsg($('compress-msg'), '');
    state.processingMedia = false;
    const cancel = state.videoCancel;
    state.videoCancel = null;
    if (cancel) {
      try { cancel(); } catch (e) { /* ignore */ }
    }
  }

  function clearMedia() {
    cancelMediaJob();
    resetPreview();
    resetPoster();
    state.mediaBlob = null;
    state.mediaExt = '';
    state.originalBlob = null;
    state.originalExt = '';
  }

  function showSource() {
    clearMedia();
    const url = urlInput.value.trim();
    const current = state.editing;
    if (current && (!url || url === current.src)) {
      typeSelect.value = current.type;
      showPreview(current.src, current.type, 'Текущий файл · оставь поле файла пустым, чтобы сохранить его');
      setPoster(null, current.poster, current.poster ? 'Текущая обложка' : '');
    } else if (/^https?:\/\//i.test(url)) {
      showPreview(url, typeSelect.value, 'Внешняя ссылка');
    }
    updateOptions();
  }

  async function onFileChange(recompress = false) {
    const file = fileInput.files[0];
    if (!file) { showSource(); return; }
    if (recompress) {
      cancelMediaJob();
      state.mediaBlob = state.originalBlob = null;
      updateOptions();
    } else {
      clearMedia();
    }
    const jobId = mediaJobId;
    setMsg(postMsg, '');

    const isVideo = file.type.indexOf('video/') === 0 || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
    const isImage = file.type.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif|avif)$/i.test(file.name);
    if (!isVideo && !isImage) {
      setMsg(postMsg, 'Это не картинка и не видео. Подходят jpg, png, webp, gif, mp4, webm.', 'error');
      fileInput.value = '';
      showSource();
      return;
    }

    typeSelect.value = isVideo ? 'video' : 'image';
    urlInput.value = '';
    updateOptions();

    try {
      if (isImage) {
        state.processingMedia = true;
        setMsg(postMsg, 'Сжимаю картинку в WebP…');
        const blob = await compressImage(file);
        if (jobId !== mediaJobId) return;
        state.mediaBlob = blob;
        state.mediaExt = '.webp';
        state.processingMedia = false;
        showPreview(blob, 'image', 'WebP · ' + fmtSize(blob.size) + ' — будет загружено в ' + cfg.mediaDir + '/');
        updateOptions();
        setMsg(postMsg, '');
      } else {
        if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
          setMsg(postMsg, 'Видео весит ' + fmtSize(file.size) + ' — это больше лимита ' + MAX_VIDEO_MB + ' МБ. Сожми его (например, в CapCut или HandBrake) и выбери снова.', 'error');
          fileInput.value = '';
          showSource();
          return;
        }
        const m = /\.([a-z0-9]+)$/i.exec(file.name);
        let originalExt = (m ? m[1] : 'mp4').toLowerCase();
        if (originalExt === 'm4v') originalExt = 'mp4';
        if (originalExt === 'jpeg') originalExt = 'jpg';
        originalExt = '.' + originalExt;

        if (!recompress) {
          showPreview(file, 'video', 'Исходник · ' + fmtSize(file.size));
          updateOptions();
          choosePoster('auto');
        }
        if (!compress.checked) {
          state.mediaBlob = file;
          state.mediaExt = originalExt;
          previewEl.querySelector('.admin-preview-note').textContent = 'Без сжатия · ' + fmtSize(file.size);
          return;
        }
        state.processingMedia = true;
        const job = { cancelled: false, cancel: null, timeout: null };
        state.videoCancel = () => {
          job.cancelled = true;
          if (job.cancel) job.cancel();
        };
        setMsg($('compress-msg'), 'Подготовка видео…');
        let compressed = null;
        let compressErr = null;
        try {
          compressed = await compressVideo(file, job, (p) => {
            if (job.cancelled || jobId !== mediaJobId) return;
            setMsg($('compress-msg'), 'Сжимаю видео… ' + Math.round(p * 100) + '%');
          });
        } catch (err) {
          compressed = null;
          compressErr = err || new Error('Не удалось сжать видео');
        }
        if (job.cancelled || jobId !== mediaJobId) return;
        state.videoCancel = null;
        state.processingMedia = false;

        let note;
        if (compressed && compressed.blob && compressed.blob.size < file.size * 0.95) {
          state.mediaBlob = compressed.blob;
          state.mediaExt = compressed.ext;
          state.originalBlob = file;
          state.originalExt = originalExt;
          note = 'Сжато: ' + fmtSize(compressed.blob.size) + ' из ' + fmtSize(file.size)
            + ' · ' + compressed.width + '×' + compressed.height
            + ' · оригинал сохранится для кнопки «Оригинал»';
        } else {
          state.mediaBlob = file;
          state.mediaExt = originalExt;
          state.originalBlob = null;
          state.originalExt = '';
          if (compressErr) {
            const reason = String(compressErr.message || 'ошибка перекодирования').slice(0, 160);
            note = 'Видео ' + fmtSize(file.size) + ' · загрузится оригинал (сжать не удалось: ' + reason + ')';
          } else {
            note = 'Видео ' + fmtSize(file.size) + ' · сжатие не дало выигрыша — загрузится оригинал';
          }
        }
        previewEl.querySelector('.admin-preview-note').textContent = note;
        setMsg($('compress-msg'), '');
        setMsg(postMsg, '');
      }
    } catch (err) {
      if (jobId !== mediaJobId) return;
      setMsg(postMsg, (err && err.message) || 'Не удалось обработать файл', 'error');
      fileInput.value = '';
      showSource();
    }
  }

  const today = () => new Date().toISOString().slice(0, 10);
  function resetForm(post = null) {
    postForm.reset();
    state.editing = post;
    $('f-date').value = post?.date || today();
    $('post-heading').textContent = post ? 'Изменить пост' : 'Новый пост';
    $('file-label').textContent = post ? 'Заменить файл (необязательно) · видео до 45 МБ' : 'Файл · изображение или видео до 45 МБ';
    publishBtn.textContent = post ? 'Сохранить изменения' : 'Опубликовать';
    show($('post-cancel'), !!post);
    if (post) {
      $('f-title').value = post.title;
      $('f-desc').value = post.description || '';
      $('f-category').value = post.category;
      $('f-featured').checked = !!post.featured;
      $('f-tags').value = (post.tags || []).join(', ');
      $('f-external').value = post.external || '';
      if (/^https?:\/\//i.test(post.src)) urlInput.value = post.src;
    }
    setMsg(postMsg, '');
    showSource();
    renderAdminPosts();
  }

  function renderAdminPosts() {
    $('post-count').textContent = state.posts.length;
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
      li.classList.toggle('is-editing', state.editing?.id === post.id);
      const thumb = post.type === 'video' ? post.poster : post.src;
      const img = document.createElement(thumb ? 'img' : 'span');
      img.className = 'admin-thumb';
      if (thumb) {
        img.alt = '';
        img.loading = 'lazy';
        img.src = mediaUrl(thumb);
      }
      li.appendChild(img);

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

      const actions = document.createElement('div');
      actions.className = 'admin-actions';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost btn-sm';
      edit.textContent = 'Изменить';
      edit.addEventListener('click', () => {
        if (state.busy) return;
        if ((state.editing || $('f-title').value || fileInput.files[0] || urlInput.value) &&
            !confirm('Открыть пост и сбросить несохранённые изменения формы?')) return;
        setMsg(postsMsg, '');
        resetForm(post);
        $('post-heading').scrollIntoView({ block: 'start' });
        $('f-title').focus({ preventScroll: true });
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn-danger';
      del.textContent = 'Удалить';
      del.addEventListener('click', () => removePost(post));

      li.appendChild(info);
      actions.append(edit, del);
      li.appendChild(actions);
      postsList.appendChild(li);
    });
  }

  async function refreshPosts() {
    state.posts = await readList('posts');
    resetForm();
  }

  // ---------- Профиль на главной (аватарка, описание, ссылки) ----------
  function normalizeProfile(p) {
    const src = p || {};
    const links = src.links || {};
    const colors = Array.isArray(src.avatarColors) && window.Site && Site.normalizeColor
      ? src.avatarColors.map((c) => Site.normalizeColor(c)).filter(Boolean).slice(0, 3)
      : [];
    return {
      bio: typeof src.bio === 'string' ? src.bio : '',
      avatar: typeof src.avatar === 'string' ? src.avatar : '',
      avatarColors: colors,
      links: {
        tiktok: typeof links.tiktok === 'string' ? links.tiktok : '',
        steam: typeof links.steam === 'string' ? links.steam : ''
      }
    };
  }

  async function fetchProfileFile() {
    if (demo) return { profile: normalizeProfile(await readJson(cfg.profilePath)) };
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

  function applyPreviewPalette(colors) {
    if (window.Site && Site.applyAvatarPalette) {
      if (avatarImg.parentElement) Site.applyAvatarPalette(avatarImg.parentElement, colors);
      // Превью новой аватарки сразу перекрашивает градиент и свечение кнопок.
      if (colors && colors.length) {
        if (Site.applySitePalette) Site.applySitePalette(colors);
        else Site.applyAvatarPalette(document.documentElement, colors);
      }
    }
  }

  function renderAvatarPreview(url) {
    if (url) avatarImg.src = url;
    else avatarImg.removeAttribute('src');
  }

  function renderProfileForm(profile) {
    bioInput.value = profile.bio || '';
    tiktokInput.value = (profile.links && profile.links.tiktok) || '';
    steamInput.value = (profile.links && profile.links.steam) || '';
    renderAvatarPreview(profile.avatar);
    applyPreviewPalette(profile.avatarColors);
  }

  function clearAvatarChoice() {
    if (state.avatarPreviewUrl) {
      URL.revokeObjectURL(state.avatarPreviewUrl);
      state.avatarPreviewUrl = '';
    }
    state.avatarBlob = null;
  }

  // Старый профиль без avatarColors: считаем палитру по текущей аватарке,
  // чтобы кольцо и свечение в админке сразу совпали с главной.
  function computeCurrentAvatarPalette() {
    if (!window.Site || !Site.colorsFromImage) return;
    const req = ++paletteReq;
    const read = () => {
      Site.colorsFromImage(avatarImg).then((colors) => {
        if (req !== paletteReq || !colors || !colors.length) return;
        state.avatarColors = colors;
        applyPreviewPalette(colors);
      }).catch(() => {});
    };
    if (avatarImg.complete && avatarImg.naturalWidth) read();
    else avatarImg.addEventListener('load', read, { once: true });
  }

  async function refreshProfile() {
    const data = await fetchProfileFile();
    state.profile = data.profile;
    state.profileSha = data.sha;
    clearAvatarChoice();
    paletteReq++;
    state.avatarColors = data.profile.avatarColors.length ? data.profile.avatarColors.slice() : null;
    avatarInput.value = '';
    renderProfileForm(data.profile);
    if (!state.avatarColors) computeCurrentAvatarPalette();
  }

  // ---------- Обрезка аватарки (перетаскивание, масштаб, поворот) ----------
  function cropCoverScale(c) {
    const rad = c.rotation * Math.PI / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const w = c.imgW * cos + c.imgH * sin;
    const h = c.imgW * sin + c.imgH * cos;
    return Math.max(c.size / w, c.size / h);
  }

  function clampCropOffsets(c) {
    const rad = c.rotation * Math.PI / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const scale = c.baseScale * c.zoom;
    const w = (c.imgW * cos + c.imgH * sin) * scale;
    const h = (c.imgW * sin + c.imgH * cos) * scale;
    const maxX = Math.max(0, (w - c.size) / 2);
    const maxY = Math.max(0, (h - c.size) / 2);
    c.offsetX = Math.max(-maxX, Math.min(maxX, c.offsetX));
    c.offsetY = Math.max(-maxY, Math.min(maxY, c.offsetY));
  }

  function setCropZoomLabel(zoom) {
    if (cropZoomLabel) cropZoomLabel.textContent = Math.round(zoom * 100) + '%';
  }

  function renderCrop() {
    const c = state.crop;
    if (!c || !cropCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.max(1, Math.round(c.size * dpr));
    if (cropCanvas.width !== px || cropCanvas.height !== px) {
      cropCanvas.width = px;
      cropCanvas.height = px;
    }
    const ctx = cropCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, px, px);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    ctx.save();
    ctx.translate(c.size / 2 + c.offsetX, c.size / 2 + c.offsetY);
    ctx.rotate(c.rotation * Math.PI / 180);
    const scale = c.baseScale * c.zoom;
    ctx.scale(scale, scale);
    ctx.drawImage(c.img, -c.imgW / 2, -c.imgH / 2, c.imgW, c.imgH);
    ctx.restore();
  }

  function setCropZoom(value, clientX, clientY) {
    const c = state.crop;
    if (!c) return;
    const next = Math.max(1, Math.min(4, value));
    if (Math.abs(next - c.zoom) < 0.0001) return;
    const ratio = next / c.zoom;
    let ax = 0, ay = 0;
    if (typeof clientX === 'number' && typeof clientY === 'number' && cropStage) {
      const rect = cropStage.getBoundingClientRect();
      ax = clientX - rect.left - c.size / 2;
      ay = clientY - rect.top - c.size / 2;
    }
    c.offsetX = ax - (ax - c.offsetX) * ratio;
    c.offsetY = ay - (ay - c.offsetY) * ratio;
    c.zoom = next;
    clampCropOffsets(c);
    if (cropZoom) cropZoom.value = String(next);
    setCropZoomLabel(next);
    renderCrop();
  }

  function resetCrop() {
    const c = state.crop;
    if (!c) return;
    c.rotation = 0;
    c.zoom = 1;
    c.offsetX = 0;
    c.offsetY = 0;
    c.baseScale = cropCoverScale(c);
    if (cropZoom) cropZoom.value = '1';
    setCropZoomLabel(1);
    renderCrop();
  }

  function rotateCrop() {
    const c = state.crop;
    if (!c) return;
    c.rotation = (c.rotation + 90) % 360;
    c.zoom = 1;
    c.offsetX = 0;
    c.offsetY = 0;
    c.baseScale = cropCoverScale(c);
    if (cropZoom) cropZoom.value = '1';
    setCropZoomLabel(1);
    renderCrop();
  }

  function closeCrop(applied) {
    const c = state.crop;
    if (c && c.img && c.img.close) {
      try { c.img.close(); } catch (e) { /* уже закрыт */ }
    }
    state.crop = null;
    document.body.classList.remove('crop-open');
    if (cropDialog && cropDialog.open) cropDialog.close();
    else if (cropDialog) cropDialog.removeAttribute('open');
    if (!applied) {
      avatarInput.value = '';
      if (cropMsg) setMsg(cropMsg, '');
      renderAvatarPreview(state.avatarPreviewUrl || (state.profile && state.profile.avatar));
      applyPreviewPalette(state.avatarColors || (state.profile && state.profile.avatarColors));
    }
  }

  function openCrop(img) {
    if (!cropDialog || !cropStage || !cropCanvas) return;
    if (state.crop && state.crop.img && state.crop.img !== img && state.crop.img.close) {
      try { state.crop.img.close(); } catch (e) { /* уже закрыт */ }
    }
    state.crop = {
      img: img,
      imgW: img.width || img.naturalWidth,
      imgH: img.height || img.naturalHeight,
      size: 320,
      baseScale: 1,
      zoom: 1,
      rotation: 0,
      offsetX: 0,
      offsetY: 0,
      drag: null
    };
    if (cropMsg) setMsg(cropMsg, '');
    if (cropZoom) cropZoom.value = '1';
    setCropZoomLabel(1);
    if (!cropDialog.open) {
      document.body.classList.add('crop-open');
      if (typeof cropDialog.showModal === 'function') cropDialog.showModal();
      else cropDialog.setAttribute('open', '');
    }
    requestAnimationFrame(() => {
      const c = state.crop;
      if (!c) return;
      const rect = cropStage.getBoundingClientRect();
      const size = Math.min(rect.width, rect.height);
      c.size = size > 0 ? size : 320;
      c.baseScale = cropCoverScale(c);
      clampCropOffsets(c);
      renderCrop();
    });
  }

  async function applyCrop() {
    const c = state.crop;
    if (!c || state.busy) return;
    if (cropApplyBtn) cropApplyBtn.disabled = true;
    if (cropMsg) setMsg(cropMsg, 'Готовлю аватарку…');
    try {
      const out = document.createElement('canvas');
      out.width = out.height = 1024;
      const ctx = out.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      const scale = (1024 / c.size) * c.baseScale * c.zoom;
      ctx.translate(512, 512);
      ctx.rotate(c.rotation * Math.PI / 180);
      ctx.scale(scale, scale);
      ctx.drawImage(c.img, -c.imgW / 2, -c.imgH / 2, c.imgW, c.imgH);
      const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/webp', 0.9));
      if (!blob) throw new Error('Браузер не смог сжать картинку в WebP');
      const colors = window.Site && Site.colorsFromCanvas ? Site.colorsFromCanvas(out) : null;
      clearAvatarChoice();
      state.avatarBlob = blob;
      state.avatarPreviewUrl = URL.createObjectURL(blob);
      state.avatarColors = colors;
      paletteReq++;
      renderAvatarPreview(state.avatarPreviewUrl);
      applyPreviewPalette(colors);
      closeCrop(true);
      setMsg(profileMsg, 'Аватарка обрезана (' + fmtSize(blob.size) + '). Нажми «Сохранить профиль».');
    } catch (err) {
      if (cropMsg) setMsg(cropMsg, (err && err.message) || 'Не удалось подготовить аватарку', 'error');
    } finally {
      if (cropApplyBtn) cropApplyBtn.disabled = false;
    }
  }

  async function onAvatarChange() {
    const file = avatarInput.files && avatarInput.files[0];
    setMsg(profileMsg, '');
    if (!file) return;
    const isImage = file.type.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif|avif)$/i.test(file.name);
    if (!isImage) {
      setMsg(profileMsg, 'Нужна картинка: jpg, png, webp, gif или avif.', 'error');
      avatarInput.value = '';
      return;
    }
    try {
      const img = await loadImage(file);
      openCrop(img);
    } catch (err) {
      avatarInput.value = '';
      setMsg(profileMsg, 'Не удалось открыть картинку. Попробуй другое фото.', 'error');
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

    if (demo) {
      state.profile = { bio, links: { tiktok, steam }, avatar: state.profile.avatar, avatarColors: state.avatarColors };
      if (state.avatarBlob) {
        const path = cfg.mediaDir + '/demo-avatar.webp';
        if (sessionFiles.has(path)) URL.revokeObjectURL(sessionFiles.get(path));
        sessionFiles.set(path, URL.createObjectURL(state.avatarBlob));
        state.profile.avatar = sessionFiles.get(path);
        clearAvatarChoice();
        renderProfileForm(state.profile);
      }
      setMsg(profileMsg, savedText('Профиль обновлён.'), 'ok');
      return;
    }
    lock(true);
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

      let colors = (state.avatarColors && state.avatarColors.length)
        ? state.avatarColors
        : currentProfile.avatarColors;
      if ((!colors || !colors.length) && window.Site && Site.colorsFromImage) {
        try { colors = await Site.colorsFromImage(avatarImg); } catch (e) { colors = null; }
      }

      const profile = {
        bio: bio,
        avatar: avatarPath,
        links: { tiktok: tiktok, steam: steam }
      };
      if (colors && colors.length) profile.avatarColors = colors;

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
      state.avatarColors = data.profile.avatarColors.length ? data.profile.avatarColors.slice() : null;
      paletteReq++;
      clearAvatarChoice();
      avatarInput.value = '';
      renderProfileForm(data.profile);
      if (!state.avatarColors) computeCurrentAvatarPalette();
      setMsg(profileMsg, 'Готово! Профиль обновлён. На сайте изменения появятся после обновления GitHub Pages (~1 минута).', 'ok');
    } catch (err) {
      setMsg(profileMsg, friendlyError(err), 'error');
    } finally {
      lock(false);
      profileSaveBtn.disabled = false;
    }
  }

  async function publish() {
    if (state.busy) return;
    if (state.processingMedia || state.posterBusy) {
      setMsg(postMsg, 'Дождись окончания обработки медиа и обложки.', 'error');
      return;
    }

    const title = $('f-title').value.trim();
    const category = $('f-category').value;
    const type = typeSelect.value;
    const url = urlInput.value.trim();
    const description = $('f-desc').value.trim();
    const tags = $('f-tags').value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 8);
    const featured = $('f-featured').checked;
    const external = $('f-external').value.trim();
    const editing = state.editing;
    const keep = editing && !state.mediaBlob && (!url || url === editing.src);

    if (!title) { setMsg(postMsg, 'Введи заголовок.', 'error'); $('f-title').focus(); return; }
    if (!keep && !state.mediaBlob && !url) { setMsg(postMsg, 'Выбери файл или вставь ссылку на медиа.', 'error'); return; }
    if (keep && type !== editing.type) { setMsg(postMsg, 'Для смены типа укажи новый файл или ссылку.', 'error'); return; }
    if (url && !/^https?:\/\//i.test(url)) { setMsg(postMsg, 'Ссылка на медиа должна начинаться с http:// или https://', 'error'); return; }
    if (external && !/^https?:\/\//i.test(external)) { setMsg(postMsg, 'Ссылка на оригинал должна начинаться с http:// или https://', 'error'); return; }

    lock(true);
    publishBtn.disabled = true;

    try {
      const stamp = Date.now().toString(36) + '-' + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
      const slug = slugify(title) || 'post';
      const baseName = slug + '-' + stamp;
      const uploads = [];
      let mediaPath = keep ? editing.src : url;
      let posterPath = type === 'video' ? state.posterPath || (keep ? editing.poster : '') || '' : '';
      let originalPath = keep ? editing.originalSrc || '' : '';
      if (state.mediaBlob) {
        mediaPath = cfg.mediaDir + '/' + baseName + state.mediaExt;
        uploads.push([mediaPath, state.mediaBlob]);
        if (state.originalBlob) {
          originalPath = cfg.mediaDir + '/' + baseName + '-original' + state.originalExt;
          uploads.push([originalPath, state.originalBlob]);
        }
      }
      if (type === 'video' && state.posterBlob) {
        posterPath = cfg.mediaDir + '/' + baseName + '-poster.webp';
        uploads.push([posterPath, state.posterBlob]);
      }

      const post = {
        ...editing,
        id: editing?.id || baseName,
        title: title,
        description: description,
        category: category,
        type: type,
        src: mediaPath,
        poster: posterPath,
        originalSrc: originalPath,
        tags: tags,
        date: $('f-date').value,
        featured: featured,
        external: external
      };

      const posts = editing ? state.posts.map(p => p.id === post.id ? post : p) : [post, ...state.posts];
      setMsg(postMsg, 'Сохраняю пост и медиа…');
      await saveList('posts', state.posts, posts, uploads, (editing ? 'edit post: ' : 'post: ') + title);
      state.posts = posts;
      resetForm();
      setMsg(postMsg, savedText(editing ? 'Пост обновлён.' : 'Пост добавлен.'), 'ok');
    } catch (err) {
      setMsg(postMsg, friendlyError(err), 'error');
    } finally {
      lock(false);
      publishBtn.disabled = false;
    }
  }

  async function removePost(post) {
    if (state.busy) return;
    if (!window.confirm('Удалить пост «' + (post.title || 'Без названия') + '» и его неиспользуемые файлы?')) return;
    lock(true);
    try {
      setMsg(postsMsg, 'Удаляю пост…');
      const posts = state.posts.filter((p) => p.id !== post.id);
      await saveList('posts', state.posts, posts, [], 'delete post: ' + (post.title || post.id));
      state.posts = posts;
      if (state.editing?.id === post.id) resetForm();
      else renderAdminPosts();
      setMsg(postsMsg, savedText('Пост удалён.'), 'ok');
    } catch (err) {
      setMsg(postsMsg, friendlyError(err), 'error');
    } finally {
      lock(false);
    }
  }

  // ---------- Вход и запуск ----------
  async function enterApp() {
    let repo;
    try {
      repo = demo ? { full_name: 'Локальная копия' } : await fetchRepo();
    } catch (err) {
      if (err.status === 401) throw new Error('Токен не подошёл (401). Проверь, что скопировал его целиком.');
      if (err.status === 404) throw new Error('Репозиторий ' + cfg.owner + '/' + cfg.repo + ' не найден или токен не имеет к нему доступа (404).');
      throw err;
    }
    repoLabel.textContent = repo.full_name || (cfg.owner + '/' + cfg.repo);
    branchLabel.textContent = demo ? 'Без GitHub · до перезагрузки' : 'Публикация в ' + cfg.branch;
    if (demo) logoutBtn.textContent = 'Сбросить';
    await Promise.all([refreshPosts(), refreshProfile(), music.load()]);
    show(loginEl, false);
    show(appEl, true);
  }

  async function boot() {
    show($('demo-link'), local);
    if (demo) {
      show(loginEl, false);
      try { await enterApp(); }
      catch (err) {
        show(loginEl, true);
        show(tokenForm, false);
        $('admin-login').querySelector('.muted').textContent = friendlyError(err);
      }
      return;
    }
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
    if (state.busy) return;
    if (demo) { location.reload(); return; }
    if (cropDialog && cropDialog.open) closeCrop(false);
    cancelMediaJob();
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    state.posts = [];
    resetForm();
    music.clear();
    for (const url of sessionFiles.values()) URL.revokeObjectURL(url);
    sessionFiles.clear();
    state.avatarColors = null;
    paletteReq++;
    clearAvatarChoice();
    show(appEl, false);
    show(loginEl, true);
    setMsg(postMsg, '');
    setMsg(profileMsg, '');
    setMsg(loginMsg, 'Ты вышел. Токен удалён из этого браузера.');
  });

  avatarInput.addEventListener('change', onAvatarChange);
  if (avatarBtn) avatarBtn.addEventListener('click', () => avatarInput.click());

  // Управление окном обрезки аватарки: перетаскивание, колесо, клавиши.
  if (cropStage) {
    const endDrag = (e) => {
      const c = state.crop;
      if (!c || !c.drag) return;
      if (e && e.pointerId !== undefined && c.drag.id !== e.pointerId) return;
      c.drag = null;
      cropStage.classList.remove('is-dragging');
      if (e && cropStage.hasPointerCapture && cropStage.hasPointerCapture(e.pointerId)) {
        try { cropStage.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
    };
    cropStage.addEventListener('pointerdown', (e) => {
      const c = state.crop;
      if (!c) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      c.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: c.offsetX, oy: c.offsetY };
      cropStage.classList.add('is-dragging');
      if (cropStage.focus) cropStage.focus({ preventScroll: true });
      try { cropStage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    cropStage.addEventListener('pointermove', (e) => {
      const c = state.crop;
      if (!c || !c.drag || c.drag.id !== e.pointerId) return;
      c.offsetX = c.drag.ox + (e.clientX - c.drag.x);
      c.offsetY = c.drag.oy + (e.clientY - c.drag.y);
      clampCropOffsets(c);
      renderCrop();
    });
    cropStage.addEventListener('pointerup', endDrag);
    cropStage.addEventListener('pointercancel', endDrag);
    cropStage.addEventListener('wheel', (e) => {
      const c = state.crop;
      if (!c) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      setCropZoom(c.zoom * factor, e.clientX, e.clientY);
    }, { passive: false });
    cropStage.addEventListener('dblclick', resetCrop);
    cropStage.addEventListener('keydown', (e) => {
      const c = state.crop;
      if (!c) return;
      const step = e.shiftKey ? 24 : 6;
      let used = true;
      if (e.key === 'ArrowLeft') c.offsetX -= step;
      else if (e.key === 'ArrowRight') c.offsetX += step;
      else if (e.key === 'ArrowUp') c.offsetY -= step;
      else if (e.key === 'ArrowDown') c.offsetY += step;
      else if (e.key === '+' || e.key === '=') setCropZoom(c.zoom + 0.1);
      else if (e.key === '-' || e.key === '_') setCropZoom(c.zoom - 0.1);
      else used = false;
      if (!used) return;
      e.preventDefault();
      clampCropOffsets(c);
      renderCrop();
    });
  }
  if (cropZoom) cropZoom.addEventListener('input', () => setCropZoom(parseFloat(cropZoom.value)));
  if (cropRotateBtn) cropRotateBtn.addEventListener('click', rotateCrop);
  if (cropResetBtn) cropResetBtn.addEventListener('click', resetCrop);
  if (cropApplyBtn) cropApplyBtn.addEventListener('click', applyCrop);
  if (cropCancelBtn) cropCancelBtn.addEventListener('click', () => closeCrop(false));
  if (cropCloseBtn) cropCloseBtn.addEventListener('click', () => closeCrop(false));
  if (cropDialog) {
    cropDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeCrop(false);
    });
    cropDialog.addEventListener('close', () => {
      document.body.classList.remove('crop-open');
      if (state.crop) closeCrop(false);
    });
  }

  profileForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveProfile();
  });

  for (const button of document.querySelectorAll('.admin-tabs button')) {
    button.addEventListener('click', () => {
      document.querySelectorAll('.admin-tabs button').forEach(tab => {
        tab.setAttribute('aria-pressed', String(tab === button));
        show($(tab.getAttribute('aria-controls')), tab === button);
      });
      if ($('music-panel').hidden) $('track-preview').pause();
      if ($('posts-panel').hidden) previewEl.querySelector('video')?.pause();
    });
  }
  fileInput.addEventListener('change', () => onFileChange());
  compress.addEventListener('change', () => {
    if (fileInput.files[0]) onFileChange(true);
    else updateOptions();
  });
  $('poster-frame').addEventListener('click', () => choosePoster('frame'));
  $('poster-auto').addEventListener('click', () => choosePoster('auto'));
  $('poster-upload').addEventListener('click', () => posterInput.click());
  $('poster-restore').addEventListener('click', () => {
    posterJob++;
    state.posterBusy = false;
    setPoster(null, state.editing.poster, 'Текущая обложка');
  });
  posterInput.addEventListener('change', () => {
    if (posterInput.files[0]) choosePoster('image', posterInput.files[0]);
    posterInput.value = '';
  });
  $('post-cancel').addEventListener('click', () => resetForm());
  for (const id of ['f-title', 'f-category', 'f-date']) $(id).addEventListener('input', updateCard);
  typeSelect.addEventListener('change', () => {
    const url = urlInput.value.trim();
    if (state.editing && (!url || url === state.editing.src) && typeSelect.value !== state.editing.type) {
      clearMedia();
      setMsg(postMsg, 'Выбери файл или укажи ссылку для нового типа медиа.');
      return;
    }
    setMsg(postMsg, '');
    showSource();
  });

  urlInput.addEventListener('input', () => {
    fileInput.value = '';
    clearMedia();
    setMsg(postMsg, '');
  });
  urlInput.addEventListener('change', showSource);

  postForm.addEventListener('submit', (e) => {
    e.preventDefault();
    publish();
  });

  boot();
})();
