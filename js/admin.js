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
    token: localStorage.getItem(TOKEN_KEY) || '',
    posts: [],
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

  // Возвращает подходящие форматы записи по порядку: MP4 (H.264/AAC),
  // затем MP4 с кодеками браузера по умолчанию и WebM (VP9/VP8 + Opus).
  // isTypeSupported не гарантирует, что энкодер реально запустится, поэтому
  // compressVideo перебирает список до первого успешно записанного файла.
  function videoRecorderCandidates(withAudio) {
    if (!window.MediaRecorder || typeof window.MediaRecorder.isTypeSupported !== 'function') return [];
    const list = withAudio
      ? [
          'video/mp4;codecs=avc1.640028,mp4a.40.2',
          'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          'video/mp4',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8,opus',
          'video/webm'
        ]
      : [
          'video/mp4;codecs=avc1.640028',
          'video/mp4;codecs=avc1.42E01E',
          'video/mp4',
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm'
        ];
    const out = [];
    for (let i = 0; i < list.length; i++) {
      try {
        if (window.MediaRecorder.isTypeSupported(list[i])) {
          out.push({ type: list[i], ext: list[i].indexOf('video/mp4') === 0 ? '.mp4' : '.webm' });
        }
      } catch (e) { /* пробуем следующий */ }
    }
    return out;
  }

  // Перекодирует видео в реальном времени через canvas + MediaRecorder.
  // Перебирает поддерживаемые форматы: если первый (MP4 H.264/AAC) не запускается
  // в конкретной сборке браузера, пробует следующий (MP4/WebM). Каждая попытка
  // идёт на свежем <video>, чтобы звук и позиция с начала были корректными.
  // job.cancel() прерывает сжатие; при отмене промис резолвится в null.
  function compressVideo(file, job, onProgress) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      let finished = false;
      let cleanupActive = null;

      const done = (err, result) => {
        if (finished) return;
        finished = true;
        if (cleanupActive) {
          try { cleanupActive(); } catch (e) { /* ignore */ }
          cleanupActive = null;
        }
        if (job && job.timeout) {
          clearTimeout(job.timeout);
          job.timeout = null;
        }
        URL.revokeObjectURL(url);
        if (job && job.cancelled) resolve(null);
        else if (err) reject(err);
        else resolve(result);
      };

      if (job) job.cancel = () => done(null, null);

      const runAttempt = (index) => new Promise((attemptResolve) => {
        let attemptDone = false;
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.setAttribute('playsinline', '');
        video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';
        document.body.appendChild(video);

        let canvas = null;
        let ctx = null;
        let frameStream = null;
        let rec = null;
        let raf = 0;
        let progressTimer = 0;
        let endTimer = 0;
        let guardTimer = 0;
        const sourceStreams = [];

        const cleanupAttempt = () => {
          if (raf) cancelAnimationFrame(raf);
          raf = 0;
          if (progressTimer) clearInterval(progressTimer);
          progressTimer = 0;
          if (endTimer) clearTimeout(endTimer);
          endTimer = 0;
          if (guardTimer) clearTimeout(guardTimer);
          guardTimer = 0;
          if (job && job.timeout) {
            clearTimeout(job.timeout);
            job.timeout = null;
          }
          try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (e) { /* ignore */ }
          rec = null;
          for (let i = 0; i < sourceStreams.length; i++) {
            try { sourceStreams[i].getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
          }
          if (frameStream) {
            try { frameStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
            frameStream = null;
          }
          try { video.pause(); } catch (e) { /* ignore */ }
          video.removeAttribute('src');
          try { video.load(); } catch (e) { /* ignore */ }
          if (video.parentNode) video.parentNode.removeChild(video);
          if (cleanupActive === cleanupAttempt) cleanupActive = null;
        };
        cleanupActive = cleanupAttempt;

        const settle = (res) => {
          if (attemptDone) return;
          attemptDone = true;
          cleanupAttempt();
          attemptResolve(res);
        };

        video.addEventListener('error', () => {
          settle({ ok: false, fatal: true, err: new Error('Браузер не смог открыть видео для сжатия') });
        }, { once: true });

        video.addEventListener('loadedmetadata', async () => {
          if (attemptDone || finished) return;
          try {
            const vw = video.videoWidth;
            const vh = video.videoHeight;
            if (!vw || !vh) throw new Error('Не удалось определить размеры видео');
            const scale = Math.min(1, 1280 / Math.max(vw, vh));
            const W = Math.max(2, Math.round((vw * scale) / 2) * 2);
            const H = Math.max(2, Math.round((vh * scale) / 2) * 2);
            canvas = document.createElement('canvas');
            canvas.width = W;
            canvas.height = H;
            ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Canvas 2D недоступен');

            // Звук берём из исходного файла: captureStream отдаёт аудиодорожку
            // даже у muted-видео (а muted нужен, чтобы play() не ждал жеста).
            const audioTracks = [];
            try {
              const capture = typeof video.captureStream === 'function' ? video.captureStream()
                : (typeof video.mozCaptureStream === 'function' ? video.mozCaptureStream() : null);
              if (capture) {
                sourceStreams.push(capture);
                capture.getAudioTracks().forEach((t) => audioTracks.push(t));
                capture.getVideoTracks().forEach((t) => t.stop());
              }
            } catch (e) { /* без звука */ }

            const candidates = videoRecorderCandidates(audioTracks.length > 0);
            if (!candidates.length) throw new Error('Браузер не поддерживает сжатие видео');
            if (index >= candidates.length) {
              settle({ ok: false, exhausted: true, err: new Error('Не удалось сжать видео') });
              return;
            }
            const cand = candidates[index];
            const bits = Math.round(Math.max(900000, Math.min(3200000, W * H * 2.8)));

            // Ждём первый кадр, чтобы не записать чёрное начало.
            if (video.readyState < 2) {
              await new Promise((res) => {
                let waitDone = false;
                const fin = () => {
                  if (waitDone) return;
                  waitDone = true;
                  clearTimeout(to);
                  video.removeEventListener('loadeddata', fin);
                  video.removeEventListener('error', fin);
                  res();
                };
                const to = setTimeout(fin, 1500);
                video.addEventListener('loadeddata', fin, { once: true });
                video.addEventListener('error', fin, { once: true });
              });
            }
            if (attemptDone || finished) return;

            const draw = () => {
              if (attemptDone || finished || !ctx || video.readyState < 2) return;
              try { ctx.drawImage(video, 0, 0, W, H); } catch (e) { /* кадр ещё не готов */ }
            };
            draw();

            frameStream = canvas.captureStream(30);
            const videoTrack = frameStream.getVideoTracks()[0];
            if (!videoTrack) throw new Error('Не удалось захватить кадры видео');
            const mixed = new MediaStream([videoTrack].concat(audioTracks));

            const chunks = [];
            let recErr = null;
            let drawingStopped = false;
            let settledAttempt = false;

            let r;
            try {
              r = new MediaRecorder(mixed, {
                mimeType: cand.type,
                videoBitsPerSecond: bits,
                audioBitsPerSecond: 128000
              });
            } catch (e) {
              // Формат не подошёл в этой сборке браузера — пробуем следующий.
              settle({ ok: false, err: e || new Error('Ошибка записи видео'), candidatesCount: candidates.length });
              return;
            }
            rec = r;

            const drawLoop = () => {
              if (attemptDone || finished || drawingStopped) return;
              draw();
              raf = requestAnimationFrame(drawLoop);
            };

            const finalize = (err, blob) => {
              if (finished || settledAttempt || attemptDone) return;
              settledAttempt = true;
              if (raf) cancelAnimationFrame(raf);
              raf = 0;
              if (progressTimer) clearInterval(progressTimer);
              progressTimer = 0;
              if (endTimer) clearTimeout(endTimer);
              endTimer = 0;
              if (guardTimer) clearTimeout(guardTimer);
              guardTimer = 0;
              if (job && job.timeout) {
                clearTimeout(job.timeout);
                job.timeout = null;
              }
              if (!err && blob && blob.size) {
                settle({ ok: true, blob: blob, ext: cand.ext, width: W, height: H });
              } else {
                settle({ ok: false, err: err || new Error('Получился пустой файл'), candidatesCount: candidates.length });
              }
            };

            // Завершение попытки — строго по событию stop: перед ним MediaRecorder
            // отдаёт последний dataavailable, иначе файл обрежется и потеряет звук.
            const flushAndStop = () => {
              try { if (r.state !== 'inactive') r.stop(); } catch (e) { recErr = recErr || e; }
              if (!guardTimer) {
                guardTimer = setTimeout(() => {
                  guardTimer = 0;
                  if (finished || settledAttempt || attemptDone) return;
                  if (recErr) {
                    finalize(recErr, null);
                  } else {
                    const blob = new Blob(chunks, { type: cand.type.split(';')[0] });
                    finalize(blob.size ? null : new Error('Получился пустой файл'), blob);
                  }
                }, 2000);
              }
            };

            r.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
            r.onerror = (e) => {
              if (finished || settledAttempt || attemptDone) return;
              recErr = (e && e.error) ? e.error : new Error('Ошибка записи видео');
              flushAndStop();
            };
            r.addEventListener('stop', () => {
              if (finished || settledAttempt || attemptDone) return;
              if (recErr) { finalize(recErr, null); return; }
              const blob = new Blob(chunks, { type: cand.type.split(';')[0] });
              finalize(blob.size ? null : new Error('Получился пустой файл'), blob);
            }, { once: true });

            // Запускаем запись и сразу воспроизведение: MediaRecorder начинает
            // отдавать данные, как только в canvas пойдут кадры (кадры рисует drawLoop).
            draw();
            try {
              r.start(1000);
            } catch (e) {
              recErr = e;
            }
            if (recErr) { finalize(recErr, null); return; }
            drawLoop();

            try {
              await video.play();
            } catch (e) {
              finalize(new Error('Не удалось запустить видео для сжатия'), null);
              return;
            }
            if (attemptDone || finished || recErr || settledAttempt) return;

            if (onProgress) onProgress(0);
            const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            progressTimer = setInterval(() => {
              if (finished || settledAttempt || attemptDone || !onProgress) return;
              const p = duration > 0 ? Math.min(0.99, (video.currentTime || 0) / duration) : 0;
              onProgress(p);
            }, 250);
            if (job) {
              job.timeout = setTimeout(() => {
                recErr = new Error('Сжатие видео заняло слишком много времени');
                finalize(recErr, null);
              }, (duration > 0 ? duration + 20 : 600) * 1000);
            }

            video.addEventListener('ended', () => {
              if (finished || settledAttempt || attemptDone) return;
              drawingStopped = true;
              draw();
              // Даём MediaRecorder дописать последние кадры и звук.
              endTimer = setTimeout(() => {
                endTimer = 0;
                if (finished || settledAttempt || attemptDone) return;
                flushAndStop();
              }, 220);
            }, { once: true });
          } catch (err) {
            settle({ ok: false, fatal: true, err: err });
          }
        }, { once: true });

        video.src = url;
      });

      (async () => {
        let lastErr = null;
        let candidatesCount = 0;
        for (let index = 0; index < 12; index++) {
          if (finished) return;
          const res = await runAttempt(index);
          if (finished) return;
          if (res.ok) {
            done(null, { blob: res.blob, ext: res.ext, width: res.width, height: res.height });
            return;
          }
          if (res.err) lastErr = res.err;
          if (res.candidatesCount) candidatesCount = res.candidatesCount;
          if (res.fatal || res.exhausted) break;
          if (candidatesCount && index + 1 >= candidatesCount) break;
        }
        done(lastErr || new Error('Не удалось сжать видео'));
      })();
    });
  }

  let mediaJobId = 0;

  function cancelMediaJob() {
    mediaJobId++;
    state.processingMedia = false;
    const cancel = state.videoCancel;
    state.videoCancel = null;
    if (cancel) {
      try { cancel(); } catch (e) { /* ignore */ }
    }
  }

  async function onFileChange() {
    cancelMediaJob();
    const jobId = mediaJobId;
    const file = fileInput.files && fileInput.files[0];
    resetPreview();
    state.mediaBlob = null;
    state.mediaExt = '';
    state.posterBlob = null;
    state.originalBlob = null;
    state.originalExt = '';
    state.processingMedia = false;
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
        if (jobId !== mediaJobId) return;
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
        const m = /\.([a-z0-9]+)$/i.exec(file.name);
        let originalExt = (m ? m[1] : 'mp4').toLowerCase();
        if (originalExt === 'm4v') originalExt = 'mp4';
        if (originalExt === 'jpeg') originalExt = 'jpg';
        originalExt = '.' + originalExt;

        state.processingMedia = true;
        const job = { cancelled: false, cancel: null, timeout: null };
        state.videoCancel = () => {
          job.cancelled = true;
          if (job.cancel) job.cancel();
        };
        setMsg(postMsg, 'Готовлю видео и обложку…');
        const posterPromise = makeVideoPoster(file).catch(() => null);
        let compressed = null;
        try {
          compressed = await compressVideo(file, job, (p) => {
            if (job.cancelled || jobId !== mediaJobId) return;
            setMsg(postMsg, 'Сжимаю видео как в TikTok… ' + Math.round(p * 100) + '% (не переключай вкладку)');
          });
        } catch (err) {
          compressed = null;
        }
        if (job.cancelled || jobId !== mediaJobId) return;
        const poster = await posterPromise;
        if (job.cancelled || jobId !== mediaJobId) return;
        state.videoCancel = null;
        state.processingMedia = false;
        state.posterBlob = poster;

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
          note = 'Видео ' + fmtSize(file.size) + ' · сжатие не дало выигрыша — загрузится оригинал';
        }
        note += poster
          ? ' · обложка ' + fmtSize(poster.size) + ' сгенерирована автоматически'
          : ' · обложку сделать не вышло, карточка будет с градиентом';
        showPreview(state.mediaBlob, 'video', note);
        setMsg(postMsg, '');
      }
    } catch (err) {
      if (jobId !== mediaJobId) return;
      state.processingMedia = false;
      state.videoCancel = null;
      state.mediaBlob = null;
      state.posterBlob = null;
      state.originalBlob = null;
      state.originalExt = '';
      resetPreview();
      setMsg(postMsg, (err && err.message) || 'Не удалось обработать файл', 'error');
      fileInput.value = '';
    }
  }

  function resetForm() {
    cancelMediaJob();
    postForm.reset();
    fileInput.value = '';
    state.mediaBlob = null;
    state.posterBlob = null;
    state.mediaExt = '';
    state.originalBlob = null;
    state.originalExt = '';
    state.processingMedia = false;
    state.videoCancel = null;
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
      state.busy = false;
      profileSaveBtn.disabled = false;
    }
  }

  async function publish() {
    if (state.busy) return;
    if (state.processingMedia) {
      setMsg(postMsg, 'Видео ещё сжимается — дождись окончания (или вставь ссылку, чтобы отменить сжатие).', 'error');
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
      let originalPath = '';

      if (state.mediaBlob) {
        mediaPath = cfg.mediaDir + '/' + baseName + state.mediaExt;
        setMsg(postMsg, 'Загружаю медиа (' + fmtSize(state.mediaBlob.size) + ')…');
        await putFile(mediaPath, await blobToB64(state.mediaBlob), 'media: ' + title);

        if (state.posterBlob) {
          posterPath = cfg.mediaDir + '/' + baseName + '-poster.webp';
          setMsg(postMsg, 'Загружаю обложку…');
          await putFile(posterPath, await blobToB64(state.posterBlob), 'poster: ' + title);
        }

        // Оригинал храним отдельным файлом: плеер сначала играет сжатый src,
        // а кнопка «Оригинал» переключает на полное качество.
        if (state.originalBlob) {
          originalPath = cfg.mediaDir + '/' + baseName + '-original' + state.originalExt;
          setMsg(postMsg, 'Загружаю оригинал (' + fmtSize(state.originalBlob.size) + ')…');
          await putFile(originalPath, await blobToB64(state.originalBlob), 'original: ' + title);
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
        originalSrc: originalPath,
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
      const stillUsed = (p) => posts.some((x) => x.src === p || x.poster === p || x.originalSrc === p);
      const prefix = cfg.mediaDir + '/';
      const toDelete = [post.src, post.poster, post.originalSrc].filter((p) => p && p.indexOf(prefix) === 0 && !stillUsed(p));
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
    if (cropDialog && cropDialog.open) closeCrop(false);
    cancelMediaJob();
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    state.posts = [];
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

  fileInput.addEventListener('change', onFileChange);

  urlInput.addEventListener('input', () => {
    if (urlInput.value.trim()) {
      const wasProcessing = state.processingMedia;
      cancelMediaJob();
      fileInput.value = '';
      state.mediaBlob = null;
      state.posterBlob = null;
      state.originalBlob = null;
      state.mediaExt = '';
      state.originalExt = '';
      resetPreview();
      if (wasProcessing) setMsg(postMsg, '');
    }
  });

  postForm.addEventListener('submit', (e) => {
    e.preventDefault();
    publish();
  });

  boot();
})();
