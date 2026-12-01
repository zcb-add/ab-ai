/**
 * lab-web · 实验室登记站  ———————————————— 维护者须知 ————————————————
 *
 * 职责：表单登记 / 记录查询 / 文件上传下载 / 管理员登录。与 AI 完全无关。
 *
 * 运行：node server.mjs [端口]        默认 18080
 * 依赖：Node.js >= 24（用到无需开关的内置 node:sqlite），零第三方依赖
 *
 * 数据表（data/lab.db）：
 *   items    登记记录（name/contact/title/content/created_at）
 *   files    文件元数据（name 原始名 / stored 磁盘名 / size / mime / uploader）
 *   sessions 管理员会话（token / expires_at）
 *   settings 键值配置（admin_password 存 scrypt 哈希）
 *
 * 两个容易踩的点：
 *   1. 上传不是 multipart，而是「原始字节流 + X-Filename / X-Uploader 头」。
 *      这样服务端可以直接 pipe 到磁盘，不用把大文件读进内存。
 *      改前端上传逻辑时，务必同步这两个头，见 public/app.js 的 uploadOne()。
 *   2. 会话存数据库而不是内存，服务重启后管理员不用重新登录。
 *      删除 sessions 表即强制所有人重新登录。
 *
 * 扩展提示：静态资源走 serveStatic()，往 public/ 丢文件即可，不用改路由。
 * ————————————————————————————————————————————————————————————————
 */
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 18080);
const PUBLIC_DIR = join(HERE, 'public');
const DATA_DIR = join(HERE, 'data');
const UPLOAD_DIR = join(DATA_DIR, 'uploads');
const DB_PATH = join(DATA_DIR, 'lab.db');

const SITE_TITLE = '实验室共享站';          // ← 想改站点名改这里
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 单文件上限 500 MB
const MAX_JSON_BYTES = 2 * 1024 * 1024;     // JSON 请求体上限 2 MB
const SESSION_DAYS = 7;

for (const dir of [DATA_DIR, UPLOAD_DIR]) mkdirSync(dir, { recursive: true });

/* ───────────────────────── 数据库 ───────────────────────── */

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS items (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    contact    TEXT    NOT NULL DEFAULT '',
    title      TEXT    NOT NULL DEFAULT '',
    content    TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS files (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    stored     TEXT    NOT NULL,
    size       INTEGER NOT NULL,
    mime       TEXT    NOT NULL DEFAULT 'application/octet-stream',
    uploader   TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT    PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT    PRIMARY KEY,
    value      TEXT    NOT NULL
  );
`);

const getSetting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
const setSetting = (key, value) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// 首次启动生成随机管理员密码，并打印到控制台
let firstRunPassword = null;
if (!getSetting('admin_password')) {
  firstRunPassword = 'lab-' + randomBytes(3).toString('hex');
  setSetting('admin_password', hashPassword(firstRunPassword));
}

/* ───────────────────────── 工具函数 ───────────────────────── */

const nowISO = () => new Date().toISOString();

function sendJSON(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function createSession() {
  const token = randomBytes(24).toString('hex');
  const expiresAt = Date.now() + SESSION_DAYS * 86400_000;
  db.prepare('INSERT INTO sessions (token, expires_at) VALUES (?, ?)').run(token, expiresAt);
  return { token, expiresAt };
}

function isAdmin(req) {
  const token = parseCookies(req).sid;
  if (!token) return false;
  const row = db.prepare('SELECT expires_at FROM sessions WHERE token = ?').get(token);
  if (!row) return false;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return false;
  }
  return true;
}

async function readJSONBody(req, limit = MAX_JSON_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON 格式错误'), { status: 400 });
  }
}

const clean = (value, max = 2000) => String(value ?? '').replace(/\s+$/g, '').slice(0, max).trim();

function safeDecode(value) {
  try {
    return decodeURIComponent(String(value ?? ''));
  } catch {
    return String(value ?? '');
  }
}

function sanitizeFilename(name) {
  const base = String(name || 'file').split(/[\\/]/).pop() || 'file';
  return base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').slice(0, 180) || 'file';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = normalize(join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + sep) && filePath !== join(PUBLIC_DIR, 'index.html')) {
    return sendText(res, 403, '403 Forbidden');
  }
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) return sendText(res, 404, '404 Not Found');
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': extname(filePath) === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    createReadStream(filePath).pipe(res);
  } catch {
    sendText(res, 404, '404 Not Found');
  }
}

async function handleUpload(req, res) {
  const uploader = clean(safeDecode(req.headers['x-uploader']), 60);
  const original = sanitizeFilename(safeDecode(req.headers['x-filename'] || 'file'));
  const mime = String(req.headers['content-type'] || 'application/octet-stream');
  const ext = extname(original).toLowerCase().slice(0, 12);
  const stored = `${Date.now()}-${randomBytes(5).toString('hex')}${ext}`;
  const dest = join(UPLOAD_DIR, stored);

  let received = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (received > MAX_UPLOAD_BYTES) {
        return cb(Object.assign(new Error('文件过大'), { code: 'ETOOBIG' }));
      }
      cb(null, chunk);
    },
  });

  try {
    await pipeline(req, counter, createWriteStream(dest));
  } catch (err) {
    await unlink(dest).catch(() => {});
    if (err.code === 'ETOOBIG') {
      return sendJSON(res, 413, { error: `文件超过 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB 上限` });
    }
    return sendJSON(res, 400, { error: '上传中断' });
  }

  if (received === 0) {
    await unlink(dest).catch(() => {});
    return sendJSON(res, 400, { error: '文件为空' });
  }

  const info = db
    .prepare('INSERT INTO files (name, stored, size, mime, uploader, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(original, stored, received, mime, uploader, nowISO());

  sendJSON(res, 201, {
    id: Number(info.lastInsertRowid),
    name: original,
    size: received,
    uploader,
    created_at: nowISO(),
  });
}

/* ───────────────────────── 路由 ───────────────────────── */

const server = createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;

  res.on('finish', () => {
    const who = req.socket.remoteAddress?.replace('::ffff:', '') ?? '-';
    console.log(`${nowISO()} ${who} ${method} ${path} ${res.statusCode} ${Date.now() - started}ms`);
  });

  try {
    /* ---------- 会话 ---------- */
    if (path === '/api/me' && method === 'GET') {
      return sendJSON(res, 200, { admin: isAdmin(req), title: SITE_TITLE });
    }

    if (path === '/api/login' && method === 'POST') {
      const body = await readJSONBody(req);
      const stored = getSetting('admin_password');
      if (!verifyPassword(clean(body.password, 200), stored)) {
        return sendJSON(res, 401, { error: '密码不正确' });
      }
      const { token, expiresAt } = createSession();
      res.setHeader(
        'Set-Cookie',
        `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor((expiresAt - Date.now()) / 1000)}`,
      );
      return sendJSON(res, 200, { admin: true });
    }

    if (path === '/api/logout' && method === 'POST') {
      const token = parseCookies(req).sid;
      if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return sendJSON(res, 200, { ok: true });
    }

    if (path === '/api/admin/password' && method === 'POST') {
      if (!isAdmin(req)) return sendJSON(res, 401, { error: '请先登录' });
      const body = await readJSONBody(req);
      const next = clean(body.next, 200);
      if (next.length < 6) return sendJSON(res, 400, { error: '新密码至少 6 位' });
      setSetting('admin_password', hashPassword(next));
      db.prepare('DELETE FROM sessions').run();
      res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return sendJSON(res, 200, { ok: true, message: '密码已更新，请重新登录' });
    }

    /* ---------- 登记记录 ---------- */
    if (path === '/api/items' && method === 'GET') {
      const q = clean(url.searchParams.get('q'), 100);
      const limit = Math.min(Number(url.searchParams.get('limit') || 200), 500);
      const rows = q
        ? db
            .prepare(
              `SELECT * FROM items
               WHERE name LIKE ? OR contact LIKE ? OR title LIKE ? OR content LIKE ?
               ORDER BY id DESC LIMIT ?`,
            )
            .all(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, limit)
        : db.prepare('SELECT * FROM items ORDER BY id DESC LIMIT ?').all(limit);
      const total = db.prepare('SELECT COUNT(*) AS n FROM items').get().n;
      return sendJSON(res, 200, { items: rows, total });
    }

    if (path === '/api/items' && method === 'POST') {
      const body = await readJSONBody(req);
      const name = clean(body.name, 60);
      const content = clean(body.content, 5000);
      if (!name) return sendJSON(res, 400, { error: '请填写姓名' });
      if (!content) return sendJSON(res, 400, { error: '请填写内容' });
      const info = db
        .prepare('INSERT INTO items (name, contact, title, content, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(name, clean(body.contact, 100), clean(body.title, 120), content, nowISO());
      return sendJSON(res, 201, { id: Number(info.lastInsertRowid) });
    }

    const itemMatch = path.match(/^\/api\/items\/(\d+)$/);
    if (itemMatch && method === 'DELETE') {
      if (!isAdmin(req)) return sendJSON(res, 401, { error: '需要管理员权限' });
      db.prepare('DELETE FROM items WHERE id = ?').run(Number(itemMatch[1]));
      return sendJSON(res, 200, { ok: true });
    }

    /* ---------- 文件 ---------- */
    if (path === '/api/files' && method === 'GET') {
      const rows = db
        .prepare('SELECT id, name, size, mime, uploader, created_at FROM files ORDER BY id DESC LIMIT 500')
        .all();
      const totalBytes = db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM files').get().n;
      return sendJSON(res, 200, { files: rows, totalBytes });
    }

    if (path === '/api/files' && method === 'POST') {
      return handleUpload(req, res);
    }

    const fileMatch = path.match(/^\/api\/files\/(\d+)(\/download)?$/);
    if (fileMatch) {
      const row = db.prepare('SELECT * FROM files WHERE id = ?').get(Number(fileMatch[1]));
      if (!row) return sendJSON(res, 404, { error: '文件不存在' });

      if (fileMatch[2] && method === 'GET') {
        const filePath = join(UPLOAD_DIR, row.stored);
        try {
          const info = await stat(filePath);
          res.writeHead(200, {
            'Content-Type': row.mime || 'application/octet-stream',
            'Content-Length': info.size,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
            'Cache-Control': 'no-store',
          });
          createReadStream(filePath).pipe(res);
        } catch {
          sendJSON(res, 410, { error: '文件已被删除' });
        }
        return;
      }

      if (method === 'DELETE') {
        if (!isAdmin(req)) return sendJSON(res, 401, { error: '需要管理员权限' });
        db.prepare('DELETE FROM files WHERE id = ?').run(row.id);
        await unlink(join(UPLOAD_DIR, row.stored)).catch(() => {});
        return sendJSON(res, 200, { ok: true });
      }
    }

    /* ---------- 静态资源 ---------- */
    if (method === 'GET' || method === 'HEAD') {
      return serveStatic(res, safeDecode(path));
    }

    sendJSON(res, 404, { error: '接口不存在' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('未处理异常:', err);
    if (!res.headersSent) sendJSON(res, status, { error: err.message || '服务器内部错误' });
    else res.end();
  }
});

/* ───────────────────────── 启动 ───────────────────────── */

server.listen(PORT, process.env.LAB_BIND || '0.0.0.0', () => {
  const lan = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.internal || a.family === 'IPv6' && a.address.startsWith('fe80')) continue;
      const host = a.family === 'IPv6' ? `[${a.address}]` : a.address;
      lan.push(`    http://${host}:${PORT}/   (${name})`);
    }
  }
  console.log('');
  console.log(`  ${SITE_TITLE} 已启动`);
  console.log(`  数据目录: ${DATA_DIR}`);
  console.log('  访问地址:');
  console.log(`    http://127.0.0.1:${PORT}/   (本机)`);
  console.log(lan.join('\n') || '    (未检测到局域网地址)');
  if (firstRunPassword) {
    console.log('');
    console.log('  ⚠ 首次启动，已生成管理员密码（请记录，仅显示这一次）:');
    console.log(`      管理员密码: ${firstRunPassword}`);
    console.log('      登录后在页面右上角「管理」中可修改。');
  }
  console.log('');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请换一个端口：node server.mjs 18081`);
    process.exit(1);
  }
  throw err;
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n正在关闭服务…');
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
