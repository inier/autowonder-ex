#!/usr/bin/env node
// autowonder-cli-executor — AutoWonder community-edition executor with pluggable
// CLI engines (Claude Code / Qoder CLI / Qoder CLI CN / WorkBuddy CLI).
// Full pipeline: DISPATCH → ACK → capsule → prompt → agent → artifacts → RESULT (+HANDOFF).

import {
  authenticatedWsUrl, httpBase, loadConfig, parseCliArgs, RUNTIME_ID, RUNTIME_VERSION, USAGE, type AwceConfig,
} from './config.js';
import { providerSpec } from './providers.js';
import type { Capsule } from './capsule.js';
import { buildCapsule, writeMcpConfig } from './capsule.js';
import { buildPrompt } from './prompt.js';
import { readHandoffProposal, runAgent } from './runner.js';
import { uploadArtifacts } from './artifacts.js';
import { downloadCheckpoint, uploadCheckpoint } from './checkpoint.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WsClient } from './ws.js';
import type { TaskDispatchFrame } from './frames.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Log = (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void;

function makeLogger(threshold: 'debug' | 'info' | 'warn' | 'error'): Log {
  return (level, message) => {
    if (LEVELS[level] >= LEVELS[threshold]) {
      const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}`;
      (level === 'error' ? console.error : console.log)(line);
    }
  };
}

const AWCE_VERSION = RUNTIME_VERSION;

/** Diagnostic: spawn a trivial child and record its exit — isolates "children of
 *  this runtime process die instantly" from pipeline-specific failures. */
async function spawnChildProbe(label: string, log: Log): Promise<void> {
  const dbgPath = process.env.AWCE_DEBUG_IO;
  if (!dbgPath) return;
  const { spawn } = await import('node:child_process');
  const { appendFileSync } = await import('node:fs');
  const t0 = Date.now();
  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, ['-v'], { cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout?.on('data', (d) => out += d);
    child.stderr?.on('data', (d) => err += d);
    child.on('close', (code) => {
      try { appendFileSync(dbgPath, `[probe ${label}] exit=${code} ms=${Date.now() - t0} out=${out.trim().slice(0, 40)} err=${err.slice(0, 120)}\n`); } catch { /* ignore */ }
      resolve();
    });
    child.on('error', (e) => {
      try { appendFileSync(dbgPath, `[probe ${label}] error ${e.message}\n`); } catch { /* ignore */ }
      resolve();
    });
  });
  log('debug', `child probe ${label} done`);
}

/** Dispatches already seen in this process — protocol requires idempotency by dispatchId. */
const seenDispatches = new Set<number>();

/** Inventory state reported via HEARTBEAT (dispatch_inventory_v1). */
const runningDispatches = new Set<number>();
const pauseControllers = new Map<number, AbortController>();
const ownedDispatches = new Set<number>();

async function handleDispatch(client: WsClient, config: AwceConfig, frame: TaskDispatchFrame, log: Log): Promise<void> {
  const checkpointProvider = providerSpec(config.provider).checkpointProvider;
  if (seenDispatches.has(frame.dispatchId)) {
    log('warn', `duplicate TASK_DISPATCH ${frame.dispatchId} ignored (idempotent)`);
    return;
  }
  seenDispatches.add(frame.dispatchId);
  ownedDispatches.add(frame.dispatchId);
  // Concurrency pool: the scheduler respects the maxConcurrentDispatches we
  // declare in heartbeats; anything beyond it is best-effort (never dropped).
  const busy = runningDispatches.size;
  if (busy >= config.maxConcurrent) {
    log('warn', `dispatch ${frame.dispatchId} exceeds declared capacity ${config.maxConcurrent} (running=${busy}); processing best-effort`);
  }
  runningDispatches.add(frame.dispatchId);

  const stage = (name: string) => log('info', `[d${frame.dispatchId}] ${name}`);
  const progress = (summary: string) => client.send({ type: 'TASK_PROGRESS', dispatchId: frame.dispatchId, resultSummary: summary });

  try {
    stage(`dispatch received workitem=${frame.workitemId} attempt=${frame.attempt} policy(commit=${frame.allowCommit},push=${frame.allowPush},net=${frame.allowNetwork})`);
    await spawnChildProbe(`P0-dispatch-received-d${frame.dispatchId}`, log);
    client.send({ type: 'TASK_ACK', dispatchId: frame.dispatchId });

    const capsule = await buildCapsule(frame, config.workspaceRoot, (m) => { stage(m); progress(`capsule ${m}`); },
      httpBase(config), config.executorToken);
    const mcpConfigPath = await writeMcpConfig(capsule, httpBase(config), frame.dispatchMcpToken);
    stage(`mcp-config ready (${mcpConfigPath})`);
    await spawnChildProbe(`P1-capsule-ready-d${frame.dispatchId}`, log);

    // Resume context: a recovery dispatch carries the dead attempt's checkpoint
    // as FLAT wire fields (resumeCheckpointUrl/…, per TaskDispatchFrame.java).
    let resumeNote = '';
    if (frame.resumeCheckpointUrl) {
      try {
        const blob = await downloadCheckpoint(frame.resumeCheckpointUrl, frame.resumeCheckpointSha256);
        resumeNote = `\n\n---\n\n## Resume context (attempt ${frame.attempt}, mode=${frame.resumeMode ?? '?'}, restored from checkpoint seq ${frame.resumeCheckpointSeq ?? '?'} of dispatch ${frame.resumeFromDispatchId ?? frame.dispatchId})\n${blob.toString('utf8').slice(0, 4000)}`;
        stage(`resumed from checkpoint seq=${frame.resumeCheckpointSeq} source=d${frame.resumeFromDispatchId ?? '?'} (${blob.length}B)`);
      } catch (error) {
        stage(`resume checkpoint unavailable, starting fresh: ${(error as Error).message}`);
      }
    } else if (frame.attempt > 1) {
      stage('retry attempt without resume checkpoint; starting fresh');
    }

    // Stable session workspace: retries of the same step run the engine from the
    // SAME cwd so a native --resume finds the dead attempt's conversation.
    const sessionRoot = capsule.sessionDir;
    const sessionArtifacts = join(sessionRoot, 'artifacts');
    await rm(sessionArtifacts, { recursive: true, force: true });
    const sessionCapsule: Capsule = { ...capsule, root: sessionRoot, workspaceDir: join(sessionRoot, 'workspace'), artifactsDir: sessionArtifacts };

    let prompt = await buildPrompt(sessionCapsule);
    prompt += `\n\n---\n\n## Execution metadata\n- Current attempt: ${frame.attempt}${resumeNote}`;
    stage(`prompt assembled (${prompt.length} chars)`);

    // RECOVERY checkpoint #1: context assembled — a crash beyond this point can resume cheaply.
    const runId = `awce-d${frame.dispatchId}-a${frame.attempt}`;
    let nextSeq = 1;
    await uploadCheckpoint(frame, httpBase(config), config.executorToken, {
      seq: nextSeq++, provider: checkpointProvider, providerSessionId: runId, runtimeId: RUNTIME_ID,
      activeStepId: String(frame.sdlcStepId),
      state: { phase: 'context-ready', attempt: frame.attempt, promptChars: prompt.length, resumed: Boolean(resumeNote) },
    }).then((r) => stage(`recovery checkpoint seq=${r.checkpointSeq} (${r.sizeBytes}B)`));
    await spawnChildProbe(`P2-pre-agent-d${frame.dispatchId}`, log);

    const pauseController = new AbortController();
    pauseControllers.set(frame.dispatchId, pauseController);
    const runOnce = (resumeSessionId: string | undefined) => runAgent(sessionCapsule, prompt, {
      provider: config.provider,
      agentBin: config.agentBin,
      nodeBinary: config.nodeBinary,
      agentModel: config.agentModel,
      reasoningEffort: config.reasoningEffort,
      mcpConfigPath,
      timeoutMs: 30 * 60 * 1000,
      onProgress: progress,
      resumeSessionId,
      pauseSignal: pauseController.signal,
      onSessionId: (sessionId) => {
        // Persist the REAL engine session id immediately: a crash past this
        // point lets recovery chain --resume onto this very conversation.
        void uploadCheckpoint(frame, httpBase(config), config.executorToken, {
          seq: nextSeq++, provider: checkpointProvider, providerSessionId: sessionId, runtimeId: RUNTIME_ID,
          activeStepId: String(frame.sdlcStepId),
          state: { phase: 'agent-started', attempt: frame.attempt, engineSession: sessionId },
        }).then((r) => stage(`engine session ${sessionId} pinned (checkpoint seq=${r.checkpointSeq})`));
      },
    });

    // Native --resume first; some engines (e.g. custom builds) never persist
    // headless conversations, so a fast resume failure falls back to a fresh
    // session — continuity then comes from the injected checkpoint text.
    if (frame.resumeSessionId) stage(`native session resume: ${frame.resumeSessionId} (behavior=${frame.resumeSessionBehavior ?? '?'})`);
    let result = await runOnce(frame.resumeSessionId ?? undefined);
    // Fast-fail guard: a child that dies instantly (exit 5, ~100ms) or exits
    // 0 within seconds without ever producing output (both observed under
    // restrictive host process supervision) is an environment hiccup, not a
    // real agent verdict — settle briefly and retry with a fresh spawn.
    const fastFail = (r: { success: boolean; paused: boolean; error?: string | undefined; summary: string }) =>
      (!r.success && !r.paused && /agent exited \d+/.test(r.error ?? ''))
      || (r.success && r.summary.startsWith('agent completed with no output'));
    for (let retry = 0; retry < 2 && fastFail(result); retry++) {
      stage(`agent fast-fail (${(result.error ?? result.summary).slice(0, 80)}); retrying in 3s (attempt ${retry + 2}/3)`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await spawnChildProbe(`P3-before-retry-${retry + 1}-d${frame.dispatchId}`, log);
      result = await runOnce(undefined);
    }
    if (frame.resumeSessionId && !result.success && !result.paused) {
      const resumeBroke = /conversation|session/i.test(`${result.error ?? ''}`);
      if (resumeBroke) {
        stage(`native resume unavailable on this engine (${(result.error ?? '').slice(0, 120)}); retrying fresh + checkpoint context`);
        result = await runOnce(undefined);
      }
    }
    if (result.paused) {
      // TASK_PAUSE satisfied: pin a final checkpoint and reply TASK_PAUSED with
      // its receipt; the server keeps the dispatch PAUSED for later resume.
      const pausedCkpt = await uploadCheckpoint(frame, httpBase(config), config.executorToken, {
        seq: nextSeq++, provider: checkpointProvider, providerSessionId: result.sessionId ?? runId, runtimeId: RUNTIME_ID,
        activeStepId: String(frame.sdlcStepId),
        state: { phase: 'paused', attempt: frame.attempt, reason: 'TASK_PAUSE' },
      });
      stage(`paused: checkpoint seq=${pausedCkpt.checkpointSeq} pinned`);
      client.send({ type: 'TASK_PAUSED', dispatchId: frame.dispatchId, checkpointSeq: pausedCkpt.checkpointSeq, checkpointSha256: pausedCkpt.sha256 });
      return;
    }

    // Agent-controlled failure signal: writing artifacts/FAILURE marks the step failed
    // (headless exit codes alone cannot express "the WORK failed, not the process").
    const failureMarker = join(sessionCapsule.artifactsDir, 'FAILURE');
    let agentSuccess = result.success;
    let failureReason = result.error;
    if (existsSync(failureMarker)) {
      agentSuccess = false;
      failureReason = (await readFile(failureMarker, 'utf8').catch(() => '')).trim().slice(0, 300) || 'agent signaled FAILURE';
      stage(`agent signaled FAILURE: ${failureReason}`);
    }
    stage(`agent done success=${agentSuccess}`);

    // RECOVERY checkpoint #2: agent finished — captures the expensive part of the run.
    await uploadCheckpoint(frame, httpBase(config), config.executorToken, {
      seq: nextSeq++, provider: checkpointProvider, providerSessionId: runId, runtimeId: RUNTIME_ID,
      activeStepId: String(frame.sdlcStepId),
      state: { phase: 'agent-done', attempt: frame.attempt, success: agentSuccess, summary: result.summary.slice(0, 400) },
    }).then((r) => stage(`recovery checkpoint seq=${r.checkpointSeq} (${r.sizeBytes}B)`));

    // Tolerate agents that drop the artifacts/ prefix (observed with real LLMs):
    // move a stray <sessionRoot>/deliverables into artifacts/ before upload.
    const strayDeliverables = join(sessionRoot, 'deliverables');
    if (existsSync(strayDeliverables)) {
      await rm(join(sessionArtifacts, 'deliverables'), { recursive: true, force: true }).catch(() => {});
      await rename(strayDeliverables, join(sessionArtifacts, 'deliverables')).then(
        () => stage('relocated stray deliverables/ into artifacts/'),
        () => {},
      );
    }
    const upload = await uploadArtifacts(frame, httpBase(config), config.executorToken, sessionCapsule.artifactsDir, (m) => stage(`artifacts: ${m}`));

    // Community edition note: SdlcDriver.onSuccess is a stub (always stop) and the
    // packaged sdlc.json omits onSuccess — TASK_HANDOFF is THE relay mechanism, so
    // any agent-written proposal is sent unconditionally.
    const handoff = await readHandoffProposal(sessionCapsule);
    if (handoff) stage(`handoff proposal: to=${handoff.to} (${handoff.toType})`);

    // V2 result with COMPLETION checkpoint: durable identity + idempotent replay.
    const resultId = randomUUID();
    const success = agentSuccess && upload.ok;
    const completion = await uploadCheckpoint(frame, httpBase(config), config.executorToken, {
      seq: nextSeq++, provider: checkpointProvider, providerSessionId: runId, runtimeId: RUNTIME_ID,
      activeStepId: String(frame.sdlcStepId), purpose: 'COMPLETION', resultId,
      state: { phase: 'completed', attempt: frame.attempt, success, artifactsAccepted: upload.receipts.filter((r) => r.status === 'ACCEPTED').length },
    });
    stage(`completion checkpoint seq=${completion.checkpointSeq} resultId=${resultId}`);

    client.send({
      type: 'TASK_RESULT',
      dispatchId: frame.dispatchId,
      resultId,
      resultProtocolVersion: 2,
      checkpointSeq: completion.checkpointSeq,
      checkpointSha256: completion.sha256,
      success,
      resultSummary: `${result.summary}\n[awce] artifacts: ${upload.receipts.filter((r) => r.status === 'ACCEPTED').length} accepted`,
      ...(success
        ? (upload.ok ? {} : { error: `artifact upload failed (HTTP ${upload.httpStatus})` })
        : { error: failureReason ?? 'agent step failed' }),
    });
    if (handoff) {
      client.send({
        type: 'TASK_HANDOFF',
        dispatchId: frame.dispatchId,
        workitemId: frame.workitemId,
        to: handoff.to,
        toType: handoff.toType === 'HUMAN' ? 'HUMAN' : 'AGENT',
        nextRole: handoff.nextRole,
        reason: handoff.reason,
      });
    }
    stage('result sent');
  } catch (error) {
    log('error', `[d${frame.dispatchId}] pipeline failed: ${(error as Error).message}`);
    client.send({
      type: 'TASK_RESULT',
      dispatchId: frame.dispatchId,
      success: false,
      resultSummary: 'awce pipeline error',
      error: (error as Error).message.slice(0, 500),
    });
  } finally {
    runningDispatches.delete(frame.dispatchId);
    pauseControllers.delete(frame.dispatchId);
  }
}

function main(): void {
  const argv = process.argv.slice(2);
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.version) {
    console.log(RUNTIME_VERSION);
    return;
  }
  const config = loadConfig(argv);
  const log = makeLogger(config.logLevel);
  const engineLabel = providerSpec(config.provider).label;
  log('info', `autowonder-cli-executor ${RUNTIME_VERSION} starting executor=${config.executorId} ws=${config.wsUrl} provider=${config.provider} (${engineLabel})`
    + ` engine=${config.agentBin || 'auto'}${config.agentModel ? ` model=${config.agentModel}` : ''}`
    + `${config.reasoningEffort ? ` effort=${config.reasoningEffort}` : ''}`
    + `${config.daemonName ? ` name=${config.daemonName}` : ''}${config.memoryMode ? ` memory=${config.memoryMode}` : ''}`);

  const client = new WsClient(
    authenticatedWsUrl(config),
    {
      onDispatch: (frame) => { void handleDispatch(client, config, frame, log); },
      onFrame: (frame) => {
        if (frame.type === 'TASK_PAUSE') {
          const controller = pauseControllers.get(frame.dispatchId);
          if (controller) {
            log('info', `[d${frame.dispatchId}] TASK_PAUSE received: aborting engine`);
            controller.abort();
          } else {
            log('warn', `[d${frame.dispatchId}] TASK_PAUSE for a dispatch not running here`);
            client.send({ type: 'TASK_PAUSE_FAILED', dispatchId: frame.dispatchId, error: 'dispatch not running on this executor' });
          }
          return;
        }
        if (frame.type === 'TASK_HANDOFF_RESULT') {
          log('info', `handoff result d${frame.dispatchId}: status=${frame.status ?? '?'}`
            + `${frame.downstreamDispatchId ? ` downstream=d${frame.downstreamDispatchId}` : ''}`
            + `${frame.reasonCode ? ` reason=${frame.reasonCode}` : ''}${frame.message ? ` (${frame.message})` : ''}`);
        } else if (frame.type === 'TASK_RESULT_ACK') {
          log('info', `result ack d${frame.dispatchId}: accepted=${frame.accepted ?? '?'}`);
        }
      },
      onStateChange: (state) => log('info', `executor ${state}`),
      // dispatch_inventory_v1: report capacity + running/owned dispatch ids so the
      // server renews active leases (renewActiveLeases) instead of reclaiming
      // long-running steps as dead.
      getInventory: () => ({
        maxConcurrentDispatches: config.maxConcurrent,
        dispatchInventoryReady: true,
        runningDispatchIds: [...runningDispatches],
        ownedDispatchIds: [...ownedDispatches].slice(-1000), // newest 1000, server cap
        runningConversationTurnIds: [],
      }),
      getVersion: () => AWCE_VERSION,
      getModel: () => config.agentModel ?? 'default',
    },
    (level, message) => log(level, message),
  );

  const shutdown = (signal: string) => {
    log('info', `received ${signal}, shutting down`);
    client.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  client.start();
}

(async () => main())().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[awce] startup failed: ${message}`);
  if (message.includes('environment variable')) {
    console.error(`[autowonder-cli-executor] quick start:
  autowonder-cli-executor connect --ws-url ws://127.0.0.1:7001/ws/executor \
    --executor-id <id> --token <exec_...> --provider qoder --max-tasks 10
Environment variables (AWCE_WS_URL, AWCE_EXECUTOR_ID, AWCE_EXECUTOR_TOKEN, AWCE_PROVIDER, ...) also work.
See README.md for the full list.`);
  }
  process.exit(1);
});
