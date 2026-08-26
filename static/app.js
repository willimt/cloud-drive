// 主界面逻辑：登录、目录浏览、上传（含分片）、预览、分享
(function () {
  'use strict';

  const CHUNK = 32 * 1024 * 1024; // 小文件服务端需缓冲以安全处理并发同名上传
  const MAX_OBJECT_SIZE = 5 * 1024 * 1024 * 1024 * 1024 - 5 * 1024 * 1024 * 1024;
  const CWD_STORAGE_KEY = 'cloud-drive-cwd';

  function restoredDirectory() {
    try {
      let path = String(localStorage.getItem(CWD_STORAGE_KEY) || '').replace(/^\/+/, '');
      if (!path) return '';
      const parts = path.split('/').filter(Boolean);
      if (parts.some((part) => part === '.' || part === '..') || path.startsWith('_$')) return '';
      if (!path.endsWith('/')) path += '/';
      return path;
    } catch (e) {
      return '';
    }
  }

  const state = {
    cwd: restoredDirectory(), // 当前目录，根为 ''，目录以 / 结尾
    files: [],
    folders: [],
    cursor: null,
    query: '',
    searching: false,
    ctx: null, // { kind: 'file'|'folder', path, name }
    selected: new Map(),
    pending: new Set(),
    view: localStorage.getItem('cloud-drive-view') === 'grid' ? 'grid' : 'list',
  };

  const $ = (id) => document.getElementById(id);
  const markdownState = window.CloudDriveMarkdownState;
  const el = {
    loginView: $('login-view'),
    loginForm: $('login-form'),
    loginPassword: $('login-password'),
    loginError: $('login-error'),
    appView: $('app-view'),
    breadcrumb: $('breadcrumb'),
    search: $('search'),
    btnView: $('btn-view'),
    btnTrash: $('btn-trash'),
    fileList: $('file-list'),
    empty: $('empty'),
    loadMore: $('load-more'),
    selectionBar: $('selection-bar'),
    selectionCount: $('selection-count'),
    selectionMove: $('selection-move'),
    selectionDelete: $('selection-delete'),
    selectionClear: $('selection-clear'),
    dropHint: $('drop-hint'),
    fileInput: $('file-input'),
    progressWrap: $('progress-wrap'),
    progressName: $('progress-name'),
    progress: $('progress'),
    progressPause: $('progress-pause'),
    progressCancel: $('progress-cancel'),
    ctxMenu: $('ctx-menu'),
    preview: $('preview'),
    previewName: $('preview-name'),
    previewBody: $('preview-body'),
    previewClose: $('preview-close'),
    markdownDialog: $('markdown-dialog'),
    markdownForm: $('markdown-form'),
    markdownDirectory: $('markdown-directory'),
    markdownName: $('markdown-name'),
    markdownContent: $('markdown-content'),
    markdownCancel: $('markdown-cancel'),
    markdownSave: $('markdown-save'),
    shareDialog: $('share-dialog'),
    shareTarget: $('share-target'),
    sharePassword: $('share-password'),
    shareExpiry: $('share-expiry'),
    shareConfirm: $('share-confirm'),
    shareCancel: $('share-cancel'),
    shareResult: $('share-result'),
    shareUrl: $('share-url'),
    shareCopy: $('share-copy'),
    sharesDialog: $('shares-dialog'),
    sharesList: $('shares-list'),
    sharesLoadMore: $('shares-load-more'),
    sharesRevokeAll: $('shares-revoke-all'),
    sharesClose: $('shares-close'),
    trashDialog: $('trash-dialog'),
    trashList: $('trash-list'),
    trashLoadMore: $('trash-load-more'),
    trashClose: $('trash-close'),
  };
  let uploadControl = null;
  let uploadBatchActive = false;
  let recoveringMoves = false;
  let hideProgressTimer = null;
  let searchTimer = null;
  let searchRequest = null;
  let searchRequestSequence = 0;
  let directoryRequest = null;
  let directoryRequestSequence = 0;
  let thumbnailObserver = null;
  let thumbnailGeneration = 0;
  let thumbnailActive = 0;
  const thumbnailQueue = [];
  const thumbnailLoading = new Set();
  const directoryCache = new Map();
  let shareRecords = [];
  let sharesCursor = null;
  let sharesRequestSequence = 0;
  let trashRecords = [];
  let trashCursor = null;
  let shareMaintenanceChain = Promise.resolve();
  let markdownSession = null;

  // ---------- 基础工具 ----------
  function show(node) { node.hidden = false; }
  function hide(node) { node.hidden = true; }

  function setCurrentDirectory(path) {
    state.cwd = path || '';
    try { localStorage.setItem(CWD_STORAGE_KEY, state.cwd); } catch (e) {}
  }

  function cacheDirectory(path) {
    directoryCache.delete(path);
    directoryCache.set(path, {
      files: state.files.map((file) => Object.assign({}, file)),
      folders: state.folders.slice(),
      cursor: state.cursor,
    });
    while (directoryCache.size > 20) directoryCache.delete(directoryCache.keys().next().value);
  }

  function applyCachedDirectory(cached) {
    state.files = cached.files.map((file) => Object.assign({}, file));
    state.folders = cached.folders.slice();
    state.cursor = cached.cursor || null;
  }

  function invalidateDirectory(path) {
    directoryCache.delete(path);
  }

  function refreshCurrentDirectory() {
    invalidateDirectory(state.cwd);
    return loadDir();
  }

  function formatSize(n) {
    if (n == null) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(n >= 10 || i === 0 ? 0 : 1) + ' ' + u[i];
  }

  function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (r.status === 401 && !path.startsWith('/api/auth')) {
      showLogin();
      throw new Error('未登录');
    }
    const ct = r.headers.get('content-type') || '';
    const raw = await r.text();
    let data = raw;
    if (ct.includes('json') && raw) {
      try { data = JSON.parse(raw); } catch (e) {}
    }
    if (!r.ok) throw new Error((data && data.error) || ('请求失败 ' + r.status));
    return data;
  }

  async function responseError(r, fallback) {
    const raw = await r.text();
    try {
      const data = JSON.parse(raw);
      return (data && data.error) || fallback;
    } catch (e) {
      return raw || fallback;
    }
  }

  function copyText(t) {
    if (navigator.clipboard) return navigator.clipboard.writeText(t);
    const ta = document.createElement('textarea');
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return Promise.resolve();
  }

  function notify(message) {
    let wrap = document.getElementById('toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'toast-wrap';
      wrap.className = 'toast-wrap';
      document.body.appendChild(wrap);
    }
    const item = document.createElement('div');
    item.className = 'toast';
    item.textContent = message;
    wrap.appendChild(item);
    setTimeout(() => item.remove(), 4500);
  }

  // ---------- 登录 ----------
  async function checkAuth() {
    try {
      const r = await fetch('/api/auth');
      const d = await r.json();
      if (d.authenticated) showApp();
      else showLogin();
    } catch (e) { showLogin(); }
  }

  function showLogin() {
    show(el.loginView);
    hide(el.appView);
    el.loginPassword.value = '';
  }

  function showApp() {
    hide(el.loginView);
    show(el.appView);
    loadDir();
    resumePendingMoves();
    resumePendingShareMaintenance();
  }

  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.loginError.textContent = '';
    try {
      const r = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: el.loginPassword.value }),
      });
      const d = await r.json();
      if (!r.ok) { el.loginError.textContent = d.error || '密码错误'; return; }
      showApp();
    } catch (err) {
      el.loginError.textContent = '网络错误，请重试';
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    await fetch('/api/auth', { method: 'DELETE' });
    showLogin();
  });

  // ---------- 目录浏览 ----------
  async function loadDir(append) {
    const requestedPath = state.cwd;
    const requestSequence = ++directoryRequestSequence;
    if (directoryRequest) directoryRequest.abort();
    directoryRequest = new AbortController();

    try {
      if (append && !state.cursor) return;
      if (!append) {
        clearSelection(false);
        state.searching = false;
        state.query = '';
        el.search.value = '';
        const cached = directoryCache.get(requestedPath);
        if (cached) {
          applyCachedDirectory(cached);
          renderBreadcrumb();
          renderList();
        }
      }
      if (append) {
        el.loadMore.disabled = true;
        el.loadMore.textContent = '加载中…';
      }
      const cursor = append ? '&cursor=' + encodeURIComponent(state.cursor) : '';
      el.fileList.setAttribute('aria-busy', 'true');
      const d = await api('/api/children?path=' + encodeURIComponent(requestedPath) + cursor, {
        signal: directoryRequest.signal,
      });
      if (requestSequence !== directoryRequestSequence || requestedPath !== state.cwd) return;
      if (append) {
        const fileMap = new Map(state.files.map((f) => [f.key, f]));
        for (const file of d.files || []) fileMap.set(file.key, file);
        state.files = Array.from(fileMap.values());
        state.folders = Array.from(new Set(state.folders.concat(d.folders || [])));
      } else {
        state.files = d.files || [];
        state.folders = d.folders || [];
      }
      state.cursor = d.cursor || null;
      cacheDirectory(requestedPath);
      renderBreadcrumb();
      renderList();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      el.empty.textContent = '加载失败：' + e.message;
      show(el.empty);
    } finally {
      if (requestSequence === directoryRequestSequence) {
        directoryRequest = null;
        el.fileList.removeAttribute('aria-busy');
        el.loadMore.disabled = false;
        el.loadMore.textContent = '加载更多';
      }
    }
  }

  function renderBreadcrumb() {
    if (state.searching) {
      el.breadcrumb.innerHTML = '';
      const root = document.createElement('a');
      root.textContent = '根目录';
      root.addEventListener('click', () => {
        state.query = '';
        state.searching = false;
        el.search.value = '';
        setCurrentDirectory('');
        loadDir();
      });
      el.breadcrumb.appendChild(root);
      const label = document.createElement('span');
      label.className = 'sep';
      label.textContent = '/ 全盘搜索：' + state.query;
      el.breadcrumb.appendChild(label);
      return;
    }
    const parts = state.cwd.split('/').filter(Boolean);
    el.breadcrumb.innerHTML = '';
    const root = document.createElement('a');
    root.textContent = '根目录';
    root.addEventListener('click', () => { setCurrentDirectory(''); loadDir(); });
    el.breadcrumb.appendChild(root);

    let acc = '';
    parts.forEach((p) => {
      acc += p + '/';
      const targetPath = acc;
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '/';
      el.breadcrumb.appendChild(sep);
      const a = document.createElement('a');
      a.textContent = p;
      a.addEventListener('click', () => { setCurrentDirectory(targetPath); loadDir(); });
      el.breadcrumb.appendChild(a);
    });
  }

  function iconFor(file) {
    const name = file.name || '';
    const ct = file.contentType || '';
    const ext = name.split('.').pop().toLowerCase();
    if (ct.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'].includes(ext)) return { type: 'image', emoji: '🖼️' };
    if (ct.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'].includes(ext)) return { type: 'video', emoji: '🎬' };
    if (ct.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) return { type: 'audio', emoji: '🎵' };
    if (ct === 'application/pdf' || ext === 'pdf') return { type: 'pdf', emoji: '📕' };
    if (ct.startsWith('text/') || ['json', 'js', 'ts', 'md', 'txt', 'css', 'html', 'xml', 'yml', 'yaml', 'log', 'csv', 'sh'].includes(ext)) return { type: 'text', emoji: '📝' };
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)) return { type: 'archive', emoji: '🗜️' };
    if (['doc', 'docx'].includes(ext)) return { type: 'doc', emoji: '📘' };
    if (['xls', 'xlsx'].includes(ext)) return { type: 'sheet', emoji: '📗' };
    if (['ppt', 'pptx'].includes(ext)) return { type: 'slides', emoji: '📙' };
    return { type: 'file', emoji: '📄' };
  }

  function resetThumbnailLoading() {
    thumbnailGeneration += 1;
    thumbnailQueue.length = 0;
    thumbnailLoading.forEach((image) => {
      image.onload = null;
      image.onerror = null;
      image.removeAttribute('src');
    });
    thumbnailLoading.clear();
    thumbnailActive = 0;
    if (thumbnailObserver) thumbnailObserver.disconnect();
    thumbnailObserver = null;
  }

  function pumpThumbnailQueue() {
    const generation = thumbnailGeneration;
    while (thumbnailActive < 2 && thumbnailQueue.length) {
      const image = thumbnailQueue.shift();
      if (!image || !image.isConnected || image.dataset.generation !== String(generation)) continue;
      const source = image.dataset.src;
      if (!source) continue;
      thumbnailActive += 1;
      thumbnailLoading.add(image);
      delete image.dataset.src;
      const finished = () => {
        image.onload = null;
        image.onerror = null;
        thumbnailLoading.delete(image);
        if (generation !== thumbnailGeneration) return;
        thumbnailActive = Math.max(0, thumbnailActive - 1);
        pumpThumbnailQueue();
      };
      image.onload = finished;
      image.onerror = finished;
      image.src = source;
    }
  }

  function observeThumbnails() {
    const images = el.fileList.querySelectorAll('img.thumb[data-src]');
    if (!images.length) return;
    const generation = thumbnailGeneration;
    if (!('IntersectionObserver' in window)) {
      Array.from(images).slice(0, 12).forEach((image) => thumbnailQueue.push(image));
      pumpThumbnailQueue();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        if (entry.target.dataset.generation === String(generation)) thumbnailQueue.push(entry.target);
      });
      pumpThumbnailQueue();
    }, { rootMargin: '120px 0px' });
    thumbnailObserver = observer;
    images.forEach((image) => observer.observe(image));
  }

  function renderList() {
    const folders = state.folders;
    const files = state.files;
    const fragment = document.createDocumentFragment();

    resetThumbnailLoading();
    el.fileList.classList.toggle('grid-view', state.view === 'grid');
    el.btnView.textContent = state.view === 'grid' ? '列表' : '网格';
    if (state.cursor) show(el.loadMore);
    else hide(el.loadMore);
    if (!folders.length && !files.length) {
      el.fileList.replaceChildren();
      show(el.empty);
      el.empty.textContent = state.searching ? '没有找到匹配的文件' : '这里还没有文件';
      return;
    }
    hide(el.empty);

    folders.forEach((f) => {
      const name = f.replace(/\/+$/, '').split('/').pop();
      const row = document.createElement('div');
      row.className = 'row';
      row.dataset.kind = 'folder';
      row.dataset.path = f;
      row.dataset.name = name;
      const selected = state.selected.has(f);
      if (selected) row.classList.add('selected');
      if (state.pending.has(f)) {
        row.classList.add('pending');
        row.dataset.pending = '1';
      }
      row.innerHTML =
        '<input class="row-select" type="checkbox" aria-label="选择文件夹"' + (selected ? ' checked' : '') + ' />' +
        '<div class="row-main"><span class="icon">📁</span><span class="name"></span><span class="meta"></span></div>' +
        '<button class="row-more" title="更多">⋯</button>';
      row.querySelector('.name').textContent = name;
      row.querySelector('.meta').textContent = state.searching ? parentOf(f) : '';
      fragment.appendChild(row);
    });

    files.forEach((f) => {
      const ic = iconFor(f);
      const row = document.createElement('div');
      row.className = 'row';
      row.dataset.kind = 'file';
      row.dataset.path = f.key;
      row.dataset.name = f.name;
      const selected = state.selected.has(f.key);
      if (selected) row.classList.add('selected');
      if (state.pending.has(f.key)) {
        row.classList.add('pending');
        row.dataset.pending = '1';
      }
      let iconHtml;
      if (ic.type === 'image' && state.view === 'grid') {
        iconHtml = '<img class="thumb" data-generation="' + thumbnailGeneration + '" data-src="/api/thumbnail?path=' + encodeURIComponent(f.key) + '" alt="" />';
      } else {
        iconHtml = '<span class="icon">' + ic.emoji + '</span>';
      }
      row.innerHTML =
        '<input class="row-select" type="checkbox" aria-label="选择文件"' + (selected ? ' checked' : '') + ' />' +
        '<div class="row-main">' + iconHtml +
        '<span class="name"></span><span class="meta"></span></div>' +
        '<button class="row-more" title="更多">⋯</button>';
      row.querySelector('.name').textContent = f.name;
      const uploadedAt = formatTime(f.uploaded);
      const location = state.searching ? parentOf(f.key) : '';
      row.querySelector('.meta').textContent =
        formatSize(f.size) + (uploadedAt ? ' · 上传于 ' + uploadedAt : '') + (location ? ' · ' + location : '');
      fragment.appendChild(row);
    });
    el.fileList.replaceChildren(fragment);
    observeThumbnails();
  }

  el.fileList.addEventListener('click', (e) => {
    const more = e.target.closest('.row-more');
    const checkbox = e.target.closest('.row-select');
    const row = e.target.closest('.row');
    if (!row) return;
    if (row.dataset.pending === '1') {
      notify('该项目正在处理中，请稍候');
      return;
    }
    const path = row.dataset.path;
    if (checkbox) {
      e.stopPropagation();
      toggleSelection(row.dataset.kind, path, row.dataset.name, checkbox.checked);
      row.classList.toggle('selected', checkbox.checked);
      return;
    }
    if (more) {
      e.stopPropagation();
      openCtxMenu(e, row.dataset.kind, path, row.dataset.name);
      return;
    }
    if (row.dataset.kind === 'folder') {
      setCurrentDirectory(path);
      state.query = '';
      state.searching = false;
      el.search.value = '';
      loadDir();
    } else {
      previewFile({ key: path, name: row.dataset.name, contentType: null });
    }
  });

  function toggleSelection(kind, path, name, selected) {
    if (selected) state.selected.set(path, { kind, path, name });
    else state.selected.delete(path);
    updateSelectionBar();
  }

  function clearSelection(render) {
    state.selected.clear();
    updateSelectionBar();
    if (render) renderList();
  }

  function updateSelectionBar() {
    const count = state.selected.size;
    el.selectionCount.textContent = '已选择 ' + count + ' 项';
    if (count) show(el.selectionBar);
    else hide(el.selectionBar);
  }

  el.btnView.addEventListener('click', () => {
    state.view = state.view === 'grid' ? 'list' : 'grid';
    localStorage.setItem('cloud-drive-view', state.view);
    renderList();
  });
  el.selectionClear.addEventListener('click', () => clearSelection(true));

  el.fileList.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    e.preventDefault();
    if (row.dataset.pending === '1') {
      notify('该项目正在处理中，请稍候');
      return;
    }
    openCtxMenu(e, row.dataset.kind, row.dataset.path, row.dataset.name);
  });

  // ---------- 右键菜单 ----------
  function openCtxMenu(e, kind, path, name) {
    state.ctx = { kind, path, name };
    const items = [];
    if (kind === 'file') {
      items.push({ label: '打开 / 预览', action: () => previewFile({ key: path, name }) });
      items.push({ label: '下载', action: () => download(path) });
    }
    items.push({ label: '重命名', action: () => rename(kind, path, name) });
    items.push({ label: '移动', action: () => move(kind, path, name) });
    items.push({ label: '分享', action: () => openShareDialog(kind, path, name) });
    items.push({ label: '移到回收站', action: () => remove(kind, path), danger: true });

    el.ctxMenu.innerHTML = '';
    items.forEach((it) => {
      const b = document.createElement('button');
      b.textContent = it.label;
      if (it.danger) b.className = 'danger';
      b.addEventListener('click', () => { hide(el.ctxMenu); it.action(); });
      el.ctxMenu.appendChild(b);
    });
    show(el.ctxMenu);
    const x = Math.min(e.clientX, window.innerWidth - 180);
    const y = Math.min(e.clientY, window.innerHeight - items.length * 38 - 20);
    el.ctxMenu.style.left = x + 'px';
    el.ctxMenu.style.top = y + 'px';
  }

  document.addEventListener('click', (e) => {
    if (!el.ctxMenu.contains(e.target)) hide(el.ctxMenu);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hide(el.ctxMenu);
      hide(el.preview);
      closeMarkdownDialog();
      hide(el.shareDialog);
      hide(el.sharesDialog);
      hide(el.trashDialog);
    }
  });

  // ---------- 文件操作 ----------
  function parentOf(path) {
    const clean = path.replace(/\/+$/, '');
    const idx = clean.lastIndexOf('/');
    return idx < 0 ? '' : clean.slice(0, idx + 1);
  }

  function basename(path) {
    return path.replace(/\/+$/, '').split('/').pop() || '';
  }

  function randomOperationId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function maintainSharePaths(from, to, isFolder, mode) {
    let cursor = null;
    do {
      const result = await api('/api/shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          op: 'maintain-path',
          from,
          to: to || null,
          isFolder,
          mode,
          cursor,
        }),
      });
      cursor = result.cursor || null;
    } while (cursor);
  }

  function queueShareMaintenance(task, storageKey) {
    const key = storageKey || ('cloud-drive-share-maintenance:' + randomOperationId());
    if (!storageKey) {
      try { localStorage.setItem(key, JSON.stringify(Object.assign({ createdAt: Date.now() }, task))); } catch (error) {}
    }
    shareMaintenanceChain = shareMaintenanceChain
      .catch(() => {})
      .then(() => maintainSharePaths(task.from, task.to, task.isFolder, task.mode))
      .then(() => { try { localStorage.removeItem(key); } catch (error) {} })
      .catch((error) => {
        notify('文件操作已完成，但分享链接同步失败：' + error.message);
      });
  }

  function continueShareMaintenance(from, to, isFolder, mode) {
    queueShareMaintenance({ from, to, isFolder, mode });
  }

  function resumePendingShareMaintenance() {
    const tasks = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith('cloud-drive-share-maintenance:')) continue;
      try {
        const task = JSON.parse(localStorage.getItem(key) || 'null');
        if (task && task.from && task.mode) tasks.push({ key, task });
      } catch (error) {}
    }
    tasks.sort((a, b) => (a.task.createdAt || 0) - (b.task.createdAt || 0));
    tasks.forEach((item) => queueShareMaintenance(item.task, item.key));
  }

  async function runMove(from, to, label) {
    const storageKey = 'cloud-drive-move:' + from;
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch (e) {}
    const moveId = saved && saved.to === to ? saved.id : randomOperationId();
    sessionStorage.setItem(storageKey, JSON.stringify({ id: moveId, from, to }));

    let announced = false;
    let result;
    let failures = 0;
    while (true) {
      try {
        result = await api('/api/write?op=move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to, moveId }),
        });
        failures = 0;
      } catch (e) {
        failures += 1;
        if (failures >= 3) throw e;
        notify('移动暂时失败，正在继续尝试…');
        await delay(failures * 500);
        continue;
      }
      if (result.done) break;
      if (!announced) {
        notify('「' + label + '」内容较多，正在分批移动…');
        announced = true;
      }
    }

    sessionStorage.removeItem(storageKey);
    if (result.moveId) {
      fetch('/api/write?op=move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moveId: result.moveId, ack: true }),
      }).catch(() => {});
    }
    continueShareMaintenance(from, to, from.endsWith('/'), 'rewrite');
    if (announced) notify('「' + label + '」移动完成，共处理 ' + result.moved + ' 个对象');
  }

  async function resumePendingMoves() {
    if (recoveringMoves) return;
    const pending = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (!key || !key.startsWith('cloud-drive-move:')) continue;
      try {
        const value = JSON.parse(sessionStorage.getItem(key) || 'null');
        if (value && value.from && value.to && value.id) pending.push(value);
      } catch (error) {}
    }
    if (!pending.length) return;
    recoveringMoves = true;
    try {
      for (const operation of pending) {
        const label = basename(operation.from);
        if (!window.confirm('检测到「' + label + '」有未完成的移动/重命名任务，现在继续吗？')) continue;
        try {
          await runMove(operation.from, operation.to, label);
          invalidateDirectory(parentOf(operation.from));
          invalidateDirectory(parentOf(operation.to));
          notify('已继续完成「' + label + '」的移动任务');
        } catch (error) {
          alert('继续移动失败：' + error.message);
        }
      }
      if (!state.searching) await refreshCurrentDirectory();
    } finally {
      recoveringMoves = false;
    }
  }

  async function trashItem(item, existingId) {
    const storageKey = 'cloud-drive-trash:' + item.path;
    const savedId = sessionStorage.getItem(storageKey);
    const trashId = existingId || savedId || randomOperationId();
    sessionStorage.setItem(storageKey, trashId);
    let announced = false;
    while (true) {
      const result = await api('/api/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trashId,
          path: item.path,
          isFolder: item.kind === 'folder',
        }),
      });
      if (result.done) break;
      if (!announced) {
        notify('「' + item.name + '」内容较多，正在分批移到回收站…');
        announced = true;
      }
    }
    sessionStorage.removeItem(storageKey);
    continueShareMaintenance(item.path, null, item.kind === 'folder', 'revoke');
    if (announced) notify('「' + item.name + '」已移到回收站');
  }

  async function restoreTrashItem(record) {
    const operationId = randomOperationId();
    let announced = false;
    while (true) {
      const result = await api('/api/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'restore', id: record.id, operationId }),
      });
      if (result.done) break;
      if (!announced) {
        notify('正在分批恢复「' + record.name + '」…');
        announced = true;
      }
    }
    notify('已恢复到「' + record.originalPath + '」');
  }

  async function mkdir() {
    const name = window.prompt('新建文件夹名称');
    if (!name) return;
    try {
      await api('/api/write?path=' + encodeURIComponent(state.cwd + name) + '&op=mkdir', { method: 'PUT' });
      refreshCurrentDirectory();
    } catch (e) { alert('新建失败：' + e.message); }
  }

  function openMarkdownDialog() {
    if (markdownSession && markdownSession.saving) return;
    markdownSession = markdownState.createSession(state.cwd);
    el.markdownDirectory.textContent = '保存位置：' + (markdownSession.directory || '根目录');
    el.markdownName.value = '未命名.md';
    el.markdownContent.value = '';
    el.markdownName.readOnly = false;
    el.markdownContent.readOnly = false;
    el.markdownSave.disabled = false;
    el.markdownCancel.disabled = false;
    el.markdownSave.textContent = '保存';
    show(el.markdownDialog);
    requestAnimationFrame(() => {
      el.markdownName.focus();
      el.markdownName.setSelectionRange(0, '未命名'.length);
    });
  }

  function closeMarkdownDialog(force) {
    if (el.markdownDialog.hidden) return true;
    const decision = markdownState.closeDecision(markdownSession);
    if (decision === 'blocked') {
      notify('Markdown 正在保存，请稍候');
      return false;
    }
    if (!force && decision === 'confirm' && !window.confirm('内容尚未保存，确定放弃吗？')) return false;
    hide(el.markdownDialog);
    markdownSession = null;
    return true;
  }

  async function saveMarkdown() {
    const session = markdownSession;
    const operation = markdownState.beginSave(session);
    if (!operation) return;
    let name;
    try {
      name = markdownState.normalizeFilename(el.markdownName.value);
    } catch (error) {
      markdownState.finishSave(session, operation, false);
      alert(error.message);
      el.markdownName.focus();
      return;
    }

    const file = new Blob([el.markdownContent.value], { type: 'text/markdown;charset=utf-8' });
    if (file.size > 32 * 1024 * 1024) {
      markdownState.finishSave(session, operation, false);
      alert('Markdown 内容不能超过 32 MiB');
      return;
    }

    el.markdownSave.disabled = true;
    el.markdownCancel.disabled = true;
    el.markdownName.readOnly = true;
    el.markdownContent.readOnly = true;
    el.markdownSave.textContent = '保存中…';
    try {
      const result = await api('/api/write?path=' + encodeURIComponent(operation.directory + name), {
        method: 'PUT',
        headers: { 'Content-Type': 'text/markdown;charset=utf-8' },
        body: file,
      });
      if (!markdownState.isCurrent(markdownSession, operation)) return;
      markdownState.finishSave(session, operation, true);
      hide(el.markdownDialog);
      markdownSession = null;
      const savedName = basename(result.key);
      if (result.renamedFrom) {
        notify('同名文件已存在，已创建为「' + savedName + '」');
      } else {
        notify('已创建「' + savedName + '」');
      }
      invalidateDirectory(operation.directory);
      if (state.cwd === operation.directory) await refreshCurrentDirectory();
    } catch (error) {
      if (!markdownState.isCurrent(markdownSession, operation)) return;
      markdownState.finishSave(session, operation, false);
      alert('创建 Markdown 失败：' + error.message);
    } finally {
      if (markdownState.isCurrent(markdownSession, operation)) {
        el.markdownSave.disabled = false;
        el.markdownCancel.disabled = false;
        el.markdownName.readOnly = false;
        el.markdownContent.readOnly = false;
        el.markdownSave.textContent = '保存';
      }
    }
  }

  function beginOptimisticRename(kind, from, to, newName) {
    const view = { cwd: state.cwd, searching: state.searching, query: state.query };
    const previous = {
      files: state.files.map((file) => Object.assign({}, file)),
      folders: state.folders.slice(),
      selected: new Map(state.selected),
    };

    const pendingTargets = new Set([to]);
    if (kind === 'folder') {
      state.folders = state.folders.map((path) => {
        if (path !== from && !path.startsWith(from)) return path;
        const next = to + path.slice(from.length);
        pendingTargets.add(next);
        return next;
      });
      state.files = state.files.map((file) => {
        if (!file.key.startsWith(from)) return file;
        const key = to + file.key.slice(from.length);
        pendingTargets.add(key);
        return Object.assign({}, file, { key });
      });
    } else {
      state.files = state.files.map((file) => file.key === from
        ? Object.assign({}, file, { key: to, name: newName })
        : file);
    }

    if (kind === 'folder') {
      const nextSelected = new Map();
      state.selected.forEach((item, selectedPath) => {
        if (selectedPath === from || selectedPath.startsWith(from)) {
          const path = to + selectedPath.slice(from.length);
          nextSelected.set(path, Object.assign({}, item, {
            path,
            name: selectedPath === from ? newName : item.name,
          }));
        } else {
          nextSelected.set(selectedPath, item);
        }
      });
      state.selected = nextSelected;
      updateSelectionBar();
    } else if (state.selected.has(from)) {
      const selected = Object.assign({}, state.selected.get(from), { path: to, name: newName });
      state.selected.delete(from);
      state.selected.set(to, selected);
      updateSelectionBar();
    }

    state.pending.delete(from);
    pendingTargets.forEach((path) => state.pending.add(path));
    invalidateDirectory(parentOf(from));
    invalidateDirectory(parentOf(to));
    renderList();

    const isSameView = () => state.cwd === view.cwd && state.searching === view.searching && state.query === view.query;
    return {
      complete() {
        pendingTargets.forEach((path) => state.pending.delete(path));
        if (!isSameView()) return;
        if (!state.searching) cacheDirectory(state.cwd);
        renderList();
      },
      rollback() {
        pendingTargets.forEach((path) => state.pending.delete(path));
        if (!isSameView()) return;
        state.files = previous.files;
        state.folders = previous.folders;
        state.selected = previous.selected;
        updateSelectionBar();
        renderList();
      },
    };
  }

  async function rename(kind, path, name) {
    const input = window.prompt('重命名为', name);
    if (input === null) return;
    const newName = input.trim();
    if (!newName || newName === name) return;
    if (newName === '.' || newName === '..' || /[\\/]/.test(newName)) {
      alert('名称不能包含 / 或 \\，也不能是 . 或 ..');
      return;
    }
    const isFolder = kind === 'folder';
    const to = parentOf(path) + newName + (isFolder ? '/' : '');
    const optimistic = beginOptimisticRename(kind, path, to, newName);
    notify('已显示新名称，正在后台完成重命名…');
    try {
      await runMove(path, to, name);
      optimistic.complete();
      notify('已重命名为「' + newName + '」');
    } catch (e) {
      optimistic.rollback();
      alert('重命名失败：' + e.message);
    }
  }

  async function move(kind, path, name) {
    const isFolder = kind === 'folder';
    const target = window.prompt('移动到哪个目录？（相对根目录，以 / 结尾，留空 = 根目录）', parentOf(path));
    if (target === null) return;
    let dir = (target || '').trim();
    if (dir && !dir.endsWith('/')) dir += '/';
    const to = dir + name + (isFolder ? '/' : '');
    try {
      await runMove(path, to, name);
      refreshCurrentDirectory();
    } catch (e) { alert('移动失败：' + e.message); }
  }

  async function remove(kind, path) {
    if (!window.confirm('将「' + basename(path) + '」移到回收站吗？' + (kind === 'folder' ? '（包含其中所有内容）' : ''))) return;
    try {
      await trashItem({ kind, path, name: basename(path) });
      refreshCurrentDirectory();
    } catch (e) { alert('移到回收站失败：' + e.message); }
  }

  el.selectionMove.addEventListener('click', async () => {
    const items = Array.from(state.selected.values());
    if (!items.length) return;
    const target = window.prompt('批量移动到哪个目录？（相对根目录，以 / 结尾，留空 = 根目录）', state.cwd);
    if (target === null) return;
    let directory = (target || '').trim();
    if (directory && !directory.endsWith('/')) directory += '/';

    el.selectionMove.disabled = true;
    const failures = [];
    for (const item of items) {
      const to = directory + item.name + (item.kind === 'folder' ? '/' : '');
      if (to === item.path) continue;
      try { await runMove(item.path, to, item.name); }
      catch (e) { failures.push(item.name + '：' + e.message); }
    }
    el.selectionMove.disabled = false;
    clearSelection(false);
    await refreshCurrentDirectory();
    if (failures.length) alert('部分项目移动失败：\n' + failures.join('\n'));
    else notify('批量移动完成');
  });

  el.selectionDelete.addEventListener('click', async () => {
    const items = Array.from(state.selected.values());
    if (!items.length || !window.confirm('将选中的 ' + items.length + ' 项移到回收站吗？')) return;
    el.selectionDelete.disabled = true;
    const failures = [];
    for (const item of items) {
      try { await trashItem(item); }
      catch (e) { failures.push(item.name + '：' + e.message); }
    }
    el.selectionDelete.disabled = false;
    clearSelection(false);
    await refreshCurrentDirectory();
    if (failures.length) alert('部分项目移入回收站失败：\n' + failures.join('\n'));
    else notify('已批量移到回收站');
  });

  function download(path) {
    const a = document.createElement('a');
    a.href = '/api/raw?path=' + encodeURIComponent(path) + '&dl=1';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ---------- 上传 ----------
  function showProgress(name, val) {
    if (hideProgressTimer) {
      clearTimeout(hideProgressTimer);
      hideProgressTimer = null;
    }
    show(el.progressWrap);
    el.progressName.textContent = name;
    el.progress.value = val;
  }
  function hideProgress() {
    hide(el.progressWrap);
  }

  function scheduleHideProgress() {
    if (hideProgressTimer) clearTimeout(hideProgressTimer);
    hideProgressTimer = setTimeout(() => {
      if (!uploadControl) hideProgress();
      hideProgressTimer = null;
    }, 800);
  }

  function cancelledError() {
    const error = new Error('上传已取消');
    error.cancelled = true;
    return error;
  }

  async function waitWhilePaused(control) {
    if (control.cancelled) throw cancelledError();
    if (!control.paused) return;
    await new Promise((resolve) => { control.resume = resolve; });
    control.resume = null;
    if (control.cancelled) throw cancelledError();
  }

  el.progressPause.addEventListener('click', () => {
    const control = uploadControl;
    if (!control || !control.multipart) return;
    control.paused = !control.paused;
    el.progressPause.textContent = control.paused ? '继续' : '暂停';
    if (control.paused) {
      if (control.controller) control.controller.abort();
      el.progressName.textContent = control.name + '（已暂停）';
    } else {
      if (control.resume) control.resume();
      el.progressName.textContent = control.name;
    }
  });

  el.progressCancel.addEventListener('click', () => {
    const control = uploadControl;
    if (!control) return;
    control.cancelled = true;
    if (control.controller) control.controller.abort();
    if (control.resume) control.resume();
    el.progressCancel.disabled = true;
    el.progressName.textContent = control.name + '（正在取消…）';
  });

  async function uploadOne(path, file) {
    if (file.size > MAX_OBJECT_SIZE) {
      alert('上传失败：单个文件超过 R2 的对象大小上限');
      return;
    }
    const control = {
      name: file.name,
      multipart: file.size >= CHUNK,
      paused: false,
      cancelled: false,
      controller: null,
      resume: null,
    };
    uploadControl = control;
    el.progressPause.hidden = !control.multipart;
    el.progressPause.textContent = '暂停';
    el.progressCancel.disabled = false;
    showProgress(file.name, 0);
    try {
      let result;
      if (control.multipart) {
        result = await multipartUpload(path, file, control);
      } else {
        control.controller = new AbortController();
        const r = await fetch('/api/write?path=' + encodeURIComponent(path), {
          method: 'PUT',
          body: file,
          signal: control.controller.signal,
        });
        if (r.status === 401) { showLogin(); throw new Error('未登录'); }
        if (!r.ok) throw new Error(await responseError(r, '上传失败'));
        result = await r.json();
      }
      showProgress(file.name, 100);
      if (result && result.renamedFrom) {
        notify('同名文件已存在，已保存为「' + basename(result.key) + '」');
      }
    } catch (e) {
      if (e.cancelled || (e.name === 'AbortError' && control.cancelled)) notify('已取消上传「' + file.name + '」');
      else alert('上传失败：' + e.message);
    } finally {
      if (uploadControl === control) uploadControl = null;
      scheduleHideProgress();
    }
  }

  async function uploadPartWithRetry(url, chunk, partNumber, control) {
    let retries = 0;
    while (true) {
      await waitWhilePaused(control);
      control.controller = new AbortController();
      try {
        const response = await fetch(url, {
          method: 'PUT',
          body: chunk,
          signal: control.controller.signal,
        });
        if (response.status === 401) { showLogin(); throw new Error('未登录'); }
        if (response.ok) return response;

        const message = await responseError(response, '分片上传失败');
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        if (!retryable || retries >= 3) {
          const error = new Error(message);
          error.noRetry = true;
          throw error;
        }
      } catch (e) {
        if (control.cancelled) throw cancelledError();
        if (control.paused && e.name === 'AbortError') continue;
        if (e.message === '未登录' || e.noRetry) throw e;
        if (retries >= 3) throw e;
      } finally {
        control.controller = null;
      }

      retries += 1;
      notify('第 ' + partNumber + ' 个分片上传失败，正在重试（' + retries + '/3）');
      await delay(retries * 600);
    }
  }

  async function multipartUpload(path, file, control) {
    control.controller = new AbortController();
    const cr = await fetch('/api/write?path=' + encodeURIComponent(path) + '&uploads', {
      method: 'POST',
      headers: { 'x-content-type': file.type || 'application/octet-stream' },
      signal: control.controller.signal,
    });
    control.controller = null;
    if (!cr.ok) throw new Error(await responseError(cr, '无法初始化分片上传'));
    const init = await cr.json();
    const uploadId = init.uploadId;
    const uploadPath = init.key;
    const reservationId = init.reservationId;
    if (!uploadId || !uploadPath || !reservationId) throw new Error('初始化分片上传返回的数据不完整');

    try {
      const parts = [];
      let done = 0;
      let partNumber = 1;
      const partSize = Math.max(CHUNK, Math.ceil(file.size / 10000 / (1024 * 1024)) * 1024 * 1024);
      for (let i = 0; i < file.size; i += partSize, partNumber++) {
        const chunk = file.slice(i, Math.min(i + partSize, file.size));
        const partUrl = '/api/write?path=' + encodeURIComponent(uploadPath) +
          '&uploadId=' + encodeURIComponent(uploadId) +
          '&reservationId=' + encodeURIComponent(reservationId) +
          '&partNumber=' + partNumber;
        const pr = await uploadPartWithRetry(partUrl, chunk, partNumber, control);
        const etag = pr.headers.get('etag');
        if (!etag) throw new Error('分片上传未返回 ETag');
        parts.push({ partNumber, etag });
        done += chunk.size;
        showProgress(file.name, Math.floor((done / file.size) * 100));
      }

      await waitWhilePaused(control);
      control.controller = new AbortController();
      const fin = await fetch('/api/write?path=' + encodeURIComponent(uploadPath) +
        '&uploadId=' + encodeURIComponent(uploadId) +
        '&reservationId=' + encodeURIComponent(reservationId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parts }),
        signal: control.controller.signal,
      });
      control.controller = null;
      if (!fin.ok) throw new Error(await responseError(fin, '无法完成分片上传'));
      const completed = await fin.json();
      return {
        key: completed.key || uploadPath,
        renamedFrom: init.renamedFrom || null,
      };
    } catch (e) {
      try {
        await fetch('/api/write?path=' + encodeURIComponent(uploadPath) +
          '&uploadId=' + encodeURIComponent(uploadId) +
          '&reservationId=' + encodeURIComponent(reservationId), { method: 'DELETE' });
      } catch (abortError) {}
      throw e;
    }
  }

  async function uploadFiles(files) {
    if (uploadBatchActive) {
      notify('已有一批文件正在上传，请等待完成后再选择');
      return;
    }
    const uploadDirectory = state.cwd;
    uploadBatchActive = true;
    try {
      for (const file of Array.from(files)) {
        await uploadOne(uploadDirectory + file.name, file);
      }
    } finally {
      uploadBatchActive = false;
      invalidateDirectory(uploadDirectory);
      if (!state.searching && state.cwd === uploadDirectory) await loadDir();
    }
  }

  document.getElementById('btn-upload').addEventListener('click', () => el.fileInput.click());
  document.getElementById('btn-new-md').addEventListener('click', openMarkdownDialog);
  document.getElementById('btn-mkdir').addEventListener('click', mkdir);
  el.markdownCancel.addEventListener('click', () => closeMarkdownDialog());
  const markMarkdownDirty = () => markdownState.markDirty(markdownSession);
  el.markdownName.addEventListener('input', markMarkdownDirty);
  el.markdownContent.addEventListener('input', markMarkdownDirty);
  el.markdownForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saveMarkdown();
  });
  el.markdownContent.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      el.markdownForm.requestSubmit();
    }
  });
  el.fileInput.addEventListener('change', () => {
    if (el.fileInput.files.length) uploadFiles(el.fileInput.files);
    el.fileInput.value = '';
  });

  // 拖拽上传
  const fileArea = $('file-area');
  ['dragenter', 'dragover'].forEach((ev) =>
    fileArea.addEventListener(ev, (e) => { e.preventDefault(); el.dropHint.classList.add('over'); })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    fileArea.addEventListener(ev, (e) => { e.preventDefault(); el.dropHint.classList.remove('over'); })
  );
  fileArea.addEventListener('drop', (e) => {
    if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
  });

  // 全盘搜索
  async function searchDrive(append) {
    const query = state.query.trim();
    if (query.length < 2) return;
    if (append && !state.cursor) return;
    if (!append) {
      clearSelection(false);
      state.cursor = null;
      state.files = [];
      state.folders = [];
    }
    state.searching = true;
    if (searchRequest) searchRequest.abort();
    searchRequest = new AbortController();
    const requestSequence = ++searchRequestSequence;
    el.loadMore.disabled = true;
    el.loadMore.textContent = '搜索中…';
    const requestedQuery = query;
    try {
      const cursor = append && state.cursor ? '&cursor=' + encodeURIComponent(state.cursor) : '';
      const result = await api('/api/search?q=' + encodeURIComponent(query) + cursor, {
        signal: searchRequest.signal,
      });
      if (requestSequence !== searchRequestSequence || state.query.trim() !== requestedQuery) return;
      if (append) {
        const fileMap = new Map(state.files.map((f) => [f.key, f]));
        for (const file of result.files || []) fileMap.set(file.key, file);
        state.files = Array.from(fileMap.values());
        state.folders = Array.from(new Set(state.folders.concat(result.folders || [])));
      } else {
        state.files = result.files || [];
        state.folders = result.folders || [];
      }
      state.cursor = result.cursor || null;
      renderBreadcrumb();
      renderList();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      el.empty.textContent = '搜索失败：' + e.message;
      show(el.empty);
    } finally {
      if (requestSequence === searchRequestSequence) {
        searchRequest = null;
        el.loadMore.disabled = false;
        el.loadMore.textContent = '继续搜索';
      }
    }
  }

  el.search.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    state.query = el.search.value;
    if (searchRequest) {
      searchRequest.abort();
      searchRequest = null;
    }
    searchRequestSequence += 1;
    const query = state.query.trim();
    if (!query) {
      state.searching = false;
      state.cursor = null;
      loadDir();
      return;
    }
    if (directoryRequest) {
      directoryRequest.abort();
      directoryRequest = null;
    }
    directoryRequestSequence += 1;
    if (query.length < 2) {
      state.searching = true;
      state.files = [];
      state.folders = [];
      state.cursor = null;
      renderBreadcrumb();
      renderList();
      el.empty.textContent = '请输入至少 2 个字符';
      return;
    }
    searchTimer = setTimeout(() => searchDrive(false), 350);
  });

  el.loadMore.addEventListener('click', () => {
    if (state.searching) searchDrive(true);
    else loadDir(true);
  });

  // ---------- 预览 ----------
  async function previewFile(file) {
    const url = '/api/raw?path=' + encodeURIComponent(file.key);
    const kind = iconFor(file).type;
    el.previewName.textContent = file.name;
    el.previewBody.innerHTML = '';
    show(el.preview);

    if (kind === 'image') {
      const img = document.createElement('img');
      img.src = url;
      el.previewBody.appendChild(img);
    } else if (kind === 'video') {
      const v = document.createElement('video');
      v.controls = true;
      v.autoplay = true;
      v.src = url;
      el.previewBody.appendChild(v);
    } else if (kind === 'audio') {
      const a = document.createElement('audio');
      a.controls = true;
      a.autoplay = true;
      a.src = url;
      el.previewBody.appendChild(a);
    } else if (kind === 'text') {
      try {
        const r = await fetch(url);
        const txt = await r.text();
        const pre = document.createElement('pre');
        pre.textContent = txt.length > 200000 ? txt.slice(0, 200000) + '\n…(内容过长已截断)' : txt;
        el.previewBody.appendChild(pre);
      } catch (e) {
        el.previewBody.innerHTML = '<div class="preview-empty">无法读取文本内容</div>';
      }
    } else if (kind === 'pdf') {
      const ifr = document.createElement('iframe');
      ifr.src = url;
      ifr.style.cssText = 'width:100%;height:100%;border:0;border-radius:8px;';
      el.previewBody.appendChild(ifr);
    } else {
      el.previewBody.innerHTML =
        '<div class="preview-empty">该类型暂不支持在线预览<br/><br/>' +
        '<button class="btn primary" id="preview-download">下载文件</button></div>';
      document.getElementById('preview-download').addEventListener('click', () => download(file.key));
    }
  }

  el.previewClose.addEventListener('click', () => hide(el.preview));
  el.preview.addEventListener('click', (e) => {
    if (e.target === el.preview) hide(el.preview);
  });

  // ---------- 分享 ----------
  function openShareDialog(kind, path, name) {
    state.ctx = { kind, path, name };
    el.shareTarget.textContent = (kind === 'folder' ? '📁 文件夹：' : '📄 文件：') + path;
    el.sharePassword.value = '';
    el.shareExpiry.value = '0';
    hide(el.shareResult);
    show(el.shareDialog);
  }

  el.shareConfirm.addEventListener('click', async () => {
    if (!state.ctx) return;
    const days = parseInt(el.shareExpiry.value, 10);
    const body = {
      path: state.ctx.path,
      isFolder: state.ctx.kind === 'folder',
      password: el.sharePassword.value || null,
      expiresAt: days > 0 ? Date.now() + days * 24 * 3600 * 1000 : null,
    };
    try {
      const d = await api('/api/shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      el.shareUrl.value = d.url;
      show(el.shareResult);
    } catch (e) {
      alert('生成失败：' + e.message);
    }
  });

  el.shareCancel.addEventListener('click', () => hide(el.shareDialog));
  el.shareCopy.addEventListener('click', async () => {
    await copyText(el.shareUrl.value);
    el.shareCopy.textContent = '已复制';
    setTimeout(() => { el.shareCopy.textContent = '复制'; }, 1500);
  });

  document.getElementById('btn-shares').addEventListener('click', openShares);
  el.sharesClose.addEventListener('click', () => hide(el.sharesDialog));
  el.sharesLoadMore.addEventListener('click', () => loadSharesPage(true));
  el.sharesRevokeAll.addEventListener('click', async () => {
    if (!shareRecords.length) return;
    if (!window.confirm('确定撤销全部分享链接吗？撤销后这些链接将立即失效。')) return;
    el.sharesRevokeAll.disabled = true;
    el.sharesRevokeAll.textContent = '正在撤销…';
    try {
      await shareMaintenanceChain.catch(() => {});
      const result = await api('/api/shares?all=1', { method: 'DELETE' });
      shareRecords = [];
      sharesCursor = null;
      renderShares([]);
      notify('已撤销全部分享，共 ' + (result.deleted || 0) + ' 个');
    } catch (e) {
      alert('撤销全部分享失败：' + e.message);
    } finally {
      el.sharesRevokeAll.disabled = false;
      el.sharesRevokeAll.textContent = '撤销全部分享';
    }
  });

  async function openShares() {
    show(el.sharesDialog);
    shareRecords = [];
    sharesCursor = null;
    el.sharesRevokeAll.hidden = true;
    el.sharesLoadMore.hidden = true;
    el.sharesList.innerHTML = '<div class="muted">加载中…</div>';
    await loadSharesPage(false);
  }

  async function loadSharesPage(append) {
    const requestSequence = ++sharesRequestSequence;
    el.sharesLoadMore.disabled = true;
    try {
      const params = new URLSearchParams({ limit: '30' });
      if (append && sharesCursor) params.set('cursor', sharesCursor);
      const cursor = '?' + params.toString();
      const page = await api('/api/shares' + cursor);
      if (requestSequence !== sharesRequestSequence) return;
      shareRecords = append ? shareRecords.concat(page.items || []) : (page.items || []);
      sharesCursor = page.cursor || null;
      renderShares(shareRecords);
    } catch (e) {
      if (requestSequence !== sharesRequestSequence) return;
      if (!append) el.sharesList.innerHTML = '<div class="muted">加载失败：' + e.message + '</div>';
      else alert('加载更多分享失败：' + e.message);
    } finally {
      el.sharesLoadMore.disabled = false;
    }
  }

  function renderShares(list) {
    el.sharesRevokeAll.hidden = list.length === 0;
    el.sharesLoadMore.hidden = !sharesCursor;
    if (!list.length) {
      el.sharesList.innerHTML = '<div class="muted">还没有创建过分享</div>';
      return;
    }
    el.sharesList.innerHTML = '';
    list.forEach((s) => {
      const item = document.createElement('div');
      item.className = 'share-item';
      const expired = s.expiresAt && s.expiresAt < Date.now();
      const tags =
        '<span class="tag">' + (s.isFolder ? '文件夹' : '文件') + '</span>' +
        '<span class="tag">' + (s.needsPassword ? '有密码' : '无密码') + '</span>' +
        '<span class="tag' + (expired ? ' warn' : '') + '">' + (expired ? '已过期' : (s.expiresAt ? '至 ' + formatTime(s.expiresAt) : '永久')) + '</span>';
      item.innerHTML =
        '<div class="top"><span class="name"></span></div>' +
        '<div class="tags">' + tags + '</div>' +
        '<div class="url"></div>' +
        '<div class="actions">' +
        '<button class="btn" data-copy>复制链接</button>' +
        '<button class="btn danger" data-revoke>撤销</button>' +
        '</div>';
      item.querySelector('.name').textContent = s.name + '（' + s.path + '）';
      item.querySelector('.url').textContent = s.url;
      item.querySelector('[data-copy]').addEventListener('click', async () => {
        await copyText(s.url);
        item.querySelector('[data-copy]').textContent = '已复制';
        setTimeout(() => { item.querySelector('[data-copy]').textContent = '复制链接'; }, 1500);
      });
      item.querySelector('[data-revoke]').addEventListener('click', async () => {
        if (!window.confirm('撤销该分享链接？')) return;
        await shareMaintenanceChain.catch(() => {});
        await api('/api/shares?id=' + encodeURIComponent(s.id), { method: 'DELETE' });
        shareRecords = shareRecords.filter((record) => record.id !== s.id);
        renderShares(shareRecords);
      });
      el.sharesList.appendChild(item);
    });
  }

  // ---------- 回收站 ----------
  el.btnTrash.addEventListener('click', openTrash);
  el.trashClose.addEventListener('click', () => hide(el.trashDialog));
  el.trashLoadMore.addEventListener('click', () => loadTrashPage(true));

  // 点击对话框外的遮罩即可关闭；卡片内部点击不会触发。
  el.markdownDialog.addEventListener('click', (event) => {
    if (event.target === el.markdownDialog) closeMarkdownDialog();
  });
  [el.shareDialog, el.sharesDialog, el.trashDialog].forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) hide(dialog);
    });
  });

  async function openTrash() {
    show(el.trashDialog);
    trashRecords = [];
    trashCursor = null;
    el.trashLoadMore.hidden = true;
    el.trashList.innerHTML = '<div class="muted">加载中…</div>';
    await loadTrashPage(false);
  }

  async function loadTrashPage(append) {
    el.trashLoadMore.disabled = true;
    try {
      const cursor = append && trashCursor ? '?cursor=' + encodeURIComponent(trashCursor) : '';
      const page = await api('/api/trash' + cursor);
      trashRecords = append ? trashRecords.concat(page.items || []) : (page.items || []);
      trashCursor = page.cursor || null;
      renderTrash(trashRecords);
    } catch (e) {
      if (!append) el.trashList.innerHTML = '<div class="muted">加载失败：' + e.message + '</div>';
      else alert('加载更多回收站记录失败：' + e.message);
    } finally {
      el.trashLoadMore.disabled = false;
    }
  }

  function renderTrash(records) {
    el.trashLoadMore.hidden = !trashCursor;
    if (!records.length) {
      el.trashList.innerHTML = '<div class="muted">回收站为空</div>';
      return;
    }
    el.trashList.innerHTML = '';
    records.forEach((record) => {
      const item = document.createElement('div');
      item.className = 'share-item';
      item.innerHTML =
        '<div class="top"><span class="name"></span></div>' +
        '<div class="tags"><span class="tag kind"></span><span class="tag status"></span></div>' +
        '<div class="url"></div><div class="muted deleted-at"></div>' +
        '<div class="actions"></div>';
      item.querySelector('.name').textContent = record.name;
      item.querySelector('.kind').textContent = record.isFolder ? '文件夹' : '文件';
      item.querySelector('.status').textContent = record.status === 'ready' ? '可恢复' : '处理中';
      item.querySelector('.url').textContent = '原位置：' + record.originalPath;
      item.querySelector('.deleted-at').textContent = '删除于 ' + formatTime(record.deletedAt);
      const actions = item.querySelector('.actions');

      if (record.status === 'ready') {
        const restore = document.createElement('button');
        restore.className = 'btn';
        restore.textContent = '恢复';
        restore.addEventListener('click', async () => {
          restore.disabled = true;
          try {
            await restoreTrashItem(record);
            await openTrash();
            if (state.searching) await searchDrive(false);
            else await refreshCurrentDirectory();
          } catch (e) {
            alert('恢复失败：' + e.message);
            restore.disabled = false;
          }
        });
        actions.appendChild(restore);

        const purge = document.createElement('button');
        purge.className = 'btn danger';
        purge.textContent = '永久删除';
        purge.addEventListener('click', async () => {
          if (!window.confirm('永久删除「' + record.name + '」吗？此操作无法恢复。')) return;
          purge.disabled = true;
          try {
            await api('/api/trash?id=' + encodeURIComponent(record.id), { method: 'DELETE' });
            notify('已永久删除「' + record.name + '」');
            await openTrash();
          } catch (e) {
            alert('永久删除失败：' + e.message);
            purge.disabled = false;
          }
        });
        actions.appendChild(purge);
      } else {
        const resume = document.createElement('button');
        resume.className = 'btn';
        resume.textContent = '继续处理';
        resume.addEventListener('click', async () => {
          resume.disabled = true;
          try {
            await trashItem({
              kind: record.isFolder ? 'folder' : 'file',
              path: record.originalPath,
              name: record.name,
            }, record.id);
            await openTrash();
          } catch (e) {
            alert('继续处理失败：' + e.message);
            resume.disabled = false;
          }
        });
        actions.appendChild(resume);
      }
      el.trashList.appendChild(item);
    });
  }

  // ---------- 启动 ----------
  checkAuth();
})();
