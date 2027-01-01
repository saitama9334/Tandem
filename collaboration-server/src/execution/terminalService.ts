import { randomUUID } from 'node:crypto';
import type { SandboxProvider, TerminalSession } from './types.js';

export class TerminalService {
  private sessions = new Map<string, TerminalSession>();
  private handles = new Map<string, { write: (d: string) => void; kill: () => void; pid: number }>();

  constructor(private readonly sandbox: SandboxProvider, private readonly maxLogBytes = 256 * 1024) {}

  create(projectId: string, userId: string): TerminalSession {
    const session: TerminalSession = {
      id: randomUUID(),
      projectId,
      userId,
      createdAt: Date.now(),
      status: 'open',
      output: '',
      pid: null,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string): TerminalSession | null {
    return this.sessions.get(id) ?? null;
  }

  list(projectId: string): TerminalSession[] {
    return Array.from(this.sessions.values()).filter((s) => s.projectId === projectId);
  }

  async start(sessionId: string, command: string[], options: { cwd: string; env?: Record<string, string>; timeoutMs?: number }): Promise<TerminalSession | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (!this.sandbox.isAvailable()) {
      session.status = 'closed';
      session.output += '\n[sandbox_unavailable]\n';
      return session;
    }
    const handle = await this.sandbox.spawnInteractive(command, {
      cwd: options.cwd,
      env: options.env ?? {},
      timeoutMs: options.timeoutMs ?? 300_000,
      maxLogBytes: this.maxLogBytes,
      onStdout: (chunk) => {
        session.output += chunk;
        if (session.output.length > this.maxLogBytes) session.output = session.output.slice(-this.maxLogBytes);
      },
      onStderr: (chunk) => {
        session.output += chunk;
        if (session.output.length > this.maxLogBytes) session.output = session.output.slice(-this.maxLogBytes);
      },
    });
    if (!handle) {
      session.status = 'closed';
      session.output += '\n[failed to start]\n';
      return session;
    }
    session.pid = handle.pid;
    this.handles.set(sessionId, handle);
    return session;
  }

  write(sessionId: string, data: string): boolean {
    const handle = this.handles.get(sessionId);
    if (!handle) return false;
    try {
      handle.write(data);
      return true;
    } catch {
      return false;
    }
  }

  async stop(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    const handle = this.handles.get(sessionId);
    if (handle) {
      try {
        handle.kill();
      } catch {
        // ignore
      }
      this.handles.delete(sessionId);
      await new Promise((r) => setTimeout(r, 150));
    }
    if (session) {
      session.status = 'closed';
      session.pid = null;
    }
    return true;
  }

  cleanupProject(projectId: string): void {
    for (const [id, s] of this.sessions.entries()) {
      if (s.projectId === projectId) void this.stop(id);
    }
    // remove after stop
    for (const [id, s] of this.sessions.entries()) {
      if (s.projectId === projectId) this.sessions.delete(id);
    }
  }

  async cleanup(): Promise<void> {
    for (const id of Array.from(this.sessions.keys())) {
      await this.stop(id);
    }
    this.sessions.clear();
  }
}