// Runner integration test: a fake node-script engine emits Claude-Code-compatible
// stream-json events, proving provider wiring end to end without a real CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent, sanitizeAgentEnv } from '../dist/runner.js';

/** The WorkBuddy desktop injects CODEBUDDY_FORCE_LITE_WB_BUNDLE into its own env; tests must decide it themselves. */
function envWithoutLiteBundle(base) {
  const copy = { ...base };
  delete copy.CODEBUDDY_FORCE_LITE_WB_BUNDLE;
  return copy;
}

test('runAgent launches the WorkBuddy engine through node and parses stream-json', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-runner-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const argsFile = join(dir, 'args.json');
  // Desktop-style WorkBuddy install layout: bin/<entry> with the lite-wb bundle at ../dist/.
  const fakeCli = join(dir, 'bin', 'codebuddy');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'codebuddy-lite-wb.mjs'), '// fake lite bundle marker\n', 'utf8');
  writeFileSync(fakeCli, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({
  args: process.argv.slice(2),
  liteBundle: process.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE ?? null,
}));
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-abc' }));
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'working on it' }] } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'all done', is_error: false }));
`, 'utf8');

  const artifactsDir = join(dir, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  const capsule = {
    root: dir, sessionDir: dir, packageDir: join(dir, 'package'), workspaceDir: join(dir, 'workspace'),
    artifactsDir, manifest: { schemaVersion: 'autoWonder.taskPackage.v1', packageId: 'p', tenantId: '1', workitemId: '2', dispatchId: '3', attempt: 1 },
  };
  const progress = [];
  const sessionIds = [];
  const result = await runAgent(capsule, 'finish the task', {
    provider: 'workbuddy',
    agentBin: fakeCli,
    nodeBinary: process.execPath,
    agentModel: 'glm-5.0',
    mcpConfigPath: join(dir, 'mcp.config.json'),
    timeoutMs: 10_000,
    onProgress: (summary) => progress.push(summary),
    resumeSessionId: 'prev-session',
    onSessionId: (id) => sessionIds.push(id),
    pauseSignal: undefined,
    platform: process.platform,
    env: envWithoutLiteBundle({ ...process.env, FAKE_ARGS_FILE: argsFile }),
  });

  assert.equal(result.success, true);
  assert.equal(result.sessionId, 'sess-abc');
  assert.equal(result.paused, false);
  assert.match(result.summary, /all done/);
  assert.deepEqual(sessionIds, ['sess-abc']);
  assert.ok(progress.some((line) => line.startsWith('agent.started provider=workbuddy bin=')));
  assert.ok(progress.some((line) => line.startsWith('agent.turn working on it')));

  const recorded = JSON.parse(readFileSync(argsFile, 'utf8'));
  const argv = recorded.args;
  assert.equal(recorded.liteBundle, '1');
  assert.equal(argv[0], '-p');
  assert.equal(argv[1], 'finish the task');
  assert.ok(argv.includes('--mcp-config'));
  assert.ok(argv.includes('--allowedTools'));
  assert.ok(!argv.includes('--allowed-tools'));
  assert.ok(argv.includes('--output-format'));
  assert.ok(argv.includes('stream-json'));
  assert.deepEqual(argv.slice(-4), ['--resume', 'prev-session', '--model', 'glm-5.0']);
});

test('runAgent skips the lite-bundle flag when the engine ships no lite-wb bundle', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-runner-standalone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const argsFile = join(dir, 'args.json');
  const fakeCli = join(dir, 'codebuddy');
  // Standalone @tencent-ai/codebuddy-code install: no dist/codebuddy-lite-wb.mjs sibling.
  writeFileSync(fakeCli, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({
  args: process.argv.slice(2),
  liteBundle: process.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE ?? null,
}));
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-standalone' }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'done', is_error: false }));
`, 'utf8');

  const artifactsDir = join(dir, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  const capsule = {
    root: dir, sessionDir: dir, packageDir: join(dir, 'package'), workspaceDir: join(dir, 'workspace'),
    artifactsDir, manifest: { schemaVersion: 'autoWonder.taskPackage.v1', packageId: 'p', tenantId: '1', workitemId: '2', dispatchId: '3', attempt: 1 },
  };
  const result = await runAgent(capsule, 'finish the task', {
    provider: 'workbuddy',
    agentBin: fakeCli,
    nodeBinary: process.execPath,
    agentModel: undefined,
    mcpConfigPath: join(dir, 'mcp.config.json'),
    timeoutMs: 10_000,
    onProgress: () => {},
    resumeSessionId: undefined,
    onSessionId: undefined,
    pauseSignal: undefined,
    platform: process.platform,
    env: envWithoutLiteBundle({ ...process.env, FAKE_ARGS_FILE: argsFile }),
  });

  assert.equal(result.success, true);
  const recorded = JSON.parse(readFileSync(argsFile, 'utf8'));
  assert.equal(recorded.liteBundle, null);
});

test('sanitizeAgentEnv strips host-session plumbing but keeps engine essentials', () => {
  const cleaned = sanitizeAgentEnv({
    NODE_OPTIONS: '--require=shim.cjs',
    ELECTRON_RUN_AS_NODE: '1',
    SANDBOX_CENTER_IPC_ADDRESS: '\\\\.\\pipe\\sandbox',
    SANDBOX_VFS_WORKER_NODE: 'node.exe',
    CODEBUDDY_SANDBOX_CENTER_START_MODE: 'connect-only',
    WBNET_ENGINE_NODE: 'wbnet.exe',
    WORKBUDDY_STARTUP_PID: '35280',
    CLAUDE_SESSION_ID: 'session-1',
    CODEBUDDY_PROJECT_DIR: '/c/project',
    CODEBUDDY_API_KEY: 'ck_secret',
    CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
    PATH: 'C://bin',
    TEMP: 'C://Temp',
  });
  for (const key of ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'SANDBOX_CENTER_IPC_ADDRESS', 'SANDBOX_VFS_WORKER_NODE',
    'CODEBUDDY_SANDBOX_CENTER_START_MODE', 'WBNET_ENGINE_NODE', 'WORKBUDDY_STARTUP_PID', 'CLAUDE_SESSION_ID', 'CODEBUDDY_PROJECT_DIR']) {
    assert.equal(key in cleaned, false, `${key} must be stripped`);
  }
  assert.equal(cleaned.CODEBUDDY_API_KEY, 'ck_secret');
  assert.equal(cleaned.CODEBUDDY_INTERNET_ENVIRONMENT, 'internal');
  assert.equal(cleaned.PATH, 'C://bin');
  assert.equal(cleaned.TEMP, 'C://Temp');
});
