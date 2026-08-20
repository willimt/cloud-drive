// 主界面逻辑：登录、目录浏览、上传（含分片）、预览、分享
(function () {
  'use strict';

  const CHUNK = 64 * 1024 * 1024; // 64MB 分片阈值

  const state = {
    cwd: '', // 当前目录，根为 ''，目录以 / 结尾
    files: [],
    folders: [],
    cursor: null,
    query: '',
    searching: false,
    ctx: null, // { kind: 'file'|'folder', path, name }
    selected: new Map(),
    view: localStorage.getItem('cloud-drive-view') === 'grid' ? 'grid' : 'list',
  };

  const $ = (id) => document.getElementById(id);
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
    sharesClose: $('shares-close'),
    trashDialog: $('trash-dialog'),
    trashList: $('trash-list'),
    trashClose: $('trash-close'),
  };
  let uploadControl = null;
  let hideProgressTimer = null;
  let searchTimer = null;

  // ---------- 基础工具 ----------
  function show(node) { node.hidden = false; }
  function hide(node) { node.hidden = true; }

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
    try {
      if (append && !state.cursor) return;
      if (!append) {
        clearSelection(false);
        state.searching = false;
        state.query = '';
        el.search.value = '';
      }
      if (append) {
        el.loadMore.disabled = true;
        el.loadMore.textContent = '加载中…';
      }
      const cursor = append ? '&cursor=' + encodeURIComponent(state.cursor) : '';
      const d = await api('/api/children?path=' + encodeURIComponent(state.cwd) + cursor);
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
      renderBreadcrumb();
      renderList();
    } catch (e) {
      el.empty.textContent = '加载失败：' + e.message;
      show(el.empty);
    } finally {
      el.loadMore.disabled = false;
      el.loadMore.textContent = '加载更多';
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
    root.addEventListener('click', () => { state.cwd = ''; loadDir(); });
    el.breadcrumb.appendChild(root);

    let acc = '';
    parts.forEach((p) => {
      acc += p + '/';
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '/';
      el.breadcrumb.appendChild(sep);
      const a = document.createElement('a');
      a.textContent = p;
      a.addEventListener('click', () => { state.cwd = acc; loadDir(); });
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

  function renderList() {
    const folders = state.folders;
    const files = state.files;

    el.fileList.innerHTML = '';
    el.fileList.classList.toggle('grid-view', state.view === 'grid');
    el.btnView.textContent = state.view === 'grid' ? '列表' : '网格';
    if (state.cursor) show(el.loadMore);
    else hide(el.loadMore);
    if (!folders.length && !files.length) {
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
      row.innerHTML =
        '<input class="row-select" type="checkbox" aria-label="选择文件夹"' + (selected ? ' checked' : '') + ' />' +
        '<div class="row-main"><span class="icon">📁</span><span class="name"></span><span class="meta"></span></div>' +
        '<button class="row-more" title="更多">⋯</button>';
      row.querySelector('.name').textContent = name;
      row.querySelector('.meta').textContent = state.searching ? parentOf(f) : '';
      el.fileList.appendChild(row);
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
      let iconHtml;
      if (ic.type === 'image') {
        iconHtml = '<img class="thumb" loading="lazy" src="/api/raw?path=' + encodeURIComponent(f.key) + '&thumb=1" alt="" />';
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
      el.fileList.appendChild(row);
    });
  }

  el.fileList.addEventListener('click', (e) => {
    const more = e.target.closest('.row-more');
    const checkbox = e.target.closest('.row-select');
    const row = e.target.closest('.row');
    if (!row) return;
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
      state.cwd = path;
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
    if (e.key === 'Escape') { hide(el.ctxMenu); hide(el.preview); hide(el.shareDialog); hide(el.sharesDialog); hide(el.trashDialog); }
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
    if (announced) notify('「' + label + '」移动完成，共处理 ' + result.moved + ' 个对象');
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
      loadDir();
    } catch (e) { alert('新建失败：' + e.message); }
  }

  async function rename(kind, path, name) {
    const newName = window.prompt('重命名为', name);
    if (!newName || newName === name) return;
    const isFolder = kind === 'folder';
    const to = parentOf(path) + newName + (isFolder ? '/' : '');
    try {
      await runMove(path, to, name);
      loadDir();
    } catch (e) { alert('重命名失败：' + e.message); }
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
      loadDir();
    } catch (e) { alert('移动失败：' + e.message); }
  }

  async function remove(kind, path) {
    if (!window.confirm('将「' + basename(path) + '」移到回收站吗？' + (kind === 'folder' ? '（包含其中所有内容）' : ''))) return;
    try {
      await trashItem({ kind, path, name: basename(path) });
      loadDir();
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
    await loadDir();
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
    await loadDir();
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
    if (!uploadId || !uploadPath) throw new Error('初始化分片上传返回的数据不完整');

    try {
      const parts = [];
      let done = 0;
      let partNumber = 1;
      for (let i = 0; i < file.size; i += CHUNK, partNumber++) {
        const chunk = file.slice(i, Math.min(i + CHUNK, file.size));
        const partUrl = '/api/write?path=' + encodeURIComponent(uploadPath) + '&uploadId=' + uploadId + '&partNumber=' + partNumber;
        const pr = await uploadPartWithRetry(partUrl, chunk, partNumber, control);
        const etag = pr.headers.get('etag');
        if (!etag) throw new Error('分片上传未返回 ETag');
        parts.push({ partNumber, etag });
        done += chunk.size;
        showProgress(file.name, Math.floor((done / file.size) * 100));
      }

      await waitWhilePaused(control);
      control.controller = new AbortController();
      const fin = await fetch('/api/write?path=' + encodeURIComponent(uploadPath) + '&uploadId=' + uploadId, {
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
        await fetch('/api/write?path=' + encodeURIComponent(uploadPath) + '&uploadId=' + uploadId, { method: 'DELETE' });
      } catch (abortError) {}
      throw e;
    }
  }

  async function uploadFiles(files) {
    for (const file of Array.from(files)) {
      await uploadOne(state.cwd + file.name, file);
    }
    loadDir();
  }

  document.getElementById('btn-upload').addEventListener('click', () => el.fileInput.click());
  document.getElementById('btn-mkdir').addEventListener('click', mkdir);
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
    el.loadMore.disabled = true;
    el.loadMore.textContent = '搜索中…';
    const requestedQuery = query;
    try {
      const cursor = append && state.cursor ? '&cursor=' + encodeURIComponent(state.cursor) : '';
      const result = await api('/api/search?q=' + encodeURIComponent(query) + cursor);
      if (state.query.trim() !== requestedQuery) return;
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
      el.empty.textContent = '搜索失败：' + e.message;
      show(el.empty);
    } finally {
      el.loadMore.disabled = false;
      el.loadMore.textContent = '继续搜索';
    }
  }

  el.search.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    state.query = el.search.value;
    const query = state.query.trim();
    if (!query) {
      state.searching = false;
      state.cursor = null;
      loadDir();
      return;
    }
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

  async function openShares() {
    show(el.sharesDialog);
    el.sharesList.innerHTML = '<div class="muted">加载中…</div>';
    try {
      const list = await api('/api/shares');
      renderShares(list);
    } catch (e) {
      el.sharesList.innerHTML = '<div class="muted">加载失败：' + e.message + '</div>';
    }
  }

  function renderShares(list) {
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
        await api('/api/shares?id=' + encodeURIComponent(s.id), { method: 'DELETE' });
        openShares();
      });
      el.sharesList.appendChild(item);
    });
  }

  // ---------- 回收站 ----------
  el.btnTrash.addEventListener('click', openTrash);
  el.trashClose.addEventListener('click', () => hide(el.trashDialog));

  async function openTrash() {
    show(el.trashDialog);
    el.trashList.innerHTML = '<div class="muted">加载中…</div>';
    try {
      const records = await api('/api/trash');
      renderTrash(records);
    } catch (e) {
      el.trashList.innerHTML = '<div class="muted">加载失败：' + e.message + '</div>';
    }
  }

  function renderTrash(records) {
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
            else await loadDir();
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
