import * as crypto from 'node:crypto';

export const DEFAULT_MIN_CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_INACTIVITY_MS = 2 * 60 * 1000;
export const DEFAULT_SIGNIFICANT_CHANGE_COUNT = 20;
export const DEFAULT_SIGNIFICANT_CHANGE_BYTES = 8 * 1024;
export const DEFAULT_CHECKPOINT_DEBOUNCE_MS = 1000;

export interface CheckpointFile {
  fileId: string | null;
  path: string;
  language: string;
  content: string;
  collaborative: boolean;
  collaborativeSnapshotId: string | null;
}

export interface CheckpointVersionFile {
  path: string;
  contentSha256: string;
}

export interface CheckpointVersion {
  versionId: string;
  createdAt: string;
  files: CheckpointVersionFile[];
}

export interface CreateCheckpointInput {
  projectId: string;
  createdBy: string;
  description: string;
  files: CheckpointFile[];
  contributors: string[];
}

export interface CreateNamedVersionInput {
  projectId: string;
  createdBy: string;
  title: string;
  description: string;
  scope: 'project' | 'file';
  targetFileId: string | null;
  files: CheckpointFile[];
}

export interface CheckpointResult {
  status: 'created' | 'duplicate' | 'skipped' | 'failed';
  versionId?: string;
  createdAt?: string;
  reason?: string;
}

export interface CheckpointChange {
  count?: number;
  bytes?: number;
}

export interface CheckpointDataSource {
  listProjectFiles(projectId: string): Promise<CheckpointFile[]>;
  getLastCheckpoint(projectId: string): Promise<CheckpointVersion | null>;
  getLastNamedVersion?(projectId: string): Promise<CheckpointVersion | null>;
  createCheckpoint(input: CreateCheckpointInput): Promise<{
    status: 'created' | 'duplicate';
    versionId: string;
    createdAt: string;
  }>;
  createNamedVersion(input: CreateNamedVersionInput): Promise<{
    status: 'created' | 'duplicate';
    versionId: string;
    createdAt: string;
  }>;
}

export interface CheckpointEngineOptions {
  dataSource: CheckpointDataSource;
  clock?: () => number;
  minCheckpointIntervalMs?: number;
  inactivityMs?: number;
  significantChangeCount?: number;
  significantChangeBytes?: number;
  debounceMs?: number;
}

interface ProjectCheckpointState {
  lastCheckpointAt: number | null;
  lastCheckpointId: string | null;
  lastHashes: Map<string, string>;
  pendingContributors: Set<string>;
  pendingChangeCount: number;
  pendingChangeBytes: number;
  lastEditorId: string | null;
  lastTriggeredAt: number;
  inactivityTimer: ReturnType<typeof setTimeout> | null;
  lock: Promise<void>;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function parseTime(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export class CheckpointEngine {
  private readonly dataSource: CheckpointDataSource;
  private readonly clock: () => number;
  private readonly minCheckpointIntervalMs: number;
  private readonly inactivityMs: number;
  private readonly significantChangeCount: number;
  private readonly significantChangeBytes: number;
  private readonly debounceMs: number;
  private readonly states = new Map<string, ProjectCheckpointState>();

  constructor(options: CheckpointEngineOptions) {
    this.dataSource = options.dataSource;
    this.clock = options.clock ?? (() => Date.now());
    this.minCheckpointIntervalMs = options.minCheckpointIntervalMs ?? DEFAULT_MIN_CHECKPOINT_INTERVAL_MS;
    this.inactivityMs = options.inactivityMs ?? DEFAULT_INACTIVITY_MS;
    this.significantChangeCount = options.significantChangeCount ?? DEFAULT_SIGNIFICANT_CHANGE_COUNT;
    this.significantChangeBytes = options.significantChangeBytes ?? DEFAULT_SIGNIFICANT_CHANGE_BYTES;
    this.debounceMs = options.debounceMs ?? DEFAULT_CHECKPOINT_DEBOUNCE_MS;
  }

  private getState(projectId: string): ProjectCheckpointState {
    let state = this.states.get(projectId);
    if (!state) {
      state = {
        lastCheckpointAt: null,
        lastCheckpointId: null,
        lastHashes: new Map(),
        pendingContributors: new Set(),
        pendingChangeCount: 0,
        pendingChangeBytes: 0,
        lastEditorId: null,
        lastTriggeredAt: 0,
        inactivityTimer: null,
        lock: Promise.resolve(),
      };
      this.states.set(projectId, state);
    }
    return state;
  }

  recordEdit(projectId: string, userId: string, change: CheckpointChange = {}): void {
    const state = this.getState(projectId);
    const now = this.clock();
    state.lastEditorId = userId;
    state.pendingContributors.add(userId);
    state.pendingChangeCount += Math.max(0, change.count ?? 1);
    state.pendingChangeBytes += Math.max(0, change.bytes ?? 0);
    state.lastTriggeredAt = state.lastTriggeredAt || 0;

    this.scheduleInactivity(projectId, state);

    if (
      state.pendingChangeCount >= this.significantChangeCount ||
      state.pendingChangeBytes >= this.significantChangeBytes
    ) {
      if (now - state.lastTriggeredAt >= this.debounceMs) {
        void this.requestCheckpoint(projectId, userId, 'significant_change', false);
      }
    }
  }

  completeSession(projectId: string, userId?: string): Promise<CheckpointResult> {
    const state = this.getState(projectId);
    const initiator = userId ?? state.lastEditorId;
    if (state.inactivityTimer) {
      clearTimeout(state.inactivityTimer);
      state.inactivityTimer = null;
    }
    if (!initiator) {
      return Promise.resolve({ status: 'skipped', reason: 'no_contributor' });
    }
    return this.requestCheckpoint(projectId, initiator, 'session_complete', false);
  }

  async createNamedVersion(
    projectId: string,
    userId: string,
    title: string,
    description = '',
    scope: 'project' | 'file' = 'project',
    targetFileId: string | null = null,
  ): Promise<CheckpointResult> {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 1 || trimmedTitle.length > 120) {
      return { status: 'failed', reason: 'invalid title' };
    }
    if (scope !== 'project' && scope !== 'file') {
      return { status: 'failed', reason: 'invalid scope' };
    }

    const allFiles = await this.dataSource.listProjectFiles(projectId);
    let files = allFiles;
    let resolvedTargetFileId = targetFileId;
    if (scope === 'file') {
      const target = targetFileId
        ? allFiles.find((file) => file.fileId === targetFileId)
        : null;
      if (!target) {
        return { status: 'failed', reason: 'target file not found' };
      }
      files = [target];
    } else {
      resolvedTargetFileId = null;
    }

    try {
      const result = await this.dataSource.createNamedVersion({
        projectId,
        createdBy: userId,
        title: trimmedTitle,
        description,
        scope,
        targetFileId: resolvedTargetFileId,
        files,
      });
      return {
        status: result.status === 'duplicate' ? 'duplicate' : 'created',
        versionId: result.versionId,
        createdAt: result.createdAt,
      };
    } catch (error) {
      return {
        status: 'failed',
        reason: error instanceof Error ? error.message : 'named version failed',
      };
    }
  }

  requestCheckpoint(
    projectId: string,
    initiatorUserId: string | null,
    reason = 'explicit',
    force = false,
  ): Promise<CheckpointResult> {
    const state = this.getState(projectId);
    const initiator = initiatorUserId ?? state.lastEditorId;
    if (!initiator) {
      return Promise.resolve({ status: 'skipped', reason: 'no_contributor' });
    }

    const previous = state.lock;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.lock = previous.then(() => current);

    const run = async (): Promise<CheckpointResult> => {
      await previous;
      try {
        return await this.createIfNeeded(projectId, state, initiator, reason, force);
      } finally {
        release();
        if (state.lock === current) {
          // Keep a resolved lock for future callers.
        }
      }
    };

    return run();
  }

  private async createIfNeeded(
    projectId: string,
    state: ProjectCheckpointState,
    initiator: string,
    reason: string,
    force: boolean,
  ): Promise<CheckpointResult> {
    const now = this.clock();
    const files = await this.dataSource.listProjectFiles(projectId);
    const hashes = new Map(files.map((file) => [file.path, sha256Hex(file.content)]));

    const last = await this.dataSource.getLastCheckpoint(projectId);
    if (last) {
      state.lastCheckpointId = last.versionId;
      state.lastCheckpointAt = parseTime(last.createdAt);
      state.lastHashes = new Map(last.files.map((file) => [file.path, file.contentSha256]));
    }

    const changedPaths: string[] = [];
    for (const [path, hash] of hashes) {
      if (state.lastHashes.get(path) !== hash) changedPaths.push(path);
    }
    for (const path of state.lastHashes.keys()) {
      if (!hashes.has(path)) changedPaths.push(path);
    }

    if (!force && state.lastCheckpointAt !== null && now - state.lastCheckpointAt < this.minCheckpointIntervalMs) {
      state.lastTriggeredAt = now;
      return { status: 'skipped', reason: 'too_soon' };
    }

    if (changedPaths.length === 0 && !force) {
      state.lastTriggeredAt = now;
      return { status: 'skipped', reason: 'no_changes' };
    }

    const contributors = state.pendingContributors.size > 0
      ? Array.from(state.pendingContributors)
      : [initiator];

    const description = `Automatic checkpoint (${reason})`;

    try {
      const result = await this.dataSource.createCheckpoint({
        projectId,
        createdBy: initiator,
        description,
        files,
        contributors,
      });

      const createdAt = result.createdAt || new Date(now).toISOString();
      state.lastCheckpointAt = parseTime(createdAt);
      state.lastCheckpointId = result.versionId;
      state.lastHashes = hashes;
      state.pendingContributors.clear();
      state.pendingChangeCount = 0;
      state.pendingChangeBytes = 0;
      state.lastTriggeredAt = now;
      if (state.inactivityTimer) {
        clearTimeout(state.inactivityTimer);
        state.inactivityTimer = null;
      }

      return {
        status: result.status === 'duplicate' ? 'duplicate' : 'created',
        versionId: result.versionId,
        createdAt: result.createdAt,
      };
    } catch (error) {
      state.lastTriggeredAt = now;
      return {
        status: 'failed',
        reason: error instanceof Error ? error.message : 'checkpoint failed',
      };
    }
  }

  private scheduleInactivity(projectId: string, state: ProjectCheckpointState): void {
    if (state.inactivityTimer) clearTimeout(state.inactivityTimer);
    state.inactivityTimer = setTimeout(() => {
      state.inactivityTimer = null;
      const initiator = state.lastEditorId;
      if (!initiator) return;
      if (state.pendingChangeCount <= 0 && state.pendingChangeBytes <= 0) return;
      void this.requestCheckpoint(projectId, initiator, 'inactivity', false);
    }, this.inactivityMs);
    state.inactivityTimer.unref?.();
  }

  dispose(): void {
    for (const state of this.states.values()) {
      if (state.inactivityTimer) clearTimeout(state.inactivityTimer);
    }
    this.states.clear();
  }
}

export class SupabaseCheckpointDataSource implements CheckpointDataSource {
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly contentProvider: ((projectId: string, fileId: string) => string | null) | null;

  constructor(
    supabaseUrl: string,
    serviceRoleKey: string,
    fetchImpl: typeof fetch = fetch,
    contentProvider: ((projectId: string, fileId: string) => string | null) | null = null,
  ) {
    this.baseUrl = supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = serviceRoleKey;
    this.fetchImpl = fetchImpl;
    this.contentProvider = contentProvider;
  }

  async listProjectFiles(projectId: string): Promise<CheckpointFile[]> {
    const url = `${this.baseUrl}/rest/v1/project_files?project_id=eq.${encodeURIComponent(projectId)}&select=id,path,language,content`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`project file lookup failed: ${response.status}`);
    }
    const rows = (await response.json()) as Array<{
      id: string;
      path: string;
      language: string;
      content: string | null;
    }>;

    const collaborativeIds = new Map<string, string | null>();
    if (rows.length > 0) {
      const ids = rows.map((row) => row.id).join(',');
      const collabUrl = `${this.baseUrl}/rest/v1/collaborative_documents?file_id=in.(${ids})&select=file_id,current_snapshot_id`;
      const collabResponse = await this.fetchImpl(collabUrl, {
        method: 'GET',
        headers: {
          apikey: this.serviceRoleKey,
          Authorization: `Bearer ${this.serviceRoleKey}`,
          Accept: 'application/json',
        },
      });
      if (collabResponse.ok) {
        const collabRows = (await collabResponse.json()) as Array<{
          file_id: string;
          current_snapshot_id: string | null;
        }>;
        for (const row of collabRows) {
          collaborativeIds.set(row.file_id, row.current_snapshot_id);
        }
      }
    }

    return rows.map((row) => {
      const provided = this.contentProvider ? this.contentProvider(projectId, row.id) : null;
      const collaborative = provided !== null;
      return {
        fileId: row.id,
        path: row.path,
        language: row.language,
        content: collaborative ? (provided as string) : (row.content ?? ''),
        collaborative,
        collaborativeSnapshotId: collaborativeIds.get(row.id) ?? null,
      };
    });
  }

  async getLastCheckpoint(projectId: string): Promise<CheckpointVersion | null> {
    const versionUrl = `${this.baseUrl}/rest/v1/project_versions?project_id=eq.${encodeURIComponent(projectId)}&version_type=eq.checkpoint&order=created_at.desc&limit=1&select=id,created_at`;
    const versionResponse = await this.fetchImpl(versionUrl, {
      method: 'GET',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        Accept: 'application/json',
      },
    });
    if (!versionResponse.ok) {
      throw new Error(`checkpoint lookup failed: ${versionResponse.status}`);
    }
    const versions = (await versionResponse.json()) as Array<{ id: string; created_at: string }>;
    if (versions.length === 0) return null;

    const version = versions[0];
    const filesUrl = `${this.baseUrl}/rest/v1/project_version_files?version_id=eq.${encodeURIComponent(version.id)}&select=path,content_sha256`;
    const filesResponse = await this.fetchImpl(filesUrl, {
      method: 'GET',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        Accept: 'application/json',
      },
    });
    if (!filesResponse.ok) {
      throw new Error(`checkpoint file lookup failed: ${filesResponse.status}`);
    }
    const files = (await filesResponse.json()) as Array<{ path: string; content_sha256: string }>;

    return {
      versionId: version.id,
      createdAt: version.created_at,
      files: files.map((file) => ({
        path: file.path,
        contentSha256: file.content_sha256,
      })),
    };
  }

  async getLastNamedVersion(projectId: string): Promise<CheckpointVersion | null> {
    const versionUrl = `${this.baseUrl}/rest/v1/project_versions?project_id=eq.${encodeURIComponent(projectId)}&version_type=eq.named&order=created_at.desc&limit=1&select=id,created_at`;
    const versionResponse = await this.fetchImpl(versionUrl, {
      method: 'GET',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        Accept: 'application/json',
      },
    });
    if (!versionResponse.ok) {
      throw new Error(`named version lookup failed: ${versionResponse.status}`);
    }
    const versions = (await versionResponse.json()) as Array<{ id: string; created_at: string }>;
    if (versions.length === 0) return null;
    const version = versions[0];
    const filesUrl = `${this.baseUrl}/rest/v1/project_version_files?version_id=eq.${encodeURIComponent(version.id)}&select=path,content_sha256`;
    const filesResponse = await this.fetchImpl(filesUrl, {
      method: 'GET',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        Accept: 'application/json',
      },
    });
    if (!filesResponse.ok) {
      throw new Error(`named version file lookup failed: ${filesResponse.status}`);
    }
    const files = (await filesResponse.json()) as Array<{ path: string; content_sha256: string }>;
    return {
      versionId: version.id,
      createdAt: version.created_at,
      files: files.map((file) => ({ path: file.path, contentSha256: file.content_sha256 })),
    };
  }

  async createNamedVersion(input: CreateNamedVersionInput): Promise<{
    status: 'created' | 'duplicate';
    versionId: string;
    createdAt: string;
  }> {
    const files = input.files.map((file) => ({
      file_id: file.fileId,
      path: file.path,
      language: file.language,
      content: file.content,
      is_collaborative: file.collaborative,
      collaborative_snapshot_id: file.collaborativeSnapshotId,
    }));

    const url = `${this.baseUrl}/rest/v1/rpc/create_project_named_version`;
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        p_project_id: input.projectId,
        p_created_by: input.createdBy,
        p_title: input.title,
        p_description: input.description,
        p_scope: input.scope,
        p_target_file_id: input.targetFileId,
        p_files: files,
      }),
    });
    if (!response.ok) {
      throw new Error(`named version RPC failed: ${response.status}`);
    }
    const result = (await response.json()) as {
      status?: string;
      version_id?: string;
      created_at?: string;
    };
    if (result.status === 'duplicate') {
      return {
        status: 'duplicate',
        versionId: String(result.version_id),
        createdAt: String(result.created_at),
      };
    }
    if (result.status !== 'ok' || !result.version_id) {
      throw new Error(`named version RPC returned ${String(result.status)}`);
    }
    return {
      status: 'created',
      versionId: String(result.version_id),
      createdAt: String(result.created_at),
    };
  }

  async createCheckpoint(input: CreateCheckpointInput): Promise<{
    status: 'created' | 'duplicate';
    versionId: string;
    createdAt: string;
  }> {
    const files = input.files.map((file) => ({
      file_id: file.fileId,
      path: file.path,
      language: file.language,
      content: file.content,
      is_collaborative: file.collaborative,
      collaborative_snapshot_id: file.collaborativeSnapshotId,
    }));

    const description = input.contributors.length > 0
      ? `${input.description} contributors=${input.contributors.join(',')}`
      : input.description;

    const url = `${this.baseUrl}/rest/v1/rpc/create_project_checkpoint`;
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        p_project_id: input.projectId,
        p_created_by: input.createdBy,
        p_description: description,
        p_files: files,
      }),
    });
    if (!response.ok) {
      throw new Error(`checkpoint RPC failed: ${response.status}`);
    }
    const result = (await response.json()) as {
      status?: string;
      version_id?: string;
      created_at?: string;
    };
    if (result.status === 'duplicate') {
      return {
        status: 'duplicate',
        versionId: String(result.version_id),
        createdAt: String(result.created_at),
      };
    }
    if (result.status !== 'ok' || !result.version_id) {
      throw new Error(`checkpoint RPC returned ${String(result.status)}`);
    }
    return {
      status: 'created',
      versionId: String(result.version_id),
      createdAt: String(result.created_at),
    };
  }
}
