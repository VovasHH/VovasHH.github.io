// Редактор плейлиста. Анализируем только выбранный файл, загружаем его без перекодирования.
(function () {
  'use strict';

  // BS.1770 при 48 кГц: две секции K-взвешивания, окна 400 мс с шагом
  // 100 мс, абсолютный и относительный пороги. Для пика оцениваем также
  // три промежуточные точки кубической интерполяцией (приближение true peak).
  async function measure(file, current, progress) {
    const ctx = new OfflineAudioContext(2, 1, 48000);
    const audio = await ctx.decodeAudioData(await file.arrayBuffer());
    if (!current()) return;
    if (audio.numberOfChannels > 2) throw new Error('Для анализа выбери моно или стерео.');
    const step = 4800;
    const energy = new Float64Array(Math.max(4, Math.ceil(audio.length / step)));
    let peak = 0;
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      let a = 0, b = 0, c = 0, d = 0;
      for (let block = 0; block < energy.length; block++) {
        const end = Math.min(samples.length, (block + 1) * step);
        let sum = 0;
        for (let i = block * step; i < end; i++) {
          const x = samples[i];
          const y = 1.53512485958697 * x + a;
          a = -2.69169618940638 * x + 1.69065929318241 * y + b;
          b = 1.19839281085285 * x - 0.73248077421585 * y;
          const z = y + c;
          c = -2 * y + 1.99004745483398 * z + d;
          d = y - 0.99007225036621 * z;
          sum += z * z;
          peak = Math.max(peak, Math.abs(x));
          if (i > 0 && i + 2 < samples.length) {
            const l = samples[i - 1], r = samples[i + 1], s = samples[i + 2];
            peak = Math.max(peak, Math.abs((-9*l + 111*x + 29*r - 3*s) / 128),
              Math.abs((-l + 9*x + 9*r - s) / 16), Math.abs((-3*l + 29*x + 111*r - 9*s) / 128));
          }
        }
        energy[block] += sum / step;
        if (block % 160 === 0) {
          progress((channel + block / energy.length) / audio.numberOfChannels);
          await new Promise(resolve => setTimeout(resolve, 0));
          if (!current()) return;
        }
      }
    }
    const windows = [];
    for (let i = 3; i < energy.length; i++) {
      if (i > 3 && (i + 1) * step > audio.length) break;
      windows.push((energy[i] + energy[i-1] + energy[i-2] + energy[i-3]) / 4);
    }
    const meanAbove = threshold => {
      let count = 0, sum = 0;
      for (const value of windows) if (value > threshold) { sum += value; count++; }
      return count ? sum / count : 0;
    };
    const absolute = Math.pow(10, (-70 + 0.691) / 10);
    const mean = meanAbove(Math.max(absolute, meanAbove(absolute) / 10));
    if (!mean || !peak) throw new Error('В файле не найден слышимый звук.');
    return {
      lufs: Number((-0.691 + 10 * Math.log10(mean)).toFixed(1)),
      peak: Number((20 * Math.log10(peak)).toFixed(1))
    };
  }

  function create({ cfg, $, fmtSize, setMsg, friendlyError, slugify, lock, readList,
                    saveList, savedText, mediaUrl, isBusy }) {
    const form = $('track-form'), list = $('admin-tracks'), input = $('t-file');
    const preview = $('track-preview'), save = $('track-save');
    const msg = $('track-msg'), listMsg = $('tracks-msg'), analysis = $('analysis-msg');
    let tracks = [], editing = null, job = 0, objectUrl = '', levels = null;
    let loaded = false, cancelMetadata = null;

    function showLevels(data) {
      setMsg(analysis, data && Number.isFinite(data.lufs) && Number.isFinite(data.peak)
        ? `Громкость ${data.lufs} LUFS · пик ≈ ${data.peak} дБ` : '');
    }

    function clearAudio() {
      job++;
      if (cancelMetadata) cancelMetadata();
      levels = null;
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      preview.hidden = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = '';
      setMsg(analysis, '');
    }

    function reset(track = null) {
      clearAudio();
      form.reset();
      editing = track;
      input.required = !track;
      $('track-heading').textContent = track ? 'Изменить трек' : 'Новый трек';
      $('track-cancel').hidden = !track;
      save.textContent = track ? 'Сохранить изменения' : 'Добавить трек';
      save.disabled = !loaded;
      setMsg(msg, '');
      if (track) {
        $('t-title').value = track.title;
        $('t-artist').value = track.artist;
        $('t-href').value = track.href || '';
        preview.src = mediaUrl(track.url);
        preview.hidden = false;
        showLevels(track);
      }
      render();
    }

    input.addEventListener('change', async () => {
      clearAudio();
      const file = input.files[0];
      setMsg(msg, '');
      if (!file) {
        save.disabled = !loaded;
        if (editing) {
          preview.src = mediaUrl(editing.url);
          preview.hidden = false;
          showLevels(editing);
        }
        return;
      }
      const run = job;
      save.disabled = true;
      try {
        if (!/\.(mp3|flac|m4a|ogg)$/i.test(file.name) || !file.size || file.size > 45 * 1024 * 1024) {
          throw new Error('Выбери MP3, FLAC, M4A или OGG до 45 МБ.');
        }
        if (!$('t-title').value) $('t-title').value = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
        objectUrl = URL.createObjectURL(file);
        preview.src = objectUrl;
        preview.hidden = false;
        setMsg(analysis, 'Читаю аудио · ' + fmtSize(file.size));
        await new Promise((resolve, reject) => {
          const done = () => {
            preview.onloadedmetadata = preview.onerror = cancelMetadata = null;
            clearTimeout(timer);
          };
          const fail = () => { done(); reject(new Error('Браузер не смог открыть аудиофайл.')); };
          const timer = setTimeout(fail, 15000);
          cancelMetadata = fail;
          preview.onloadedmetadata = () => { done(); resolve(); };
          preview.onerror = fail;
        });
        if (run !== job) return;
        if (!Number.isFinite(preview.duration) || preview.duration > 900) {
          throw new Error('Для анализа в браузере нужен трек до 15 минут.');
        }
        const result = await measure(file, () => run === job, p => {
          setMsg(analysis, 'Анализ громкости… ' + Math.round(100 * p) + '%');
        });
        if (run !== job) return;
        levels = result;
        showLevels(levels);
        save.disabled = !loaded;
      } catch (err) {
        if (run !== job) return;
        clearAudio();
        input.value = '';
        save.disabled = !loaded;
        setMsg(analysis, (err.name === 'EncodingError' ? 'Не удалось декодировать аудио.' : err.message)
          + (editing ? ' Сохранён прежний файл.' : ''), 'error');
        if (editing) { preview.src = mediaUrl(editing.url); preview.hidden = false; }
      }
    });

    async function commit(next, uploads, message, target, clearForm) {
      if (isBusy() || !loaded) return;
      lock(true);
      setMsg(msg, '');
      setMsg(listMsg, '');
      setMsg(target, uploads.length ? 'Загружаю аудио…' : 'Сохраняю плейлист…');
      try {
        await saveList('tracks', tracks, next, uploads, message);
        tracks = next;
        if (clearForm) reset();
        else render();
        setMsg(target, savedText('Плейлист обновлён.'), 'ok');
      } catch (err) {
        setMsg(target, friendlyError(err), 'error');
      } finally { lock(false); }
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      const file = input.files[0];
      if (save.disabled || (file && !levels) || (!editing && !file)) return;
      const title = $('t-title').value.trim(), artist = $('t-artist').value.trim();
      const href = $('t-href').value.trim();
      if (!title || !artist) return setMsg(msg, 'Заполни название и исполнителя.', 'error');
      if (href && !/^https:\/\/(?:[\w-]+\.)*tiktok\.com\/\S+$/i.test(href)) {
        return setMsg(msg, 'Нужна ссылка вида https://www.tiktok.com/@автор', 'error');
      }
      const stamp = Date.now().toString(36) + '-' + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
      const name = (slugify(title) || 'track') + '-' + stamp;
      const url = file ? cfg.audioDir + '/' + name + file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : editing.url;
      const entry = {
        ...editing, id: editing?.id || name, title, artist, url, ...levels, href,
        handle: href.match(/\/(@[^/?#]+)/)?.[1] || ''
      };
      const next = editing ? tracks.map(t => t.id === editing.id ? entry : t) : [...tracks, entry];
      commit(next, file ? [[url, file]] : [], 'music: ' + title, msg, true);
    });
    $('track-cancel').addEventListener('click', () => reset());

    function render() {
      list.replaceChildren();
      $('track-count').textContent = tracks.length;
      if (loaded && !tracks.length) {
        const item = document.createElement('li');
        item.className = 'admin-empty';
        item.textContent = 'Плейлист пуст. В симуляции останутся звуки пространства.';
        list.append(item);
      }
      tracks.forEach((track, i) => {
        const row = document.createElement('li');
        row.classList.toggle('is-editing', editing?.id === track.id);
        const number = document.createElement('span');
        number.className = 'track-number';
        number.textContent = String(i + 1).padStart(2, '0');
        const info = document.createElement('div'), actions = document.createElement('div');
        info.className = 'admin-post-info';
        actions.className = 'admin-actions';
        for (const key of ['title', 'artist']) {
          const text = document.createElement('div');
          text.className = key === 'title' ? 'admin-post-title' : 'admin-post-meta';
          text.textContent = track[key];
          info.append(text);
        }
        function button(label, fn, danger = false) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = danger ? 'btn-danger' : 'btn btn-ghost btn-sm';
          btn.textContent = label;
          btn.addEventListener('click', fn);
          actions.append(btn);
          return btn;
        }
        for (const delta of [-1, 1]) {
          const j = i + delta;
          const move = button(delta < 0 ? '↑' : '↓', () => {
            const next = tracks.slice();
            [next[i], next[j]] = [next[j], next[i]];
            commit(next, [], 'music: порядок треков', listMsg, false);
          });
          move.setAttribute('aria-label', track.title + (delta < 0 ? ' выше' : ' ниже'));
          move.disabled = !tracks[j];
        }
        button('Изменить', () => {
          if ((editing || input.files[0] || $('t-title').value || $('t-artist').value) &&
              !confirm('Сбросить текущую форму и открыть другой трек?')) return;
          reset(track);
          $('track-heading').scrollIntoView({ block: 'start' });
          $('t-title').focus({ preventScroll: true });
        });
        button('Удалить', () => {
          if (confirm(`Удалить «${track.title}» и аудиофайл, если он больше не используется?`)) {
            commit(tracks.filter(t => t.id !== track.id), [], 'delete track: ' + track.title,
              listMsg, editing?.id === track.id);
          }
        }, true);
        row.append(number, info, actions);
        list.append(row);
      });
    }

    function clear() {
      tracks = [];
      loaded = false;
      setMsg(listMsg, '');
      reset();
    }

    async function load() {
      clear();
      try {
        tracks = await readList('tracks');
        loaded = true;
        reset();
      } catch (err) {
        setMsg(listMsg, 'Плейлист недоступен. ' + friendlyError(err), 'error');
      }
    }
    return { load, clear };
  }

  window.AdminMusic = { create };
})();
