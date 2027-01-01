// Runtime configuration: `connect` CLI flags (as emitted by the platform's
// launch-command generator) with AWCE_* environment variables as fallback.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseProvider, type CliProviderName } from './providers.js';

export const RUNTIME_VERSION = '0.1.0';
export const RUNTIME_ID = 'autowonder-cli-executor';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AwceConfig {
  readonly wsUrl: string;
  readonly executorId: string;
  readonly executorToken: string;
  readonly provider: CliProviderName;
  /** Explicit engine binary/command override ('' means provider default). */
  readonly agentBin: string;
  readonly agentModel: string | undefined;
  /** Reasoning effort forwarded to engines that accept one (WorkBuddy CLI: --effort). */
  readonly reasoningEffort: string | undefined;
  readonly nodeBinary: string;
  readonly workspaceRoot: string;
  readonly maxConcurrent: number;
  readonly logLevel: LogLevel;
  readonly daemonName: string | undefined;
  readonly memoryMode: string | undefined;
}

export interface CliOptions {
  help: boolean;
  version: boolean;
  wsUrl?: string;
  token?: string;
  executorId?: string;
  provider?: string;
  model?: string;
  maxTasks?: string;
  workspaceRoot?: string;
  name?: string;
  memoryMode?: string;
  reasoningEffort?: string;
  contextWindow?: string;
  agentBin?: string;
  nodeBinary?: string;
  logLevel?: string;
  debug?: boolean;
}

const VALUE_OPTIONS: Readonly<Record<string, keyof CliOptions>> = {
  '--ws-url': 'wsUrl',
  '--token': 'token',
  '--executor-id': 'executorId',
  '--provider': 'provider',
  '--model': 'model',
  '--max-tasks': 'maxTasks',
  '--workspace-root': 'workspaceRoot',
  '--name': 'name',
  '--memory-mode': 'memoryMode',
  '--reasoning-effort': 'reasoningEffort',
  '--context-window': 'contextWindow',
  '--agent-bin': 'agentBin',
  '--node-binary': 'nodeBinary',
  '--log-level': 'logLevel',
};

/** Parses `connect [--flag value | --flag=value]...`; throws with a clear message on bad input. */
export function parseCliArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { help: false, version: false };
  let index = 0;
  if (argv[0] === 'connect') index = 1;
  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === '--help' || token === '-h') {
      options.help = true;
      continue;
    }
    if (token === '--version' || token === '-V') {
      options.version = true;
      continue;
    }
    if (token === '--debug') {
      options.debug = true;
      continue;
    }
    const eq = token.indexOf('=');
    const flag = eq > 0 ? token.slice(0, eq) : token;
    if (flag.startsWith('--')) {
      const key = VALUE_OPTIONS[flag];
      if (key === undefined) throw new Error(`Unknown option: ${flag}`);
      let value: string | undefined;
      if (eq > 0) {
        value = token.slice(eq + 1);
      } else {
        value = argv[index + 1];
        if (value === undefined) throw new Error(`Missing value for ${flag}`);
        index += 1;
      }
      (options as unknown as Record<string, unknown>)[key] = value;
      continue;
    }
    throw new Error(`Unexpected argument: ${token}`);
  }
  return options;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value !== undefined && value.trim().length > 0 ? value.trim() : undefined;
}

function required(
  optionValue: string | undefined,
  env: NodeJS.ProcessEnv,
  envName: string,
  flag: string,
): string {
  const value = optionValue?.trim() || envValue(env, envName);
  if (!value) {
    throw new Error(`Missing required environment variable or option: ${flag} (${envName})`);
  }
  return value;
}

function clampMaxConcurrent(raw: string | undefined): number {
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return 1;
  return Math.min(50, Math.max(1, parsed));
}

export interface ConfigDeps {
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
}

export function configFromOptions(
  options: CliOptions,
  env: NodeJS.ProcessEnv = process.env,
  deps: ConfigDeps = {},
): AwceConfig {
  const home = deps.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const provider = parseProvider(options.provider ?? envValue(env, 'AWCE_PROVIDER')) ?? 'claude';
  const debug = options.debug === true;
  const logLevelRaw = (options.logLevel ?? envValue(env, 'AWCE_LOG_LEVEL') ?? (debug ? 'debug' : 'info')).toLowerCase();
  const logLevel: LogLevel =
    logLevelRaw === 'debug' || logLevelRaw === 'warn' || logLevelRaw === 'error' ? logLevelRaw : 'info';
  return {
    wsUrl: required(options.wsUrl, env, 'AWCE_WS_URL', '--ws-url').replace(/\/+$/, ''),
    executorId: required(options.executorId, env, 'AWCE_EXECUTOR_ID', '--executor-id'),
    executorToken: required(options.token, env, 'AWCE_EXECUTOR_TOKEN', '--token'),
    provider,
    agentBin: (options.agentBin ?? envValue(env, 'AWCE_AGENT_BIN') ?? '').trim(),
    agentModel: options.model?.trim() || envValue(env, 'AWCE_AGENT_MODEL'),
    reasoningEffort: options.reasoningEffort?.trim() || envValue(env, 'AWCE_REASONING_EFFORT'),
    nodeBinary: options.nodeBinary?.trim() || envValue(env, 'AWCE_NODE_BINARY') || 'node',
    workspaceRoot:
      options.workspaceRoot?.trim() || envValue(env, 'AWCE_WORKSPACE_ROOT') || join(home, '.awce', 'capsules'),
    maxConcurrent: clampMaxConcurrent(
      options.maxTasks ?? envValue(env, 'AWCE_MAX_TASKS') ?? envValue(env, 'AWCE_MAX_CONCURRENT'),
    ),
    logLevel,
    daemonName: options.name?.trim() || envValue(env, 'AWCE_DAEMON_NAME'),
    memoryMode: options.memoryMode?.trim() || envValue(env, 'AWCE_MEMORY_MODE'),
  };
}

export function loadConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  deps: ConfigDeps = {},
): AwceConfig {
  return configFromOptions(parseCliArgs(argv), env, deps);
}

/** WS endpoint with auth query params (token travels in the URL per protocol §3). */
export function authenticatedWsUrl(config: AwceConfig): string {
  return `${config.wsUrl}?executorId=${encodeURIComponent(config.executorId)}&token=${encodeURIComponent(config.executorToken)}`;
}

/** HTTP base derived from the WS URL, for frame-provided relative paths. */
export function httpBase(config: AwceConfig): string {
  return config.wsUrl
    .replace(/^ws:/, 'http:')
    .replace(/^wss:/, 'https:')
    .replace(/\/ws\/executor$/, '');
}

export const USAGE = `autowonder-cli-executor ${RUNTIME_VERSION}

Usage:
  autowonder-cli-executor connect --ws-url <url> --token <token> --executor-id <id> \\
    [--provider claude|qoder|qoder-cn|workbuddy] [--model <id>] [--reasoning-effort <level>] \\
    [--max-tasks <n>] [--workspace-root <dir>] [--name <daemon-name>] [--memory-mode <mode>] \\
    [--agent-bin <path-or-command>] [--node-binary <node>] [--debug]

Environment fallbacks: AWCE_WS_URL, AWCE_EXECUTOR_TOKEN, AWCE_EXECUTOR_ID,
AWCE_PROVIDER, AWCE_AGENT_BIN, AWCE_AGENT_MODEL, AWCE_REASONING_EFFORT,
AWCE_WORKSPACE_ROOT, AWCE_MAX_TASKS, AWCE_MAX_CONCURRENT, AWCE_LOG_LEVEL, AWCE_NODE_BINARY,
WORKBUDDY_CLI_PATH, CODEBUDDY_CLI_PATH.
`;
