/**
 * cotton-data · 棉花性状问数服务  ———————————————— 维护者须知 ————————————————
 *
 * 职责：把「自然语言问题」变成 SQL 查 SQLite，再把结果交回小模型总结成人话。
 *
 * 运行：node server.mjs [端口]        默认 18083
 * 依赖：Node >= 22（内置 node:sqlite）+ 本机 Ollama（qwen3:14b）
 * 数据：data/cotton.db（由 import.py 从 F:\知识库 的 Excel 生成）
 *
 * 流程：
 *   问题 → 拼 schema 提示 → 模型生成 SQL → 安全校验 → 执行 → 结果交模型总结 → 返回
 *
 * 安全：
 *   只允许 SELECT / WITH 开头的单条语句，显式拒绝写操作，并强制加 LIMIT。
 *   模型生成的 SQL 会原样返回给调用方，便于核对，避免"黑箱答案"。
 *
 * 已知限制：
 *   - 各年份字段不同（2022 有物候期，2023 有纤维品质，2025 有籽指等），
 *     跨年比较时很多列是 NULL，提问要指明"同一年"或"同一年共有的字段"
 *   - 模型偶尔会写错列名：接口会把 SQL 报错原样返回，便于人工修正
 * ————————————————————————————————————————————————————————————————
 */
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, statSync, createReadStream } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(HERE, 'data', 'cotton.db');
const PORT = Number(process.argv[2] || 18083);

const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const MODEL = process.env.COTTON_MODEL || 'qwen3:14b';
const MAX_ROWS = 200;

const db = new DatabaseSync(DB_PATH, { readOnly: true });

/* ---------- schema 描述（给模型看） ---------- */

const COLUMN_DOC = {
  year: '年份（2022/2023/2024/2025）',
  seq: '当年试验序号',
  variety: '品种名称',
  emergence_date: '出苗期',
  squaring_date: '现蕾期',
  flowering_date: '开花期',
  boll_opening_date: '吐絮期',
  growth_days: '生育期（天）',
  plant_type: '株型（分级编码）',
  plant_height_cm: '株高（cm）',
  pigment_gland: '植株色素腺体（分级编码）',
  stem_color: '茎色（分级编码）',
  stem_hardness: '主茎硬度（分级编码）',
  stem_hair: '茎毛多少（分级编码）',
  leaf_shape: '叶片形状（分级编码）',
  leaf_color: '叶片颜色（分级编码）',
  boll_weight_g: '铃重（g）',
  lint_percent: '衣分（%）',
  total_bolls: '总铃数（个）',
  opened_bolls: '吐絮铃数（个）',
  deformed_bolls: '僵铃数（个）',
  yield_kg_plot: '产量（kg/区）',
  fiber_upper_half_mm: '纤维上半部平均长度（mm）',
  fiber_uniformity: '整齐度指数（%）',
  fiber_strength: '断裂比强度（cN/tex）',
  micronaire: '马克隆值',
  fiber_elongation: '伸长率（%）',
  first_fruit_branch_node: '第一果枝节位（节）',
  fruit_branches_per_plant: '果枝数（台/株）',
  bolls_per_plant: '单株铃数（个/株）',
  boll_weight_single_g: '单铃重（g）',
  plot_yield_kg: '小区产量（kg）',
  yield_per_mu_kg: '折合亩产（kg/亩）',
  seed_index_g: '籽指（g）',
  pre_frost_percent: '霜前花率（%）',
  deformed_boll_percent: '僵瓣率（%）',
};

const AVAILABLE = {};
for (const row of db.prepare('PRAGMA table_info(traits)').all()) {
  AVAILABLE[row.name] = row.type;
}

function schemaText() {
  const cols = Object.entries(AVAILABLE)
    .map(([name, type]) => `  ${name} ${type}${COLUMN_DOC[name] ? ' -- ' + COLUMN_DOC[name] : ''}`)
    .join('\n');
  return `表 traits / traits_clean（每年一行一个品种；traits_clean 是清洗后的视图，推荐优先使用）：\n${cols}\n\n要点：\n- 同一品种名在不同年份可能是不同行，比较时用 year 区分\n- 各年份采集的字段不同，未采集的列是 NULL\n- 品种可能重复出现（同名不同来源），统计时注意 DISTINCT\n- traits_clean 会把超出合理范围的数值置为 NULL（如衣分不在 25-55%）`;
}

/* ---------- 工具 ---------- */

const json = (res, status, payload) => {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

async function readJSON(req, limit = 1 << 20) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function chat(messages, { temperature = 0, numPredict = 800 } = {}) {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages,
      stream: false,
      think: false,
      options: { temperature, num_predict: numPredict, num_ctx: 8192 },
    }),
  });
  if (!res.ok) throw new Error(`模型调用失败 ${res.status}`);
  const data = await res.json();
  return data.message?.content ?? '';
}

/** 只允许单条只读查询 */
function assertSafeSQL(sql) {
  const s = String(sql).trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(s)) throw Object.assign(new Error('只允许 SELECT / WITH 查询'), { status: 400 });
  if (/;(?!\s*$)/.test(s)) throw Object.assign(new Error('不允许多条语句'), { status: 400 });
  if (/\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|replace)\b/i.test(s)) {
    throw Object.assign(new Error('查询中不允许出现写操作关键字'), { status: 400 });
  }
  return s;
}

function runSQL(sql) {
  const limited = /\blimit\b/i.test(sql) ? sql : `${sql} LIMIT ${MAX_ROWS}`;
  const stmt = db.prepare(limited);
  const rows = stmt.all();
  return { rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
}

/* ---------- 图片：品种 → 照片 ---------- */

const PHOTO_ROOT = process.env.COTTON_PHOTO_DIR || 'D:\\lab-ai\\knowledge';
const PHOTO_PARTS = {
  plant: '1000份资源材料重复鉴定-植株',
  flower: '1000份资源材料重复鉴定-花',
  boll: '1000份资源材料重复鉴定-铃',
};
const PART_CN = { plant: '植株', flower: '花', boll: '铃' };

function photoPath(part, seq) {
  const dir = PHOTO_PARTS[part];
  if (!dir || !Number.isInteger(seq) || seq <= 0) return null;
  return join(PHOTO_ROOT, dir, `${PART_CN[part]} (${seq}).jpg`);
}

/** 按品种名查它在各年的序号，进而定位照片 */
function findPhotos(variety, year) {
  const sql = year
    ? 'SELECT year, seq, variety FROM traits WHERE variety = ? AND year = ? ORDER BY year DESC'
    : 'SELECT year, seq, variety FROM traits WHERE variety = ? ORDER BY year DESC';
  const rows = year ? db.prepare(sql).all(variety, Number(year)) : db.prepare(sql).all(variety);
  return rows.map((r) => ({
    year: r.year,
    seq: r.seq,
    photos: {
      plant: `/photos/plant/${r.seq}`,
      flower: `/photos/flower/${r.seq}`,
      boll: `/photos/boll/${r.seq}`,
    },
  }));
}

/* ---------- 路由 ---------- */

function photoGalleryHTML(variety) {
  const entries = variety ? findPhotos(variety) : [];
  const cards = entries
    .map(
      (e) => `
      <div class="card">
        <h3>${e.year} 年 · 序号 ${e.seq}</h3>
        <div class="row">
          <figure><img src="${e.photos.plant}" loading="lazy" alt="植株"><figcaption>植株</figcaption></figure>
          <figure><img src="${e.photos.flower}" loading="lazy" alt="花"><figcaption>花</figcaption></figure>
          <figure><img src="${e.photos.boll}" loading="lazy" alt="铃"><figcaption>铃</figcaption></figure>
        </div>
      </div>`,
    )
    .join('');

  const body = variety
    ? entries.length
      ? cards
      : `<p class="empty">没有找到品种「${variety}」的照片记录，检查一下名称是否和 Excel 里一致。</p>`
    : '<p class="empty">输入品种名称，例如：希普6</p>';

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>品种档案 · 棉花性状库</title>
<style>
 body{font-family:system-ui,"Microsoft YaHei";max-width:900px;margin:5vh auto;padding:0 18px;line-height:1.7;color:#16281f;background:#f7fbf8}
 h2{color:#1b4332}
 form{display:flex;gap:10px;margin:18px 0}
 input{flex:1;padding:10px 14px;font-size:15px;border:1px solid #cfe3d6;border-radius:10px}
 button{padding:10px 20px;border:0;border-radius:10px;background:#2d6a4f;color:#fff;font-size:15px;cursor:pointer}
 .card{background:#fff;border:1px solid #dbe9e0;border-radius:14px;padding:14px 16px;margin:16px 0;box-shadow:0 2px 10px rgba(27,67,50,.05)}
 .card h3{margin:0 0 10px;font-size:15px;color:#2d6a4f}
 .row{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
 figure{margin:0;text-align:center}
 img{width:100%;border-radius:10px;display:block;background:#eef}
 figcaption{font-size:12.5px;color:#63796e;margin-top:4px}
 .empty{color:#63796e;text-align:center;padding:30px 0}
</style></head><body>
<h2>品种档案</h2>
<p>输入品种名，查看该品种在试验中的植株、花、铃照片（与性状表按「序号」对应）。</p>
<form method="get" action="/photos">
  <input name="variety" value="${variety.replace(/"/g, '&quot;')}" placeholder="例如：希普6" autofocus>
  <button>查询</button>
</form>
${body}
</body></html>`;
}


const COTTON_MODEL_ID = process.env.COTTON_MODEL_ID || 'cotton-ask';

/** OpenAI 兼容：把 chat 请求转成一次问数 */
async function handleOpenAIChat(req, res) {
  const body = await readJSON(req);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const question = String(lastUser?.content || '').trim();

  let answer = '请直接问我数据问题，例如：2022 年衣分最高的 5 个品种。';
  if (question) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      });
      const data = await r.json();
      answer = data.answer || data.error || '查询失败';
      if (data.sql) answer += `\n\n---\n生成的 SQL：\n\`\`\`sql\n${data.sql}\n\`\`\``;
    } catch (err) {
      answer = `查询服务异常：${err.message}`;
    }
  }

  const created = Math.floor(Date.now() / 1000);
  const id = `cotton-${created}`;

  if (body.stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const chunk = (delta, finish = null) =>
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model: COTTON_MODEL_ID,
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`;
    res.write(chunk({ role: 'assistant' }));
    res.write(chunk({ content: answer }));
    res.write(chunk({}, 'stop'));
    res.write('data: [DONE]\n\n');
    return res.end();
  }

  return json(res, 200, {
    id,
    object: 'chat.completion',
    created,
    model: COTTON_MODEL_ID,
    choices: [
      { index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  try {
    // ---- OpenAI 兼容层（供 Open WebUI 当作模型接入）----
    if (url.pathname === '/v1/models') {
      return json(res, 200, {
        object: 'list',
        data: [
          {
            id: COTTON_MODEL_ID,
            object: 'model',
            created: Math.floor(Date.now() / 1000),
            owned_by: 'lab',
            name: '棉花数据助手',
          },
        ],
      });
    }
    if ((url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions') && req.method === 'POST') {
      return handleOpenAIChat(req, res);
    }

    // 只查不总结：给网关做上下文注入用（答案由前端模型自己组织）
    if (url.pathname === '/api/lookup' && req.method === 'POST') {
      const body = await readJSON(req);
      const question = String(body.question || '').trim();
      if (!question) return json(res, 400, { error: '缺少 question' });

      const sqlRaw = await chat([
        {
          role: 'system',
          content:
            '你是棉花田间性状数据库的查询助手。根据用户问题，生成一条 SQLite 的 SELECT 语句。\n' +
            '只输出 JSON，格式：{"sql": "...", "note": "一句话说明口径"}\n' +
            '要求：\n' +
            '- 默认查 traits_clean 视图（已把明显录错的数值置空），需要原始值时查 traits 表\n' +
            '- 列名必须来自给定 schema，不要臆造\n' +
            '- 排序/筛选涉及数值时用 CAST(... AS REAL)\n' +
            '- 默认加 LIMIT 30 除非用户要求全量\n\n' +
            'schema:\n' + schemaText(),
        },
        { role: 'user', content: question },
      ]);

      let sql = '';
      let note = '';
      try {
        const m = sqlRaw.match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(m ? m[0] : sqlRaw);
        sql = parsed.sql || '';
        note = parsed.note || '';
      } catch {
        return json(res, 422, { error: '模型没有返回可解析的 SQL' });
      }

      try {
        sql = assertSafeSQL(sql);
        const { rows, truncated } = runSQL(sql);
        return json(res, 200, { question, sql, note, rowCount: rows.length, truncated, rows: rows.slice(0, 30) });
      } catch (err) {
        return json(res, 200, { question, sql, note, error: err.message, rows: [] });
      }
    }

    if (url.pathname === '/api/health') {
      return json(res, 200, { ok: true, db: DB_PATH, model: MODEL, photos: PHOTO_ROOT });
    }

    // 品种 → 照片
    if (url.pathname === '/api/photos') {
      const variety = (url.searchParams.get('variety') || '').trim();
      if (!variety) return json(res, 400, { error: '需要 variety 参数' });
      const year = url.searchParams.get('year');
      return json(res, 200, { variety, entries: findPhotos(variety, year) });
    }

    // 图片文件
    const photoMatch = url.pathname.match(/^\/photos\/(plant|flower|boll)\/(\d+)$/);
    if (photoMatch) {
      const file = photoPath(photoMatch[1], Number(photoMatch[2]));
      if (!file || !existsSync(file)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('照片不存在');
      }
      const st = statSync(file);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': st.size, 'Cache-Control': 'public, max-age=86400' });
      return createReadStream(file).pipe(res);
    }

    if (url.pathname === '/photos') {
      const variety = (url.searchParams.get('variety') || '').trim();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(photoGalleryHTML(variety));
    }

    if (url.pathname === '/api/schema') {
      const counts = db.prepare('SELECT year, COUNT(*) n FROM traits GROUP BY year').all();
      return json(res, 200, {
        table: 'traits',
        rows: counts,
        columns: Object.entries(AVAILABLE).map(([name, type]) => ({
          name,
          type,
          doc: COLUMN_DOC[name] || '',
        })),
        fieldDict: db.prepare('SELECT year, field, unit, source FROM field_dict').all(),
      });
    }

    // 只执行 SQL（不经过模型），方便核对
    if (url.pathname === '/api/sql' && req.method === 'POST') {
      const body = await readJSON(req);
      const sql = assertSafeSQL(body.sql || '');
      const result = runSQL(sql);
      return json(res, 200, { sql, ...result });
    }

    // 自然语言问数
    if (url.pathname === '/api/ask' && req.method === 'POST') {
      const body = await readJSON(req);
      const question = String(body.question || '').trim();
      if (!question) return json(res, 400, { error: '请输入问题' });

      const sqlRaw = await chat([
        {
          role: 'system',
          content:
            '你是棉花田间性状数据库的查询助手。根据用户问题，生成一条 SQLite 的 SELECT 语句。\n' +
            '只输出 JSON，格式：{"sql": "...", "note": "一句话说明口径"}\n' +
            '要求：\n' +
            '- 默认查 traits_clean 视图（已把明显录错的数值置空），需要原始值时查 traits 表\n' +
            '- 列名必须来自给定 schema，不要臆造\n' +
            '- 排序/筛选涉及数值时用 CAST(... AS REAL)\n' +
            '- 默认加 LIMIT 50 除非用户要求全量\n' +
            '- 用中文别名会让结果更好读，例如 SELECT variety AS 品种\n\n' +
            'schema:\n' + schemaText(),
        },
        { role: 'user', content: question },
      ]);

      let sql = '';
      let note = '';
      try {
        const m = sqlRaw.match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(m ? m[0] : sqlRaw);
        sql = parsed.sql || '';
        note = parsed.note || '';
      } catch {
        return json(res, 422, { error: '模型没有返回可解析的 SQL', raw: sqlRaw.slice(0, 500) });
      }

      let rows = [];
      let truncated = false;
      let sqlError = null;
      try {
        sql = assertSafeSQL(sql);
        const result = runSQL(sql);
        rows = result.rows;
        truncated = result.truncated;
      } catch (err) {
        sqlError = err.message;
      }

      if (sqlError) {
        return json(res, 200, { question, sql, note, error: sqlError, rows: [], answer: `SQL 执行失败：${sqlError}` });
      }

      const preview = rows.slice(0, 30);
      const answer = await chat([
        {
          role: 'system',
          content:
            '你是棉花育种数据助手。根据查询结果用中文回答用户问题。\n' +
            '要求：只依据给出的数据；数据为空就直说"没有查到符合条件的记录"；' +
            '给出关键数字；不要编造；必要时用表格或列表。',
        },
        {
          role: 'user',
          content: `用户问题：${question}\n\n执行的 SQL：\n${sql}\n\n查询结果（最多 30 行）：\n${JSON.stringify(preview, null, 1)}\n\n${
            truncated ? `（结果已截断，共 ${rows.length} 行）` : ''
          }`,
        },
      ]);

      return json(res, 200, { question, sql, note, rowCount: rows.length, truncated, rows: preview, answer });
    }

    // 简单网页
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><meta charset="utf-8"><title>棉花性状问数</title>
         <style>body{font-family:system-ui,"Microsoft YaHei";max-width:760px;margin:6vh auto;padding:0 18px;line-height:1.7}
         input{width:100%;padding:10px 12px;font-size:15px;border:1px solid #ccc;border-radius:10px}
         pre{background:#f5f5f5;padding:12px;border-radius:10px;overflow:auto;font-size:13px}
         .a{white-space:pre-wrap;background:#eef7f0;padding:14px;border-radius:10px}</style>
         <h2>棉花性状问数</h2>
         <p>自然语言提问 → 自动生成 SQL → 返回结果</p>
         <input id="q" placeholder="例如：2022 年衣分最高的 5 个品种">
         <div id="out"></div>
         <script>
         const q=document.getElementById('q'),out=document.getElementById('out');
         q.addEventListener('keydown',async e=>{
           if(e.key!=='Enter'||!q.value.trim())return;
           out.innerHTML='<p>查询中…</p>';
           try{
             const r=await fetch('/api/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:q.value})});
             const d=await r.json();
             out.innerHTML='<div class="a">'+(d.answer||d.error||'')+'</div>'+
               (d.sql?'<p>SQL：</p><pre>'+d.sql.replace(/</g,'&lt;')+'</pre>':'')+
               (d.rows&&d.rows.length?'<p>原始结果（前 '+d.rows.length+' 行）：</p><pre>'+JSON.stringify(d.rows,null,1).replace(/</g,'&lt;')+'</pre>':'');
           }catch(err){out.innerHTML='<p style="color:#c00">'+err+'</p>';}
         });
         </script>`,
      );
    }

    json(res, 404, { error: '接口不存在' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) json(res, status, { error: err.message });
    else res.end();
  }
});

server.listen(PORT, process.env.LAB_BIND || '0.0.0.0', () => {
  console.log(`棉花问数服务: http://0.0.0.0:${PORT}/`);
  console.log(`数据库: ${DB_PATH}`);
  console.log(`模型: ${MODEL}`);
});
