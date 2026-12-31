import type {
  AsyncResult,
  ProjectVersionDetail,
  ProjectVersionFile,
  ProjectVersionFileContent,
  ProjectVersionSummary,
  VersionFilter,
  VersionPage,
  VersionScope,
  VersionType,
} from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

export interface VersionService {
  list(projectId: string, options?: { filter?: VersionFilter; limit?: number; offset?: number }): Promise<AsyncResult<VersionPage>>;
  get(versionId: string): Promise<AsyncResult<ProjectVersionDetail>>;
  getFileContent(versionId: string, path: string): Promise<AsyncResult<ProjectVersionFileContent | null>>;
  restoreFile(versionId: string, filePath: string, expectedRevision: number | null): Promise<AsyncResult<{ revision: number; safetyVersionId: string }>>;
  restoreProject(versionId: string, expectedUpdatedAt: string | null): Promise<AsyncResult<{ restored: number; added: number; deleted: number; safetyVersionId: string }>>;
  updateMetadata(versionId: string, title: string, description: string): Promise<AsyncResult<null>>;
}

const PAGE_SIZE = 20;

interface VersionRow {
  id: string;
  project_id: string;
  version_type: VersionType;
  title: string | null;
  description: string | null;
  created_by: string | null;
  scope: VersionScope | null;
  target_file_id: string | null;
  parent_version_id: string | null;
  created_at: string;
}

interface VersionFileRow {
  id: string;
  version_id: string;
  file_id: string | null;
  path: string;
  language: string;
  content_sha256: string;
  byte_size: number;
  is_collaborative: boolean;
  collaborative_snapshot_id: string | null;
  created_at: string;
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

function mapVersionRow(row: VersionRow, names: Map<string, string>, fileCounts: Map<string, number>): ProjectVersionSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    versionType: row.version_type,
    title: row.title,
    description: row.description ?? '',
    createdById: row.created_by,
    createdByName: row.created_by ? names.get(row.created_by) ?? 'Former member' : 'System',
    scope: row.scope ?? 'project',
    targetFileId: row.target_file_id,
    parentVersionId: row.parent_version_id,
    createdAt: row.created_at,
    fileCount: fileCounts.get(row.id) ?? 0,
  };
}

export function createSupabaseVersionService(): VersionService {
  return {
    async list(projectId, options = {}) {
      if (!supabase) return notConfigured<VersionPage>();
      if (!isUuid(projectId)) return serviceOk<VersionPage>({ versions: [], hasMore: false });
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const filter = options.filter ?? 'all';
      const limit = Math.min(Math.max(options.limit ?? PAGE_SIZE, 1), 50);
      const offset = Math.max(options.offset ?? 0, 0);

      let query = supabase
        .from('project_versions')
        .select('id, project_id, version_type, title, description, created_by, scope, target_file_id, parent_version_id, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit);

      if (filter === 'named') query = query.eq('version_type', 'named');
      if (filter === 'checkpoint') query = query.eq('version_type', 'checkpoint');

      const { data, error } = await query;
      if (error) {
        return { ok: false, error: mapDataError(error, 'Version history could not be loaded. Try again.') };
      }

      const rows = (data ?? []) as unknown as VersionRow[];
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;

      const ids = new Set<string>();
      for (const row of pageRows) {
        if (row.created_by) ids.add(row.created_by);
      }
      const names = new Map<string, string>();
      if (ids.size > 0) {
        const { data: profileRows } = await supabase
          .from('profiles')
          .select('id, display_name')
          .in('id', [...ids]);
        for (const profile of (profileRows ?? []) as Array<{ id: string; display_name: string }>) {
          names.set(profile.id, profile.display_name);
        }
      }

      const versionIds = pageRows.map((row) => row.id);
      const fileCounts = new Map<string, number>();
      if (versionIds.length > 0) {
        const { data: fileRows, error: fileError } = await supabase
          .from('project_version_files')
          .select('version_id')
          .in('version_id', versionIds);
        if (fileError) {
          return { ok: false, error: mapDataError(fileError, 'Version history could not be loaded. Try again.') };
        }
        for (const row of (fileRows ?? []) as Array<{ version_id: string }>) {
          fileCounts.set(row.version_id, (fileCounts.get(row.version_id) ?? 0) + 1);
        }
      }

      return serviceOk<VersionPage>({
        versions: pageRows.map((row) => mapVersionRow(row, names, fileCounts)),
        hasMore,
      });
    },

    async get(versionId) {
      if (!supabase) return notConfigured<ProjectVersionDetail>();
      if (!isUuid(versionId)) return serviceFail('not_found', 'That version could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data: versionData, error: versionError } = await supabase
        .from('project_versions')
        .select('id, project_id, version_type, title, description, created_by, scope, target_file_id, parent_version_id, created_at')
        .eq('id', versionId)
        .limit(1);
      if (versionError) {
        return { ok: false, error: mapDataError(versionError, 'That version could not be loaded. Try again.') };
      }
      const versionRow = ((versionData ?? []) as unknown as VersionRow[])[0];
      if (!versionRow) return serviceFail('not_found', 'That version could not be found.');

      const names = new Map<string, string>();
      if (versionRow.created_by) {
        const { data: profileRows } = await supabase
          .from('profiles')
          .select('id, display_name')
          .eq('id', versionRow.created_by)
          .limit(1);
        const profile = (profileRows ?? [])[0] as { id: string; display_name: string } | undefined;
        if (profile) names.set(profile.id, profile.display_name);
      }

      const { data: fileData, error: fileError } = await supabase
        .from('project_version_files')
        .select('id, version_id, file_id, path, language, content_sha256, byte_size, is_collaborative, collaborative_snapshot_id, created_at')
        .eq('version_id', versionId)
        .order('path', { ascending: true });
      if (fileError) {
        return { ok: false, error: mapDataError(fileError, 'That version could not be loaded. Try again.') };
      }

      const files: ProjectVersionFile[] = ((fileData ?? []) as unknown as VersionFileRow[]).map((row) => ({
        id: row.id,
        versionId: row.version_id,
        fileId: row.file_id,
        path: row.path,
        language: row.language,
        contentSha256: row.content_sha256,
        byteSize: row.byte_size,
        isCollaborative: row.is_collaborative,
        collaborativeSnapshotId: row.collaborative_snapshot_id,
        createdAt: row.created_at,
      }));

      const summary = mapVersionRow(versionRow, names, new Map([[versionRow.id, files.length]]));
      return serviceOk<ProjectVersionDetail>({ ...summary, files });
    },

    async getFileContent(versionId, path) {
      if (!supabase) return notConfigured<ProjectVersionFileContent | null>();
      if (!isUuid(versionId)) return serviceFail('not_found', 'That version could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (!path) return serviceOk<ProjectVersionFileContent | null>(null);

      const { data, error } = await supabase
        .from('project_version_files')
        .select('version_id, path, language, content, byte_size, content_sha256, is_collaborative')
        .eq('version_id', versionId)
        .eq('path', path)
        .limit(1);
      if (error) {
        return { ok: false, error: mapDataError(error, 'That file could not be loaded. Try again.') };
      }
      const row = ((data ?? []) as unknown as Array<{
        version_id: string;
        path: string;
        language: string;
        content: string | null;
        byte_size: number;
        content_sha256: string;
        is_collaborative: boolean;
      }>)[0];
      if (!row) return serviceOk<ProjectVersionFileContent | null>(null);
      return serviceOk<ProjectVersionFileContent | null>({
        versionId: row.version_id,
        path: row.path,
        language: row.language,
        content: row.content ?? '',
        byteSize: row.byte_size,
        contentSha256: row.content_sha256,
        isCollaborative: row.is_collaborative,
      });
    },

    async restoreFile(versionId, filePath, expectedRevision) {
      if (!supabase) return notConfigured<{ revision: number; safetyVersionId: string }>();
      if (!isUuid(versionId)) return serviceFail('not_found', 'That version could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('restore_project_file', {
        p_version_id: versionId,
        p_file_path: filePath,
        p_expected_revision: expectedRevision,
      });
      if (error) {
        if (error.code === 'PGRST202') {
          return serviceFail('not_configured', 'The database is missing the restore functions. Run supabase/schema.sql and try again.');
        }
        return { ok: false, error: mapDataError(error, 'The file could not be restored. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; revision?: number; safety_version_id?: string; current_revision?: number };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to restore this file.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That version or file could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the file path and try again.');
      if (result.status === 'conflict') {
        return serviceFail('conflict', 'The file changed since you opened it. Refresh and try again.');
      }
      if (result.status !== 'ok') return serviceFail('request_failed', 'The file could not be restored. Try again.');
      return serviceOk({ revision: Number(result.revision ?? 0), safetyVersionId: String(result.safety_version_id ?? '') });
    },

    async restoreProject(versionId, expectedUpdatedAt) {
      if (!supabase) return notConfigured<{ restored: number; added: number; deleted: number; safetyVersionId: string }>();
      if (!isUuid(versionId)) return serviceFail('not_found', 'That version could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('restore_project', {
        p_version_id: versionId,
        p_expected_updated_at: expectedUpdatedAt,
      });
      if (error) {
        if (error.code === 'PGRST202') {
          return serviceFail('not_configured', 'The database is missing the restore functions. Run supabase/schema.sql and try again.');
        }
        return { ok: false, error: mapDataError(error, 'The project could not be restored. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; restored?: number; added?: number; deleted?: number; safety_version_id?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to restore this project.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That version could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the version and try again.');
      if (result.status === 'conflict') return serviceFail('conflict', 'The project changed since you previewed it. Refresh and try again.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The project could not be restored. Try again.');
      return serviceOk({
        restored: Number(result.restored ?? 0),
        added: Number(result.added ?? 0),
        deleted: Number(result.deleted ?? 0),
        safetyVersionId: String(result.safety_version_id ?? ''),
      });
    },

    async updateMetadata(versionId, title, description) {
      if (!supabase) return notConfigured<null>();
      if (!isUuid(versionId)) return serviceFail('not_found', 'That version could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase.rpc('update_project_named_version', {
        p_version_id: versionId,
        p_title: title.trim(),
        p_description: description.trim(),
      });
      if (error) {
        if (error.code === 'PGRST202') {
          return serviceFail('not_configured', 'The database is missing the version functions. Run supabase/schema.sql in the Supabase SQL Editor and try again.');
        }
        return { ok: false, error: mapDataError(error, 'The version could not be updated. Try again.') };
      }

      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to change this version.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That version could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the version title and description.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The version could not be updated. Try again.');
      return serviceOk(null);
    },
  };
}
