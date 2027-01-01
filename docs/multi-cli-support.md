# 多 CLI 支持说明（Qoder CLI / WorkBuddy CLI）

本次扩展在保留 Qoder CLI 现有行为不变的前提下，让平台侧与执行器 runtime 都支持 WorkBuddy CLI（WorkBuddy
安装目录内置的 `codebuddy` CLI）。改动分为三层：

1. **执行器（dispatch 任务，平台侧）**：新增客户端类型 `WORKBUDDY_CLI` / provider `workbuddy`，平台可创建该类型
   执行器、保存启动配置并生成启动命令。
2. **执行器 runtime（`executor-runtime/`）**：新增多 CLI 执行器 `autowonder-cli-executor`，支持
   `--provider workbuddy` 拉起 WorkBuddy 内置 `codebuddy` 执行任务；Qoder 系执行器仍使用官方
   `@alicloud/autowonder` runtime。
3. **平台内置 `CliExecutor`（平台自身的 AI 辅助功能调用本地 CLI）**：从只支持 `claude` 扩展为可配置
   `claude` / `qoder` / `qoder-cn` / `workbuddy`。

## 1. 执行器客户端类型

| clientKind | provider | 说明 |
|---|---|---|
| `QODER_CLI` | `qoder` | 国际版 Qoder CLI，行为保持不变（模型目录、reasoning/context 参数、官方 runtime 命令） |
| `QODER_CN_CLI` | `qodercn` | 国内版 Qoder CLI，行为保持不变 |
| `WORKBUDDY_CLI` | `workbuddy` | WorkBuddy CLI（内置 `codebuddy`） |

`WORKBUDDY_CLI` 的启动配置保存 `memoryMode`、`maxConcurrentDispatches`、`model`、`reasoningEffort`，以及
`runtimeVersion`、`workspaceRoot`、`daemonName`、`debug`。它不查询 Qoder 模型目录：模型为**自由输入**的
combobox（后端只做语法校验 `[A-Za-z0-9_.:/+-]{1,200}`，实际可用性由 WorkBuddy 网关在派发时决定），
建议列表为 `auto,deepseek-v3-2-volc,glm-5.0,glm-5.0-turbo,glm-5.1,glm-5v-turbo,kimi-k2.5,minimax-m2.7,glm-4.7` 与
服务端 flash 系列（`deepseek-v4.1-flash,glm-5.3-flash,hy4.1-flash,minimax-m3.1-flash,mimo-v2.6-pro,kimi-k3.2-flash`
及对应 `-paid` 项），可用 `autowonder.executor.workbuddy-models` 覆盖。推理强度取
`minimal|low|medium|high|xhigh|max|ultracode`（默认 `medium`，前端映射为 `--effort`）。WorkBuddy CLI 没有上下文窗口参数：
任何创建/保存请求携带非空 `contextWindow` 都会被拒绝（`10001`），配置中的 `contextWindow` 恒为 `null`。

**`auto` 的语义**：模型选 `auto` 表示"由 CLI 自选默认模型"——生成的启动命令**省略 `--model`**（实测网关拒绝
字面量 `auto`），`--reasoning-effort` 仍然照常追加（CLI 的 `--effort` 与 `--model` 相互独立）。

生成的启动命令使用平台随附的多 CLI 执行器 runtime（`executor-runtime/`，npm 包名 `autowonder-cli-executor`），
provider 为 `workbuddy`：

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

runtime 把 `--model` 原样传给 `codebuddy --model`（模型为 `auto` 时该参数整个省略），把 `--reasoning-effort` 映射为
`codebuddy --effort`。

> 说明：官方 runtime（`@alicloud/autowonder` 的 launcher 与闭源 Go daemon）只接受 `qoder` / `qodercn`，
> 因此 Qoder 系执行器保持原官方 runtime 与版本策略不变；`WORKBUDDY_CLI` 执行器走 `executor-runtime/`。
> runtime 包 spec 可用 `autowonder.executor.workbuddy-runtime-spec` 覆盖（默认 `autowonder-cli-executor`，
> 可配置为私有 registry 上的包名/版本或可被 `npx` 解析的本地 tarball 路径）：
>
> ```yaml
> autowonder:
>   executor:
>     workbuddy-runtime-spec: autowonder-cli-executor
> ```
>
> 此时 `ExecutorLaunchCommandVO.runtimeVersion` 对 WorkBuddy 执行器为 `null`（不绑定官方 runtime 版本）。

### WorkBuddy CLI 位置

WorkBuddy 桌面端内置 Claude Code 协议兼容的 CLI，默认不在 PATH 上：

- Windows：`%LOCALAPPDATA%\Programs\WorkBuddy\versions\<version>\resources\app.asar.unpacked\cli\bin\codebuddy`
- macOS：`/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy`

该入口是带 `#!/usr/bin/env node` 的脚本，Windows 下需要通过 `node <path>` 启动。已确认其支持的关键参数：
`-p`、`--output-format stream-json`、`--verbose`、`--mcp-config`、`--allowedTools`、`--permission-mode`、
`--resume`、`--model`、`--effort`、`--append-system-prompt`、`--session-id`。

MCP 工具 `autowonder.list_executor_client_kinds`、`autowonder.create_executor`、
`autowonder.get_executor_launch_options` 与 `autowonder.update_executor_launch_config` 的 `clientKind`
枚举同步包含 `WORKBUDDY_CLI`；`get_executor_launch_options` 对 `WORKBUDDY_CLI` 返回上述静态模型列表、
`minimal..max` 六级推理强度、空的上下文窗口列表，默认模型 `auto`、默认推理强度 `medium`。

## 2. 执行器 runtime（executor-runtime）

`executor-runtime/` 是基于开源执行器 awce 0.3.2（MIT）改造的多 CLI 执行器，npm 包名 `autowonder-cli-executor`，
与平台执行器 WebSocket 协议完全兼容（`TASK_DISPATCH/ACK/PROGRESS/RESULT/HANDOFF`、检查点、心跳库存）。

- 支持的 provider：`claude`（默认）、`qoder`、`qoder-cn`、`workbuddy`。
- CLI 入口与平台生成的启动命令一致：`connect --ws-url --token --executor-id --provider --memory-mode --max-tasks
  [--model] [--reasoning-effort] [--workspace-root] [--name] [--debug]`；同时支持 `AWCE_*` 环境变量回退。
- 各 provider 的 CLI 参数差异：`claude`/`workbuddy` 用 `--allowedTools`，`qoder`/`qoder-cn` 用 `--allowed-tools`；
  `workbuddy` 额外把 `--reasoning-effort` 映射为 `--effort`（其他 provider 忽略该值）；
  均使用 `-p <prompt> --mcp-config <path> --permission-mode bypassPermissions --output-format stream-json --verbose`，
  按需追加 `--resume`、`--model`。
- WorkBuddy CLI 探测顺序与 `CliExecutor` 一致（参数/环境变量 → PATH → 安装目录，Windows 取最新 `versions/<ver>`），
  Node shebang 脚本通过 `node <script>` 启动，Windows `.cmd/.bat` 通过 `cmd /c` 启动。
- 任务包解压按 `python3` → `python` → `unzip` → `tar` 依次回退，覆盖无 Python 的 Windows 环境。

构建与验证：

```bash
cd executor-runtime
npm install
npm test        # tsc 构建 + node --test（CLI 解析、provider 矩阵、WorkBuddy 定位、runner 冒烟）
```

本地直接启动（替代 npx 包名）：

```bash
node executor-runtime/dist/main.js connect --ws-url ws://127.0.0.1:7001/ws/executor \
  --executor-id 9 --token exec_xxx --provider workbuddy --max-tasks 10 --workspace-root /tmp/aw-runs
```

详细参数表、Known limitations 见 `executor-runtime/README.md`。

## 3. 平台内置 CliExecutor

配置项（均可选，未配置时保持原有 `claude` 行为）：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `autowonder.ai.cli-provider` | 由 `cli-binary` 推断，否则 `claude` | `claude`、`qoder`、`qoder-cn`、`workbuddy`（别名 `codebuddy`） |
| `autowonder.ai.cli-binary` | 各 provider 默认值 | 显式覆盖命令名/路径；留空时：`claude`→`claude`，`qoder`→`qodercli`，`qoder-cn`→`qoderclicn`，`workbuddy`→自动探测 |
| `autowonder.ai.cli-model` | 空 | 非 claude provider 追加 `--model <id>`；claude 仍使用 `autowonder.ai.anthropic-model` |
| `autowonder.ai.workbuddy-cli-path` | 空 | 显式指定 WorkBuddy 内置 `codebuddy` 路径；也可用环境变量 `WORKBUDDY_CLI_PATH` / `CODEBUDDY_CLI_PATH` |
| `autowonder.ai.node-binary` | `node` | 启动 node shebang 脚本（如 WorkBuddy 的 `bin/codebuddy`）时使用的 Node 可执行文件 |

WorkBuddy CLI 自动探测顺序：`autowonder.ai.workbuddy-cli-path` → `WORKBUDDY_CLI_PATH` / `CODEBUDDY_CLI_PATH`
→ PATH 上的 `codebuddy`（Windows 兼容 `codebuddy.cmd` / `codebuddy.exe`）→ WorkBuddy 安装目录（Windows 取
`versions` 下最新版本）→ 回退到 `codebuddy`。

不同 provider 的参数差异：

| provider | `--allowedTools` 参数 | `--model` | HOME 隔离 |
|---|---|---|---|
| `claude` | `--allowedTools` | 通过 `ANTHROPIC_MODEL` | 保持原行为（HOME 指向 workDir） |
| `qoder` / `qoder-cn` | `--allowed-tools` | 支持 | 不覆盖 HOME |
| `workbuddy` | `--allowedTools` | 支持 | 不覆盖 HOME |

Windows 下 `.cmd` / `.bat` 包装脚本通过 `cmd /c <path>` 启动；带 node shebang 的脚本（无 `.exe` 后缀）通过
`node <path>` 启动。

WorkBuddy CLI 注意事项：
- 桌面端安装包的 CLI 只带 headless 精简 bundle（`dist/codebuddy-lite-wb.mjs`），执行器 runtime 会为
  `provider=workbuddy` 自动注入 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1`（已有值时不覆盖），否则入口脚本报
  `Cannot find module '../dist/codebuddy'`。
- CLI 登录态独立于 WorkBuddy 桌面端登录：需单独执行 `codebuddy login`，或提供 `CODEBUDDY_API_KEY` /
  `CODEBUDDY_AUTH_TOKEN` / `CODEBUDDY_AUTH_FILE_PATH`；未登录时工单会在首轮失败并回传
  `Authentication required. Please use /login command to sign in to your account`。

示例：

```yaml
autowonder:
  ai:
    cli-provider: workbuddy
    workbuddy-cli-path: C:/Users/me/AppData/Local/Programs/WorkBuddy/versions/5.13.2/resources/app.asar.unpacked/cli/bin/codebuddy
```

```yaml
autowonder:
  ai:
    cli-provider: qoder
    cli-binary: qodercli
    cli-model: qwen3-coder-plus
```
