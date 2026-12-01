# 架构说明

面向接手维护的开发人员。运维操作见 [`DEPLOY.md`](DEPLOY.md)，目录结构见根 [`README.md`](../README.md)。

## 一、整体数据流

```
同学浏览器
   │  http://<服务器IP>:8083
   ▼
┌──────────────────────────────────────────────┐
│ gateway (Node, 8083)                          │
│  · 反向代理 → 127.0.0.1:8080                  │
│  · 在 HTML </head> 前注入 theme.css / theme.js │
└───────────────┬──────────────────────────────┘
                │
                ▼
┌──────────────────────────────────────────────┐
│ Open WebUI (Python, 8080)                     │
│  · 账号体系、会话、知识库界面                  │
└───────────────┬──────────────────────────────┘
                │  /api/embed、/api/chat
                ▼
┌──────────────────────────────────────────────┐
│ Ollama (11434)                                │
│  · bge-m3：把文本变成向量                     │
│  · qwen3:14b：生成回答                        │
└──────────────────────────────────────────────┘
```

知识库问答时，Open WebUI 自己完成「检索 → 拼 prompt → 调模型」，
结果里带 `sources` 片段。**这条链路不经过我们写的 Node 代码**。

另外两条独立链路：

- **lab-web（18080）**：实验室登记站，独立 SQLite，与 AI 无关
- **lab-rag（18082）**：我们自己实现的一套 RAG，接口简单，方便脚本调用或二次集成

## 二、为什么有三个端口而不是一个

| 端口 | 归属 | 不合并的原因 |
|---|---|---|
| 8080 | Open WebUI | 它自己规定监听地址，不方便嵌进别的进程 |
| 8083 | gateway | 见下方「防火墙」一节，必须有 node 进程对外 |
| 18080 / 18082 | 自研服务 | 职责独立，任何一个挂掉不影响 AI 问答 |

## 三、关键设计决策

### 1. 为什么加一层 8083 网关

Windows 防火墙只对 `node.exe` 放行了入站规则（安装 Open WebUI 时系统弹窗确认过）。
Open WebUI 跑在 `python.exe` 上，局域网直接访问 8080 会被拦。

三条路：
- 加防火墙规则 → 需要管理员权限，每次装新机器都要人点一次
- 改成 Docker → 需要 Docker Desktop + WSL2 + 重启
- **用 node 做反代** → 零权限，且 node 天然能改 HTML，顺手解决了主题注入

选了第三条。

### 2. 主题为什么用代理注入，而不是改 Open WebUI

- Open WebUI 是编译后的 Svelte 应用，直接改源码要在构建产物里打补丁，升级即丢
- 它的配色收敛在 `--app-bg` / `--app-fg` 两个根变量上，用一段 CSS `!important` 覆盖即可整体换肤
- 代理注入的好处：升级 Open WebUI 不影响主题；主题文件改完刷新即生效

代价：代理必须把上游响应转成 `identity` 编码（否则 gzip 后无法改 HTML），
并单独处理 WebSocket 升级（否则流式输出断）。

### 3. 为什么三个 Node 服务都零第三方依赖

- 换机器拷贝即可运行，不需要 `npm install`
- 没有供应链风险，也不会有 `node_modules` 体积问题
- 代价：multipart 解析、SQLite 封装要自己写 → 因此上传协议改成「原始流 + `X-Filename` 头」，
  数据库直接用 Node 24 内置的 `node:sqlite`

### 4. 知识库两套实现的分工

| | Open WebUI 知识库 | lab-rag |
|---|---|---|
| 面向 | 同学日常用（有账号、有界面） | 脚本 / 二次开发 |
| 切块 | 内置（按 token） | 我们自己的（按字符，句子边界断开） |
| 检索 | 内置向量库（Chroma） | 余弦相似度全量比对 |
| 生成 | 内置 RAG prompt | `rag.mjs` 的 `buildPrompt` |

两套互不影响。`lab-rag` 的价值是接口简单、代码可读，适合作为教学或改造起点。

## 四、代码导览

| 文件 | 关键函数 | 说明 |
|---|---|---|
| `apps/lab-web/server.mjs` | `handleUpload` | 流式落盘 + 大小限制，不用 multipart |
| | `createSession` / `isAdmin` | 会话存 SQLite，Cookie 加 HttpOnly |
| `apps/lab-rag/rag.mjs` | `chunkText` | 按句边界切块，避免切断句子 |
| | `embed` / `search` | 调 Ollama 批量向量化；全量余弦比对 |
| | `buildPrompt` | 把检索片段拼成带编号的上下文 |
| `apps/lab-rag/server.mjs` | `/api/ask` | 检索 + 生成，返回 answer 与 hits |
| `apps/gateway/proxy.mjs` | `injectHTML` | 在 `</head>` 前插入主题标签 |
| | `server.on('upgrade')` | WebSocket 透传，保证流式输出 |

## 五、扩展点

- **换模型**：`ollama pull` 后在 Open WebUI 里选；`lab-rag` 改 `CONFIG.chatModel`
- **换主题**：只改 `theme/` 下的文件，不动代码
- **加页面**：`apps/lab-web/public/` 加 HTML，`server.mjs` 的静态路由自动托管
- **接入新数据源**：`rag.mjs` 的 `readDocument` 增加分支即可（目前支持 txt/md/csv/json/html/docx）
