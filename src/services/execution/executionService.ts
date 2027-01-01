import { serviceFail, serviceOk, supabase } from '@/lib/supabase';
import type { AsyncResult } from '@/types/models';

function base(): string | null {
  const raw = import.meta.env.VITE_COLLABORATION_URL?.trim();
  if (!raw) return null;
  return raw.replace(/^wss?:\/\//i, 'http://').replace(/\/+$/, '');
}

async function request<T>(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<AsyncResult<T>> {
  const b = base();
  if (!b) return serviceFail('not_configured', 'Execution server is not configured.');
  if (!supabase) return serviceFail('not_configured', 'Backend is not configured.');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  let res: Response;
  try {
    res = await fetch(`${b}${path}`, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return serviceFail('network', 'Could not reach the execution server.');
  }
  let body: unknown = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    const r = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    return serviceFail('request_failed', typeof r.error === 'string' ? r.error : 'Request failed.');
  }
  return serviceOk(body as T);
}

export interface ExecSession { id: string; projectId: string; userId: string; runtime: string; status: string; logs: string; exitCode: number | null; error: string | null; previewUrl: string | null; previewPort: number | null; }
export interface TermSession { id: string; projectId: string; userId: string; status: string; output: string; pid: number | null; }
export interface PreviewSession { id: string; executionSessionId: string; projectId: string; port: number; url: string; status: string; error: string | null; }

export const executionService = {
  isAvailable() { return base() !== null; },
  detect(projectId: string, files: Array<{ path: string; content: string }>) {
    return request<{ detection: unknown }>(`/execution/detect`, { method: 'POST', body: { projectId, files } });
  },
  createSession(projectId: string, runtime = 'node') {
    return request<{ session: ExecSession }>(`/execution/sessions`, { method: 'POST', body: { projectId, runtime } });
  },
  listSessions(projectId: string) {
    return request<{ sessions: ExecSession[] }>(`/execution/sessions?projectId=${encodeURIComponent(projectId)}`, { method: 'GET' });
  },
  getSession(id: string) {
    return request<{ session: ExecSession }>(`/execution/sessions/${id}`, { method: 'GET' });
  },
  run(id: string, command: string[], cwd = '.') {
    return request<{ session: ExecSession }>(`/execution/sessions/${id}/run`, { method: 'POST', body: { command, cwd } });
  },
  stop(id: string) {
    return request<{ stopped: boolean }>(`/execution/sessions/${id}/stop`, { method: 'POST', body: {} });
  },
  createTerminal(projectId: string) {
    return request<{ session: TermSession }>(`/terminal/sessions`, { method: 'POST', body: { projectId } });
  },
  listTerminals(projectId: string) {
    return request<{ sessions: TermSession[] }>(`/terminal/sessions?projectId=${encodeURIComponent(projectId)}`, { method: 'GET' });
  },
  startTerminal(id: string, command: string[], cwd = '.') {
    return request<{ session: TermSession }>(`/terminal/sessions/${id}/start`, { method: 'POST', body: { command, cwd } });
  },
  writeTerminal(id: string, data: string) {
    return request<{ ok: boolean }>(`/terminal/sessions/${id}/write`, { method: 'POST', body: { data } });
  },
  stopTerminal(id: string) {
    return request<{ stopped: boolean }>(`/terminal/sessions/${id}/stop`, { method: 'POST', body: {} });
  },
  createPreview(projectId: string, executionSessionId: string) {
    return request<{ session: PreviewSession }>(`/preview/sessions`, { method: 'POST', body: { projectId, executionSessionId } });
  },
  startPreview(id: string, command: string[], cwd = '.') {
    return request<{ session: PreviewSession }>(`/preview/sessions/${id}/start`, { method: 'POST', body: { command, cwd } });
  },
  stopPreview(id: string) {
    return request<{ stopped: boolean }>(`/preview/sessions/${id}/stop`, { method: 'POST', body: {} });
  },
  listPreviews(projectId: string) {
    return request<{ sessions: PreviewSession[] }>(`/preview/sessions?projectId=${encodeURIComponent(projectId)}`, { method: 'GET' });
  },
};