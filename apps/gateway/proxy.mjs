/**
 * lab-gateway · 对外网关  ———————————————— 维护者须知 ————————————————
 *
 * 职责：把只监听 127.0.0.1:8080 的 Open WebUI 暴露到局域网 0.0.0.0:8083，
 *       并顺手把「智慧务农」主题注入到页面里。
 *
 * 运行：node proxy.mjs [监听端口] [目标端口]      默认 8083 -> 8080
 * 依赖：Node.js >= 18，零第三方依赖
 *
 * 三个必须知道的设计约束：
 *   1) 防火墙只放行 node.exe。Open WebUI 在 python.exe 上，直连 8080 会被挡，
 *      这一层是「让同学能访问」的必要条件，不能省。
 *   2) 上游请求固定带 accept-encoding: identity。因为要改 HTML 就必须先拿到未压缩
 *      的正文；如果哪天有人为了性能打开压缩，主题注入会失效（injectHTML 找不到 </head>）。
 *   3) WebSocket 走单独的 upgrade 分支。Open WebUI 的流式输出依赖它，
 *      删掉这段会导致「回答不出字」。
 *
 * 主题资源目录：默认 D:\lab-ai\theme，可用环境变量 LAB_THEME_DIR 覆盖。
 * 该目录按 no-cache 读取，改 CSS 刷新页面即生效，不需要重启本进程。
 * ————————————————————————————————————————————————————————————————
 */
import http from 'node:http';
import net from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const PORT = Number(process.argv[2] || 8083);
const TARGET = Number(process.argv[3] || 8080);
const TARGET_HOST = '127.0.0.1';

const THEME_DIR = process.env.LAB_THEME_DIR || 'D:\\lab-ai\\theme';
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

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || '/').split('?')[0];

  if (pathname.startsWith('/lab-theme/')) {
    return serveTheme(res, pathname);
  }

  const headers = { ...req.headers, host: `${TARGET_HOST}:${TARGET}`, 'accept-encoding': 'identity' };

  const proxyReq = http.request(
    { host: TARGET_HOST, port: TARGET, method: req.method, path: req.url, headers },
    (proxyRes) => {
      const type = String(proxyRes.headers['content-type'] || '');
      const isHTML = type.includes('text/html');

      if (!isHTML || req.method === 'HEAD') {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
        proxyRes.on('error', () => res.destroy());
        return;
      }

      const chunks = [];
      proxyRes.on('data', (c) => chunks.push(c));
      proxyRes.on('end', () => {
        let body = Buffer.concat(chunks).toString('utf8');
        body = injectHTML(body);
        const buf = Buffer.from(body, 'utf8');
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

  req.pipe(proxyReq);
  req.on('aborted', () => proxyReq.destroy());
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

server.listen(PORT, '::', () => {
  console.log(`反向代理已启动：http://0.0.0.0:${PORT}/  ->  http://${TARGET_HOST}:${TARGET}`);
  console.log(`主题目录：${THEME_DIR}`);
});
