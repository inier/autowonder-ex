// CLI engine providers: per-provider binary/flags plus deterministic discovery
// of the CLIs the platform can drive (Claude Code, Qoder CLI, Qoder CLI CN and
// the WorkBuddy bundled codebuddy CLI).

import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';

export type CliProviderName = 'claude' | 'qoder' | 'qoder-cn' | 'workbuddy';

export interface ProviderSpec {
  readonly name: CliProviderName;
  readonly label: string;
  readonly defaultBinary: string;
  /** Claude Code / WorkBuddy accept `--allowedTools`; Qoder CLI uses `--allowed-tools`. */
  readonly allowedToolsFlag: string;
  readonly supportsModelFlag: boolean;
  /** Provider tag stored on dispatch checkpoints. */
  readonly checkpointProvider: string;
}

export const PROVIDERS: Readonly<Record<CliProviderName, ProviderSpec>> = {
  claude: {
    name: 'claude', label: 'Claude Code', defaultBinary: 'claude',
    allowedToolsFlag: '--allowedTools', supportsModelFlag: true, checkpointProvider: 'claude-code',
  },
  qoder: {
    name: 'qoder', label: 'Qoder CLI', defaultBinary: 'qodercli',
    allowedToolsFlag: '--allowed-tools', supportsModelFlag: true, checkpointProvider: 'qoder',
  },
  'qoder-cn': {
    name: 'qoder-cn', label: 'Qoder CLI CN', defaultBinary: 'qoderclicn',
    allowedToolsFlag: '--allowed-tools', supportsModelFlag: true, checkpointProvider: 'qodercn',
  },
  workbuddy: {
    name: 'workbuddy', label: 'WorkBuddy CLI', defaultBinary: 'codebuddy',
    allowedToolsFlag: '--allowedTools', supportsModelFlag: true, checkpointProvider: 'workbuddy',
  },
};

export function providerSpec(name: CliProviderName): ProviderSpec {
  return PROVIDERS[name];
}

/** Accepts the same aliases as the Java CliProvider; unknown names throw instead of guessing. */
export function parseProvider(value: string | undefined | null): CliProviderName | undefined {
  if (value === undefined || value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) return undefined;
  switch (normalized) {
    case 'claude':
    case 'claude-code':
      return 'claude';
    case 'qoder':
    case 'qoder-cli':
    case 'qodercli':
      return 'qoder';
    case 'qoder-cn':
    case 'qoder_cn':
    case 'qodercn':
    case 'qoderclicn':
      return 'qoder-cn';
    case 'workbuddy':
    case 'workbuddy-cli':
    case 'workbuddycli':
    case 'codebuddy':
    case 'codebuddy-code':
    case 'cbc':
      return 'workbuddy';
    default:
      throw new Error(`Unsupported provider: ${value} (expected claude, qoder, qoder-cn or workbuddy)`);
  }
}

export interface LocateDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly home?: string;
  readonly localAppData?: string | undefined;
  readonly exists?: (path: string) => boolean;
  readonly listDir?: (path: string) => string[];
}

function defaultExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function defaultListDir(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

const WORKBUDDY_CLI_RELATIVE = 'resources/app.asar.unpacked/cli/bin/codebuddy';

function versionKey(dirName: string): number[] {
  const parts = dirName.split('.');
  return [0, 1, 2, 3].map((index) => {
    const raw = parts[index] ?? '';
    const digits = raw.replace(/[^0-9].*$/, '');
    const parsed = Number.parseInt(digits, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  });
}

function compareVersionKeys(left: number[], right: number[]): number {
  for (let index = 0; index < left.length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function findOnPath(name: string, deps: LocateDeps): string | undefined {
  const windows = deps.platform === 'win32';
  const exists = deps.exists ?? defaultExists;
  const names = windows ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name] : [name];
  const pathValue = windows ? (deps.env.Path ?? deps.env.PATH) : deps.env.PATH;
  if (!pathValue || pathValue.trim().length === 0) return undefined;
  for (const entry of pathValue.split(delimiter)) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (dir.length === 0) continue;
    for (const candidateName of names) {
      const candidate = join(dir, candidateName);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Resolves the WorkBuddy bundled `codebuddy` entry point.
 * Order: explicit path → WORKBUDDY_CLI_PATH / CODEBUDDY_CLI_PATH → PATH → well-known install dirs
 * (Windows picks the newest `versions/<ver>` directory) → bare `codebuddy` as last resort.
 */
export function locateWorkBuddyCli(options: {
  configuredPath?: string | undefined;
  deps: LocateDeps;
}): string {
  const { configuredPath, deps } = options;
  if (configuredPath && configuredPath.trim().length > 0) return configuredPath.trim();
  for (const key of ['WORKBUDDY_CLI_PATH', 'CODEBUDDY_CLI_PATH']) {
    const value = deps.env[key];
    if (value && value.trim().length > 0) return value.trim();
  }
  const onPath = findOnPath('codebuddy', deps);
  if (onPath) return onPath;

  const exists = deps.exists ?? defaultExists;
  const home = deps.home ?? homedir();
  const candidates: string[] = [];
  if (deps.platform === 'win32') {
    const localAppData = deps.localAppData ?? deps.env.LOCALAPPDATA;
    if (localAppData) {
      const versionsRoot = join(localAppData, 'Programs', 'WorkBuddy', 'versions');
      const listDir = deps.listDir ?? defaultListDir;
      const versions = listDir(versionsRoot)
        .slice()
        .sort((a, b) => compareVersionKeys(versionKey(b), versionKey(a)));
      for (const version of versions) candidates.push(join(versionsRoot, version, ...WORKBUDDY_CLI_RELATIVE.split('/')));
    }
  } else if (deps.platform === 'darwin') {
    candidates.push(`/Applications/WorkBuddy.app/Contents/${WORKBUDDY_CLI_RELATIVE}`);
    candidates.push(join(home, 'Applications', 'WorkBuddy.app', 'Contents', ...WORKBUDDY_CLI_RELATIVE.split('/')));
  } else {
    candidates.push(`/opt/WorkBuddy/${WORKBUDDY_CLI_RELATIVE}`);
    candidates.push(join(home, '.workbuddy', ...WORKBUDDY_CLI_RELATIVE.split('/')));
  }
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return 'codebuddy';
}

/** True when the file is a Node script (`.js/.mjs/.cjs` or a `#!... node` shebang). */
export function isNodeScriptFile(path: string): boolean {
  const lower = path.toLowerCase();
  if (/\.(js|mjs|cjs)$/.test(lower)) return true;
  if (/\.(exe|cmd|bat|ps1|com)$/.test(lower)) return false;
  try {
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(256);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      const firstLine = buffer.subarray(0, read).toString('utf8').split(/\r?\n/, 1)[0] ?? '';
      return firstLine.startsWith('#!') && /\bnode\b/.test(firstLine);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

export interface EngineCommand {
  readonly command: string;
  readonly args: string[];
}

export interface EngineCommandOptions {
  readonly provider: CliProviderName;
  /** Explicit binary/command override from --agent-bin or AWCE_AGENT_BIN ('' when unset). */
  readonly agentBin: string;
  readonly nodeBinary: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly localAppData?: string | undefined;
}

/**
 * Builds the executable prefix for the engine CLI.
 * - default / empty → provider default binary (WorkBuddy: discovered via locateWorkBuddyCli)
 * - `node::<path>`  → `node <path>`
 * - existing path   → handled by platform rules (Node shebang script → `node <path>`,
 *                     Windows .cmd/.bat → `cmd /c <path>`, otherwise executed directly)
 * - command string  → split on whitespace (legacy AWCE_AGENT_BIN behaviour)
 */
export function resolveEngineCommand(options: EngineCommandOptions): EngineCommand {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const nodeBinary = options.nodeBinary.trim().length > 0 ? options.nodeBinary.trim() : 'node';
  const raw = options.agentBin.trim();
  const deps: LocateDeps = {
    env, platform,
    ...(options.home !== undefined ? { home: options.home } : {}),
    ...(options.localAppData !== undefined ? { localAppData: options.localAppData } : {}),
  };
  if (raw.length === 0 || raw === 'default' || raw === 'node::default') {
    if (options.provider === 'workbuddy') {
      return launchLocated(locateWorkBuddyCli({ deps }), nodeBinary, platform);
    }
    const spec = providerSpec(options.provider);
    if (options.provider === 'claude') {
      const fallback = join(options.home ?? homedir(), 'project/claude-code-best/claude-code/dist/cli-node.js');
      if (existsSync(fallback)) return { command: nodeBinary, args: [fallback] };
    }
    const onPath = findOnPath(spec.defaultBinary, deps);
    if (onPath !== undefined) return launchLocated(onPath, nodeBinary, platform);
    return { command: spec.defaultBinary, args: [] };
  }
  if (raw.startsWith('node::')) {
    return { command: nodeBinary, args: [raw.slice('node::'.length)] };
  }
  if (existsSync(raw)) return launchLocated(raw, nodeBinary, platform);
  if (!/\s/.test(raw)) {
    const onPath = findOnPath(raw, deps);
    if (onPath !== undefined) return launchLocated(onPath, nodeBinary, platform);
  }
  const parts = raw.split(/\s+/).filter((part) => part.length > 0);
  const command = parts[0];
  if (command === undefined) return launchLocated(providerSpec(options.provider).defaultBinary, nodeBinary, platform);
  return { command, args: parts.slice(1) };
}

function launchLocated(binary: string, nodeBinary: string, platform: NodeJS.Platform): EngineCommand {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(binary)) {
    return { command: 'cmd', args: ['/c', binary] };
  }
  if (isNodeScriptFile(binary)) {
    return { command: nodeBinary, args: [binary] };
  }
  return { command: binary, args: [] };
}

export interface AgentInvocationInput {
  readonly provider: CliProviderName;
  readonly engine: EngineCommand;
  readonly prompt: string;
  readonly mcpConfigPath: string;
  readonly allowedTools?: string;
  readonly resumeSessionId?: string | undefined;
  readonly model?: string | undefined;
  /** WorkBuddy CLI maps this to `--effort` (minimal|low|medium|high|xhigh|max). */
  readonly reasoningEffort?: string | undefined;
}

export const DEFAULT_ALLOWED_TOOLS = 'mcp__autowonder__* Read Write Edit Bash LS Grep Glob';

/** Assembles the headless CLI invocation shared by the Claude-Code-compatible engines. */
export function buildAgentInvocation(input: AgentInvocationInput): EngineCommand {
  const spec = providerSpec(input.provider);
  const args = [
    ...input.engine.args,
    '-p', input.prompt,
    '--mcp-config', input.mcpConfigPath,
    spec.allowedToolsFlag, input.allowedTools ?? DEFAULT_ALLOWED_TOOLS,
    '--permission-mode', 'bypassPermissions',
    '--output-format', 'stream-json',
    '--verbose',
  ];
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId);
  if (input.model && spec.supportsModelFlag) args.push('--model', input.model);
  if (input.reasoningEffort && input.provider === 'workbuddy') args.push('--effort', input.reasoningEffort);
  return { command: input.engine.command, args };
}
