import {
  GitAuthorizationError,
  RepositoryConflictError,
  RepositoryImportError,
} from './errors.js';

/**
 * Boundary between the Git import service and Tandem's project workspace.
 *
 * The production implementation writes through the existing Supabase RPCs
 * using the signed-in user's access token, so project permissions, path rules
 * and file limits are enforced by the same database functions that the
 * workspace UI uses. The initial version snapshot uses the service role key
 * only when the server has it configured.
 */

export interface WorkspaceFileState {
  readonly id: string;
  readonly path: string;
  readonly revision: number;
  readonly content: string;
}

export interface WorkspaceFolderState {
  readonly id: string;
  readonly path: string;
}

export interface WorkspaceSnapshot {
  readonly files: WorkspaceFileState[];
  readonly folders: string[];
  readonly folderEntries?: WorkspaceFolderState[];
  readonly hasVersions: boolean;
}

export interface WorkspaceCreatedFile {
  readonly id: string;
  readonly path: string;
}

export interface InitialVersionInput {
  readonly projectId: string;
  readonly userId: string;
  readonly title: string;
  readonly description: string;
  readonly files: Array<{ fileId: string; path: string; content: string }>;
}

export interface InitialVersionOutcome {
  readonly versionId: string | null;
  readonly warning?: string;
}

export interface WorkspaceGateway {
  inspectProject(projectId: string, accessToken: string): Promise<WorkspaceSnapshot>;
  createFile(
    projectId: string,
    path: string,
    content: string,
    accessToken: string,
  ): Promise<WorkspaceCreatedFile>;
  deleteFile(fileId: string, accessToken: string): Promise<void>;
  saveFile(
    fileId: string,
    path: string,
    content: string,
    expectedRevision: number,
    accessToken: string,
  ): Promise<{ revision: number }>;
  createFolder(projectId: string, path: string, accessToken: string): Promise<void>;
  deleteFolder(folderId: string, accessToken: string): Promise<void>;
  createInitialVersion(input: InitialVersionInput): Promise<InitialVersionOutcome>;
  /** Resolve the signed-in user's display name and commit email when available. */
  resolveUserIdentity?(
    userId: string,
    accessToken: string,
  ): Promise<{ name: string; email: string } | null>;
}

export interface SupabaseWorkspaceGatewayOptions {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface FetchResult {
  ok: boolean;
  status: number;
  body: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class SupabaseWorkspaceGateway implements WorkspaceGateway {
  private readonly baseUrl: string;
  private readonly anonKey: string;
  private readonly serviceRoleKey: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SupabaseWorkspaceGatewayOptions) {
    this.baseUrl = options.supabaseUrl.replace(/\/+$/, '');
    this.anonKey = options.supabaseAnonKey;
    this.serviceRoleKey = options.supabaseServiceRoleKey?.trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private async request(
    url: string,
    init: { method: string; body?: string },
    headers: Record<string, string>,
  ): Promise<FetchResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: init.method,
        headers: { Accept: 'application/json', ...headers },
        body: init.body,
        signal: controller.signal,
      });
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { ok: response.ok, status: response.status, body };
    } catch {
      throw new RepositoryImportError('Could not reach the Tandem database.');
    } finally {
      clearTimeout(timer);
    }
  }

  async inspectProject(projectId: string, accessToken: string): Promise<WorkspaceSnapshot> {
    const authHeaders = { apikey: this.anonKey, Authorization: `Bearer ${accessToken}` };
    const escaped = encodeURIComponent(projectId);

    const filesResult = await this.request(
      `${this.baseUrl}/rest/v1/project_files?project_id=eq.${escaped}&select=id,path,revision,content`,
      { method: 'GET' },
      authHeaders,
    );
    if (!filesResult.ok || !Array.isArray(filesResult.body)) {
      throw new RepositoryImportError('Could not read the project files.');
    }
    const files: WorkspaceFileState[] = [];
    for (const row of filesResult.body) {
      if (!isRecord(row)) continue;
      if (typeof row.id !== 'string' || typeof row.path !== 'string') continue;
      files.push({
        id: row.id,
        path: row.path,
        revision: typeof row.revision === 'number' ? row.revision : 1,
        content: typeof row.content === 'string' ? row.content : '',
      });
    }

    const foldersResult = await this.request(
      `${this.baseUrl}/rest/v1/project_folders?project_id=eq.${escaped}&select=id,path`,
      { method: 'GET' },
      authHeaders,
    );
    if (!foldersResult.ok || !Array.isArray(foldersResult.body)) {
      throw new RepositoryImportError('Could not read the project folders.');
    }
    const folders: string[] = [];
    const folderEntries: WorkspaceFolderState[] = [];
    for (const row of foldersResult.body) {
      if (isRecord(row) && typeof row.path === 'string') {
        folders.push(row.path);
        if (typeof row.id === 'string') {
          folderEntries.push({ id: row.id, path: row.path });
        }
      }
    }

    const versionsResult = await this.request(
      `${this.baseUrl}/rest/v1/project_versions?project_id=eq.${escaped}&select=id&limit=1`,
      { method: 'GET' },
      authHeaders,
    );
    if (!versionsResult.ok || !Array.isArray(versionsResult.body)) {
      throw new RepositoryImportError('Could not read the project version history.');
    }

    return { files, folders, folderEntries, hasVersions: versionsResult.body.length > 0 };
  }

  async createFile(
    projectId: string,
    path: string,
    content: string,
    accessToken: string,
  ): Promise<WorkspaceCreatedFile> {
    const result = await this.request(
      `${this.baseUrl}/rest/v1/rpc/create_file`,
      {
        method: 'POST',
        body: JSON.stringify({
          p_project_id: projectId,
          p_path: path,
          p_content: content,
        }),
      },
      {
        apikey: this.anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    );
    if (!result.ok) {
      throw new RepositoryImportError(`The file could not be added to the project: ${path}`);
    }
    const body = isRecord(result.body) ? result.body : {};
    const status = typeof body.status === 'string' ? body.status : '';
    if (status === 'not_allowed' || status === 'unauthenticated') {
      throw new GitAuthorizationError('You do not have permission to add files to this project.');
    }
    if (status === 'exists') {
      throw new RepositoryConflictError('A file with this path already exists.', [path]);
    }
    if (status !== 'ok' || typeof body.file_id !== 'string') {
      throw new RepositoryImportError(`The file could not be added to the project: ${path}`);
    }
    return { id: body.file_id, path: typeof body.path === 'string' ? body.path : path };
  }

  async deleteFile(fileId: string, accessToken: string): Promise<void> {
    const result = await this.request(
      `${this.baseUrl}/rest/v1/rpc/delete_file`,
      { method: 'POST', body: JSON.stringify({ p_file_id: fileId }) },
      {
        apikey: this.anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    );
    if (!result.ok) {
      throw new RepositoryImportError('A project file could not be removed during import cleanup.');
    }
    const body = isRecord(result.body) ? result.body : {};
    const status = typeof body.status === 'string' ? body.status : '';
    if (status !== 'ok' && status !== 'not_found') {
      throw new RepositoryImportError('A project file could not be removed during import cleanup.');
    }
  }

  async saveFile(
    fileId: string,
    path: string,
    content: string,
    expectedRevision: number,
    accessToken: string,
  ): Promise<{ revision: number }> {
    const result = await this.request(
      `${this.baseUrl}/rest/v1/rpc/save_file`,
      {
        method: 'POST',
        body: JSON.stringify({
          p_file_id: fileId,
          p_content: content,
          p_expected_revision: expectedRevision,
        }),
      },
      {
        apikey: this.anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    );
    if (!result.ok) {
      throw new RepositoryImportError(`The file could not be updated in the project: ${path}`);
    }
    const body = isRecord(result.body) ? result.body : {};
    const status = typeof body.status === 'string' ? body.status : '';
    if (status === 'not_allowed' || status === 'unauthenticated') {
      throw new GitAuthorizationError('You do not have permission to change files in this project.');
    }
    if (status === 'conflict') {
      throw new RepositoryConflictError(
        `The file changed in the workspace during the branch switch: ${path}`,
        [path],
      );
    }
    if (status === 'collaborative') {
      throw new RepositoryConflictError(
        `The file has live collaborative state and cannot be changed by a branch switch: ${path}`,
        [path],
      );
    }
    if (status !== 'ok' || typeof body.revision !== 'number') {
      throw new RepositoryImportError(`The file could not be updated in the project: ${path}`);
    }
    return { revision: body.revision };
  }

  async createFolder(projectId: string, path: string, accessToken: string): Promise<void> {
    const result = await this.request(
      `${this.baseUrl}/rest/v1/rpc/create_folder`,
      {
        method: 'POST',
        body: JSON.stringify({ p_project_id: projectId, p_path: path }),
      },
      {
        apikey: this.anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    );
    if (!result.ok) {
      throw new RepositoryImportError('A project folder could not be restored.');
    }
    const body = isRecord(result.body) ? result.body : {};
    const status = typeof body.status === 'string' ? body.status : '';
    if (status === 'not_allowed' || status === 'unauthenticated') {
      throw new GitAuthorizationError('You do not have permission to change files in this project.');
    }
    if (status !== 'ok' && status !== 'exists') {
      throw new RepositoryImportError('A project folder could not be restored.');
    }
  }

  async deleteFolder(folderId: string, accessToken: string): Promise<void> {
    const result = await this.request(
      `${this.baseUrl}/rest/v1/rpc/delete_folder`,
      { method: 'POST', body: JSON.stringify({ p_folder_id: folderId }) },
      {
        apikey: this.anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    );
    if (!result.ok) {
      throw new RepositoryImportError('A project folder could not be removed during the branch switch.');
    }
    const body = isRecord(result.body) ? result.body : {};
    const status = typeof body.status === 'string' ? body.status : '';
    if (status === 'not_allowed' || status === 'unauthenticated') {
      throw new GitAuthorizationError('You do not have permission to change files in this project.');
    }
    if (status !== 'ok' && status !== 'not_found') {
      throw new RepositoryImportError('A project folder could not be removed during the branch switch.');
    }
  }

  async resolveUserIdentity(
    userId: string,
    accessToken: string,
  ): Promise<{ name: string; email: string } | null> {
    try {
      const escaped = encodeURIComponent(userId);
      const result = await this.request(
        `${this.baseUrl}/rest/v1/profiles?id=eq.${escaped}&select=display_name,username&limit=1`,
        { method: 'GET' },
        { apikey: this.anonKey, Authorization: `Bearer ${accessToken}` },
      );
      if (!result.ok || !Array.isArray(result.body)) return null;
      const row = result.body[0];
      if (!isRecord(row)) return null;
      const displayName = typeof row.display_name === 'string' ? row.display_name.trim() : '';
      const username = typeof row.username === 'string' ? row.username.trim() : '';
      const name = displayName.length > 0 ? displayName : 'Tandem user';
      const local = username.length > 0 ? username : userId;
      return { name, email: `${local}@users.tandem.local` };
    } catch {
      return null;
    }
  }

  async createInitialVersion(input: InitialVersionInput): Promise<InitialVersionOutcome> {
    if (!this.serviceRoleKey) {
      return {
        versionId: null,
        warning:
          'The initial version snapshot was skipped because the server has no service role key configured.',
      };
    }
    const result = await this.request(
      `${this.baseUrl}/rest/v1/rpc/create_project_named_version`,
      {
        method: 'POST',
        body: JSON.stringify({
          p_project_id: input.projectId,
          p_created_by: input.userId,
          p_title: input.title,
          p_description: input.description,
          p_scope: 'project',
          p_target_file_id: null,
          p_files: input.files.map((file) => ({
            file_id: file.fileId,
            path: file.path,
            content: file.content,
          })),
        }),
      },
      {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
    );
    if (!result.ok) {
      return {
        versionId: null,
        warning: 'The initial version snapshot could not be created.',
      };
    }
    const body = isRecord(result.body) ? result.body : {};
    const status = typeof body.status === 'string' ? body.status : '';
    if ((status === 'ok' || status === 'duplicate') && typeof body.version_id === 'string') {
      return { versionId: body.version_id };
    }
    return {
      versionId: null,
      warning: 'The initial version snapshot could not be created.',
    };
  }
}
