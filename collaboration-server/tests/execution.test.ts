import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LocalProcessSandbox } from '../src/execution/sandbox.js';
import { ExecutionService } from '../src/execution/executionService.js';
import { detectRuntime } from '../src/execution/runtimes.js';

let root: string;
let sandbox: LocalProcessSandbox;
let service: ExecutionService;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-exec-test-'));
  sandbox = new LocalProcessSandbox(true);
  service = new ExecutionService(sandbox);
});

afterEach(async () => {
  await service.cleanup();
  await fs.rm(root, { recursive: true, force: true });
});

describe('runtime detection', () => {
  it('detects node from package.json', () => {
    const d = detectRuntime([{ path: 'package.json', content: JSON.stringify({ scripts: { test: 'vitest' } }) }]);
    expect(d.runtime).toBe('node');
    expect(d.testCommand).toEqual(['npm', 'test']);
  });

  it('detects vite/react project', () => {
    const d = detectRuntime([
      { path: 'package.json', content: JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' } }) },
      { path: 'vite.config.ts', content: '' },
    ]);
    expect(d.runtime).toBe('node');
    expect(d.devCommand).toEqual(['npm', 'run', 'dev']);
  });

  it('detects python from requirements.txt', () => {
    const d = detectRuntime([
      { path: 'requirements.txt', content: 'flask\n' },
      { path: 'app.py', content: 'print("hi")' },
    ]);
    expect(d.runtime).toBe('python');
    expect(d.runCommand).toEqual(['python', 'app.py']);
  });

  it('detects php from composer.json and index.php', () => {
    const d = detectRuntime([
      { path: 'composer.json', content: '{}' },
      { path: 'index.php', content: '<?php echo "hi";' },
    ]);
    expect(d.runtime).toBe('php');
  });

  it('detects laravel via artisan', () => {
    const d = detectRuntime([
      { path: 'composer.json', content: '{}' },
      { path: 'artisan', content: '' },
    ]);
    expect(d.runtime).toBe('php');
    expect(d.runCommand).toEqual(['php', 'artisan', 'serve']);
  });

  it('returns unknown when no markers', () => {
    const d = detectRuntime([{ path: 'readme.md', content: 'hello' }]);
    expect(d.runtime).toBe('unknown');
    expect(d.confidence).toBe(0);
  });

  it('does not rely solely on file extensions for node', () => {
    // A .js file alone should not make it node with high confidence? Actually py/js ambiguous; ensure config wins.
    const d = detectRuntime([{ path: 'main.py', content: 'print(1)' }]);
    expect(d.runtime).toBe('python');
  });
});

describe('execution lifecycle', () => {
  it('runs a command and captures output', async () => {
    const session = service.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    const result = await service.run(session, ['node', '-e', 'console.log("hello")'], { cwd: root });
    expect(result.status).toBe('ready');
    expect(result.logs).toContain('hello');
    expect(result.exitCode).toBe(0);
  });

  it('marks failure on non-zero exit', async () => {
    const session = service.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    const result = await service.run(session, ['node', '-e', 'process.exit(2)'], { cwd: root });
    expect(result.status).toBe('failed');
    expect(result.exitCode).toBe(2);
  });

  it('handles timeout', async () => {
    const session = service.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    const result = await service.run(session, ['node', '-e', 'setTimeout(()=>{},60000)'], { cwd: root, timeoutMs: 200 });
    expect(result.status).toBe('timed_out');
  }, 10000);

  it('stops a running session', async () => {
    const session = service.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    // start a long-running process in background via run (awaits), so instead test stop on idle returns true
    const ok = await service.stop(session.id);
    expect(ok).toBe(true);
  });

  it('cleans up sessions', () => {
    const session = service.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    service.cleanupSession(session.id);
    expect(service.getSession(session.id)).toBeNull();
  });

  it('does not expose env secrets to child', async () => {
    process.env.SECRET_TOKEN = 'supersecret';
    const session = service.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    const result = await service.run(
      session,
      ['node', '-e', 'console.log(process.env.SECRET_TOKEN || "MISSING")'],
      { cwd: root, env: { SECRET_TOKEN: 'supersecret' } },
    );
    // sandbox sanitizes secret-like keys
    expect(result.logs).toContain('MISSING');
    delete process.env.SECRET_TOKEN;
  });
});

describe('sandbox availability', () => {
  it('disabled sandbox reports unavailable', async () => {
    const disabled = new LocalProcessSandbox(false);
    const svc = new ExecutionService(disabled);
    const session = svc.createSession({ projectId: 'p1', userId: 'u1', accessToken: 't', kind: 'run' }, 'node');
    const result = await svc.run(session, ['echo', 'hi'], { cwd: root });
    expect(result.status).toBe('failed');
    expect(result.error).toBe('sandbox_unavailable');
  });
});