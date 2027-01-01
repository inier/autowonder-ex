// Runner: spawn the selected CLI engine headless against the capsule workspace.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

  options.onProgress(
    `agent.started provider=${options.provider} bin=${command} model=${options.agentModel ?? 'default'}`
    + (options.reasoningEffort ? ` effort=${options.reasoningEffort}` : '')
    + (options.resumeSessionId ? ` resume=${options.resumeSessionId}` : ''));


  return await new Promise<RunnerResult>((resolve) => {
    const baseEnv = options.env ?? process.env;
    const childEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      NO_COLOR: '1',
      ...(options.provider === 'workbuddy' && !baseEnv.CODEBUDDY_FORCE_LITE_WB_BUNDLE
        ? workbuddyLiteBundleEnv(command, args, options.nodeBinary)
        : {}),
    };
    const child = spawn(command, args, {
      cwd: capsule.root, // agent works inside the capsule; deliverables under artifacts/
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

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
      stderr += chunk.toString('utf8');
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
        resolve({
          success: true,
          summary: (resultText ?? stdout.trim() ?? '').slice(0, 2000) || 'agent completed with no output',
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
