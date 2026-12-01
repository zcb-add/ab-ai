/**
 * lab-rag · 本地知识库核心  ———————————————— 维护者须知 ————————————————
 *
 * 职责：文档 → 切块 → 向量化 → 检索 → 拼 prompt。不负责 HTTP（见 server.mjs）。
 *
 * 依赖：Node.js >= 24（内置 node:sqlite 无需开关）+ 本机 Ollama(11434)
 * 数据：data/rag.db
 *   documents  文档（sha256 唯一，用于去重）
 *   chunks     片段（text + embedding BLOB + model + dim）
 *   meta       键值
 *
 * 三个关键实现选择：
 *   1) 向量存 BLOB（Float32Array 的原始字节），不存 JSON。
 *      Node 的 Buffer 字节偏移不保证 4 字节对齐，所以读出时必须 slice 拷贝，
 *      直接用 new Float32Array(buf.buffer, byteOffset) 会抛 RangeError。
 *   2) 检索做全量余弦比对，没有向量索引。
 *      几万片段线性扫描在几十毫秒内，量级再大才需要上 ANN（sqlite-vec / hnswlib）。
 *   3) 切块按字符数而非 token 数，优先在句号/换行处断开（chunkText）。
 *      换嵌入模型后必须执行 `node rag.mjs reindex` 重算全部向量。
 *
 * 改动前建议先跑：node rag.mjs stats && node rag.mjs search "随便试试"
 * ————————————————————————————————————————————————————————————————
 */
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, resolve, basename } from 'node:path';
import { execFileSync } from 'node:child_process';

/* ───────── 配置 ───────── */

export const CONFIG = {
  dbPath: join(import.meta.dirname, 'data', 'rag.db'),
  ollama: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
  embedModel: process.env.EMBED_MODEL || 'bge-m3',
  chatModel: process.env.CHAT_MODEL || 'qwen3:14b',
  chunkSize: 700,     // 单块字符数
  chunkOverlap: 120,  // 相邻块重叠字符数
  batchSize: 8,       // 单次嵌入的块数
};

mkdirSync(join(import.meta.dirname, 'data'), { recursive: true });

/* ───────── 数据库 ───────── */

export function openDB() {
  const db = new DatabaseSync(CONFIG.dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS documents (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      title      TEXT    NOT NULL,
      source     TEXT    NOT NULL,
      ext        TEXT    NOT NULL,
      sha256     TEXT    NOT NULL UNIQUE,
      size       INTEGER NOT NULL,
      created_at TEXT    NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chunks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      idx        INTEGER NOT NULL,
      text       TEXT    NOT NULL,
      embedding  BLOB    NOT NULL,
      dim        INTEGER NOT NULL,
      model      TEXT    NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);

    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  return db;
}

/* ───────── Ollama 调用 ───────── */

export async function embed(texts) {
  const res = await fetch(`${CONFIG.ollama}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: CONFIG.embedModel, input: texts }),
  });
  if (!res.ok) throw new Error(`嵌入失败 ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.embeddings;
}

export async function chat(messages, { temperature = 0.2, numCtx = 8192, think = false } = {}) {
  const res = await fetch(`${CONFIG.ollama}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CONFIG.chatModel,
      messages,
      stream: false,
      think,
      options: { temperature, num_ctx: numCtx },
    }),
  });
  if (!res.ok) throw new Error(`生成失败 ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.message?.content ?? '';
}

export async function ensureModels({ requireChat = true } = {}) {
  const res = await fetch(`${CONFIG.ollama}/api/tags`);
  if (!res.ok) throw new Error('Ollama 服务未响应，请先启动 Ollama');
  const tags = await res.json();
  const names = (tags.models || []).map((m) => m.name);
  const needed = requireChat ? [CONFIG.embedModel, CONFIG.chatModel] : [CONFIG.embedModel];
  const missing = needed.filter(
    (m) => !names.some((n) => n === m || n.startsWith(m + ':') || n.split(':')[0] === m.split(':')[0]),
  );
  if (missing.length) throw new Error(`缺少模型：${missing.join(', ')}\n先执行：ollama pull ${missing.join(' && ollama pull ')}`);
  return names;
}

/* ───────── 文本切分 ───────── */

export function chunkText(text, { size = CONFIG.chunkSize, overlap = CONFIG.chunkOverlap } = {}) {
  const clean = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      // 优先在段落 / 句号 / 换行处断开，避免把句子切碎
      const window = clean.slice(start + Math.floor(size * 0.6), end);
      const breakMatch = [...window.matchAll(/[。！？!?\n]/g)].pop();
      if (breakMatch) end = start + Math.floor(size * 0.6) + breakMatch.index + 1;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks.filter(Boolean);
}

/* ───────── 文档解析 ───────── */

const TEXT_EXTS = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.html', '.htm', '.log', '.yaml', '.yml', '.xml']);

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ');
}

function readDocx(file) {
  // docx 本质是 zip，正文在 word/document.xml；用系统自带 tar(bsdtar) 解出该条目
  const tmp = join(process.env.TEMP || '.', `docx-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(tmp, { recursive: true });
  try {
    execFileSync('tar', ['-xf', file, '-C', tmp, 'word/document.xml'], { stdio: 'ignore' });
    const xml = readFileSync(join(tmp, 'word', 'document.xml'), 'utf8');
    return stripHtml(
      xml
        .replace(/<w:p\b[^>]*>/g, '\n')
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<w:br\/>/g, '\n'),
    );
  } finally {
    try { execFileSync('cmd', ['/c', 'rmdir', '/s', '/q', tmp], { stdio: 'ignore' }); } catch { /* 忽略清理失败 */ }
  }
}

export function readDocument(file) {
  const ext = extname(file).toLowerCase();
  if (TEXT_EXTS.has(ext)) {
    let text = readFileSync(file, 'utf8');
    if (ext === '.html' || ext === '.htm') text = stripHtml(text);
    if (ext === '.json') {
      try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* 保持原样 */ }
    }
    return text;
  }
  if (ext === '.docx') return readDocx(file);
  throw new Error(`不支持的格式：${ext}（可先另存为 txt/md 再入库）`);
}

/* ───────── 入库 ───────── */

export async function ingestFile(db, file) {
  const abs = resolve(file);
  const raw = readFileSync(abs);
  const sha = createHash('sha256').update(raw).digest('hex');

  const existing = db.prepare('SELECT id FROM documents WHERE sha256 = ?').get(sha);
  if (existing) return { skipped: true, id: existing.id };

  const text = readDocument(abs);
  const chunks = chunkText(text);
  if (!chunks.length) return { skipped: true, reason: '空文档' };

  const title = basename(abs);
  const info = db
    .prepare('INSERT INTO documents (title, source, ext, sha256, size, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(title, abs, extname(abs).toLowerCase(), sha, raw.length, new Date().toISOString());
  const docId = Number(info.lastInsertRowid);

  const insert = db.prepare('INSERT INTO chunks (doc_id, idx, text, embedding, dim, model) VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < chunks.length; i += CONFIG.batchSize) {
    const batch = chunks.slice(i, i + CONFIG.batchSize);
    const vectors = await embed(batch);
    batch.forEach((text, k) => {
      const vec = Float32Array.from(vectors[k]);
      insert.run(docId, i + k, text, Buffer.from(vec.buffer), vec.length, CONFIG.embedModel);
    });
  }
  return { id: docId, chunks: chunks.length, title };
}

export function collectFiles(target) {
  const abs = resolve(target);
  const info = statSync(abs);
  if (info.isFile()) return [abs];
  const out = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(abs, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.html', '.htm', '.docx'].includes(extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

/* ───────── 检索 ───────── */

const scoreOf = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
};

export async function search(db, query, top = 5) {
  const [qvec] = await embed([query]);
  const queryVec = Float32Array.from(qvec);
  const rows = db.prepare(`
    SELECT c.id, c.text, c.embedding, c.dim, d.title, d.source
    FROM chunks c JOIN documents d ON d.id = c.doc_id
  `).all();

  const scored = [];
  for (const row of rows) {
    const bytes = row.embedding.buffer.slice(row.embedding.byteOffset, row.embedding.byteOffset + row.embedding.byteLength);
    const vec = new Float32Array(bytes);
    scored.push({ ...row, embedding: undefined, score: scoreOf(queryVec, vec) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, top);
}

export function buildPrompt(question, hits) {
  const context = hits
    .map((h, i) => `【资料 ${i + 1}】来源：${h.title}\n${h.text}`)
    .join('\n\n');
  return [
    {
      role: 'system',
      content:
        '你是一个严谨的实验室知识库助手。只依据给出的资料回答问题，不要编造。' +
        '如果资料不足以回答，就直接说“资料中没有相关内容”。回答使用中文，简洁准确，' +
        '并在引用处标注资料编号，例如【资料 1】。',
    },
    { role: 'user', content: `资料：\n${context}\n\n问题：${question}` },
  ];
}

/* ───────── CLI ───────── */

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = rest.filter((a) => !a.startsWith('--'));
  const flag = (name, dflt) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? Number(rest[i + 1]) : dflt;
  };

  if (!cmd || cmd === 'help') {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\*?/, '').trim());
    return;
  }

  const db = openDB();

  if (cmd === 'init') {
    console.log(`数据库就绪：${CONFIG.dbPath}`);
    return;
  }

  if (cmd === 'stats') {
    const docs = db.prepare('SELECT COUNT(*) n FROM documents').get().n;
    const chunks = db.prepare('SELECT COUNT(*) n FROM chunks').get().n;
    const size = db.prepare('SELECT COALESCE(SUM(size),0) n FROM documents').get().n;
    console.log(`文档 ${docs} 个，片段 ${chunks} 条，原始体积 ${(size / 1024 / 1024).toFixed(2)} MB`);
    console.log(`嵌入模型：${CONFIG.embedModel}   对话模型：${CONFIG.chatModel}`);
    for (const d of db.prepare('SELECT id, title, ext, created_at FROM documents ORDER BY id DESC LIMIT 10').all()) {
      console.log(`  #${d.id} ${d.title} (${d.ext}) ${d.created_at}`);
    }
    return;
  }

  if (cmd === 'ingest') {
    if (!args.length) throw new Error('请提供文件或目录路径');
    const files = args.flatMap((a) => collectFiles(a));
    console.log(`待处理 ${files.length} 个文件`);
    let added = 0, skipped = 0, failed = 0, chunks = 0;
    for (const file of files) {
      try {
        const r = await ingestFile(db, file);
        if (r.skipped) { skipped++; console.log(`  跳过 ${basename(file)}（${r.reason || '已入库'}）`); }
        else { added++; chunks += r.chunks; console.log(`  ✓ ${r.title} → ${r.chunks} 个片段`); }
      } catch (err) {
        failed++;
        console.log(`  ✗ ${basename(file)}：${err.message}`);
      }
    }
    console.log(`完成：新增 ${added}，跳过 ${skipped}，失败 ${failed}，共 ${chunks} 个片段`);
    return;
  }

  if (cmd === 'search' || cmd === 'ask') {
    const question = args.join(' ').trim();
    if (!question) throw new Error('请输入问题');
    await ensureModels({ requireChat: cmd === 'ask' });
    const top = flag('top', 5);
    const hits = await search(db, question, top);
    if (!hits.length) { console.log('库中没有内容，先用 ingest 导入资料'); return; }

    if (cmd === 'search') {
      for (const [i, h] of hits.entries()) {
        console.log(`\n[${i + 1}] ${h.title}  相似度 ${(h.score * 100).toFixed(1)}%`);
        console.log(h.text.slice(0, 400));
      }
      return;
    }

    const answer = await chat(buildPrompt(question, hits));
    console.log(`\n${answer}\n`);
    console.log('—— 引用 ——');
    for (const [i, h] of hits.entries()) {
      console.log(`[${i + 1}] ${h.title}  相似度 ${(h.score * 100).toFixed(1)}%`);
    }
    return;
  }

  throw new Error(`未知命令：${cmd}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main().catch((err) => {
    console.error('错误：', err.message);
    process.exit(1);
  });
}
