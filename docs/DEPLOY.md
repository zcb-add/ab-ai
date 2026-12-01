# 部署与运维手册

面向维护人员。开发结构说明见根目录 [`README.md`](../README.md)。

---

## 一、服务清单

| 服务 | 端口 | 监听 | 作用 | 对外地址 |
|---|---|---|---|---|
| Ollama | 11434 | 127.0.0.1 | 本地大模型推理 | 不直接暴露 |
| Open WebUI | 8080 | 127.0.0.1 | 聊天 + 知识库界面 | 经 8083 |
| **gateway** | **8083** | **0.0.0.0** | **对外唯一入口** + 主题注入 | `http://<服务器IP>:8083` |
| lab-web | 18080 | 0.0.0.0 | 登记站 | `http://<服务器IP>:18080` |
| lab-rag | 18082 | 0.0.0.0 | 知识库 API | `http://<服务器IP>:18082` |

> 8083 的存在原因：Windows 防火墙只对 `node.exe` 放行入站，Open WebUI 跑在 `python.exe` 上，
> 局域网直连 8080 会被拦。走 node 的 8083 即可，无需管理员加规则。

## 二、开机自启

五个计划任务，SYSTEM 身份、开机触发、不需要用户登录：

| 任务名 | 延迟 | 命令 |
|---|---|---|
| `LabAI-Ollama` | 10 s | `D:\lab-ai\scripts\ollama.cmd` |
| `LabAI-Web18080` | 40 s | `node apps\lab-web\server.mjs 18080` |
| `LabAI-Rag18082` | 50 s | `node apps\lab-rag\server.mjs 18082` |
| `LabAI-WebUI8080` | 60 s | `D:\lab-ai\scripts\openwebui.cmd` |
| `LabAI-Proxy8083` | 120 s | `node apps\gateway\proxy.mjs 8083 8080` |

- 注册/更新：以管理员身份运行 `scripts\install-tasks.cmd`
- 查看：`schtasks /query /tn LabAI-Ollama /v /fo LIST`
- 日志：`D:\lab-ai\logs\`

> 任务只负责"启动"。进程异常退出后任务不会自动重启，需要重启机器或手动 `schtasks /run`。

## 三、日常操作

### 重启某个服务

```powershell
# 需要管理员
schtasks /end /tn LabAI-Proxy8083
schtasks /run /tn LabAI-Proxy8083
```

### 改代码后生效

- `apps\*\` 下的 Node 服务：重启对应任务
- `theme\` 下的主题：浏览器刷新即可（代理按 no-cache 读取）
- `scripts\*.cmd`：重启对应任务（任务每次启动都会重新读取）

### 加模型

```powershell
ollama pull qwen3:32b
```
然后在 Open WebUI 的模型下拉里就能选到；设默认模型改 `ui.default_models` 配置。

## 四、数据与备份

| 内容 | 路径 | 备注 |
|---|---|---|
| Open WebUI 用户/聊天/知识库元数据 | `D:\lab-ai\open-webui\data\webui.db` | 核心资产 |
| 上传文件与向量库 | `D:\lab-ai\open-webui\data\uploads`、`vector_db` | 核心资产 |
| 登记站数据 | `D:\lab-ai\apps\lab-web\data\` | SQLite + uploads |
| 知识库 API 数据 | `D:\lab-ai\apps\lab-rag\data\` | SQLite + docs |
| 模型 | `D:\lab-ai\ollama-models\` | 可重新下载，不必备份 |

**备份脚本**：`scripts\backup.ps1`（打包上述数据目录到 `D:\lab-ai\backups\`）。

## 五、已知限制

1. 未安装 **ffmpeg**：语音输入/朗读、部分音视频解析不可用（可单独补，无需 Docker）
2. 扫描版 PDF 无 OCR，解析不出文字
3. 校园网 IP 若变更，`<服务器IP>` 失效；建议找网管做 DHCP 保留
4. Open WebUI 为原生版（uv 安装），升级命令 `uv tool install --force open-webui`，
   **升级前先备份 `open-webui\data`**

## 六、故障排查

| 现象 | 先查 |
|---|---|
| 8083 打不开 | `schtasks /query /tn LabAI-Proxy8083`；`logs\`；8080 是否在听 |
| 能打开但没有模型 | `ollama list`；`ollama ps`；Open WebUI 设置里 Ollama 地址是否为 `http://127.0.0.1:11434` |
| 回答很慢 | `ollama ps` 看是否 100% GPU；显存不够会回落到 CPU |
| 知识库检索不到 | 文档是否 completed；`apps\lab-rag` 的 `stats`；嵌入模型是否 `bge-m3` |
| 任务显示运行但端口没起 | `logs\`；端口被占用（`Get-NetTCPConnection -LocalPort <port>`） |

## 七、升级路径（Docker 版）

当前为原生版，稳定够用。若后续需要依赖隔离、频繁升级、迁移到其它机器、语音与 OCR，
可切换到 Docker Desktop + WSL2（需一次重启，数据可完整迁移）。迁移脚本见 `scripts\`。
