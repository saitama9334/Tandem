import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LocalProcessSandbox } from '../src/execution/sandbox.js';
import { TerminalService } from '../src/execution/terminalService.js';
import { PreviewService } from '../src/execution/previewService.js';

let root: string;
let sandbox: LocalProcessSandbox;
let terminal: TerminalService;
let preview: PreviewService;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-tp-test-'));
  sandbox = new LocalProcessSandbox(true);
  terminal = new TerminalService(sandbox);
  preview = new PreviewService(sandbox);
});

afterEach(async () => {
  await terminal.cleanup();
  await preview.cleanup();
  await fs.rm(root, { recursive: true, force: true });
});

describe('terminal sessions', () => {
  it('creates and lists sessions', () => {
    const s = terminal.create('p1', 'u1');
    expect(terminal.get(s.id)).not.toBeNull();
    expect(terminal.list('p1')).toHaveLength(1);
  });

  it('runs a command and captures output', async () => {
    const s = terminal.create('p1', 'u1');
    await terminal.start(s.id, ['node', '-e', 'console.log("term-ok")'], { cwd: root });
    await new Promise((r) => setTimeout(r, 300));
    const session = terminal.get(s.id)!;
    expect(session.output).toContain('term-ok');
  });

  it('writes input to stdin', async () => {
    const s = terminal.create('p1', 'u1');
    await terminal.start(s.id, ['node', '-e', 'process.stdin.on("data",d=>{process.stdout.write("echo:"+d);process.exit(0);})'], { cwd: root });
    await new Promise((r) => setTimeout(r, 200));
    const ok = terminal.write(s.id, 'hi\n');
    expect(ok).toBe(true);
  });

  it('stops a session', async () => {
    const s = terminal.create('p1', 'u1');
    await terminal.start(s.id, ['node', '-e', 'setTimeout(()=>{},60000)'], { cwd: root });
    await terminal.stop(s.id);
    expect(terminal.get(s.id)!.status).toBe('closed');
  });
});

describe('preview sessions', () => {
  it('creates and lists', () => {
    const s = preview.create('exec-1', 'p1');
    expect(preview.get(s.id)).not.toBeNull();
    expect(preview.list('p1')).toHaveLength(1);
  });

  it('fails when sandbox unavailable', async () => {
    const disabledSandbox = new LocalProcessSandbox(false);
    const p = new PreviewService(disabledSandbox);
    const s = p.create('exec-1', 'p1');
    const result = await p.start(s, ['node', '-e', 'console.log("x")'], { cwd: root });
    expect(result.status).toBe('failed');
    expect(result.error).toBe('sandbox_unavailable');
  });
});