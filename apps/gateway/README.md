# lab-gateway · 对外网关

把 Open WebUI（`127.0.0.1:8080`）暴露到局域网，并给页面注入「智慧务农」主题。

- **端口**：8083 → 转发到 8080
- **技术栈**：Node.js 内置模块，零依赖

## 为什么需要它（重要）

1. **防火墙**：Windows 防火墙只对 `node.exe` 放行了入站。Open WebUI 跑在 `python.exe` 上，
   局域网直连 8080 会被拦；走 node 监听的 8083 就通，且**不需要管理员加规则**。
2. **主题注入**：在 HTML 的 `</head>` 前插入 `theme.css` / `theme.js`，
   不改 Open WebUI 源码，升级不丢。

## 启动

```bash
node proxy.mjs 8083 8080
# 或
npm start
```

## 主题

- 资源目录：`D:\lab-ai\theme`（可用环境变量 `LAB_THEME_DIR` 覆盖）
- 代理会直接对外提供 `/lab-theme/*`，改完**刷新页面即生效**，不用重启
- 配色原理：Open WebUI 用 `--app-bg` / `--app-fg` 两个根变量派生整套色板，
  主题 CSS 用 `!important` 覆盖它们即可整体换肤

## 注意

- 代理会把上游响应转成 `identity` 编码（不解压），以便修改 HTML
- WebSocket 升级单独处理，保证 Open WebUI 的实时流式输出正常
- 换端口时记得同步改 `scripts/install-tasks.ps1` 里的任务命令行
