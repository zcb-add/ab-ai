/**
 * lab-rag 本地服务 —— 把知识库以 HTTP 接口暴露给实验室网页使用
 *
 * 启动：node server.mjs [端口]     默认 18082
 * 接口：
 *   GET  /api/health
 *   GET  /api/stats
 *   GET  /api/documents
 *   GET  /api/search?q=关键词&top=5
 *   POST /api/ask        { "question": "...", "top": 5 }
 *   POST /api/ingest     原始字节 + 头 X-Filename
 *   DELETE /api/documents/:id   需要头 X-Admin-Token
 */
import { createServer } from 'node:http';
import { readFileSync, createWriteStream, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { join, extname, normalize, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CONFIG, openDB, search, chat, buildPrompt, ensureModels, ingestFile } from './rag.mjs';

const PORT = Number(process.argv[2] || 18082);
const HERE = import.meta.dirname;
const PUBLIC_DIR = join(HERE, 'public');
const DOCS_DIR = join(HERE, 'data', 'docs');
mkdirSync(DOCS_DIR, { recursive: true });

const db = openDB();

/* 管理令牌：首次启动生成，存在 data/admin-token.txt */
const TOKEN_FILE = join(HERE, 'data', 'admin-token.txt');
if (!existsSync(TOKEN_FILE)) writeFileSync(TOKEN_FILE, randomBytes(12).toString('hex'), 'utf8');
const ADMIN_TOKEN = readFileSync(TOKEN_FILE, 'utf8').trim();

const MAX_UPLOAD = 100 * 1024 * 1024;

// 问答并发上限：生成阶段独占显存，人多了排队而不是一起卡死
const MAX_CONCURRENT_ASK = Number(process.env.MAX_CONCURRENT_ASK || 2);
let inflightAsk = 0;

function sendJSON(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function safeName(name) {
  return String(name || 'file').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').slice(0, 160) || 'file';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = normalize(join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + sep)) return sendJSON(res, 403, { error: 'forbidden' });
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    sendJSON(res, 404, { error: 'not found' });
  }
}

async function readJSON(req, limit = 1 << 20) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('JSON 解析失败'), { status: 400 });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Filename, X-Admin-Token',
    });
    return res.end();
  }

  try {
    if (path === '/api/health') {
      let ollama = false;
      try {
        const r = await fetch(`${CONFIG.ollama}/api/tags`, { signal: AbortSignal.timeout(3000) });
        ollama = r.ok;
      } catch { /* 离线 */ }
      return sendJSON(res, 200, { ok: true, ollama, db: CONFIG.dbPath });
    }

    if (path === '/api/stats') {
      const docs = db.prepare('SELECT COUNT(*) n FROM documents').get().n;
      const chunks = db.prepare('SELECT COUNT(*) n FROM chunks').get().n;
      const bytes = db.prepare('SELECT COALESCE(SUM(size),0) n FROM documents').get().n;
      return sendJSON(res, 200, {
        documents: docs,
        chunks,
        bytes,
        embedModel: CONFIG.embedModel,
        chatModel: CONFIG.chatModel,
      });
    }

    if (path === '/api/documents' && method === 'GET') {
      const rows = db
        .prepare('SELECT id, title, ext, size, created_at, (SELECT COUNT(*) FROM chunks WHERE doc_id = documents.id) AS chunks FROM documents ORDER BY id DESC')
        .all();
      return sendJSON(res, 200, { documents: rows });
    }

    if (path === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendJSON(res, 400, { error: '缺少 q 参数' });
      const top = Math.min(Number(url.searchParams.get('top') || 5), 20);
      const hits = await search(db, q, top);
      return sendJSON(res, 200, { hits });
    }

    if (path === '/api/ask' && method === 'POST') {
      // 生成请求会独占显存，限制并发，防止被反复调用拖垮服务
      if (inflightAsk >= MAX_CONCURRENT_ASK) {
        return sendJSON(res, 429, { error: '当前问答请求过多，请稍后再试' });
      }
      inflightAsk++;
      try {
        const body = await readJSON(req);
        const question = String(body.question || '').trim();
        if (!question) return sendJSON(res, 400, { error: '请输入问题' });
        const top = Math.min(Number(body.top || 5), 10);
        await ensureModels();
        const hits = await search(db, question, top);
        if (!hits.length) return sendJSON(res, 200, { answer: '知识库里还没有资料，先上传一些文件吧。', hits: [] });
        const answer = await chat(buildPrompt(question, hits));
        return sendJSON(res, 200, {
          answer,
          hits: hits.map((h) => ({ title: h.title, score: h.score, preview: h.text.slice(0, 300) })),
        });
      } finally {
        inflightAsk--;
      }
    }

    if (path === '/api/ingest' && method === 'POST') {
      // 入库会改变知识库内容（可能被投毒），必须校验管理令牌
      if (req.headers['x-admin-token'] !== ADMIN_TOKEN) {
        return sendJSON(res, 401, { error: '需要管理令牌（X-Admin-Token）' });
      }
      const name = safeName(decodeURIComponent(String(req.headers['x-filename'] || '')));
      if (!name) return sendJSON(res, 400, { error: '缺少文件名' });
      const target = join(DOCS_DIR, `${Date.now()}-${name}`);
      let received = 0;
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          if (received > MAX_UPLOAD) return cb(Object.assign(new Error('文件过大'), { code: 'ETOOBIG' }));
          cb(null, chunk);
        },
      });
      try {
        await pipeline(req, counter, createWriteStream(target));
      } catch {
        await unlink(target).catch(() => {});
        return sendJSON(res, 413, { error: '文件过大或上传中断' });
      }
      try {
        const result = await ingestFile(db, target);
        return sendJSON(res, 200, { ok: true, ...result });
      } catch (err) {
        await unlink(target).catch(() => {});
        return sendJSON(res, 400, { error: err.message });
      }
    }

    const delMatch = path.match(/^\/api\/documents\/(\d+)$/);
    if (delMatch && method === 'DELETE') {
      if (req.headers['x-admin-token'] !== ADMIN_TOKEN) return sendJSON(res, 401, { error: '需要管理令牌' });
      const id = Number(delMatch[1]);
      db.prepare('DELETE FROM documents WHERE id = ?').run(id);
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'GET') return serveStatic(res, path);
    sendJSON(res, 404, { error: '接口不存在' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) sendJSON(res, status, { error: err.message });
    else res.end();
  }
});

server.listen(PORT, process.env.LAB_BIND || '0.0.0.0', () => {
  console.log(`知识库服务已启动: http://127.0.0.1:${PORT}/`);
  console.log(`管理令牌: ${ADMIN_TOKEN}  (data/admin-token.txt)`);
  console.log(`嵌入模型: ${CONFIG.embedModel}   对话模型: ${CONFIG.chatModel}`);
});
