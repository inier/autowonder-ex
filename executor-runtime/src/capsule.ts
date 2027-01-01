// Capsule: download the task package, verify integrity, extract for the runner.

import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TaskDispatchFrame } from './frames.js';
import { verifyDispatchSignature } from './signature.js';

/**
 * In-process zip extraction (no child process). Spawned extractor tools
 * (python/tar/unzip) can fail under restrictive host process supervision
 * with empty stderr, so the pure-JS path runs FIRST and external tools are
 * only a fallback. Supports the store (0) and deflate (8) methods the
 * platform emits; zip64 and encrypted archives are rejected explicitly.
 * Correctness is guarded downstream by manifest sha256 verification.
 */
export async function unzipIntoJs(zipBytes: Buffer, targetDir: string): Promise<void> {
  const { inflateRawSync } = await import('node:zlib');
  const EOCD_SIG = 0x06054b50;
  let eocd = -1;
  for (let i = zipBytes.length - 22; i >= 0 && i >= zipBytes.length - 22 - 65535; i--) {
    if (zipBytes.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('js-unzip: end of central directory not found');
  const entryCount = zipBytes.readUInt16LE(eocd + 10);
  const cdOffset = zipBytes.readUInt32LE(eocd + 16);
  let p = cdOffset;
  for (let n = 0; n < entryCount; n++) {
    if (p + 46 > zipBytes.length || zipBytes.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`js-unzip: bad central directory entry at offset ${p}`);
    }
    const flags = zipBytes.readUInt16LE(p + 8);
    const method = zipBytes.readUInt16LE(p + 10);
    const compSize = zipBytes.readUInt32LE(p + 20);
    const nameLen = zipBytes.readUInt16LE(p + 28);
    const extraLen = zipBytes.readUInt16LE(p + 30);
    const commentLen = zipBytes.readUInt16LE(p + 32);
    const localOffset = zipBytes.readUInt32LE(p + 42);
    const name = zipBytes.toString('utf8', p + 46, p + 46 + nameLen);
    if ((flags & 0x1) !== 0) throw new Error(`js-unzip: encrypted entry not supported: ${name}`);
    if (compSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`js-unzip: zip64 not supported: ${name}`);
    }
    if (zipBytes.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`js-unzip: bad local header for ${name}`);
    }
    const lNameLen = zipBytes.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBytes.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = zipBytes.subarray(dataStart, dataStart + compSize);
    const outPath = join(targetDir, name);
    if (!outPath.startsWith(targetDir)) throw new Error(`js-unzip: path traversal in ${name}`);
    if (name.endsWith('/')) {
      await mkdir(outPath, { recursive: true });
    } else {
      const content = method === 0
        ? Buffer.from(data)
        : method === 8
          ? inflateRawSync(data)
          : (() => { throw new Error(`js-unzip: unsupported compression method ${method} for ${name}`); })();
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, content);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
}

export interface CapsuleManifest {
  readonly schemaVersion: string; // autoWonder.taskPackage.v1
  readonly packageId: string;
  readonly tenantId: string;
  readonly workitemId: string;
  readonly dispatchId: string;
  readonly attempt: number;
  readonly fileDigests?: Readonly<Record<string, string>>;
  readonly [key: string]: unknown;
}

export interface Capsule {
  readonly root: string;
  /** Stable per-(workitem, step) dir shared across attempts: native engine
   *  sessions are keyed by cwd, so retries must run from the SAME directory
   *  for Claude Code --resume to find the dead attempt's conversation. */
  readonly sessionDir: string;
  readonly packageDir: string;
  readonly workspaceDir: string;
  readonly artifactsDir: string;
  readonly manifest: CapsuleManifest;
}

async function unzipInto(zipBytes: Buffer, targetDir: string): Promise<void> {
  // Freshly-written archives are occasionally held briefly by antivirus
  // scanners on Windows (every extractor fails with empty stderr), so retry
  // the whole tool chain once after a short settle delay.
  let lastError: unknown;
  for (let round = 0; round < 2; round++) {
    try {
      await unzipIntoOnce(zipBytes, targetDir);
      return;
    } catch (error) {
      lastError = error;
      if (round === 0) await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('no unzip tool available');
}

async function unzipIntoOnce(zipBytes: Buffer, targetDir: string): Promise<void> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const os = await import('node:os');
  const { writeFileSync, unlinkSync } = await import('node:fs');
  const tmpZip = join(os.tmpdir(), `awce-${Date.now()}.zip`);
  writeFileSync(tmpZip, zipBytes);
  try {
    // Task packages may contain non-ASCII paths (e.g. teammates/开发工程师/…).
    // The in-process JS extractor runs first (no child process, correct EFS
    // handling); spawned tools remain as fallbacks: Python's zipfile, then
    // `unzip`, then bsdtar (ships with Windows 10+).
    const attempts: Array<{ label: string; run: () => Promise<unknown> }> = [
      { label: 'js', run: () => unzipIntoJs(zipBytes, targetDir) },
      { label: 'python3', run: () => run('python3', ['-m', 'zipfile', '-e', tmpZip, targetDir]) },
      { label: 'python', run: () => run('python', ['-m', 'zipfile', '-e', tmpZip, targetDir]) },
      { label: 'unzip', run: () => run('unzip', ['-o', '-q', tmpZip, '-d', targetDir]) },
      { label: 'tar', run: () => run('tar', ['-xf', tmpZip, '-C', targetDir]) },
    ];
    let lastError: unknown;
    let extracted = false;
    for (const attempt of attempts) {
      try {
        await attempt.run();
        extracted = true;
        break;
      } catch (error) {
        lastError = error;
        const dbg = process.env.AWCE_DEBUG_IO;
        if (dbg) {
          const execErr = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: string | number };
          const detail = error instanceof Error
            ? `${error.message} code=${execErr.code ?? '?'}\nstdout=${execErr.stdout ?? ''}\nstderr=${execErr.stderr ?? ''}`
            : String(error);
          try {
            appendFileSync(dbg, `[unzip ${attempt.label}] ${detail}\n`);
            const keepZip = dbg.replace(/\.log$/, '-last-zip.bin');
            appendFileSync(keepZip, Buffer.concat([Buffer.from(`\n[${new Date().toISOString()}] zip len=${zipBytes.length} head=${zipBytes.subarray(0, 8).toString('hex')}\n`), zipBytes]));
          } catch { /* ignore */ }
        }
      }
    }
    if (!extracted) throw lastError instanceof Error ? lastError : new Error('no unzip tool available');
  } finally {
    unlinkSync(tmpZip);
  }
}

export async function buildCapsule(
  frame: TaskDispatchFrame,
  workspaceRoot: string,
  log: (message: string) => void,
  httpBase: string = '',
  executorToken: string = '',
): Promise<Capsule> {
  const root = join(workspaceRoot, String(frame.tenantId), String(frame.workitemId), String(frame.dispatchId), `attempt-${frame.attempt}`);
  const sessionDir = join(workspaceRoot, String(frame.tenantId), String(frame.workitemId), `session-${frame.sdlcStepId}`);
  const packageDir = join(root, 'package');
  const workspaceDir = join(root, 'workspace');
  const artifactsDir = join(root, 'artifacts');

  await rm(root, { recursive: true, force: true });
  await mkdir(packageDir, { recursive: true });
  await mkdir(join(artifactsDir, 'deliverables'), { recursive: true });

  // 1. Download. Presigned URLs expire (10 min TTL) — on failure refresh once
  //    via the frame-provided packageRefreshPath (same executor-token auth).
  log(`downloading ${frame.size}B package ${frame.packageId}`);
  let downloadUrl = frame.downloadUrl;
  let response = await fetch(downloadUrl);
  if (!response.ok && frame.packageRefreshPath) {
    log(`download failed (HTTP ${response.status}); refreshing package URL`);
    const refreshed = await fetch(`${httpBase}${frame.packageRefreshPath}?token=${encodeURIComponent(executorToken)}`, { method: 'POST' });
    if (refreshed.ok) {
      const body = await refreshed.json().catch(() => undefined) as { downloadUrl?: string } | undefined;
      if (typeof body?.downloadUrl === 'string' && body.downloadUrl.length > 0) {
        downloadUrl = body.downloadUrl;
        log(`package URL refreshed, retrying`);
        response = await fetch(downloadUrl);
      }
    } else {
      log(`package URL refresh failed: HTTP ${refreshed.status}`);
    }
  }
  if (!response.ok) throw new Error(`package download failed: HTTP ${response.status}`);
  const zipBytes = Buffer.from(await response.arrayBuffer());
  if (zipBytes.length !== frame.size) {
    throw new Error(`package size mismatch: expected ${frame.size}, got ${zipBytes.length}`);
  }

  // 2. Whole-archive md5 (the only hard verification in Phase 1).
  const md5 = createHash('md5').update(zipBytes).digest('hex');
  if (md5 !== frame.md5.toLowerCase()) {
    throw new Error(`package md5 mismatch: expected ${frame.md5}, got ${md5}`);
  }

  // 2b. TASK_PACKAGE_SIGNATURE_V1: sha256 checksum + Ed25519 envelope verification.
  const signature = verifyDispatchSignature(frame, zipBytes);
  if (!signature.ok) {
    throw new Error(`package signature rejected: ${signature.reason}`);
  }
  const signatureNote = signature.reason ?? 'verified (sha256:' + signature.archiveSha256.slice(0, 12) + '…)';
  log(`signature check: ${signatureNote}`);

  // 3. Extract.
  await unzipInto(zipBytes, packageDir);
  log(`extracted package to ${packageDir}`);

  // 4. Manifest + per-file sha256 digests (best-effort hardening beyond Phase 1).
  const manifestPath = join(packageDir, 'manifest.json');
  let manifest: CapsuleManifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as CapsuleManifest;
  } catch {
    throw new Error('manifest.json missing or invalid');
  }
  if (manifest.schemaVersion !== 'autoWonder.taskPackage.v1') {
    log(`warning: unexpected schemaVersion ${manifest.schemaVersion}`);
  }
  const digests = manifest.fileDigests ?? {};
  let verified = 0;
  for (const [relPath, expected] of Object.entries(digests)) {
    const filePath = join(packageDir, relPath);
    if (!filePath.startsWith(packageDir)) continue; // path traversal guard
    try {
      const sha256 = createHash('sha256').update(await readFile(filePath)).digest('hex');
      const expectedHex = String(expected).replace(/^sha256:/, '');
      if (sha256 !== expectedHex) throw new Error(`sha256 mismatch for ${relPath}`);
      verified += 1;
    } catch (error) {
      throw new Error(`digest verification failed for ${relPath}: ${(error as Error).message}`);
    }
  }
  log(`capsule ready: ${verified}/${Object.keys(digests).length} file digests verified`);

  return { root, sessionDir, packageDir, workspaceDir, artifactsDir, manifest };
}

/** Render the per-dispatch MCP config for the agent process. */
export async function writeMcpConfig(capsule: Capsule, httpBase: string, dispatchMcpToken: string): Promise<string> {
  // AWCE_MCP_FAILFAST=1: point the MCP URL at a port that refuses instantly so
  // the engine's MCP connect fails fast. Diagnostic/workaround switch for host
  // environments where a SUCCESSFUL MCP handshake to the live dispatch coincides
  // with the engine silently exiting during startup (observed under the desktop
  // security layer). Artifact delivery does not depend on MCP: the runtime
  // collects deliverables from the capsule artifacts directory.
  const mcpUrl = process.env.AWCE_MCP_FAILFAST === '1'
    ? 'http://127.0.0.1:9/api/mcp'
    : `${httpBase}/api/mcp`;
  const config = {
    mcpServers: {
      autowonder: {
        type: 'http' as const,
        url: mcpUrl,
        headers: { Authorization: `Bearer ${dispatchMcpToken}` },
      },
    },
  };
  const path = join(capsule.root, 'mcp.config.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(config, null, 2));
  return path;
}

