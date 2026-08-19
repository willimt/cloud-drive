// 主界面逻辑：登录、目录浏览、上传（含分片）、预览、分享
(function () {
  'use strict';

  const CHUNK = 64 * 1024 * 1024; // 64MB 分片阈值

  const state = {
    cwd: '', // 当前目录，根为 ''，目录以 / 结尾
    files: [],
    folders: [],
    query: '',
    ctx: null, // { kind: 'file'|'folder', path, name }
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
    fileList: $('file-list'),
    empty: $('empty'),
    dropHint: $('drop-hint'),
    fileInput: $('file-input'),
    progressWrap: $('progress-wrap'),
    progressName: $('progress-name'),
    progress: $('progress'),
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
  };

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
    let data;
    try { data = ct.includes('json') ? await r.json() : await r.text(); }
    catch (e) { data = await r.text(); }
    if (!r.ok) throw new Error((data && data.error) || ('请求失败 ' + r.status));
    return data;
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
  async function loadDir() {
    try {
      const d = await api('/api/children?path=' + encodeURIComponent(state.cwd));
      state.files = d.files || [];
      state.folders = d.folders || [];
      renderBreadcrumb();
      renderList();
    } catch (e) {
      el.empty.textContent = '加载失败：' + e.message;
      show(el.empty);
    }
  }

  function renderBreadcrumb() {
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
    const q = state.query.trim().toLowerCase();
    const folders = state.folders.filter((f) => !q || f.toLowerCase().includes(q));
    const files = state.files.filter((f) => !q || (f.name || '').toLowerCase().includes(q));

    el.fileList.innerHTML = '';
    if (!folders.length && !files.length) {
      show(el.empty);
      el.empty.textContent = q ? '没有匹配的文件' : '这里还没有文件';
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
      row.innerHTML =
        '<div class="row-main"><span class="icon">📁</span><span class="name"></span></div>' +
        '<button class="row-more" title="更多">⋯</button>';
      row.querySelector('.name').textContent = name;
      el.fileList.appendChild(row);
    });

    files.forEach((f) => {
      const ic = iconFor(f);
      const row = document.createElement('div');
      row.className = 'row';
      row.dataset.kind = 'file';
      row.dataset.path = f.key;
      row.dataset.name = f.name;
      let iconHtml;
      if (ic.type === 'image') {
        iconHtml = '<img class="thumb" loading="lazy" src="/api/raw?path=' + encodeURIComponent(f.key) + '" alt="" />';
      } else {
        iconHtml = '<span class="icon">' + ic.emoji + '</span>';
      }
      row.innerHTML =
        '<div class="row-main">' + iconHtml +
        '<span class="name"></span><span class="meta"></span></div>' +
        '<button class="row-more" title="更多">⋯</button>';
      row.querySelector('.name').textContent = f.name;
      row.querySelector('.meta').textContent = formatSize(f.size) + ' · ' + formatTime(f.uploaded);
      el.fileList.appendChild(row);
    });
  }

  el.fileList.addEventListener('click', (e) => {
    const more = e.target.closest('.row-more');
    const row = e.target.closest('.row');
    if (!row) return;
    const path = row.dataset.path;
    if (more) {
      e.stopPropagation();
      openCtxMenu(e, row.dataset.kind, path, row.dataset.name);
      return;
    }
    if (row.dataset.kind === 'folder') {
      state.cwd = path;
      state.query = '';
      el.search.value = '';
      loadDir();
    } else {
      previewFile({ key: path, name: row.dataset.name, contentType: null });
    }
  });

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
    items.push({ label: '删除', action: () => remove(kind, path), danger: true });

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
    if (e.key === 'Escape') { hide(el.ctxMenu); hide(el.preview); hide(el.shareDialog); hide(el.sharesDialog); }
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

  async function mkdir() {
    const name = window.prompt('新建文件夹名称');
    if (!name) return;
    await api('/api/write?path=' + encodeURIComponent(state.cwd + name) + '&op=mkdir', { method: 'PUT' });
    loadDir();
  }

  async function rename(kind, path, name) {
    const newName = window.prompt('重命名为', name);
    if (!newName || newName === name) return;
    const isFolder = kind === 'folder';
    const to = parentOf(path) + newName + (isFolder ? '/' : '');
    await api('/api/write?op=move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: path, to }),
    });
    loadDir();
  }

  async function move(kind, path, name) {
    const isFolder = kind === 'folder';
    const target = window.prompt('移动到哪个目录？（相对根目录，以 / 结尾，留空 = 根目录）', parentOf(path));
    if (target === null) return;
    let dir = (target || '').trim();
    if (dir && !dir.endsWith('/')) dir += '/';
    const to = dir + name + (isFolder ? '/' : '');
    await api('/api/write?op=move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: path, to }),
    });
    loadDir();
  }

  async function remove(kind, path) {
    if (!window.confirm('确定删除「' + basename(path) + '」吗？' + (kind === 'folder' ? '（包含其中所有内容）' : ''))) return;
    await api('/api/write?path=' + encodeURIComponent(path), { method: 'DELETE' });
    loadDir();
  }

  function download(path) {
    const a = document.createElement('a');
    a.href = '/api/raw?path=' + encodeURIComponent(path) + '&dl=1';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ---------- 上传 ----------
  function showProgress(name, val) {
    show(el.progressWrap);
    el.progressName.textContent = name;
    el.progress.value = val;
  }
  function hideProgress() {
    hide(el.progressWrap);
  }

  async function uploadOne(path, file) {
    showProgress(file.name, 0);
    try {
      if (file.size >= CHUNK) {
        await multipartUpload(path, file);
      } else {
        const r = await fetch('/api/write?path=' + encodeURIComponent(path), { method: 'PUT', body: file });
        if (r.status === 401) { showLogin(); throw new Error('未登录'); }
        if (!r.ok) throw new Error((await r.text()) || '上传失败');
      }
      showProgress(file.name, 100);
    } catch (e) {
      alert('上传失败：' + e.message);
    } finally {
      setTimeout(hideProgress, 800);
    }
  }

  async function multipartUpload(path, file) {
    const cr = await fetch('/api/write?path=' + encodeURIComponent(path) + '&uploads', {
      method: 'POST',
      headers: { 'x-content-type': file.type || 'application/octet-stream' },
    });
    if (!cr.ok) throw new Error(await cr.text());
    const { uploadId } = await cr.json();

    const parts = [];
    let done = 0;
    let partNumber = 1;
    for (let i = 0; i < file.size; i += CHUNK, partNumber++) {
      const chunk = file.slice(i, Math.min(i + CHUNK, file.size));
      const pr = await fetch('/api/write?path=' + encodeURIComponent(path) + '&uploadId=' + uploadId + '&partNumber=' + partNumber, {
        method: 'PUT',
        body: chunk,
      });
      if (!pr.ok) throw new Error(await pr.text());
      parts.push({ partNumber, etag: pr.headers.get('etag') });
      done += chunk.size;
      showProgress(file.name, Math.floor((done / file.size) * 100));
    }

    const fin = await fetch('/api/write?path=' + encodeURIComponent(path) + '&uploadId=' + uploadId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts }),
    });
    if (!fin.ok) throw new Error(await fin.text());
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

  // 搜索
  el.search.addEventListener('input', () => {
    state.query = el.search.value;
    renderList();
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

  // ---------- 启动 ----------
  checkAuth();
})();
