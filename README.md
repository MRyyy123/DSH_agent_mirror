# Agent Mirror · 外脑观测台

一个只读的 DSH（DeepSeek Harness）插件：当 DSH、ChatGPT、Claude 同时在本机时，把 **ChatGPT（Codex）** 和 **Claude（Claude Desktop / Claude Code）** 自己写入本机的会话记录，实时整理成 DSH 能读、人也能看的「思考 · 命令 · 交付结果」。

![外脑观测台界面：在 DSH 中查看 ChatGPT 与 Claude 的思考、命令和交付结果](docs/preview.png)

> 当前版本 v1.0.4 已在 Windows + DSH Desktop `0.3.0-rc.5` 上实测：DSH 会话页出现 **外脑观测** 标签；`agent_mirror_status` / `agent_mirror_read` 成功读取真实的 ChatGPT（Codex）与 Claude（Desktop / Code）本地记录。

## 它能看到什么

| 层面 | Claude（Desktop / Code） | ChatGPT（Codex） |
|---|---|---|
| 思考过程 | `assistant` 记录中的 `thinking` 正文。有正文就显示“思考原文”；只有签名或空正文时明确标记 **正文未落盘**，不会伪造内容。 | `Reasoning.summary_text` 等官方可见摘要，显示为“官方摘要”；只有加密推理、没有可读摘要时明确标记“未提供可读内容/加密不可读”。 |
| 运行的命令 | `tool_use`（Bash、PowerShell、Write、Edit、Read、Grep、Glob、WebFetch、MCP 等）与配对的 `tool_result`：命令、工作目录、输出、成功/失败。 | `CommandExecution`、`FileChange`、`McpToolCall`、协作代理调用等：命令、工作目录、输出、退出码、耗时；`FileChange` 保留文件路径和 diff。 |
| 交付的结果 | 停止原因为 `end_turn` / `stop_sequence` 的最终文本；`Write` / `Edit` / `MultiEdit` 修改的文件自动列为交付物。 | `AgentMessage` 的 `final_answer` 最终文本；`FileChange` 新建/修改的文件列为交付物；`commentary` 单独标为“过程说明”。 |
| 工作状态 | 结合 Claude 的 `~/.claude/sessions/<pid>.json` 实时状态（busy / idle / waiting）与进程存活情况。 | 结合 Codex 转录中的 `task_started` / `task_complete` / `turn_aborted` 与 ChatGPT/codex 进程存活情况。 |

**思考的边界**：插件只读应用已经写进本机的转录，不解密 `encrypted_content`，不抓包、不挂钩模型进程，也不调用任何云端接口。「思考」在 Claude 新会话里经常只有签名/空正文，在 ChatGPT（Codex）里经常只有短摘要或加密块——遇到这些情况面板和工具都会如实标注，命令与交付结果仍可正常读取。

## 数据源与覆盖范围

默认位置（Windows 下 `%USERPROFILE%` 即当前用户目录；也支持 `CODEX_HOME`）：

| 应用 | 读取内容 | 覆盖 | 不覆盖 |
|---|---|---|---|
| Claude | `<home>/.claude/projects/**/*.jsonl`；`<home>/.claude/sessions/*.json`（活动状态） | Claude Desktop 的 Claude Code 会话（如 `entrypoint=claude-desktop-3p`）以及 Claude Code CLI 会话 | Claude Desktop 的普通非 Code 聊天窗口（没有对应的 `.claude/projects` 转录） |
| ChatGPT | `<CODEX_HOME 或 home>/.codex/sessions/**/*.jsonl`、`.codex/archived_sessions/*.jsonl`、`.codex/session_index.jsonl`（线程标题） | ChatGPT Windows 应用里实际使用 Codex 的会话、Codex CLI 会话 | 普通 ChatGPT 网页/客户端云聊天（本机没有可读的 JSONL 转录） |

插件只 **读取** 上述文件，不会改写、删除或上传它们。默认只加载每个应用最近 20 个会话（按 mtime 排序，7 天回看窗口；没有近期会话时回退到最近 20 个），工具按会话 ID 读取时可临时加载窗口外的旧会话。

## 在 DSH 中安装

从 GitHub 仓库的版本标签安装（推荐）：

```powershell
dsh plugin --profile desktop add "https://github.com/MRyyy123/DSH_agent_mirror/archive/refs/tags/v1.0.4.tar.gz"
```

或者先克隆/解压本仓库，再从源码目录安装：

```powershell
git clone https://github.com/MRyyy123/DSH_agent_mirror.git dsh-agent-mirror
dsh plugin --profile desktop add "file:<dsh-agent-mirror 目录的绝对路径>"
```

Windows 上若 `dsh` 不在 `PATH`，使用 DSH 安装目录自带的 CLI，例如 `<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd`，其后的参数相同。

- DSH 开启配置热重载（HMR）时，安装后插件立即生效，无需重启；若你的环境没有 HMR，按提示重启 DSH。
- 也可以在 DSH 的 **插件 / Plugins → 添加插件** 中填写本仓库地址（或上面版本标签归档的 URL）。
- 查看安装后的插件文件位于：`%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-agent-mirror`。使用源码目录（`file:`）依赖时，升级源码后需要重新安装（见「更新与卸载」）。

验证安装：

```powershell
dsh plugin --profile desktop list 2>$null | Select-String "dsh-agent-mirror"
```

## 使用

### 1. 可视化面板：外脑观测

打开 DSH 任意一个会话，在会话页顶部标签栏点击 **外脑观测**（位于“统计”之后、“已生成的视频”之前）：

- 顶部三张状态卡：DSH 宿主、ChatGPT（Codex）、Claude；显示“正在工作 / 空闲 / 进程未运行 / 未发现记录”。
- 左栏：会话列表，可按应用筛选；显示状态、模型、`思/令/果` 计数、最近活动时间。
- 右侧：所选会话的模型、工作目录、交付物、统计；可按 **全部 / 思考 / 命令 / 结果** 筛选，按关键词搜索，按最近 15 分钟 / 1 小时 / 8 小时 / 整个会话限定时间范围。
- 时间线：
  - **思考**：展开/收起长文本；显示“思考原文 / 官方摘要 / 正文未落盘”；不可读时出现明确的说明卡片。
  - **命令**：命令代码块、工具标签、状态、退出码、耗时、文件、输出预览，展开看输出与 diff/调用详情。
  - **结果**：最终交付文本；交付文件显示为绿色文件标签。
- 约每 1.5–1.8 秒自动刷新；可暂停、手动刷新。面板每次最多显示当前范围内最后 320 条事件，更早的记录用 DSH 工具读取。

### 2. 让 DSH 自己读取：两个模型工具

装好后，DSH 会自动多出两个工具：

| 工具 | 作用 | 常用参数 |
|---|---|---|
| `agent_mirror_status` | 查看三端状态、列出可读会话及会话 ID | `agent`: `chatgpt` / `claude`；`limit`: 1–40，默认 12 |
| `agent_mirror_read` | 读取一个会话的思考、命令、输出、结果 | `agent`、`session`（ID 或唯一前缀；省略=最近活跃）、`kinds`（逗号分隔 `thought,command,result,user,message`）、`limit`（1–200，默认 24）、`sinceMinutes`、`search`、`includeOutput`（默认 true）、`maxChars`（200–12000，默认 1800） |

直接在对话里说：

- “看看 ChatGPT 和 Claude 现在在干嘛。”
- “Claude 刚才想了什么？把它运行的命令和最后交付结果读出来。”
- “读一下 ChatGPT 的 `abcd1234` 会话，只看思考和命令，最后 10 条。”

DSH 会按工具描述调用 `agent_mirror_status` 找到会话，再用 `agent_mirror_read` 读取。

工具调用示例（等价于模型发起的参数）：

```json
{
  "agent": "claude",
  "session": "abcd1234",
  "kinds": "thought,command,result",
  "limit": 20,
  "maxChars": 3000
}
```

返回示例（节选）：

```text
【Claude（Desktop / Code） 会话】
标题：Claude session
状态：已启动 · 空闲 ｜ ID：abcd1234-0000-4000-8000-000000000000

[2026-12-12 ...] 思考 · 原文
The user is saying "冷咖啡" which means "cold coffee" ...

[2026-12-12 ...] 命令 · Bash · 完成
$ ...
输出：
...

[2026-12-12 ...] 交付结果
...
```

`agent_mirror_status` 默认只列最近 12 个会话，避免一次返回过多内容；用 `agent` 和 `limit` 调整。

## 配置

默认配置在插件的 `cordis.patch.yml`：

```yaml
- insert:
    - id: dsh-agent-mirror
      name: dsh-agent-mirror
      config:
        pollMs: 1500
        processPollMs: 5000
        maxSessionsPerAgent: 20
        lookbackHours: 168
        includeArchived: true
        processDetection: true
```

可在 DSH profile 的 `cordis.patch.yml` 里按 `id` 覆盖：

```yaml
- id: dsh-agent-mirror
  config:
    pollMs: 2000
    maxSessionsPerAgent: 30
    lookbackHours: 336
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `pollMs` | `1500` | 扫描转录文件的最小间隔（毫秒） |
| `processPollMs` | `5000` | 刷新进程列表的间隔（毫秒） |
| `maxSessionsPerAgent` | `20` | 每个应用保留的最近会话数（1–100） |
| `lookbackHours` | `168` | 只自动加载最近多少小时的会话（小时，可为小数） |
| `includeArchived` | `true` | 是否加载 Codex `archived_sessions` |
| `processDetection` | `true` | 是否读取系统进程列表；关闭后仅能按转录时间/Claude 状态文件判断 |
| `initialBytes` | `8388608` | 首次读取超大转录时最多从末尾读取的字节数（8 MiB） |
| `maxTextChars` | `40000` | 单条事件在内存中保留的最大字符数 |
| `staleActiveMs` | `900000` | Codex `turnActive` 超过多久无新事件即视为陈旧（15 分钟） |
| `homeDir` | 当前用户目录 | 测试或自定义数据位置时覆盖用户根目录 |
| `codexHome` | `<homeDir>/.codex` 或 `CODEX_HOME` | Codex 数据目录 |
| `claudeHome` | `<homeDir>/.claude` | Claude 数据目录 |

修改 profile 配置后，DSH 的 HMR 会自动重新加载；如果未生效，在 DSH 插件页关闭再开启本插件，或重启 DSH。

## 隐私与安全

- **只读**：不创建、不修改、不删除观测到的转录；运行状态只保存在内存里，插件退出即清空。
- **无网络请求**：采集逻辑只访问本地文件、进程列表；客户端只请求同源插件路由。
- **本地回环限制**：`/plugins/dsh-agent-mirror/api/overview` 与 `/api/session` 只接受来自 `127.0.0.1` / `::1` 的 GET 请求，并校验 `Host` 为回环名称、`Origin` 为 DSH 桌面端或同源、拒绝 `sec-fetch-site: cross-site`。不提供写入接口。
- **内容敏感度**：转录里原本就可能有命令参数、路径、密钥、代码片段；安装后 DSH 面板与模型工具能读到这些内容，请按本机敏感数据同等保护。插件不额外收集或上传。

## 更新、测试与卸载

在本仓库目录开发与测试（PowerShell 若拦截 `npm.ps1`，直接用 `node`）：

```powershell
cd dsh-agent-mirror
node scripts/build-client.mjs       # client-src/index.js -> lib/client.js
node --test test/*.test.mjs         # 8 个测试：解析器 / 增量索引 / 路由与鉴权 / 工具 / 客户端注册
node scripts/probe.mjs claude 6     # 只读实时探测本机转录（不经过 DSH）
```

当前测试结果：**8/8 通过**。

更新安装（`file:` 依赖在版本号不变时 pnpm 可能认为无需更新，因此开发后建议用 remove + add 刷新副本）：

```powershell
dsh plugin --profile desktop remove dsh-agent-mirror
dsh plugin --profile desktop add "<本仓库目录的绝对路径，或 GitHub 版本标签归档 URL / 本地 tgz>"
```

卸载：

```powershell
dsh plugin --profile desktop remove dsh-agent-mirror
```

或直接在 DSH 的 **插件** 页关闭/移除。卸载不会删除 ChatGPT / Claude 的任何数据，也不会影响 DSH 自带功能。

## 故障排查

| 现象 | 处理 |
|---|---|
| 面板没有会话 | 确认本机用过 ChatGPT 的 Codex 会话或 Claude Desktop 的 Code 会话；确认 `%USERPROFILE%\.codex\sessions` 或 `%USERPROFILE%\.claude\projects` 有 `.jsonl` 且最近更新。打开应用发一条新消息后再看。 |
| 能看到 Claude 会话但思考都显示“正文未落盘” | 该会话的 Claude 没有把 `thinking` 正文落盘（只保留了签名/空正文）。不是采集失败；换一个落盘了思考正文的旧会话，或看命令/结果。 |
| ChatGPT 思考只显示“官方摘要”或“未提供可读内容” | Codex 只写入 `summary_text`，没有写入完整思维正文；加密推理不会被解密。 |
| 空闲时看不到正在运行的 Codex 命令 | Codex 通常在该工具项完成后才写入 `item_completed`；状态卡会先显示“正在工作”，完成后命令、输出和退出码出现。 |
| 页面提示实时读取暂时失败 | 查看 DSH 插件页本插件是否在运行；确认没有其他程序占用 profile 安装目录；点击刷新或重启 DSH。 |
| 升级或卸载后仍显示旧版本 | pnpm 对 `file:` 目录依赖按版本/状态判断更新；使用上面的 remove + add 流程刷新副本，或重启 DSH。 |

## 目录结构

```text
dsh-agent-mirror/
├─ package.json
├─ cordis.patch.yml          # DSH bundle patch，默认配置
├─ icon.svg                  # 插件图标
├─ locale/                   # 插件页显示元数据
├─ lib/
│  ├─ index.js               # DSH Host 入口：watcher + 工具 + 路由
│  ├─ routes.js              # 回环只读 JSON API
│  ├─ client.js              # 由 scripts/build-client.mjs 生成
│  └─ core/
│     ├─ codex.js            # Codex rollout 记录 -> 统一事件
│     ├─ claude.js           # Claude 转录 -> 统一事件
│     ├─ session.js          # 事件模型、文件/工具配对、序列化
│     ├─ store.js            # 增量尾部读取、会话选择、活动状态
│     ├─ tools.js            # agent_mirror_status / agent_mirror_read
│     └─ util.js
├─ client-src/index.js       # 浏览器面板源码（React.createElement）
├─ scripts/build-client.mjs
├─ scripts/probe.mjs
├─ test/                     # Node 内置测试
└─ README.md
```

## 兼容性

- 已在 Windows + DSH Desktop `0.3.0-rc.5` 实测；依赖 `ctx.tools.register`、`ctx.webServer.register`、`ctx.inject(['webServer'])` 与会话页 `conversation.view` 槽位，适配 DSH `>=0.3.0-rc.1` 的这类接口。
- 已验证的真实应用：ChatGPT Portable 的 Codex 会话（`gpt-6.3-astra` 等）、Claude Desktop 3p / Claude Code 2.1.358 转录。
- 应用升级可能改变本地 JSONL 字段；解析器已对未知项降级为 `message` 或忽略，并对没有 `item_completed` 的旧 Codex rollout 提供 `response_item` 回退。若新版本出现字段变化，可按 `test/parser.test.mjs` 补 fixture 后调整 `codex.js` / `claude.js`。
