/**
 * caption-images.mjs —— 用视觉模型给 3000 张表型照片生成文字描述
 *
 * 为什么需要：Open WebUI 的知识库只认文字，图片本身检索不到。
 * 先用 qwen2.5vl 看图写描述，把描述写进知识库，就能"搜到图"。
 *
 * 产出：
 *   - data/cotton.db 表 image_captions(part, seq, path, caption, model, created_at)
 *   - 稍后用 export_captions.py 导出成 markdown 进知识库
 *
 * 用法：
 *   node caption-images.mjs --limit 20          # 先跑 20 张试水
 *   node caption-images.mjs                     # 跑全部未处理的
 *   node caption-images.mjs --part plant        # 只处理植株
 *   node caption-images.mjs --force             # 重新生成（覆盖已有）
 *
 * 特点：
 *   - 断点续传：已处理过的跳过，可随时中断
 *   - 顺序执行，避免显存爆掉
 *   - 每张约 3-6 秒，3000 张约 4 小时
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(HERE, 'data', 'cotton.db');
const PHOTO_ROOT = process.env.COTTON_PHOTO_DIR || 'D:\\lab-ai\\knowledge';
const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const MODEL = process.env.VISION_MODEL || 'qwen2.5vl:7b';
const LOG = join('D:\\lab-ai', 'logs', 'caption.log');

const PARTS = {
  plant: { dir: '1000份资源材料重复鉴定-植株', cn: '植株' },
  flower: { dir: '1000份资源材料重复鉴定-花', cn: '花' },
  boll: { dir: '1000份资源材料重复鉴定-铃', cn: '铃' },
};

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf('--' + name);
  if (i === -1) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
};

const LIMIT = Number(flag('limit', 0)) || 0;
const ONLY_PART = flag('part', null);
const FORCE = flag('force', false) === true;

const db = new DatabaseSync(DB_PATH);
db.exec(`CREATE TABLE IF NOT EXISTS image_captions (
  part TEXT NOT NULL,
  seq INTEGER NOT NULL,
  path TEXT,
  caption TEXT,
  model TEXT,
  created_at TEXT,
  PRIMARY KEY (part, seq)
)`);

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    writeFileSync(LOG, line + '\n', { flag: 'a' });
  } catch {}
}

const existsStmt = db.prepare('SELECT caption FROM image_captions WHERE part=? AND seq=?');
const insertStmt = db.prepare(
  'INSERT OR REPLACE INTO image_captions (part, seq, path, caption, model, created_at) VALUES (?,?,?,?,?,?)',
);

const PROMPT = (partCn) =>
  `这是一张棉花${partCn}的田间试验照片（蓝色背景，单株/单花/单铃拍摄）。\n` +
  `请用中文客观描述，分点写：\n` +
  `1. 生长发育阶段（苗期/蕾期/花期/铃期等，若看不出来就说"无法判断"）\n` +
  `2. 形态特征（叶片形状与颜色、株型、果枝、花器或棉铃的形态等）\n` +
  `3. 有无可见的病斑、虫害、黄化、萎蔫等异常\n` +
  `4. 其他值得记录的特征\n` +
  `不要猜测品种名称。总字数控制在 120 字以内。`;

async function captionOne(part, seq, file) {
  const buf = readFileSync(file);
  const b64 = buf.toString('base64');
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: PROMPT(PARTS[part].cn), images: [b64] }],
      stream: false,
      think: false,
      options: { temperature: 0.2, num_predict: 300 },
    }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error(`模型返回 ${res.status}`);
  const data = await res.json();
  return (data.message?.content || '').trim();
}

function parseSeq(filename) {
  const m = filename.match(/\((\d+)\)\.jpg$/i);
  return m ? Number(m[1]) : null;
}

async function main() {
  const health = await fetch(`${OLLAMA}/api/tags`).then((r) => r.json());
  const names = (health.models || []).map((m) => m.name);
  if (!names.some((n) => n.startsWith(MODEL.split(':')[0]))) {
    log(`视觉模型 ${MODEL} 未安装，先执行 ollama pull ${MODEL}`);
    return 1;
  }

  const parts = ONLY_PART ? [ONLY_PART] : Object.keys(PARTS);
  let done = 0;
  let skip = 0;
  let fail = 0;
  const start = Date.now();

  for (const part of parts) {
    const dir = join(PHOTO_ROOT, PARTS[part].dir);
    if (!existsSync(dir)) {
      log(`目录不存在，跳过：${dir}`);
      continue;
    }
    const files = (await readdir(dir)).filter((f) => /\.jpe?g$/i.test(f));
    log(`[${part}] 发现 ${files.length} 张`);

    for (const f of files) {
      if (LIMIT && done >= LIMIT) break;
      const seq = parseSeq(f);
      if (!seq) continue;

      const prev = existsStmt.get(part, seq);
      if (prev && !FORCE) {
        skip++;
        continue;
      }

      const file = join(dir, f);
      try {
        const caption = await captionOne(part, seq, file);
        if (!caption) throw new Error('模型返回空描述');
        insertStmt.run(part, seq, file, caption, MODEL, new Date().toISOString());
        done++;
        if (done % 10 === 0) {
          const sec = (Date.now() - start) / 1000;
          log(`进度 ${done} 张，平均 ${(sec / done).toFixed(1)}s/张`);
        }
      } catch (err) {
        fail++;
        log(`失败 ${part}/${seq}: ${err.message}`);
      }
    }
    if (LIMIT && done >= LIMIT) break;
  }

  const total = db.prepare('SELECT COUNT(*) c FROM image_captions').get().c;
  log(`本轮完成：生成 ${done}，跳过 ${skip}，失败 ${fail}；累计 ${total} 条`);
  db.close();
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => {
  log(`致命错误: ${e.message}`);
  process.exit(1);
});
