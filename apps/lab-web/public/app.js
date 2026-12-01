/* lab-web · 前端逻辑  ———————————————— 维护者须知 ————————————————
 *
 * 无构建、无框架，原生 JS + DOM。直接打开本文件改，刷新页面即生效。
 *
 * 结构：
 *   state        全局状态（当前是否管理员、搜索词）
 *   api()        统一 fetch 封装，非 2xx 抛错并弹出 toast
 *   loadRecords / loadFiles   从 /api/* 拉数据并渲染
 *   uploadOne()  单文件上传：XHR（为了拿到进度条），原始 body + X-Filename 头
 *
 * 注意：上传协议不是 multipart！服务端按「原始字节流 + 自定义头」接收，
 *       改这里必须同步 apps/lab-web/server.mjs 的 handleUpload()。
 * ———————————————————————————————————————————————————————————————— */

const state = { admin: false, query: '' };

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ---------- 小工具 ---------- */

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtSize(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: options.body && !(options.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

/* ---------- 标签页 ---------- */

$$('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab.dataset.tab}`));
    if (tab.dataset.tab === 'records') loadRecords();
    if (tab.dataset.tab === 'files') loadFiles();
  });
});

/* ---------- 管理员 ---------- */

async function refreshMe() {
  try {
    const me = await api('/api/me');
    state.admin = me.admin;
    if (me.title) {
      $('#site-title').textContent = me.title;
      $('#foot-title').textContent = me.title;
      document.title = me.title;
    }
    $('#admin-btn').textContent = me.admin ? '已登录' : '管理';
    $('#admin-btn').classList.toggle('primary', me.admin);
    $('#modal-login').hidden = me.admin;
    $('#modal-admin').hidden = !me.admin;
    $('#modal-title').textContent = me.admin ? '管理员' : '管理员登录';
    loadRecords();
    loadFiles();
  } catch {
    /* 服务不可达时忽略 */
  }
}

$('#admin-btn').addEventListener('click', () => {
  $('#modal').hidden = false;
  $('#login-error').textContent = '';
  if (!state.admin) $('#login-password').focus();
});

$('#modal-close').addEventListener('click', () => { $('#modal').hidden = true; });
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') $('#modal').hidden = true; });

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('#login-password').value }) });
    $('#login-password').value = '';
    $('#modal').hidden = true;
    toast('已登录为管理员');
    refreshMe();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/admin/password', {
      method: 'POST',
      body: JSON.stringify({ next: $('#new-password').value }),
    });
    $('#new-password').value = '';
    toast(r.message || '密码已更新');
    $('#modal').hidden = true;
    refreshMe();
  } catch (err) {
    toast(err.message);
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  $('#modal').hidden = true;
  toast('已退出登录');
  refreshMe();
});

/* ---------- 登记 ---------- */

const form = $('#item-form');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    await api('/api/items', { method: 'POST', body: JSON.stringify(data) });
    localStorage.setItem('lab-name', data.name || '');
    form.reset();
    toast('提交成功');
    $$('.tab').find((t) => t.dataset.tab === 'records').click();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
});

const savedName = localStorage.getItem('lab-name');
if (savedName) form.elements.namedItem('name').value = savedName;

/* ---------- 记录 ---------- */

async function loadRecords() {
  const listEl = $('#records');
  try {
    const q = encodeURIComponent(state.query);
    const data = await api(`/api/items?q=${q}`);
    $('#record-count').textContent = data.total ? `共 ${data.total} 条` : '';
    if (!data.items.length) {
      listEl.innerHTML = `<div class="empty">${state.query ? '没有匹配的记录' : '还没有记录，去「登记」提交第一条吧'}</div>`;
      return;
    }
    listEl.innerHTML = data.items.map(renderItem).join('');
  } catch (err) {
    listEl.innerHTML = `<div class="empty">加载失败：${escapeHtml(err.message)}</div>`;
  }
}

function renderItem(item) {
  const title = item.title || item.content.slice(0, 40) + (item.content.length > 40 ? '…' : '');
  const contact = item.contact
    ? `<span class="chip">${escapeHtml(item.contact)}</span>`
    : '';
  return `
    <article class="item">
      <div class="item-head">
        <div>
          <div class="item-title">${escapeHtml(title)}</div>
          <div class="muted">${escapeHtml(item.name)} ${contact}</div>
        </div>
        <div class="item-meta">${fmtTime(item.created_at)}</div>
      </div>
      ${item.title ? `<div class="item-body">${escapeHtml(item.content)}</div>` : ''}
      <div class="item-foot">
        <span class="muted">#${item.id}</span>
        ${state.admin ? `<button class="btn small danger" data-delete-item="${item.id}">删除</button>` : ''}
      </div>
    </article>`;
}

$('#records').addEventListener('click', async (e) => {
  const id = e.target.dataset.deleteItem;
  if (!id) return;
  if (!confirm('确定删除这条记录？')) return;
  try {
    await api(`/api/items/${id}`, { method: 'DELETE' });
    toast('已删除');
    loadRecords();
  } catch (err) {
    toast(err.message);
  }
});

let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = e.target.value.trim();
    loadRecords();
  }, 220);
});

/* ---------- 文件 ---------- */

async function loadFiles() {
  const listEl = $('#files');
  try {
    const data = await api('/api/files');
    $('#file-count').textContent = data.files.length
      ? `共 ${data.files.length} 个文件 · ${fmtSize(data.totalBytes)}`
      : '';
    if (!data.files.length) {
      listEl.innerHTML = '<div class="empty">还没有资料，上传第一个文件吧</div>';
      return;
    }
    listEl.innerHTML = data.files.map(renderFile).join('');
  } catch (err) {
    listEl.innerHTML = `<div class="empty">加载失败：${escapeHtml(err.message)}</div>`;
  }
}

function fileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (['pdf'].includes(ext)) return '📕';
  if (['doc', 'docx'].includes(ext)) return '📘';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '📗';
  if (['ppt', 'pptx'].includes(ext)) return '📙';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return '🖼️';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '🗜️';
  if (['mp4', 'mov', 'avi', 'mkv'].includes(ext)) return '🎬';
  return '📄';
}

function renderFile(f) {
  return `
    <article class="item">
      <div class="file-row">
        <span class="file-icon">${fileIcon(f.name)}</span>
        <div class="file-main">
          <div class="file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
          <div class="file-sub">${fmtSize(f.size)} · ${fmtTime(f.created_at)}${f.uploader ? ' · ' + escapeHtml(f.uploader) : ''}</div>
        </div>
        <div class="file-actions">
          <a class="btn small" href="/api/files/${f.id}/download">下载</a>
          ${state.admin ? `<button class="btn small danger" data-delete-file="${f.id}">删除</button>` : ''}
        </div>
      </div>
    </article>`;
}

$('#files').addEventListener('click', async (e) => {
  const id = e.target.dataset.deleteFile;
  if (!id) return;
  if (!confirm('确定删除这个文件？')) return;
  try {
    await api(`/api/files/${id}`, { method: 'DELETE' });
    toast('已删除');
    loadFiles();
  } catch (err) {
    toast(err.message);
  }
});

const dropzone = $('#dropzone');
const fileInput = $('#file-input');

dropzone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  uploadFiles([...fileInput.files]);
  fileInput.value = '';
});

['dragenter', 'dragover'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add('drag');
  }),
);
['dragleave', 'drop'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
  }),
);
dropzone.addEventListener('drop', (e) => {
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) uploadFiles(files);
});

function uploadFiles(files) {
  for (const file of files) uploadOne(file);
}

function uploadOne(file) {
  const row = document.createElement('div');
  row.className = 'upload-row';
  row.innerHTML = `
    <div class="upload-head"><span>${escapeHtml(file.name)}</span> <span class="muted">${fmtSize(file.size)}</span></div>
    <div class="bar"><i></i></div>`;
  $('#upload-list').appendChild(row);
  const bar = row.querySelector('.bar > i');

  const uploader = (form.elements.namedItem('name')?.value || localStorage.getItem('lab-name') || '').trim();
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/files');
  xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  if (uploader) xhr.setRequestHeader('X-Uploader', encodeURIComponent(uploader));

  xhr.upload.addEventListener('progress', (e) => {
    if (e.lengthComputable) bar.style.width = `${Math.round((e.loaded / e.total) * 100)}%`;
  });

  xhr.addEventListener('load', () => {
    let data = {};
    try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
    if (xhr.status >= 200 && xhr.status < 300) {
      row.classList.add('done');
      bar.style.width = '100%';
      setTimeout(() => row.remove(), 1200);
      loadFiles();
    } else {
      row.classList.add('fail');
      row.querySelector('.upload-head').insertAdjacentHTML('beforeend', ` <span>失败：${escapeHtml(data.error || xhr.status)}</span>`);
    }
  });

  xhr.addEventListener('error', () => {
    row.classList.add('fail');
    row.querySelector('.upload-head').insertAdjacentHTML('beforeend', ' <span>上传失败</span>');
  });

  xhr.send(file);
}

/* ---------- 启动 ---------- */

refreshMe();
setInterval(() => {
  if ($('#panel-records').classList.contains('active')) loadRecords();
}, 30000);
