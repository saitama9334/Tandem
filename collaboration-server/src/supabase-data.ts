import { AuthAuthorizationError } from './auth.js';
import { normalizeRole, type CollaborationRole } from './authorization.js';

/**
 * Real Supabase authorization data source for the collaboration server.
 *
 * It reads Tandem's existing tables through PostgREST using the signed-in
 * user's own access token and the public anon key. Row Level Security is the
 * source of truth:
 *   - profiles: a user can read their own row; no row means no valid profile.
 *   - project_members: only members can read their project membership row.
 *   - project_files: only project members can read a project's files.
 *
 * No service-role key is used. No separate membership or role system is
 * introduced. Any failed lookup throws, so the caller fails closed.
 */

export interface SupabaseAuthorizationDataSourceOptions {
  /** Base Supabase project URL, e.g. https://abc.supabase.co */
  supabaseUrl: string;
  /** Public anon / publishable key (safe for server use; never service_role). */
  supabaseAnonKey: string;
  /** Test hook for replacing the HTTP call. */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
}

interface PostgrestOptions {
  accessToken?: string;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

export class SupabaseAuthorizationDataSource {
  private readonly baseUrl: string;
  private readonly anonKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SupabaseAuthorizationDataSourceOptions) {
    this.baseUrl = options.supabaseUrl.replace(/\/+$/, '');
    this.anonKey = options.supabaseAnonKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  /**
   * Return the user's project role from project_members, or null when the user
   * has no profile, is not a member, or the ids are invalid.
   */
  getProjectRole = async (
    userId: string,
    projectId: string,
    accessToken?: string,
  ): Promise<CollaborationRole | null> => {
    if (!isUuid(userId) || !isUuid(projectId)) {
      return null;
    }

    const profileRows = await this.select(
      `profiles?id=eq.${encodeURIComponent(userId)}&select=id&limit=1`,
      accessToken,
    );
    if (profileRows.length === 0) {
      return null;
    }

    const memberRows = await this.select(
      `project_members?project_id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(userId)}&select=role&limit=1`,
      accessToken,
    );
    if (memberRows.length === 0) {
      return null;
    }

    const role = (memberRows[0] as { role?: unknown }).role;
    return typeof role === 'string' ? normalizeRole(role) : null;
  };

  /**
   * Return true only when the file exists and belongs to the given project.
   * RLS limits this query to files in projects the user can read.
   */
  verifyFile = async (fileId: string, projectId: string, accessToken?: string): Promise<boolean> => {
    if (!isUuid(fileId) || !isUuid(projectId)) {
      return false;
    }

    const rows = await this.select(
      `project_files?id=eq.${encodeURIComponent(fileId)}&project_id=eq.${encodeURIComponent(projectId)}&select=id&limit=1`,
      accessToken,
    );
    return rows.length > 0;
  };

  private async select(query: string, accessToken?: string): Promise<unknown[]> {
    if (!accessToken) {
      throw new AuthAuthorizationError('Authorization lookup has no access token');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const url = `${this.baseUrl}/rest/v1/${query}`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          apikey: this.anonKey,
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } catch {
      throw new AuthAuthorizationError('Authorization lookup failed');
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new AuthAuthorizationError('Authorization lookup failed');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new AuthAuthorizationError('Authorization lookup returned an invalid response');
    }

    if (!Array.isArray(body)) {
      throw new AuthAuthorizationError('Authorization lookup returned an invalid response');
    }

    return body;
  }
}
