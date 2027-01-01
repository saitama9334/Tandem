import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { SandboxExecutionOptions, SandboxExecutionResult, SandboxProvider } from './types.js';

const DEFAULT_ENV_KEYS = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'HOME',
  'LANG',
  'LC_ALL',
  'NODE_ENV',
];

function buildSafeEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of DEFAULT_ENV_KEYS) {
    if (process.env[key]) env[key] = process.env[key] as string;
  }
  // Never propagate server secrets.
  for (const [k, v] of Object.entries(extra)) {
    if (/secret|token|key|password|credential/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

async function killTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', shell: false });
      killer.on('exit', () => resolve());
      killer.on('error', () => resolve());
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

export class LocalProcessSandbox implements SandboxProvider {
  readonly name = 'local-process';
  readonly isolated = false;

  constructor(private readonly enabled: boolean) {}

  isAvailable(): boolean {
    return this.enabled;
  }

  async execute(command: string[], options: SandboxExecutionOptions): Promise<SandboxExecutionResult> {
    if (!this.enabled) {
      throw new Error('sandbox_unavailable');
    }
    if (!command || command.length === 0) {
      throw new Error('empty_command');
    }
    const [bin, ...args] = command;
    return new Promise<SandboxExecutionResult>((resolve) => {
      const child: ChildProcess = spawn(bin, args, {
        cwd: options.cwd,
        env: buildSafeEnv(options.env ?? {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const limit = options.maxLogBytes;

      const append = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
        const text = chunk.toString('utf8');
        if (target === 'stdout') {
          stdout += text;
          if (stdout.length > limit) stdout = stdout.slice(-limit);
          options.onStdout?.(text);
        } else {
          stderr += text;
          if (stderr.length > limit) stderr = stderr.slice(-limit);
          options.onStderr?.(text);
        }
      };

      child.stdout?.on('data', (c: Buffer) => append('stdout', c));
      child.stderr?.on('data', (c: Buffer) => append('stderr', c));

      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) void killTree(child.pid);
      }, options.timeoutMs);
      timer.unref?.();

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({
          exitCode: null,
          signal: null,
          timedOut: false,
          stdout,
          stderr: stderr + `\n${err.message}`,
        });
      });

      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve({
          exitCode: code,
          signal: signal ?? null,
          timedOut,
          stdout,
          stderr,
        });
      });
    });
  }

  async spawnInteractive(command: string[], options: SandboxExecutionOptions) {
    if (!this.enabled) return null;
    if (!command || command.length === 0) return null;
    const [bin, ...args] = command;
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: buildSafeEnv(options.env ?? {}),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    if (!child.pid) return null;
    const pid = child.pid;
    child.stdout?.on('data', (c: Buffer) => options.onStdout?.(c.toString('utf8')));
    child.stderr?.on('data', (c: Buffer) => options.onStderr?.(c.toString('utf8')));
    const timer = setTimeout(() => {
      void killTree(pid);
    }, options.timeoutMs);
    timer.unref?.();
    return {
      pid,
      write: (data: string) => {
        try {
          child.stdin?.write(data);
        } catch {
          // ignore
        }
      },
      kill: () => {
        clearTimeout(timer);
        if (pid) void killTree(pid);
      },
    };
  }

  async cleanup(): Promise<void> {
    // Nothing persistent.
  }
}

export function createSandboxProviderFromEnv(env: NodeJS.ProcessEnv = process.env): SandboxProvider {
  const mode = (env.EXECUTION_MODE ?? '').trim().toLowerCase();
  const enabled = mode === 'local-dev' || mode === 'development';
  return new LocalProcessSandbox(enabled);
}