# autowonder-cli-executor

AutoWonder 社区版的多 CLI 执行器 runtime：用可插拔的本地 CLI（Claude Code / Qoder CLI / Qoder CLI CN /
WorkBuddy CLI）作为执行引擎，通过 AutoWonder 执行器 WebSocket 协议接收 `TASK_DISPATCH` 并回报结果。

本目录改造自开源项目 [awce (autowonder-claude-executor) 0.3.2](https://github.com/kittimzhe/autowonder-claude-executor)
（MIT，Copyright (c) 2026 awce contributors，原始许可证见 `LICENSE`），在其之上增加了：

- 与平台启动命令一致的 `connect` CLI 参数入口（`--ws-url/--token/--executor-id/--provider/--memory-mode/--max-tasks/...`），
  同时保留 `AWCE_*` 环境变量回退；
- provider 抽象：`claude`、`qoder`、`qoder-cn`、`workbuddy`；
- WorkBuddy 内置 `codebuddy` CLI 的自动探测与启动（含 Windows `node <script>` / `cmd /c` 处理）；
- 解压回退（`python3`/`python -m zipfile` → `unzip` → `tar`），便于无 Python 的 Windows 机器运行。

## 支持的 provider

| provider | 默认 CLI | 允许工具参数 | `--model` | 推理强度 | 探测说明 |
|---|---|---|---|---|---|
| `claude` | `claude` | `--allowedTools` | 支持 | — | PATH；开发环境回退 `~/project/claude-code-best/claude-code/dist/cli-node.js` |
| `qoder` | `qodercli` | `--allowed-tools` | 支持 | — | PATH（Windows 兼容 `.cmd/.exe/.bat`） |
| `qoder-cn` | `qoderclicn` | `--allowed-tools` | 支持 | — | 同上 |
| `workbuddy` | `codebuddy` | `--allowedTools` | 支持 | `--effort`（`minimal\|low\|medium\|high\|xhigh\|max\|ultracode`） | 见下方探测顺序 |

别名（与平台 `CliProvider` 一致）：`claude-code`→`claude`；`qoder-cli`/`qodercli`→`qoder`；
`qoder_cn`/`qodercn`/`qoderclicn`→`qoder-cn`；`workbuddy-cli`/`workbuddycli`/`codebuddy`/`codebuddy-code`/`cbc`→`workbuddy`。

### WorkBuddy CLI 探测顺序

1. `--agent-bin <path>` / `AWCE_AGENT_BIN`
2. 环境变量 `WORKBUDDY_CLI_PATH` / `CODEBUDDY_CLI_PATH`
3. `PATH` 上的 `codebuddy`（Windows 依次尝试 `codebuddy.cmd`、`codebuddy.exe`、`codebuddy.bat`、`codebuddy`）
4. 安装目录（Windows 取 `versions/<ver>` 中版本号最大者）：
   - Windows：`%LOCALAPPDATA%\Programs\WorkBuddy\versions\<ver>\resources\app.asar.unpacked\cli\bin\codebuddy`
   - macOS：`/Applications/WorkBuddy.app/Contents/resources/app.asar.unpacked/cli/bin/codebuddy` 与 `~/Applications/...`
   - Linux：`/opt/WorkBuddy/resources/app.asar.unpacked/cli/bin/codebuddy` 与 `~/.workbuddy/...`
5. 回退为裸命令 `codebuddy`

入口是 `#!/usr/bin/env node` 脚本时自动用 `node`（`--node-binary` / `AWCE_NODE_BINARY`，默认 `node`）启动；
Windows 下 `.cmd/.bat` 通过 `cmd /c` 启动。

WorkBuddy 桌面安装包的 `cli/dist` 只解包了 headless 用的 `codebuddy-lite-wb.mjs`，因此 runtime 在
`provider=workbuddy` 启动子进程时会**按需**注入 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1`（外部已显式设置时不覆盖）：
仅当解析出的 CLI 入口是脚本（`cmd /c <script>` 或 `node <script>`）且其相对路径
`dirname(脚本)/../dist/codebuddy-lite-wb.mjs`（即桌面版 `cli/dist/` 布局）真实存在时才注入——
独立 npm 安装的 CodeBuddy Code 携带完整 bundle，注入反而会破坏启动。缺失该 bundle 且不注入时，
`bin/codebuddy` 会因找不到完整 bundle 直接 `MODULE_NOT_FOUND`。另外 WorkBuddy CLI 的登录态与桌面端
相互独立：首次使用需在 CLI 侧完成登录（`codebuddy login`，或提供 `CODEBUDDY_API_KEY` /
`CODEBUDDY_AUTH_TOKEN` / `CODEBUDDY_AUTH_FILE_PATH`；中国版使用 `CODEBUDDY_API_KEY` 时还需设置
`CODEBUDDY_INTERNET_ENVIRONMENT=internal`）；未登录时 CLI 会在首轮返回
`Authentication required. Please use /login command to sign in to your account`。

## 启动方式

平台为 `WORKBUDDY_CLI` 执行器生成的命令形如：

```bash
npx -y autowonder-cli-executor connect \
  --ws-url wss://<host>/ws/executor \
  --token <executor-token> \
  --executor-id <id> \
  --provider workbuddy \
  --memory-mode platform \
  --max-tasks 10 \
  --model glm-5.1 \
  --reasoning-effort high
```

也支持直接用仓库内构建产物启动：

```bash
npm install && npm run build
node dist/main.js connect --ws-url ws://127.0.0.1:7001/ws/executor \
  --executor-id 9 --token exec_xxx --provider workbuddy --max-tasks 10 --workspace-root /tmp/aw-runs
```

### 命令参数

| 参数 | 环境变量回退 | 说明 |
|---|---|---|
| `--ws-url` | `AWCE_WS_URL` | 平台执行器 WS 地址 |
| `--token` | `AWCE_EXECUTOR_TOKEN` | 执行器 token |
| `--executor-id` | `AWCE_EXECUTOR_ID` | 执行器 ID |
| `--provider` | `AWCE_PROVIDER` | `claude`（默认）/`qoder`/`qoder-cn`/`workbuddy` |
| `--model` | `AWCE_AGENT_MODEL` | 传给 CLI 的 `--model` |
| `--reasoning-effort` | `AWCE_REASONING_EFFORT` | 推理强度；`workbuddy` 映为 `--effort`，其他 provider 忽略 |
| `--max-tasks` | `AWCE_MAX_TASKS`（兼容 `AWCE_MAX_CONCURRENT`） | 并发容量，1..50，默认 1 |
| `--workspace-root` | `AWCE_WORKSPACE_ROOT` | 任务包与产物根目录，默认 `~/.awce/capsules` |
| `--name` | `AWCE_DAEMON_NAME` | daemon 显示名（仅日志） |
| `--memory-mode` | `AWCE_MEMORY_MODE` | 平台下发值（仅记录） |
| `--context-window` | — | 接受但不传给 CLI（WorkBuddy CLI 无上下文窗口参数） |
| `--agent-bin` | `AWCE_AGENT_BIN` | 覆盖引擎二进制：路径、`node::<path>` 或 `命令 参数...` |
| `--node-binary` | `AWCE_NODE_BINARY` | 运行 node 脚本的 Node 可执行文件，默认 `node` |
| `--log-level` | `AWCE_LOG_LEVEL` | `debug|info|warn|error`，默认 `info` |
| `--debug` | — | 等价于 `--log-level debug` |
| `--help` / `--version` | — | 输出用法 / 版本 |

停止 daemon：`SIGINT` / `SIGTERM`（Windows 下 `Ctrl+C`）。

## 平台侧配置

平台启动命令对 WorkBuddy 默认使用 npm spec `autowonder-cli-executor`，可用
`autowonder.executor.workbuddy-runtime-spec` 覆盖（发布到私有 registry 的包名/版本或可被 `npx` 解析的 spec）：

```yaml
autowonder:
  executor:
    workbuddy-runtime-spec: autowonder-cli-executor
```

本地或内网未发布包时：在 `executor-runtime/` 执行 `npm run build && npm pack`，把生成的
`autowonder-cli-executor-<version>.tgz` 绝对路径填到该配置项即可（已实测 `npx -y <tgz> --version` 可直接运行）。

## 测试

```bash
npm test        # 先 tsc 构建，再运行 node --test（dist/ 上的 19 个用例）
```

覆盖：`connect` 参数解析与环境变量回退、provider 别名与参数差异、WorkBuddy 定位优先级
（显式路径 / 环境变量 / PATH / Windows 最新版本目录）、`node` 启动与 `cmd /c` 包装、
以及用假引擎脚本驱动的 `runAgent` stream-json 解析与参数传递。

## 已知边界

- 与平台调度器的端到端真实派发未在本次验证中跑通（本地无完整 MySQL/Redis/平台实例），协议层沿用 awce 的实现。
- WorkBuddy CLI 的真实登录态/网络可用性取决于运行机器；本 runtime 只负责以 headless 模式拉起并把
  `mcp.config.json`、`--resume`、`--model`、`--allowedTools` 等参数传入。
- `--reasoning-effort` / `--context-window` 目前会被接受但不透传；如后续确认 WorkBuddy/Qoder CLI 的对应参数形态可再补充。
