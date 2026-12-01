# lab-rag · 本地知识库服务

文档入库 → 切块 → 向量化（Ollama `bge-m3`）→ 提问检索 → 带引用回答。

- **端口**：18082
- **技术栈**：Node.js 内置模块 + `node:sqlite`，**零第三方依赖**
- **依赖服务**：Ollama（`http://127.0.0.1:11434`）
- **数据**：`data/rag.db`（文档/片段/向量）、`data/docs/`（上传原件）

## 启动

```bash
node server.mjs 18082
# 或
npm start
```

## 命令行

```bash
node rag.mjs init                  # 初始化库
node rag.mjs ingest <文件或目录>    # 入库
node rag.mjs stats                 # 统计
node rag.mjs search "问题" --top 5  # 只看检索结果
node rag.mjs ask "问题" --top 5     # 检索 + 模型回答
node rag.mjs reindex               # 换嵌入模型后重算向量
```

## HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务与 Ollama 状态 |
| GET | `/api/stats` | 文档数/片段数/模型名 |
| GET | `/api/documents` | 文档列表 |
| GET | `/api/search?q=&top=` | 语义检索 |
| POST | `/api/ask` | `{question, top}` → `{answer, hits}` |
| POST | `/api/ingest` | 原始字节 + 头 `X-Filename` |
| DELETE | `/api/documents/:id` | 需头 `X-Admin-Token`（见 `data/admin-token.txt`） |

## 实现要点

- 切块：默认 700 字/块、120 字重叠，在句号/换行处断开（`rag.mjs` 的 `chunkText`）
- 检索：余弦相似度全量比对，几万片段内几十毫秒（数据量再大再考虑向量索引）
- 去重：按文件 SHA256，重复导入自动跳过
- 支持格式：`txt / md / csv / tsv / json / html / docx`（docx 用系统 `tar` 解 zip 取 XML）

## 配置

写在 `rag.mjs` 顶部的 `CONFIG`，也可用环境变量覆盖：
`OLLAMA_HOST`、`EMBED_MODEL`（默认 `bge-m3`）、`CHAT_MODEL`（默认 `qwen3:14b`）。
