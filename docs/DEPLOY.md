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

> 任务只负责"启动"。进程异常退出后任务不会自动重启，由下面的看门狗兜底。

### 看门狗（假死自愈）

`LabAI-Watchdog` 任务：开机启动一次，之后**每 5 分钟**运行 `scripts\watchdog.ps1`。

- 检查 5 个服务：端口是否在听 + HTTP 是否响应
- 异常时执行 `schtasks /end` + `/run` 重启对应任务，最多等 120 秒
- 结果写入 `D:\lab-ai\logs\watchdog.log`（超过 2 MB 自动截断）
- 网关只查端口（8080 挂掉时它返回 502 是正常的，不代表网关死了）

注册命令（需管理员）：`powershell -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1`

### ⚠️ 改 .cmd 的硬性规则

**所有 `.cmd` 文件必须保持纯 ASCII（包括注释）。**

原因：cmd.exe 按 OEM 代码页（中文系统是 GBK）解析批处理文件。UTF-8 编码的中文注释
会被误解码，可能吃掉换行符，导致注释行被当成命令执行——表现为
`'xxx' 不是内部或外部命令`，而且是随机出现在某一行之后，极难排查。
这个问题真实导致过开机后 Open WebUI 起不来。

`.ps1` 则相反：**必须带 UTF-8 BOM**，否则 Windows PowerShell 5.1 会按 ANSI 解析中文，
同样会语法错误。


## 三、日常操作

### 管理员：账号维护（命令行）

Open WebUI 界面里没有"停用账号"和使用统计，用 `scripts\admin-tool.py` 补：

```powershell
cd D:\lab-ai\scripts
.\admin.cmd stats                        # 所有账号：对话数、提问数、最后活跃、启用状态
.\admin.cmd reset-password lab07         # 重置为默认密码 Lab@2026
.\admin.cmd reset-password lab07 Temp@1234
.\admin.cmd disable lab07                # 停用（保留数据，禁止登录）
.\admin.cmd enable lab07
.\admin.cmd delete lab07 --yes           # 彻底删除账号与聊天记录
```

账号写法 `lab07` / `lab07@lab` 都行。管理员账号不能被停用或删除（脚本会拒绝）。

### 批量建号

```powershell
# 1. 编辑 D:\lab-ai\accounts.csv（name,email,password 三列，密码留空用默认）
# 2. 预览
& "C:\Users\ASUS\AppData\Roaming\uv\tools\open-webui\Scripts\python.exe" D:\lab-ai\scripts\create-users.py --dry-run
# 3. 执行
& "C:\Users\ASUS\AppData\Roaming\uv\tools\open-webui\Scripts\python.exe" D:\lab-ai\scripts\create-users.py
```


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
