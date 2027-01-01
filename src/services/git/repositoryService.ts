import type {
  AsyncResult,
  InspectRepositoryPreview,
  RepositoryConnection,
  RepositoryImportResult,
  ServiceError,
} from '@/types/models';
import { serviceFail, serviceOk, supabase } from '@/lib/supabase';

/**
 * Client for the server-side Git repository endpoints.
 *
 * All Git work runs in the collaboration server. This service only sends the
 * signed-in user's access token and the remote URL; the server verifies
 * authentication and project authorization for every request.
 */

export interface RepositoryService {
  isAvailable(): boolean;
  inspect(remoteUrl: string, projectId?: string): Promise<AsyncResult<InspectRepositoryPreview>>;
  getConnection(projectId: string): Promise<AsyncResult<RepositoryConnection | null>>;
  importRepository(
    projectId: string,
    remoteUrl: string,
    options?: { replaceStarterReadme?: boolean },
  ): Promise<AsyncResult<RepositoryImportResult>>;
}

function serverBaseUrl(): string | null {
  const raw = import.meta.env.VITE_COLLABORATION_URL?.trim();
  if (!raw) return null;
  return raw.replace(/^wss?:\/\//i, 'http://').replace(/\/+$/, '');
}

function mapServerError(status: number, raw: string): string {
  if (status === 401) return 'Your session has ended. Sign in again.';
  if (status === 403) {
    return 'You do not have permission to do this. Ask the project owner or an admin.';
  }
  if (status === 503) return 'The repository server is not available.';
  if (status === 409) {
    return raw && raw !== 'conflict'
      ? raw
      : 'The repository conflicts with existing project content.';
  }
  if (status === 400 || status === 422) return raw || 'The repository could not be validated.';
  return raw || 'The repository request failed. Try again.';
}

async function request<T>(
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<AsyncResult<T>> {
  const base = serverBaseUrl();
  if (!base) {
    return serviceFail(
      'not_configured',
      'The repository server is not configured. Set VITE_COLLABORATION_URL and restart the app.',
    );
  }
  if (!supabase) return serviceFail('not_configured', 'The backend is not configured.');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  }

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return serviceFail(
      'network',
      'Could not reach the repository server. Check that it is running and try again.',
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const record = (
      typeof body === 'object' && body !== null ? body : {}
    ) as Record<string, unknown>;
    const rawError = typeof record.error === 'string' ? record.error : '';
    const conflicts = Array.isArray(record.conflicts)
      ? record.conflicts.filter((value): value is string => typeof value === 'string')
      : undefined;
    const error: ServiceError = {
      code: typeof record.code === 'string' ? record.code : 'request_failed',
      message: mapServerError(response.status, rawError),
    };
    if (conflicts && conflicts.length > 0) error.conflicts = conflicts;
    return { ok: false, error };
  }

  return serviceOk(body as T);
}

export function createRepositoryService(): RepositoryService {
  return {
    isAvailable() {
      return serverBaseUrl() !== null;
    },

    async inspect(remoteUrl, projectId) {
      return request<InspectRepositoryPreview>('/git/inspect-repository', {
        method: 'POST',
        body: projectId ? { remoteUrl, projectId } : { remoteUrl },
      });
    },

    async getConnection(projectId) {
      const result = await request<{ connection: RepositoryConnection | null }>(
        `/git/connection?projectId=${encodeURIComponent(projectId)}`,
        { method: 'GET' },
      );
      if (!result.ok) return result;
      return serviceOk(result.data.connection ?? null);
    },

    async importRepository(projectId, remoteUrl, options) {
      return request<RepositoryImportResult>('/git/import-repository', {
        method: 'POST',
        body: {
          projectId,
          remoteUrl,
          replaceStarterReadme: options?.replaceStarterReadme === true,
        },
      });
    },
  };
}
