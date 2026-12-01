# 智慧务农 · 实验室本地 AI 知识库

一台机器同时充当**模型服务器**和**网页服务器**，全部本地运行、数据不出内网。

- 对外入口（给同学）：`http://<服务器IP>:8083`
- 运维手册：[`docs/DEPLOY.md`](docs/DEPLOY.md)
- 硬件：RTX 5090 D v2（24 GB 显存）/ Intel Ultra 9 285K / 96 GB 内存

## 目录结构

```
D:\lab-ai\
├─ apps\
│  ├─ lab-web\        登记站（18080）      Node，零依赖
│  ├─ lab-rag\        知识库 API（18082）  Node，零依赖
│  └─ gateway\        对外网关（8083）     Node，反代 + 主题注入
├─ theme\             Open WebUI 主题资源（css / js / svg）
├─ scripts\           运维脚本（装机、计划任务、备份）
├─ knowledge\         示例知识库文档
├─ docs\              设计文档与运维手册
├─ logs\              运行日志
└─ ollama-models\     Ollama 模型仓库（约 12 GB）
```

## 服务与端口

| 服务 | 端口 | 说明 |
|---|---|---|
| Ollama | 11434 | 本地推理，仅监听 127.0.0.1 |
| Open WebUI | 8080 | 聊天 + 知识库界面，仅监听 127.0.0.1 |
| gateway | 8083 | **对外唯一入口**，反代 8080 |
| lab-web | 18080 | 登记站 |
| lab-rag | 18082 | 知识库 HTTP 接口 |

端口分配约定：`1xxxx` 给自研 Node 服务，`8080/8083` 给 Open WebUI 及其代理，`11434` 是 Ollama 默认端口。

## 模型

| 模型 | 用途 | 体积 |
|---|---|---|
| `qwen3:14b` | 对话 / 总结 / 问答（默认） | 9.3 GB |
| `bge-m3` | 向量化（知识库检索） | 1.2 GB |
| `llama3.2:3b` | 轻量备用 | 2.0 GB |

## 快速开始（开发）

```bash
# 三个 Node 服务都零依赖，Node 22+ 直接跑
cd apps/lab-web  && node server.mjs 18080
cd apps/lab-rag  && node server.mjs 18082
cd apps/gateway  && node proxy.mjs 8083 8080
```

生产环境由 **Windows 计划任务**（SYSTEM 身份、开机触发）拉起，见 `scripts/install-tasks.ps1`。

## 开发约定

- **Node 版本**：`>= 22`（用到内置 `node:sqlite`），本机可用 DSH 自带 runtime 或自行安装 LTS
- **不引入第三方依赖**：三个服务都只用 Node 内置模块，换机器拷贝即用
- **数据不进制**：所有运行时数据在各自 `data/` 下，已被 `.gitignore` 排除
- **配置写代码顶部**：端口、上限、模型名集中在文件开头，方便接手
- **中文**：源码文件统一 UTF-8；`.bat/.ps1` 保持 ASCII，避免 GBK 解析问题

## 版本管理

仓库已 `git init`，首个提交是当前可用状态。
本机无系统级 Git，用的是便携版 `tools/MinGit/cmd/git.exe`，可直接用：

```powershell
D:\lab-ai\tools\MinGit\cmd\git.exe log --oneline
```
