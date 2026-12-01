/**
 * sync-knowledge.mjs —— 把 D:\lab-ai\knowledge 里的新文档自动同步进 Open WebUI 知识库
 *
 * 用 Node 内置模块（fetch / FormData / crypto），无需第三方依赖。
 * 由计划任务 LabAI-SyncKnowledge 每 10 分钟跑一次。
 *
 * 行为：
 *   - 递归扫描 D:\lab-ai\knowledge，只处理文档类（md/txt/pdf/docx/csv/html/json）
 *   - 跳过图片和 xlsx（图片需视觉模型；xlsx 走 cotton-data 的 import.py）
 *   - 按 sha256 判断是否新增/修改，已同步的跳过
 *   - 上传到 Open WebUI 的「实验室资料库」，不存在则自动创建
 *   - 状态存 data/sync-state.json，凭据存 data/sync-credentials.json
 *
 * 日志：D:\lab-ai\logs\sync.log
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

const ROOT = 'D:\\lab-ai';
const SRC_DIR = join(ROOT, 'knowledge');
const DATA_DIR = join(ROOT, 'data');
const STATE_FILE = join(DATA_DIR, 'sync-state.json');
const CRED_FILE = join(DATA_DIR, 'sync-credentials.json');
const LOG_FILE = join(ROOT, 'logs', 'sync.log');
const BASE = 'http://127.0.0.1:8080';
const KB_NAME = '实验室资料库';
const DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.pdf', '.docx', '.csv', '.tsv', '.html', '.htm', '.json']);

mkdirSync(DATA_DIR, { recursive: true });

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    mkdirSync(join(ROOT, 'logs'), { recursive: true });
    writeFileSync(LOG_FILE, line + '\n', { flag: 'a' });
  } catch {
    /* 日志失败不影响主流程 */
  }
}

const readJSON = (p, dflt) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return dflt;
  }
};

const writeJSON = (p, v) => writeFileSync(p, JSON.stringify(v, null, 1), 'utf8');

async function hashFile(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

async function walk(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) await walk(full, out);
    else if (DOC_EXTS.has(extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

async function signin(cred) {
  const res = await fetch(`${BASE}/api/v1/auths/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cred.email, password: cred.password }),
  });
  if (!res.ok) throw new Error(`登录失败 ${res.status}`);
  const data = await res.json();
  if (!data.token) throw new Error('登录返回里没有 token');
  return data.token;
}

async function ensureKnowledgeBase(token) {
  // 正确接口是 GET /api/v1/knowledge/（不是 /list），返回 {items:[...]}
  const res = await fetch(`${BASE}/api/v1/knowledge/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.ok) {
    const data = await res.json();
    const items = Array.isArray(data) ? data : data.items || [];
    const found = items.find((k) => k.name === KB_NAME);
    if (found) {
      log(`复用已有知识库「${KB_NAME}」 id=${found.id}`);
      return found.id;
    }
  }
  const create = await fetch(`${BASE}/api/v1/knowledge/create`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: KB_NAME, description: '实验室资料，由同步服务自动维护' }),
  });
  if (!create.ok) throw new Error(`创建知识库失败 ${create.status}`);
  const kb = await create.json();
  log(`已创建知识库「${KB_NAME}」 id=${kb.id}`);
  return kb.id;
}

async function uploadFile(token, path) {
  const buf = readFileSync(path);
  const form = new FormData();
  form.append('file', new Blob([buf]), basename(path));
  const res = await fetch(`${BASE}/api/v1/files/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) throw new Error(`上传失败 ${res.status}`);
  const data = await res.json();
  if (!data.id) throw new Error('上传返回里没有 id');
  return data.id;
}

async function waitForProcessing(token, fileId, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${BASE}/api/v1/files/${fileId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const d = await res.json();
      const status = d?.data?.status;
      const hasContent = (d?.data?.content || '').length > 0;
      if (status === 'completed' && hasContent) return true;
      if (status === 'failed') return false;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function addToKB(token, kbId, fileId) {
  // 必须等文件处理完成（抽取文字）再加，否则服务端会报 "content is empty"
  const ready = await waitForProcessing(token, fileId);
  if (!ready) throw new Error('文件处理未完成（超时或失败）');
  const res = await fetch(`${BASE}/api/v1/knowledge/${kbId}/file/add`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_id: fileId }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`加入知识库失败 ${res.status} ${detail.slice(0, 120)}`);
  }
}

async function main() {
  if (!existsSync(SRC_DIR)) {
    log(`源目录不存在，跳过：${SRC_DIR}`);
    return 0;
  }

  const cred = readJSON(CRED_FILE, null);
  if (!cred?.email || !cred?.password) {
    log(`缺少凭据文件 ${CRED_FILE}（需要 {"email":"...","password":"..."}）`);
    return 1;
  }

  const state = readJSON(STATE_FILE, { files: {} });
  const files = await walk(SRC_DIR);
  log(`扫描到 ${files.length} 个文档文件`);

  let token = null;
  let kbId = null;
  let added = 0;
  let skipped = 0;
  let failed = 0;

  for (const path of files) {
    try {
      const info = await stat(path);
      const rel = path.replace(SRC_DIR + '\\', '');
      const sha = await hashFile(path);
      const prev = state.files[rel];

      if (prev && prev.sha256 === sha) {
        skipped++;
        continue;
      }

      if (!token) {
        token = await signin(cred);
        kbId = await ensureKnowledgeBase(token);
      }

      const fileId = await uploadFile(token, path);
      await addToKB(token, kbId, fileId);

      state.files[rel] = {
        sha256: sha,
        size: info.size,
        mtime: info.mtimeMs,
        fileId,
        syncedAt: new Date().toISOString(),
      };
      writeJSON(STATE_FILE, state);
      added++;
      log(`已同步: ${rel} (${(info.size / 1024).toFixed(0)} KB)`);
    } catch (err) {
      failed++;
      log(`失败: ${path} -> ${err.message}`);
    }
  }

  log(`完成：新增 ${added}，跳过 ${skipped}，失败 ${failed}`);
  return failed > 0 ? 2 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    log(`致命错误: ${err.message}`);
    process.exit(1);
  });
