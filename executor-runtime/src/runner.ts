// Runner: spawn the selected CLI engine headless against the capsule workspace.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import type { Capsule } from './capsule.js';
import {
  buildAgentInvocation,
  resolveEngineCommand,
  type CliProviderName,
} from './providers.js';

export interface RunnerOptions {
  readonly provider: CliProviderName;
  readonly agentBin: string;          // explicit override; empty → provider default binary
  readonly nodeBinary: string;
  readonly agentModel: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly mcpConfigPath: string;
  readonly timeoutMs: number;         // step budget, from the dispatch/step config
  readonly onProgress: (summary: string) => void;
  /** Native engine session to continue (Claude Code compatible --resume). */
  readonly resumeSessionId: string | undefined;
  /** Fires as soon as the engine reports its session id (stream-json init). */
  readonly onSessionId: ((sessionId: string) => void) | undefined;
  /** Abort the engine for a server-initiated TASK_PAUSE (graceful SIGTERM). */
  readonly pauseSignal: AbortSignal | undefined;
  /** Injectable environment/platform for tests and binary lookups. */
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly localAppData?: string | undefined;
}

export interface RunnerResult {
  readonly success: boolean;
  readonly summary: string;
  readonly error: string | undefined;
  readonly sessionId: string | undefined;
  /** True when the run ended because of a server TASK_PAUSE. */
  readonly paused: boolean;
}

/**
 * Desktop WorkBuddy installs ship the headless CLI as the lite-wb bundle; without this flag
 * `bin/codebuddy` tries to require the full TUI bundle (not packaged) and exits with MODULE_NOT_FOUND.
 * A standalone `@tencent-ai/codebuddy-code` install carries no lite-wb bundle, so the flag must NOT be
 * forced there — only inject it when the resolved engine's sibling dist actually ships the lite bundle.
 */
function workbuddyLiteBundleEnv(command: string, args: readonly string[], nodeBinary: string): NodeJS.ProcessEnv | undefined {
  let scriptPath: string | undefined;
  if (/^\/c$/i.test(args[0] ?? '') && args.length > 1) {
    scriptPath = args[1]; // cmd /c <script> (Windows .cmd/.bat wrappers)
  } else if (args.length > 0 && (command === nodeBinary || command === 'node')) {
    scriptPath = args[0]; // node <script> (WorkBuddy's shebang entry)
  }
  if (!scriptPath) return undefined;
  try {
    return existsSync(join(dirname(scriptPath), '..', 'dist', 'codebuddy-lite-wb.mjs'))
      ? { CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1' }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Host-session plumbing that must NOT leak into the spawned agent CLI. When the
 * runtime itself is launched from a WorkBuddy desktop/agent shell, the inherited
 * environment carries the desktop's sandbox-center runtime kit (a NODE_OPTIONS
 * --require shim plus IPC handles for the interactive session). A headless CLI
 * loaded through that shim silently exits 0 within seconds — no stdout, no
 * stderr — because the shim routes the process into the host's interactive
 * sandbox context instead of running it standalone. The same applies to desktop
 * conversation/IDE identity vars. Strip them before spawning the engine.
 */
const HOST_SESSION_ENV_KEYS = [
  'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE',
  'SANDBOX_CENTER_IPC_ADDRESS',
  'SANDBOX_CENTER_UID',
  'SANDBOX_VFS_WORKER_NODE',
  'CODEBUDDY_SANDBOX_CENTER_START_MODE',
  'CODEBUDDY_PROJECT_DIR',
  'CODEBUDDY_SESSION_MAX_ITEMS',
  'CODEBUDDY_CONVERSATION_REQUEST_ID',
  'CODEBUDDY_CONVERSATION_MESSAGE_ID',
  'CODEBUDDY_DISABLE_FORK_SUBAGENT',
  'CODEBUDDY_CODE_DISABLE_AGENT_TOOL_MODEL',
  'CODEBUDDY_APPROVAL_MEMORY_GROUPS',
  'CODEBUDDY_ALWAYS_APPROVAL_OVERRIDES_HOOK_ASK',
  'CLAUDE_SESSION_ID',
  'CLAUDE_SESSION_ID_OLD',
  'WORKBUDDY_STARTUP_PID',
  'WORKBUDDY_APP_LIFETIME_JOB',
  'WORKBUDDY_DESKTOP_APP_CONFIG_RESET_PIPE',
];
const HOST_SESSION_ENV_PREFIXES = ['SANDBOX_', 'WBNET_', 'CODEBUDDY_SANDBOX_', 'WORKBUDDY_STARTUP_'];

/** Removes host-session plumbing from an environment (returns a new object). */
export function sanitizeAgentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (HOST_SESSION_ENV_KEYS.includes(key)) continue;
    if (HOST_SESSION_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    // The desktop sandbox kit prepends its own stub binaries (node, git, ...)
    // to PATH; a headless runtime must resolve the real ones instead.
    if ((key === 'PATH' || key === 'Path') && typeof value === 'string') {
      const pathKey = key;
      cleaned[pathKey] = value
        .split(delimiter)
        .filter((entry) => !entry.toLowerCase().includes('sandbox-center-runtime-kit'))
        .join(delimiter);
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export async function runAgent(capsule: Capsule, prompt: string, options: RunnerOptions): Promise<RunnerResult> {
  await mkdir(capsule.workspaceDir, { recursive: true });
  await mkdir(join(capsule.artifactsDir, 'deliverables'), { recursive: true });

  const engine = resolveEngineCommand({
    provider: options.provider,
    agentBin: options.agentBin,
    nodeBinary: options.nodeBinary,
    ...(options.platform !== undefined ? { platform: options.platform } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.home !== undefined ? { home: options.home } : {}),
    ...(options.localAppData !== undefined ? { localAppData: options.localAppData } : {}),
  });
  const invocation = buildAgentInvocation({
    provider: options.provider,
    engine,
    prompt,
    mcpConfigPath: options.mcpConfigPath,
    ...(options.resumeSessionId !== undefined ? { resumeSessionId: options.resumeSessionId } : {}),
    ...(options.agentModel !== undefined ? { model: options.agentModel } : {}),
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
  });
  const { command, args } = invocation;

  const baseEnv = options.env ?? process.env;
  const agentEnv: NodeJS.ProcessEnv = {
    ...sanitizeAgentEnv(baseEnv),
    NO_COLOR: '1',
    // The headless engine does not need an interactive shell snapshot; its
    // warmup can hang indefinitely when the runtime itself was launched from
    // a desktop agent session (observed: CLI stops right after "Shell
    // snapshot warmup scheduled", exit 0 with zero I/O minutes later).
    CODEBUDDY_DISABLE_SHELL_SNAPSHOT: '1',
    ...(options.provider === 'workbuddy' && !baseEnv.CODEBUDDY_FORCE_LITE_WB_BUNDLE
      ? workbuddyLiteBundleEnv(command, args, options.nodeBinary)
      : {}),
  };

  // Warm-up spawn: the host sandbox's process supervision behaves
  // nondeterministically for children of long-lived runtimes (observed under a
  // desktop agent session: the real headless run dies instantly with exit 5
  // and no output, or exits 0 within ~2s without ever initializing). The CLI's
  // `--version` fast path primes the bundle compile cache, the per-workspace
  // log directory and the sandbox registration for THIS parent process and
  // empirically stabilizes the real spawn that follows. Best-effort only.
  try {
    await new Promise<void>((resolve) => {
      const warm: import('node:child_process').ChildProcess = spawn(
        command === 'node' ? process.execPath : command,
        command === 'node' ? [String(args[0] ?? ''), '--version'] : ['--version'],
        { cwd: capsule.root, env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      const t = setTimeout(() => { try { warm.kill(); } catch { /* ignore */ } resolve(); }, 15_000);
      warm.on('close', () => { clearTimeout(t); resolve(); });
      warm.on('error', () => { clearTimeout(t); resolve(); });
    });
    options.onProgress('agent.warmup version-probe done');
  } catch { /* warm-up must never block dispatch */ }

  return await new Promise<RunnerResult>((resolve) => {
    const childEnv = agentEnv;
    options.onProgress(
      `agent.started provider=${options.provider} bin=${command} model=${options.agentModel ?? 'default'}`
      + (options.reasoningEffort ? ` effort=${options.reasoningEffort}` : '')
      + (options.resumeSessionId ? ` resume=${options.resumeSessionId}` : ''));

    // When the engine is launched through a bare "node" command, resolve it to
    // the exact interpreter hosting this runtime: a bare "node" would go through
    // PATH, which a desktop-launched runtime may point at the sandbox shim stubs
    // (silent exit-0, no I/O) instead of a real node binary.
    const spawnCommand = command === 'node' ? process.execPath : command;
    const child = spawn(spawnCommand, args, {
      cwd: capsule.root, // agent works inside the capsule; deliverables under artifacts/
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Optional raw I/O dump (AWCE_DEBUG_IO=<file>): records the exact argv, an
    // env summary and the untouched stdout/stderr of the engine. Used to
    // diagnose silent engine exits; never enabled by default.
    const debugIoPath = baseEnv.AWCE_DEBUG_IO;
    if (debugIoPath) {
      const dbg = (line: string) => { try { appendFileSync(debugIoPath, line + '\n'); } catch { /* ignore */ } };
      dbg(`[${new Date().toISOString()}] spawn command=${spawnCommand}`);
      dbg(`[${new Date().toISOString()}] argv=${JSON.stringify(args).slice(0, 2000)}`);
      dbg(`[${new Date().toISOString()}] env key-flags: apiKey=${Boolean(childEnv.CODEBUDDY_API_KEY)} internal=${childEnv.CODEBUDDY_INTERNET_ENVIRONMENT ?? '-'} lite=${childEnv.CODEBUDDY_FORCE_LITE_WB_BUNDLE ?? '-'} mcpCfgEnv=${Boolean(childEnv.CODEBUDDY_MCP_CONFIG)} pathLen=${(childEnv.PATH ?? childEnv.Path ?? '').length}`);
      const dump: Record<string, string | undefined> = {};
      for (const k of Object.keys(childEnv)) {
        dump[k] = /TOKEN|SECRET|API_KEY/.test(k) ? '<redacted>' : childEnv[k];
      }
      dbg(`envdump=${JSON.stringify(dump).slice(0, 8000)}`);
      child.stdout.on('data', (c: Buffer) => dbg(`[stdout+${Date.now() % 100000}] ${JSON.stringify(c.toString('utf8')).slice(0, 1500)}`));
      child.stderr.on('data', (c: Buffer) => dbg(`[stderr+${Date.now() % 100000}] ${JSON.stringify(c.toString('utf8')).slice(0, 800)}`));
      child.on('close', (c) => dbg(`[${new Date().toISOString()}] close exit=${c}`));
      child.on('error', (e) => dbg(`[${new Date().toISOString()}] error ${e.message}`));
    }

    let stdout = '';          // raw fallback when no parsable result event
    let stderr = '';
    let stdoutTail = '';      // line buffer for stream-json events
    let sessionId: string | undefined;
    let resultText: string | undefined;
    let resultIsError = false;
    let resultErrors = '';
    const startedAt = Date.now();
    let lastProgressAt = 0;

    const consumeLine = (line: string) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return; // engine banner / non-JSON noise
      }
      if (typeof event.session_id === 'string' && sessionId === undefined) {
        sessionId = event.session_id;
        options.onSessionId?.(sessionId);
      }
      if (event.type === 'assistant') {
        const message = event.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
        const text = message?.content?.find((part) => part.type === 'text')?.text;
        if (text && Date.now() - lastProgressAt > 5_000) {
          lastProgressAt = Date.now();
          options.onProgress(`agent.turn ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
        }
      }
      if (event.type === 'result') {
        if (typeof event.result === 'string') resultText = resultText ?? event.result;
        if (event.is_error === true) resultIsError = true;
        // Engines report early failures (e.g. --resume target missing) on the
        // result event's errors[] with exit code 0 — surface them verbatim.
        if (Array.isArray(event.errors)) {
          resultErrors = event.errors.filter((e) => typeof e === 'string').join('; ').slice(0, 500);
        }
      }
    };

    let pausedBySignal = false;
    const onAbort = () => {
      pausedBySignal = true;
      child.kill('SIGTERM'); // engine gets a chance to flush; SIGKILL on timeout
      setTimeout(() => { if (!child.killed) child.kill('SIGKILL'); }, 5_000).unref();
    };
    if (options.pauseSignal) {
      if (options.pauseSignal.aborted) onAbort();
      else options.pauseSignal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      options.onProgress('agent.timeout budget exceeded, killing');
      child.kill('SIGKILL');
    }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      stdoutTail += text;
      const lines = stdoutTail.split('\n');
      stdoutTail = lines.pop() ?? '';
      for (const line of lines) consumeLine(line);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      // Surface engine stderr early: startup failures (auth, bad flags, node
      // crashes) otherwise stay invisible until close, since a crashed engine
      // often exits 0 with no stdout at all.
      if (text.trim() && Date.now() - lastProgressAt > 5_000) {
        lastProgressAt = Date.now();
        options.onProgress(`agent.stderr ${text.trim().slice(0, 160).replace(/\s+/g, ' ')}`);
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ success: false, summary: `agent spawn failed: ${error.message}`, error: error.message, sessionId, paused: pausedBySignal });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      consumeLine(stdoutTail); // final unterminated event, if any
      const durationS = Math.round((Date.now() - startedAt) / 1000);
      if (pausedBySignal) {
        options.onProgress(`agent.paused duration=${durationS}s`);
        resolve({ success: false, summary: 'paused by server TASK_PAUSE', error: 'paused', sessionId, paused: true });
        return;
      }
      if (code === 0 && !resultIsError) {
        options.onProgress(`agent.finished exit=0 duration=${durationS}s session=${sessionId ?? '?'}`);
        const summaryText = (resultText ?? stdout.trim()).slice(0, 2000);
        resolve({
          success: true,
          summary: summaryText
            || (stderr.trim() ? `agent completed with no stdout; stderr: ${stderr.trim().slice(0, 600)}` : '')
            || 'agent completed with no output',
          error: undefined,
          sessionId,
          paused: false,
        });
      } else {
        options.onProgress(`agent.finished exit=${code} duration=${durationS}s session=${sessionId ?? '?'}`);
        resolve({
          success: false,
          summary: (resultText ?? stdout.trim() ?? '').slice(0, 1000),
          error: resultIsError
            ? (resultErrors || `agent reported error: ${(resultText ?? '').slice(0, 500)}`)
            : `agent exited ${code}: ${stderr.trim().slice(0, 500)}`,
          sessionId,
          paused: false,
        });
      }
    });
  });
}

/** Read handoff-proposal.json written by the agent, if any. */
export async function readHandoffProposal(capsule: Capsule): Promise<{ to: string; toType: string; nextRole: string; reason: string } | undefined> {
  try {
    const raw = await import('node:fs/promises').then((m) => m.readFile(join(capsule.artifactsDir, 'handoff-proposal.json'), 'utf8'));
    const parsed = JSON.parse(raw) as { nextOwner?: unknown; nextRole?: unknown; summary?: unknown; toType?: unknown };
    if (typeof parsed.nextOwner !== 'string' || parsed.nextOwner.length === 0) return undefined;
    return {
      to: parsed.nextOwner,
      toType: parsed.toType === 'HUMAN' ? 'HUMAN' : 'AGENT',
      nextRole: typeof parsed.nextRole === 'string' ? parsed.nextRole : parsed.nextOwner,
      reason: typeof parsed.summary === 'string' ? parsed.summary : '',
    };
  } catch {
    return undefined;
  }
}
