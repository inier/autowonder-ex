// Runtime CLI/config parsing tests (run against the compiled dist/).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { configFromOptions, httpBase, parseCliArgs, USAGE } from '../dist/config.js';

test('parses the platform connect command flags', () => {
  const options = parseCliArgs([
    'connect',
    '--ws-url', 'wss://auto-wonder.example.com/ws/executor',
    '--token', 'awexec_plain',
    '--executor-id', '9',
    '--provider', 'workbuddy',
    '--memory-mode', 'platform',
    '--max-tasks', '10',
    '--workspace-root', 'C:/work dir',
    '--name', 'wb-1',
    '--debug',
  ]);
  assert.equal(options.wsUrl, 'wss://auto-wonder.example.com/ws/executor');
  assert.equal(options.token, 'awexec_plain');
  assert.equal(options.executorId, '9');
  assert.equal(options.provider, 'workbuddy');
  assert.equal(options.memoryMode, 'platform');
  assert.equal(options.maxTasks, '10');
  assert.equal(options.workspaceRoot, 'C:/work dir');
  assert.equal(options.name, 'wb-1');
  assert.equal(options.debug, true);
});

test('accepts --flag=value and the connect-less form', () => {
  const options = parseCliArgs([
    '--ws-url=ws://127.0.0.1:7001/ws/executor',
    '--token=t',
    '--executor-id=1',
    '--provider=qoder',
  ]);
  assert.equal(options.wsUrl, 'ws://127.0.0.1:7001/ws/executor');
  assert.equal(options.token, 't');
  assert.equal(options.executorId, '1');
  assert.equal(options.provider, 'qoder');
});

test('rejects unknown options, missing values and stray positionals', () => {
  assert.throws(() => parseCliArgs(['connect', '--nope', 'x']), /Unknown option: --nope/);
  assert.throws(() => parseCliArgs(['connect', '--token']), /Missing value for --token/);
  assert.throws(() => parseCliArgs(['random']), /Unexpected argument: random/);
});

test('recognises help and version flags', () => {
  assert.equal(parseCliArgs(['--help']).help, true);
  assert.equal(parseCliArgs(['connect', '--version']).version, true);
  assert.match(USAGE, /--provider claude\|qoder\|qoder-cn\|workbuddy/);
});

test('configFromOptions maps flags and falls back to AWCE_* environment variables', () => {
  const env = {
    AWCE_WS_URL: 'wss://env.example/ws/executor/',
    AWCE_EXECUTOR_ID: '11',
    AWCE_EXECUTOR_TOKEN: 'env-token',
    AWCE_PROVIDER: 'codebuddy',
    AWCE_AGENT_MODEL: 'glm-5.0',
    AWCE_REASONING_EFFORT: 'high',
    AWCE_WORKSPACE_ROOT: '/tmp/runs',
    AWCE_MAX_CONCURRENT: '7',
    HOME: '/home/tester',
  };
  const fromEnv = configFromOptions({ help: false, version: false }, env, { home: '/home/tester' });
  assert.equal(fromEnv.wsUrl, 'wss://env.example/ws/executor');
  assert.equal(fromEnv.executorId, '11');
  assert.equal(fromEnv.executorToken, 'env-token');
  assert.equal(fromEnv.provider, 'workbuddy');
  assert.equal(fromEnv.agentModel, 'glm-5.0');
  assert.equal(fromEnv.reasoningEffort, 'high');
  assert.equal(fromEnv.workspaceRoot, '/tmp/runs');
  assert.equal(fromEnv.maxConcurrent, 7);
  assert.equal(fromEnv.logLevel, 'info');

  const fromFlags = configFromOptions(
    {
      help: false, version: false, wsUrl: 'ws://flag/ws/executor', token: 't', executorId: '2',
      provider: 'qoder-cn', maxTasks: '999', debug: true, reasoningEffort: 'low',
    },
    {},
    { home: '/home/tester' },
  );
  assert.equal(fromFlags.provider, 'qoder-cn');
  assert.equal(fromFlags.reasoningEffort, 'low');
  assert.equal(fromFlags.maxConcurrent, 50);
  assert.equal(fromFlags.logLevel, 'debug');
  assert.equal(fromFlags.workspaceRoot, join('/home/tester', '.awce', 'capsules'));
});

test('configFromOptions uses AWCE_MAX_TASKS when --max-tasks is absent', () => {
  const base = {
    AWCE_WS_URL: 'ws://env/ws/executor',
    AWCE_EXECUTOR_ID: '1',
    AWCE_EXECUTOR_TOKEN: 'env-token',
    AWCE_MAX_TASKS: '7',
  };
  const config = configFromOptions({ help: false, version: false }, base, { home: '/home/tester' });
  assert.equal(config.maxConcurrent, 7);

  const clamped = configFromOptions(
    { help: false, version: false },
    { ...base, AWCE_MAX_TASKS: '999' },
    { home: '/home/tester' },
  );
  assert.equal(clamped.maxConcurrent, 50);
});

test('explicit --max-tasks wins over AWCE_MAX_TASKS', () => {
  const env = {
    AWCE_WS_URL: 'ws://env/ws/executor',
    AWCE_EXECUTOR_ID: '1',
    AWCE_EXECUTOR_TOKEN: 'env-token',
    AWCE_MAX_TASKS: '7',
  };
  const config = configFromOptions(
    { help: false, version: false, maxTasks: '3' },
    env,
    { home: '/home/tester' },
  );
  assert.equal(config.maxConcurrent, 3);
});

test('configFromOptions reports missing connection settings and rejects unknown providers', () => {
  assert.throws(() => configFromOptions({ help: false, version: false }, {}, { home: '/h' }),
    /Missing required environment variable or option: --ws-url/);
  assert.throws(() => configFromOptions(
    { help: false, version: false, wsUrl: 'ws://x', token: 't', executorId: '1', provider: 'unknown-cli' },
    {}, { home: '/h' }), /Unsupported provider: unknown-cli/);
});

test('httpBase derives a well-formed http(s) base from the ws URL', () => {
  const plain = configFromOptions(
    { help: false, version: false, wsUrl: 'ws://127.0.0.1:18802/ws/executor', token: 't', executorId: '1' },
    {}, { home: '/h' });
  assert.equal(httpBase(plain), 'http://127.0.0.1:18802');

  const secure = configFromOptions(
    { help: false, version: false, wsUrl: 'wss://auto-wonder.example.com/ws/executor', token: 't', executorId: '1' },
    {}, { home: '/h' });
  assert.equal(httpBase(secure), 'https://auto-wonder.example.com');
});
