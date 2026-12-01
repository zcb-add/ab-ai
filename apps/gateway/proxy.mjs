/**
 * lab-gateway · 对外网关  ———————————————— 维护者须知 ————————————————
 *
 * 职责：
 *   1) 把只监听 127.0.0.1:8080 的 Open WebUI 暴露到局域网 0.0.0.0:8083
 *   2) 在 HTML 里注入「智慧务农」主题（CSS/JS）
 *   3) 【默认开启联网搜索】给 /api/chat/completions 的请求体补 features.web_search = true
 *
 * 运行：node proxy.mjs [监听端口] [目标端口]      默认 8083 -> 8080
 * 依赖：Node.js >= 18，零第三方依赖
 *
 * 为什么第 3 条要放在代理层而不是界面里：
 *   Open WebUI 把「联网搜索」开关藏在输入框 "+" 的二级菜单，且这个状态既不存在
 *   localStorage 也不存在服务端配置里（只活在每个对话的内存状态），服务端无法设默认值。
 *   在代理层改写请求体是唯一"不碰前端、升级不坏"的办法。
 *
 * 三个必须知道的约束：
 *   1) 防火墙只放行 node.exe。Open WebUI 在 python.exe 上，直连 8080 会被挡，
 *      这一层是「让同学能访问」的必要条件，不能省。
 *   2) 上游请求固定带 accept-encoding: identity。因为要改 HTML 就必须先拿到未压缩
 *      的正文；若打开压缩，injectHTML 会找不到 </head>。
 *   3) WebSocket 走单独 upgrade 分支。Open WebUI 的流式输出依赖它，删掉会导致
 *      「回答不出字」。
 *
 * 环境变量：
 *   LAB_THEME_DIR        主题目录，默认 D:\lab-ai\theme
 *   FORCE_WEB_SEARCH     设为 "0" 可关闭自动联网（默认开启）
 * ————————————————————————————————————————————————————————————————
 */
import http from 'node:http';
import net from 'node:net';
import { readFile, stat } from 'node:fs/promises';
import { appendFileSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';

// 网关自身的诊断日志（任务以 SYSTEM 运行，控制台输出看不到，必须落盘）
const GATEWAY_LOG = process.env.LAB_GATEWAY_LOG || 'D:\\lab-ai\\logs\\gateway.log';
function glog(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    mkdirSync('D:\\lab-ai\\logs', { recursive: true });
    appendFileSync(GATEWAY_LOG, line + '\n');
  } catch {
    /* 日志失败不影响转发 */
  }
}

const PORT = Number(process.argv[2] || 8083);
const TARGET = Number(process.argv[3] || 8080);
const TARGET_HOST = '127.0.0.1';

// 只绑 IPv4：这台机器有公网 IPv6，绑 :: 等于把登录页暴露给整个 IPv6 互联网。
// 需要 IPv6 时用 LAB_BIND=:: 显式开启。
const BIND = process.env.LAB_BIND || '0.0.0.0';

// 登录限流：同一 IP 每分钟最多 5 次登录尝试，防撞库
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 5;
const loginHits = new Map();

function loginAllowed(ip) {
  const now = Date.now();
  const arr = (loginHits.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  if (arr.length >= LOGIN_MAX_ATTEMPTS) {
    loginHits.set(ip, arr);
    return false;
  }
  arr.push(now);
  loginHits.set(ip, arr);
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of loginHits) {
    const keep = arr.filter((t) => now - t < LOGIN_WINDOW_MS);
    if (keep.length) loginHits.set(ip, keep);
    else loginHits.delete(ip);
  }
}, 60_000).unref();

const THEME_DIR = process.env.LAB_THEME_DIR || 'D:\\lab-ai\\theme';
const FORCE_WEB_SEARCH = (process.env.FORCE_WEB_SEARCH || '1') !== '0';

// 这些模型不注入联网搜索（数据查询/视觉模型，注入会先跑一遍网页检索，白白慢几十秒）
const SKIP_WEB_SEARCH_MODELS = ['cotton-ask', 'qwen2.5vl'];

// 视觉模型不注入数据查询（问照片的时候查库没有意义）
const VISION_MODELS = ['qwen2.5vl'];

// 模型白名单：只让界面看到列表里的模型（比如把向量模型 bge-m3 藏起来，
// 避免同学选中后报错）。文件内容是一个 JSON 数组，为空数组表示全部隐藏，
// 文件不存在或解析失败表示不过滤。改完刷新页面即生效，不需要重启。
const ALLOWLIST_FILE = process.env.LAB_MODEL_ALLOWLIST_FILE || 'D:\\lab-ai\\apps\\gateway\\model-allowlist.json';
let allowCache = { mtimeMs: -1, list: null };

async function loadAllowlist() {
  try {
    const st = await stat(ALLOWLIST_FILE);
    if (st.mtimeMs !== allowCache.mtimeMs) {
      const parsed = JSON.parse(await readFile(ALLOWLIST_FILE, 'utf8'));
      allowCache = { mtimeMs: st.mtimeMs, list: Array.isArray(parsed) ? parsed : null };
    }
    return allowCache.list;
  } catch {
    return null;
  }
}

const INJECT = [
  '<link rel="stylesheet" href="/lab-theme/theme.css">',
  '<script src="/lab-theme/theme.js" defer></script>',
].join('\n');

const THEME_MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

async function serveTheme(res, pathname) {
  const rel = pathname.replace(/^\/lab-theme\/?/, '');
  if (!rel) return false;
  const filePath = normalize(join(THEME_DIR, rel));
  if (!filePath.startsWith(THEME_DIR + sep)) {
    res.writeHead(403).end('forbidden');
    return true;
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': THEME_MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
  return true;
}

function injectHTML(html) {
  if (/\/lab-theme\/theme\.css/.test(html)) return html;
  const idx = html.search(/<\/head>/i);
  if (idx === -1) return INJECT + html;
  return html.slice(0, idx) + INJECT + '\n' + html.slice(idx);
}

/** 调棉花数据服务拿查询结果（不总结），失败返回 null */
async function lookupCottonData(question) {
  try {
    const res = await fetch('http://127.0.0.1:18083/api/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function lastUserText(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== 'user') continue;
    const c = msgs[i].content;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join(' ');
  }
  return '';
}

/**
 * 浏览器端聊天时 messages 常常是空的：前端只发 chat_id，
 * 真正的问题文本存在 Open WebUI 的库里。这里反查最后一条用户消息。
 */
async function lastUserTextViaChatId(chatId, authHeader) {
  if (!chatId || !authHeader) return '';
  try {
    const res = await fetch(`http://${TARGET_HOST}:${TARGET}/api/v1/chats/${chatId}`, {
      headers: { authorization: authHeader },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return '';
    const chat = await res.json();
    const container = chat?.chat ?? chat;
    const raw = container?.messages;
    if (!raw) return '';

    const list = Array.isArray(raw) ? raw : Object.values(raw);
    const users = list.filter((m) => m && m.role === 'user' && m.content);
    if (!users.length) return '';
    const pick = users[users.length - 1];
    const c = pick.content;
    return typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join(' ') : '';
  } catch {
    return '';
  }
}

/**
 * 统一改写聊天请求体：
 *   1) 需要时注入 features.web_search（联网搜索）
 *   2) cookie 打开「数据查询」时，先查棉花库，把结果作为 system 上下文塞进对话
 */
async function transformChatBody(raw, { searchOff, dataOn, auth }) {
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return raw;
  }
  if (!body || typeof body !== 'object') return raw;

  const model = String(body.model || '');
  const isCottonModel = SKIP_WEB_SEARCH_MODELS.some((m) => model === m || model.startsWith(m + ':'));
  glog(`[chat] model=${model} stream=${!!body.stream} dataOn=${dataOn} searchOff=${searchOff} msgs=${body.messages?.length ?? 0}`);

  // 1) 联网搜索开关（数据模型不需要）
  if (FORCE_WEB_SEARCH && !searchOff && !isCottonModel) {
    body.features = { ...(body.features || {}), web_search: true };
  }

  // 2) 数据查询由 Open WebUI 的 Filter 函数在服务端注入（浏览器请求里 messages 是空的），
  //    网关只负责通过请求头把开关状态传过去，见下方请求处理里的 x-lab-data。

  return Buffer.from(JSON.stringify(body), 'utf8');
}

const isChatRequest = (pathname) => /^\/api\/(v1\/)?chat\/completions\/?$/.test(pathname);

// 超过这个体积的聊天请求（一般是带图片）不做改写，直接透传
const MAX_TRANSFORM_BYTES = 64 * 1024 * 1024;

// 照片/品种档案的转发目标（棉花数据服务）
const PHOTO_UPSTREAM_HOST = process.env.LAB_PHOTO_HOST || '127.0.0.1';
const PHOTO_UPSTREAM_PORT = Number(process.env.LAB_PHOTO_PORT || 18083);

/** 把请求原样转发给另一个本机服务（目前只用于照片相关的只读接口） */
function forwardTo(host, port, req, res) {
  const proxyReq = http.request(
    { host, port, method: req.method, path: req.url, headers: { ...req.headers, host: `${host}:${port}` } },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('照片服务暂不可用');
  });
  req.pipe(proxyReq);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_TRANSFORM_BYTES) {
        reject(new Error('request too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || '/').split('?')[0];

  if (pathname.startsWith('/lab-theme/')) {
    return serveTheme(res, pathname);
  }

  // 品种档案（照片）由棉花数据服务提供，挂到 8083 下，用户不用记另一个端口
  if (pathname === '/photos' || pathname.startsWith('/photos/') || pathname === '/api/photos') {
    return forwardTo(PHOTO_UPSTREAM_HOST, PHOTO_UPSTREAM_PORT, req, res);
  }

  // 登录接口限流
  if (req.method === 'POST' && pathname === '/api/v1/auths/signin') {
    const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
    if (!loginAllowed(ip)) {
      console.log(`[rate-limit] ${ip} 登录过于频繁，已拦截`);
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ detail: '登录尝试过于频繁，请 1 分钟后再试' }));
      return;
    }
  }

  const headers = { ...req.headers, host: `${TARGET_HOST}:${TARGET}`, 'accept-encoding': 'identity' };

  let body = null;
  // 页面上两个胶囊各写一个 cookie：lab_nosearch=1 关联网，lab_data=1 开数据查询
  const cookie = String(req.headers.cookie || '');
  const searchOff = /(?:^|;\s*)lab_nosearch=1/.test(cookie);
  // 数据查询默认开启，只有显式写入 lab_data=0 才关闭
  const dataOn = !/(?:^|;\s*)lab_data=0/.test(cookie);
  // 告诉服务端 Filter 是否要查库（网关自己不改写对话内容）
  headers['x-lab-data'] = dataOn ? '1' : '0';
  if (req.method === 'POST' && isChatRequest(pathname)) {
    // 带图片的聊天请求体积可以很大（base64 后 5~10MB），超限就不改写、直接透传，
    // 否则会读到一半把连接掐断，前端表现为 ECONNRESET
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > MAX_TRANSFORM_BYTES) {
      body = null;
    } else {
      const raw = await readBody(req);
      // 改写失败也必须把原始请求体发出去：请求体已经读走，pip 不回去，
      // 否则上游会一直等 content-length 字节，表现为请求挂死。
      try {
        body = await transformChatBody(raw, { searchOff, dataOn, auth: req.headers.authorization });
      } catch (err) {
        glog(`[chat] transform failed, passthrough: ${err.message}`);
        body = raw;
      }
      headers['content-length'] = String(body.length);
      delete headers['transfer-encoding'];
    }
  }

  const proxyReq = http.request(
    { host: TARGET_HOST, port: TARGET, method: req.method, path: req.url, headers },
    (proxyRes) => {
      const type = String(proxyRes.headers['content-type'] || '');
      const isHTML = type.includes('text/html');

      // 模型列表：按白名单过滤后再返回给浏览器
      if (req.method === 'GET' && /^\/api\/models(\/|$)/.test(pathname)) {
        const parts = [];
        proxyRes.on('data', (c) => parts.push(c));
        proxyRes.on('end', async () => {
          let buf = Buffer.concat(parts);
          const list = await loadAllowlist();
          if (list) {
            try {
              const json = JSON.parse(buf.toString('utf8'));
              if (Array.isArray(json.data)) {
                json.data = json.data.filter((m) => list.includes(m.id));
              }
              buf = Buffer.from(JSON.stringify(json), 'utf8');
            } catch {
              /* 解析失败就原样返回 */
            }
          }
          const out = { ...proxyRes.headers, 'content-length': buf.length };
          delete out['content-encoding'];
          delete out['transfer-encoding'];
          res.writeHead(proxyRes.statusCode || 200, out);
          res.end(buf);
        });
        proxyRes.on('error', () => res.destroy());
        return;
      }

      if (!isHTML || req.method === 'HEAD') {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
        proxyRes.on('error', () => res.destroy());
        return;
      }

      const chunks = [];
      proxyRes.on('data', (c) => chunks.push(c));
      proxyRes.on('end', () => {
        let html = Buffer.concat(chunks).toString('utf8');
        html = injectHTML(html);
        const buf = Buffer.from(html, 'utf8');
        const out = { ...proxyRes.headers };
        delete out['content-encoding'];
        delete out['transfer-encoding'];
        out['content-length'] = buf.length;
        res.writeHead(proxyRes.statusCode || 200, out);
        res.end(buf);
      });
      proxyRes.on('error', () => res.destroy());
    },
  );

  proxyReq.setTimeout(0);
  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Open WebUI 未响应（${TARGET}）：${err.message}\n请确认 Open WebUI 已启动。`);
    } else {
      res.destroy();
    }
  });

  if (body) proxyReq.end(body);
  else {
    req.pipe(proxyReq);
    req.on('aborted', () => proxyReq.destroy());
  }
});

// WebSocket / socket.io 升级
server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(TARGET, TARGET_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [key, value] of Object.entries(req.headers)) lines.push(`${key}: ${value}`);
    lines.push('', '');
    upstream.write(lines.join('\r\n'));
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(PORT, BIND, () => {
  console.log(`网关已启动：http://${BIND}:${PORT}/  ->  http://${TARGET_HOST}:${TARGET}`);
  console.log(`主题目录：${THEME_DIR}`);
  console.log(`自动联网搜索：${FORCE_WEB_SEARCH ? '开启' : '关闭'}`);
});
