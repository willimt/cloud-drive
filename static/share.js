// 公开分享页：密码校验、文件夹浏览、下载/预览
(function () {
  'use strict';

  // 只提取 /s/{id} 中的单个路径段，并兼容消息应用追加的尾斜杠。
  // 之前直接移除 `/s/`，尾斜杠会被拼进 API 地址，最终被误报为“链接不存在”。
  function shareIdFromPath(pathname) {
    const match = String(pathname || '').match(/(?:^|\/)s\/([^/]+)\/?$/i);
    if (!match) return '';
    try { return decodeURIComponent(match[1]).trim(); } catch (e) { return ''; }
  }

  const id = shareIdFromPath(location.pathname);
  const root = document.getElementById('root');
  const state = { rel: '', files: [], folders: [], cursor: null, info: null };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtSize(n) {
    if (n == null) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(n >= 10 || i === 0 ? 0 : 1) + ' ' + u[i];
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  async function getJSON(url, opts) {
    const r = await fetch(url, opts);
    let data = {};
    try { data = await r.json(); } catch (e) { data = { error: await r.text() }; }
    return { status: r.status, data };
  }

  function showMessage(msg) {
    root.innerHTML =
      '<div class="share-shell"><div class="share-card">' +
      '<div class="share-logo">📭</div><h1>' + esc(msg) + '</h1></div></div>';
  }

  function showPassword() {
    root.innerHTML =
      '<div class="share-shell"><div class="share-card">' +
      '<div class="share-logo">🔒</div>' +
      '<h1>' + esc(state.info.name) + '</h1>' +
      '<p class="muted">此分享已加密，请输入密码</p>' +
      '<input id="pwd" type="password" placeholder="分享密码" autocomplete="off" />' +
      '<button id="pwd-btn" class="btn primary">查看</button>' +
      '<p id="pwd-err" class="muted" style="color:#ef4444"></p>' +
      '</div></div>';
    const btn = document.getElementById('pwd-btn');
    const input = document.getElementById('pwd');
    const doVerify = () => verify(input.value);
    btn.addEventListener('click', doVerify);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doVerify(); });
    input.focus();
  }

  async function verify(pwd) {
    const r = await getJSON('/api/share/' + encodeURIComponent(id) + '/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd }),
    });
    if (r.status !== 200) {
      document.getElementById('pwd-err').textContent = r.data.error || '密码错误';
      return;
    }
    await main();
  }

  async function loadList(append) {
    if (append && !state.cursor) return;
    const cursor = append ? '&cursor=' + encodeURIComponent(state.cursor) : '';
    const r = await getJSON('/api/share/' + encodeURIComponent(id) + '/list?path=' + encodeURIComponent(state.rel) + cursor);
    if (r.status !== 200) { showMessage(r.data.error || '加载失败'); return; }
    if (append) {
      const fileMap = new Map(state.files.map((f) => [f.rel, f]));
      for (const file of r.data.files || []) fileMap.set(file.rel, file);
      state.files = Array.from(fileMap.values());
      state.folders = Array.from(new Set(state.folders.concat(r.data.folders || [])));
    } else {
      state.files = r.data.files || [];
      state.folders = r.data.folders || [];
    }
    state.cursor = r.data.cursor || null;
    renderList();
  }

  function renderBreadcrumb() {
    const parts = state.rel.split('/').filter(Boolean);
    let html = '<div class="share-breadcrumb"><a id="crumb-root" style="cursor:pointer">📁 根目录</a>';
    let acc = '';
    parts.forEach((p) => {
      acc += p + '/';
      html += ' / <a class="crumb" data-rel="' + esc(acc) + '" style="cursor:pointer">' + esc(p) + '</a>';
    });
    html += '</div>';
    return html;
  }

  function renderList() {
    const q = (state.files || []).length + (state.folders || []).length;
    let rows = '';
    (state.folders || []).forEach((f) => {
      const name = f.replace(/\/+$/, '').split('/').pop();
      rows += '<div class="row" data-folder="' + esc(f) + '">' +
        '<div class="row-main"><span class="icon">📁</span><span class="name">' + esc(name) + '</span></div></div>';
    });
    (state.files || []).forEach((f) => {
      const uploadedAt = fmtTime(f.uploaded);
      rows += '<div class="row" data-file="' + esc(f.rel) + '">' +
        '<div class="row-main"><span class="icon">📄</span><span class="name">' + esc(f.name) + '</span>' +
        '<span class="meta">' + fmtSize(f.size) + (uploadedAt ? ' · 上传于 ' + uploadedAt : '') + '</span></div>' +
        '<a class="btn" href="/api/share/' + encodeURIComponent(id) + '/raw?path=' + encodeURIComponent(f.rel) + '&dl=1">下载</a></div>';
    });

    root.innerHTML =
      '<div class="share-shell">' +
      '<div class="share-top"><div class="share-title">📁 ' + esc(state.info.name) + '</div></div>' +
      '<div class="share-card" style="text-align:left">' +
      renderBreadcrumb() +
      '<div class="share-list">' + (rows || '<div class="muted">此目录为空</div>') + '</div>' +
      (state.cursor ? '<button id="share-load-more" class="btn" style="margin:12px auto 0">加载更多</button>' : '') +
      '</div></div>';

    const crumbRoot = document.getElementById('crumb-root');
    if (crumbRoot) crumbRoot.addEventListener('click', () => { state.rel = ''; loadList(); });
    document.querySelectorAll('.crumb').forEach((a) => {
      a.addEventListener('click', () => { state.rel = a.dataset.rel; loadList(); });
    });
    document.querySelectorAll('[data-folder]').forEach((r) => {
      r.addEventListener('click', () => { state.rel = r.dataset.folder; loadList(); });
    });
    document.querySelectorAll('[data-file]').forEach((r) => {
      r.addEventListener('click', (e) => {
        if (e.target.closest('a')) return; // 下载按钮
        const f = state.files.find((x) => x.rel === r.dataset.file);
        if (f) preview(f);
      });
    });
    const loadMore = document.getElementById('share-load-more');
    if (loadMore) loadMore.addEventListener('click', () => loadList(true));
  }

  function preview(f) {
    const url = '/api/share/' + encodeURIComponent(id) + '/raw?path=' + encodeURIComponent(f.rel);
    const name = (f.name || '').toLowerCase();
    const isImg = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name);
    const isVideo = /\.(mp4|webm|mov|m4v)$/i.test(name);
    let media = '';
    if (isImg) media = '<img src="' + url + '" style="max-width:100%;border-radius:10px" />';
    else if (isVideo) media = '<video controls autoplay src="' + url + '" style="max-width:100%;border-radius:10px"></video>';
    root.innerHTML =
      '<div class="share-shell"><div class="share-card">' +
      '<div class="share-logo">📄</div><h1>' + esc(f.name) + '</h1>' +
      media +
      '<a class="btn primary" href="' + url + '&dl=1">下载文件</a>' +
      '<a class="btn ghost" id="back" style="cursor:pointer">返回</a>' +
      '</div></div>';
    document.getElementById('back').addEventListener('click', loadList);
  }

  function renderFile() {
    const name = state.info.name;
    const url = '/api/share/' + encodeURIComponent(id) + '/raw';
    const isImg = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name || '');
    const isVideo = /\.(mp4|webm|mov|m4v)$/i.test(name || '');
    let media = '';
    if (isImg) media = '<img src="' + url + '" style="max-width:100%;border-radius:10px" />';
    else if (isVideo) media = '<video controls autoplay src="' + url + '" style="max-width:100%;border-radius:10px"></video>';
    root.innerHTML =
      '<div class="share-shell"><div class="share-card">' +
      '<div class="share-logo">📄</div><h1>' + esc(name) + '</h1>' +
      media +
      '<a class="btn primary" href="' + url + '&dl=1">下载文件</a>' +
      '</div></div>';
  }

  async function main() {
    if (!/^[a-f0-9]{24}$/i.test(id)) {
      showMessage('分享链接格式不正确');
      return;
    }

    const r = await getJSON('/api/share/' + encodeURIComponent(id), { cache: 'no-store' });
    if (r.status === 404) { showMessage('分享链接不存在'); return; }
    if (r.status === 410) { showMessage('该分享链接已过期'); return; }
    if (r.status !== 200) { showMessage(r.data.error || '加载失败'); return; }

    state.info = r.data;
    if (!state.info.authenticated) {
      if (state.info.needsPassword) { showPassword(); return; }

      // 无密码分享也签发分享会话；raw/list 接口始终只接受受签名的会话。
      const verified = await getJSON('/api/share/' + encodeURIComponent(id) + '/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: '' }),
      });
      if (verified.status !== 200) {
        showMessage(verified.data.error || '分享验证失败');
        return;
      }
      return main();
    }
    if (state.info.isFolder) { await loadList(); }
    else { renderFile(); }
  }

  main();
})();
