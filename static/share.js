// 公开分享页：密码校验、文件夹浏览、下载/预览
(function () {
  'use strict';

  const id = decodeURIComponent(location.pathname.replace(/^\/s\/?/, '') || '');
  const root = document.getElementById('root');
  const state = { rel: '', files: [], folders: [], info: null };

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
    const r = await getJSON('/api/share/' + id + '/verify', {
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

  async function loadList() {
    const r = await getJSON('/api/share/' + id + '/list?path=' + encodeURIComponent(state.rel));
    if (r.status !== 200) { showMessage(r.data.error || '加载失败'); return; }
    state.files = r.data.files || [];
    state.folders = r.data.folders || [];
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
      rows += '<div class="row" data-file="' + esc(f.rel) + '">' +
        '<div class="row-main"><span class="icon">📄</span><span class="name">' + esc(f.name) + '</span>' +
        '<span class="meta">' + fmtSize(f.size) + '</span></div>' +
        '<a class="btn" href="/api/raw?path=' + encodeURIComponent(f.path) + '&dl=1">下载</a></div>';
    });

    root.innerHTML =
      '<div class="share-shell">' +
      '<div class="share-top"><div class="share-title">📁 ' + esc(state.info.name) + '</div></div>' +
      '<div class="share-card" style="text-align:left">' +
      renderBreadcrumb() +
      '<div class="share-list">' + (rows || '<div class="muted">此目录为空</div>') + '</div>' +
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
  }

  function preview(f) {
    const url = '/api/raw?path=' + encodeURIComponent(f.path);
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
    const abs = state.info.root;
    const name = state.info.name;
    const url = '/api/raw?path=' + encodeURIComponent(abs);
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
    const r = await getJSON('/api/share/' + id);
    if (r.status === 404) { showMessage('分享链接不存在'); return; }
    if (r.status === 410) { showMessage('该分享链接已过期'); return; }
    if (r.status !== 200) { showMessage(r.data.error || '加载失败'); return; }

    state.info = r.data;
    if (state.info.needsPassword && !state.info.authenticated) { showPassword(); return; }
    if (state.info.isFolder) { await loadList(); }
    else { renderFile(); }
  }

  main();
})();
