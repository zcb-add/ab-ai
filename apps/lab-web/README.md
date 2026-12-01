# lab-web · 实验室登记站

给实验室同学用的轻量登记/资料页：提交登记、按关键词查询、上传下载文件。

- **端口**：18080
- **技术栈**：Node.js 内置模块（`http` + `node:sqlite`），**零第三方依赖**
- **数据**：`data/lab.db`（SQLite）、`data/uploads/`（上传文件）

## 启动

```bash
node server.mjs 18080
# 或
npm start
```

首次启动会在控制台打印随机管理员密码（只打印一次）。
泄漏或忘记时，删除 `data/lab.db` 中的 `settings` 表记录即可重置（会清空全部数据，慎用）。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/me` | 当前是否管理员 |
| POST | `/api/login` | `{password}` 登录，写 HttpOnly Cookie |
| POST | `/api/logout` | 退出 |
| POST | `/api/admin/password` | `{next}` 改密码（需登录） |
| GET | `/api/items?q=&limit=` | 查询登记记录 |
| POST | `/api/items` | `{name, contact, title, content}` 新建 |
| DELETE | `/api/items/:id` | 删除（需管理员） |
| GET | `/api/files` | 文件列表 |
| POST | `/api/files` | 原始字节上传，头 `X-Filename` / `X-Uploader` |
| GET | `/api/files/:id/download` | 下载 |
| DELETE | `/api/files/:id` | 删除（需管理员） |

## 约定

- 上传用的是「原始流 + 自定义头」，不是 multipart，前端见 `public/app.js`
- 单文件上限 500 MB（`server.mjs` 顶部 `MAX_UPLOAD_BYTES`）
- 前端是原生 JS，无构建步骤，改完刷新即生效
