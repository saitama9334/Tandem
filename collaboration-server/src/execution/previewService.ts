import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { PreviewSession, SandboxProvider } from './types.js';

export class PreviewService {
  private sessions = new Map<string, PreviewSession>();
  private handles = new Map<string, { kill: () => void }>();
  private nextPort = 4100;

  constructor(private readonly sandbox: SandboxProvider) {}

  private allocatePort(): number {
    return this.nextPort++;
  }

  create(executionSessionId: string, projectId: string): PreviewSession {
    const session: PreviewSession = {
      id: randomUUID(),
      executionSessionId,
      projectId,
      port: 0,
      url: '',
      status: 'starting',
      startedAt: Date.now(),
      error: null,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string): PreviewSession | null {
    return this.sessions.get(id) ?? null;
  }

  list(projectId: string): PreviewSession[] {
    return Array.from(this.sessions.values()).filter((s) => s.projectId === projectId);
  }

  async start(
    preview: PreviewSession,
    command: string[],
    options: { cwd: string; env?: Record<string, string>; timeoutMs?: number; readyTimeoutMs?: number },
  ): Promise<PreviewSession> {
    if (!this.sandbox.isAvailable()) {
      preview.status = 'failed';
      preview.error = 'sandbox_unavailable';
      return preview;
    }
    const port = this.allocatePort();
    preview.port = port;
    preview.url = `http://127.0.0.1:${port}`;
    const env = { ...(options.env ?? {}), PORT: String(port) };
    const handle = await this.sandbox.spawnInteractive(command, {
      cwd: options.cwd,
      env,
      timeoutMs: options.timeoutMs ?? 300_000,
      maxLogBytes: 128 * 1024,
    });
    if (!handle) {
      preview.status = 'failed';
      preview.error = 'failed to start';
      return preview;
    }
    this.handles.set(preview.id, handle);

    // Readiness poll
    const readyTimeout = options.readyTimeoutMs ?? 30_000;
    const deadline = Date.now() + readyTimeout;
    let ready = false;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      ready = await this.probe(port);
      if (ready) break;
    }
    if (ready) {
      preview.status = 'ready';
    } else {
      preview.status = 'failed';
      preview.error = 'preview not ready in time';
    }
    return preview;
  }

  private probe(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${port}/`, (res) => {
        res.resume();
        resolve(res.statusCode !== undefined && res.statusCode < 500);
      });
      req.on('error', () => resolve(false));
      req.setTimeout(1000, () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  async stop(previewId: string): Promise<boolean> {
    const preview = this.sessions.get(previewId);
    const handle = this.handles.get(previewId);
    if (handle) {
      try {
        handle.kill();
      } catch {
        // ignore
      }
      this.handles.delete(previewId);
    }
    if (preview) {
      preview.status = 'stopped';
    }
    return true;
  }

  cleanupProject(projectId: string): void {
    for (const [id, p] of this.sessions.entries()) {
      if (p.projectId === projectId) void this.stop(id);
    }
    for (const [id, p] of this.sessions.entries()) {
      if (p.projectId === projectId) this.sessions.delete(id);
    }
  }

  async cleanup(): Promise<void> {
    for (const id of Array.from(this.sessions.keys())) {
      await this.stop(id);
    }
    this.sessions.clear();
  }
}