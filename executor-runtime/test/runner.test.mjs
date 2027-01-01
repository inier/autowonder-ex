// Runner integration test: a fake node-script engine emits Claude-Code-compatible
// stream-json events, proving provider wiring end to end without a real CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent, sanitizeAgentEnv } from '../dist/runner.js';
import { unzipIntoJs } from '../dist/capsule.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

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

/** Build a minimal in-memory zip (store + deflate entries) for the JS extractor test. */
function buildTestZip({ deflate = false } = {}) {
  const { deflateRawSync } = require('node:zlib');
  const files = [
    { name: 'manifest.json', data: Buffer.from('{"schemaVersion":"autoWonder.taskPackage.v1"}', 'utf8') },
    { name: 'nested/dir/开发工程师.txt', data: Buffer.from('non-ascii path ok\n', 'utf8') },
  ];
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8');
    const payload = deflate ? deflateRawSync(file.data) : file.data;
    const method = deflate ? 8 : 0;
    const crc = require('node:zlib').crc32 ? require('node:zlib').crc32(file.data) >>> 0 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 name flag
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, payload);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + payload.length;
  }
  const centralStart = offset;
  const centralBuf = Buffer.concat(centrals.map((b) => Buffer.isBuffer(b) ? b : Buffer.from(b)));
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...locals, centralBuf, eocd].map((b) => Buffer.isBuffer(b) ? b : Buffer.from(b)));
}

test('unzipIntoJs extracts store and deflate archives in-process without child tools', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-unzip-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const useDeflate of [false, true]) {
    const target = join(dir, useDeflate ? 'deflate' : 'store');
    await unzipIntoJs(buildTestZip({ deflate: useDeflate }), target);
    assert.equal(readFileSync(join(target, 'manifest.json'), 'utf8'), '{"schemaVersion":"autoWonder.taskPackage.v1"}');
    assert.equal(readFileSync(join(target, 'nested', 'dir', '开发工程师.txt'), 'utf8'), 'non-ascii path ok\n');
  }
});

test('unzipIntoJs rejects archives without a central directory', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-unzip-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(() => unzipIntoJs(Buffer.from('not a zip at all'), dir), /end of central directory/);
});
