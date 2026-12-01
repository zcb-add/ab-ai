const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtSize(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

async function refreshStats() {
  try {
    const [h, s] = await Promise.all([api('/api/health'), api('/api/stats')]);
    $('#health').textContent = h.ollama ? '● 就绪' : '● 模型未启动';
    $('#health').classList.toggle('ok', h.ollama);
    $('#stats').textContent = `${s.documents} 篇文档 · ${s.chunks} 个片段`;
    $('#model-line').textContent = `${s.chatModel} · 向量模型 ${s.embedModel}`;
    const docs = await api('/api/documents');
    $('#docs').innerHTML = docs.documents.length
      ? docs.documents.map((d) => `
        <div class="doc-row">
          <span class="doc-name">${esc(d.title)}</span>
          <span class="muted">${d.chunks} 片段 · ${fmtSize(d.size)}</span>
        </div>`).join('')
      : '<div class="empty">还没有资料，先上传几份文档</div>';
  } catch (err) {
    $('#health').textContent = '● 服务未响应';
  }
}

$('#ask-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = $('#question').value.trim();
  if (!question) return;
  const box = $('#answer');
  box.hidden = false;
  box.innerHTML = '<div class="thinking">正在检索本地资料并生成回答…</div>';
  const btn = $('#ask-form button');
  btn.disabled = true;
  try {
    const data = await api('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, top: 5 }),
    });
    box.innerHTML = `
      <div class="answer-text">${esc(data.answer).replace(/\n/g, '<br>')}</div>
      ${data.hits?.length ? `<details class="hits"><summary>参考片段 ${data.hits.length} 条</summary>${
        data.hits.map((h, i) => `<div class="hit"><b>[${i + 1}] ${esc(h.title)}</b> · 相似度 ${(h.score * 100).toFixed(0)}%<p>${esc(h.preview)}…</p></div>`).join('')
      }</details>` : ''}`;
  } catch (err) {
    box.innerHTML = `<div class="err">${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
});

const dz = $('#dropzone');
const input = $('#file-input');
dz.addEventListener('click', () => input.click());
input.addEventListener('change', () => { upload([...input.files]); input.value = ''; });
['dragover', 'dragenter'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', (e) => upload([...(e.dataTransfer?.files || [])]));

async function upload(files) {
  // 入库需要管理令牌：首次上传时询问一次，之后存在本地
  let token = localStorage.getItem('lab-rag-admin-token') || '';
  if (!token) {
    token = prompt('请输入管理令牌（见服务器 data/admin-token.txt）') || '';
    if (!token) return;
    localStorage.setItem('lab-rag-admin-token', token);
  }

  for (const file of files) {
    toast(`正在入库：${file.name}`);
    try {
      const res = await fetch('/api/ingest', {
        method: 'POST',
        headers: {
          'X-Filename': encodeURIComponent(file.name),
          'X-Admin-Token': token,
          'Content-Type': 'application/octet-stream',
        },
        body: file,
      });
      const data = await res.json();
      if (res.status === 401) {
        localStorage.removeItem('lab-rag-admin-token');
        throw new Error('管理令牌不正确，请重试');
      }
      if (!res.ok) throw new Error(data.error || '入库失败');
      toast(data.skipped ? `${file.name} 已存在，跳过` : `${file.name} 入库完成（${data.chunks} 个片段）`);
    } catch (err) {
      toast(err.message);
    }
  }
  refreshStats();
}

refreshStats();
