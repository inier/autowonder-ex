// Provider matrix, WorkBuddy CLI discovery and engine command tests (compiled dist/).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAgentInvocation,
  locateWorkBuddyCli,
  parseProvider,
  resolveEngineCommand,
} from '../dist/providers.js';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aw-cli-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function nodeScript(path, marker = '#!/usr/bin/env node\nconsole.log("ok");\n') {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, marker, 'utf8');
  return path;
}

test('parseProvider accepts aliases and rejects unknown names', () => {
  assert.equal(parseProvider(undefined), undefined);
  assert.equal(parseProvider('  '), undefined);
  assert.equal(parseProvider('claude'), 'claude');
  assert.equal(parseProvider('claude-code'), 'claude');
  assert.equal(parseProvider('qodercli'), 'qoder');
  assert.equal(parseProvider('qoder-cli'), 'qoder');
  assert.equal(parseProvider('qodercn'), 'qoder-cn');
  assert.equal(parseProvider('qoder_cn'), 'qoder-cn');
  assert.equal(parseProvider('workbuddy'), 'workbuddy');
  assert.equal(parseProvider('workbuddy-cli'), 'workbuddy');
  assert.equal(parseProvider('codebuddy'), 'workbuddy');
  assert.equal(parseProvider('cbc'), 'workbuddy');
  assert.throws(() => parseProvider('cursor'), /Unsupported provider: cursor/);
});

test('buildAgentInvocation uses provider-specific allowed-tools flag and shared flags', () => {
  const workbuddy = buildAgentInvocation({
    provider: 'workbuddy',
    engine: { command: 'node', args: ['/opt/WorkBuddy/cli/bin/codebuddy'] },
    prompt: 'do the thing',
    mcpConfigPath: '/runs/mcp.config.json',
    resumeSessionId: 'sess-1',
    model: 'glm-5.0',
  });
  assert.equal(workbuddy.command, 'node');
  assert.deepEqual(workbuddy.args.slice(0, 6), [
    '/opt/WorkBuddy/cli/bin/codebuddy', '-p', 'do the thing', '--mcp-config', '/runs/mcp.config.json', '--allowedTools',
  ]);
  assert.ok(workbuddy.args.includes('--permission-mode'));
  assert.ok(workbuddy.args.includes('bypassPermissions'));
  assert.ok(workbuddy.args.includes('--output-format'));
  assert.ok(workbuddy.args.includes('stream-json'));
  assert.ok(workbuddy.args.includes('--verbose'));
  assert.deepEqual(workbuddy.args.slice(-4), ['--resume', 'sess-1', '--model', 'glm-5.0']);
  assert.ok(!workbuddy.args.includes('--allowed-tools'));

  const qoder = buildAgentInvocation({
    provider: 'qoder',
    engine: { command: 'qodercli', args: [] },
    prompt: 'p',
    mcpConfigPath: '/m.json',
  });
  assert.ok(qoder.args.includes('--allowed-tools'));
  assert.ok(!qoder.args.includes('--allowedTools'));
  assert.ok(!qoder.args.includes('--model'));
});

test('buildAgentInvocation forwards reasoning effort as --effort for WorkBuddy CLI only', () => {
  const workbuddy = buildAgentInvocation({
    provider: 'workbuddy',
    engine: { command: 'node', args: ['/opt/WorkBuddy/cli/bin/codebuddy'] },
    prompt: 'p',
    mcpConfigPath: '/m.json',
    model: 'glm-5.1',
    reasoningEffort: 'high',
  });
  assert.deepEqual(workbuddy.args.slice(-4), ['--model', 'glm-5.1', '--effort', 'high']);

  const qoder = buildAgentInvocation({
    provider: 'qoder',
    engine: { command: 'qodercli', args: [] },
    prompt: 'p',
    mcpConfigPath: '/m.json',
    reasoningEffort: 'high',
  });
  assert.ok(!qoder.args.includes('--effort'));
});

test('resolveEngineCommand launches a WorkBuddy node script through node and respects path precedence', (t) => {
  const dir = tempDir(t);
  const configured = nodeScript(join(dir, 'configured', 'codebuddy'));
  const fromEnv = nodeScript(join(dir, 'env', 'codebuddy'));
  const base = { provider: 'workbuddy', nodeBinary: 'node', platform: 'linux', home: join(dir, 'home') };

  assert.deepEqual(
    resolveEngineCommand({ ...base, agentBin: '', env: { WORKBUDDY_CLI_PATH: fromEnv } }),
    { command: 'node', args: [fromEnv] },
  );
  assert.deepEqual(
    resolveEngineCommand({ ...base, agentBin: '', env: { CODEBUDDY_CLI_PATH: fromEnv } }),
    { command: 'node', args: [fromEnv] },
  );
  // explicit --agent-bin / AWCE_AGENT_BIN beats the environment variable
  assert.deepEqual(
    resolveEngineCommand({ ...base, agentBin: configured, env: { WORKBUDDY_CLI_PATH: fromEnv } }),
    { command: 'node', args: [configured] },
  );
});

test('resolveEngineCommand finds the newest WorkBuddy install on Windows', (t) => {
  const dir = tempDir(t);
  const localAppData = join(dir, 'LocalAppData');
  const makeInstall = (version) => {
    const cli = join(localAppData, 'Programs', 'WorkBuddy', 'versions', version,
      'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
    return nodeScript(cli);
  };
  makeInstall('5.9.3');
  const newest = makeInstall('5.13.2');
  makeInstall('5.9.10');

  const command = resolveEngineCommand({
    provider: 'workbuddy', agentBin: '', nodeBinary: 'node', platform: 'win32',
    env: { LOCALAPPDATA: localAppData, Path: '' }, home: dir, localAppData,
  });
  assert.deepEqual(command, { command: 'node', args: [newest] });
});

test('resolveEngineCommand maps Windows .cmd shims through cmd /c and finds PATH entries', (t) => {
  const dir = tempDir(t);
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const shim = join(binDir, 'codebuddy.cmd');
  writeFileSync(shim, '@echo off\r\n', 'utf8');

  const onPath = resolveEngineCommand({
    provider: 'workbuddy', agentBin: '', nodeBinary: 'node', platform: 'win32',
    env: { Path: `C:\\missing;${binDir}` }, home: dir, localAppData: join(dir, 'none'),
  });
  assert.deepEqual(onPath, { command: 'cmd', args: ['/c', shim] });

  const qoder = resolveEngineCommand({
    provider: 'qoder', agentBin: '', nodeBinary: 'node', platform: 'linux', env: {}, home: dir,
  });
  assert.deepEqual(qoder, { command: 'qodercli', args: [] });

  const explicitNode = resolveEngineCommand({
    provider: 'claude', agentBin: 'node::/opt/cli.js', nodeBinary: 'node', platform: 'linux', env: {}, home: dir,
  });
  assert.deepEqual(explicitNode, { command: 'node', args: ['/opt/cli.js'] });
});

test('WorkBuddy lookup falls back to the bare codebuddy command and handles spaces in paths', (t) => {
  const dir = tempDir(t);
  const cliWithSpaces = nodeScript(join(dir, 'with space', 'codebuddy'));
  assert.deepEqual(
    resolveEngineCommand({
      provider: 'workbuddy', agentBin: cliWithSpaces, nodeBinary: 'node', platform: 'linux', env: {}, home: dir,
    }),
    { command: 'node', args: [cliWithSpaces] },
  );
  assert.equal(
    locateWorkBuddyCli({
      configuredPath: '',
      deps: { env: {}, platform: 'linux', home: join(dir, 'home'), exists: () => false, listDir: () => [] },
    }),
    'codebuddy',
  );
});
