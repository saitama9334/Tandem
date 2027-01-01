import { randomUUID } from 'node:crypto';
import type {
  ExecutionSession,
  ExecutionStatus,
  ExecutionLimits,
  ExecutionRequest,
  SandboxProvider,
  RuntimeDetection,
  RuntimeKind,
} from './types.js';
import { detectRuntime, getAdapter } from './runtimes.js';

const DEFAULT_LIMITS: ExecutionLimits = {
  timeoutMs: 120_000,
  maxLogBytes: 256 * 1024,
};

export class ExecutionService {
  private sessions = new Map<string, ExecutionSession>();
  private processes = new Map<string, { kill: () => void }>();
  private projectLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly sandbox: SandboxProvider,
    private readonly limits: ExecutionLimits = DEFAULT_LIMITS,
  ) {}

  private async withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.projectLocks.get(projectId) ?? Promise.resolve();
    let resolveLock!: () => void;
    const lock = new Promise<void>((r) => {
      resolveLock = r;
    });
    this.projectLocks.set(projectId, prev.then(() => lock));
    await prev;
    try {
      return await fn();
    } finally {
      resolveLock();
      if (this.projectLocks.get(projectId) === lock) {
        this.projectLocks.delete(projectId);
      }
    }
  }

  detect(files: Array<{ path: string; content: string }>): RuntimeDetection {
    return detectRuntime(files);
  }

  createSession(req: ExecutionRequest, runtime: RuntimeKind): ExecutionSession {
    const session: ExecutionSession = {
      id: randomUUID(),
      projectId: req.projectId,
      userId: req.userId,
      runtime,
      status: 'idle',
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      error: null,
      logs: '',
      pid: null,
      previewUrl: null,
      previewPort: null,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  getSession(id: string): ExecutionSession | null {
    return this.sessions.get(id) ?? null;
  }

  listSessions(projectId: string): ExecutionSession[] {
    return Array.from(this.sessions.values()).filter((s) => s.projectId === projectId);
  }

  async run(
    session: ExecutionSession,
    command: string[],
    options: { cwd: string; env?: Record<string, string>; timeoutMs?: number; kind?: string },
  ): Promise<ExecutionSession> {
    if (!this.sandbox.isAvailable()) {
      session.status = 'failed';
      session.error = 'sandbox_unavailable';
      session.finishedAt = Date.now();
      return session;
    }
    return this.withProjectLock(session.projectId, async () => {
      session.status = 'running';
      session.startedAt = Date.now();
      const timeoutMs = options.timeoutMs ?? this.limits.timeoutMs;
      const maxLogBytes = this.limits.maxLogBytes;
      let logs = '';
      const append = (chunk: string): void => {
        logs += chunk;
        if (logs.length > maxLogBytes) logs = logs.slice(-maxLogBytes);
        session.logs = logs;
      };
      try {
        const result = await this.sandbox.execute(command, {
          cwd: options.cwd,
          env: options.env ?? {},
          timeoutMs,
          maxLogBytes,
          onStdout: append,
          onStderr: append,
        });
        session.exitCode = result.exitCode;
        session.finishedAt = Date.now();
        if (result.timedOut) {
          session.status = 'timed_out';
          session.error = 'execution timed out';
        } else if (result.exitCode === 0) {
          session.status = 'ready';
        } else {
          session.status = 'failed';
          session.error = result.stderr.slice(-500) || `exit code ${result.exitCode}`;
        }
      } catch (err) {
        session.status = 'failed';
        session.error = err instanceof Error ? err.message : 'execution_failed';
        session.finishedAt = Date.now();
      }
      return session;
    });
  }

  async stop(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    const proc = this.processes.get(sessionId);
    if (proc) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      this.processes.delete(sessionId);
    }
    if (session.status === 'running' || session.status === 'ready') {
      session.status = 'stopped';
      session.finishedAt = Date.now();
    }
    return true;
  }

  cleanupSession(sessionId: string): void {
    const proc = this.processes.get(sessionId);
    if (proc) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      this.processes.delete(sessionId);
    }
    this.sessions.delete(sessionId);
  }

  cleanupProject(projectId: string): void {
    for (const [id, s] of this.sessions.entries()) {
      if (s.projectId === projectId) this.cleanupSession(id);
    }
  }

  async cleanup(): Promise<void> {
    for (const id of Array.from(this.sessions.keys())) {
      this.cleanupSession(id);
    }
    await this.sandbox.cleanup();
  }
}