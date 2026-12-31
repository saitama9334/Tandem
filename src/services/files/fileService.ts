import type { AsyncResult, ProjectFile, ProjectFolder } from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

/**
 * File boundary for project files and folders.
 *
 * Every mutation goes through a SECURITY DEFINER function in PostgreSQL that
 * takes the acting user from auth.uid(), checks project membership and role
 * (viewers cannot change files), and validates paths. This service only sends
 * the arguments and maps the returned status to a user-facing error.
 */

export interface FileChangeResult {
  fileId: string;
  path: string;
  language: string;
  revision: number;
  updatedAt: string;
  /** Server text at the time of the change (used by rename to detect a newer save). */
  content: string;
}

export type SaveOutcome =
  | { kind: 'saved'; revision: number; updatedAt: string }
  | { kind: 'conflict'; currentRevision: number; currentContent: string; currentUpdatedAt: string };

export interface FolderChangeResult {
  folderId: string;
  path: string;
  renamedFiles: number;
  renamedFolders: number;
}

export interface DeleteFolderResult {
  deletedFiles: number;
  deletedFolders: number;
}

export interface FileService {
  createFile(projectId: string, path: string, content: string): Promise<AsyncResult<FileChangeResult>>;
  createFolder(projectId: string, path: string): Promise<AsyncResult<ProjectFolder>>;
  /** Saves content only when the server revision still equals expectedRevision. */
  saveFile(fileId: string, content: string, expectedRevision: number): Promise<AsyncResult<SaveOutcome>>;
  renameFile(fileId: string, newPath: string): Promise<AsyncResult<FileChangeResult>>;
  renameFolder(folderId: string, newPath: string): Promise<AsyncResult<FolderChangeResult>>;
  deleteFile(fileId: string): Promise<AsyncResult<null>>;
  deleteFolder(folderId: string): Promise<AsyncResult<DeleteFolderResult>>;
}

const MISSING_FUNCTIONS =
  'The database is missing the file functions. Run supabase/schema.sql in the Supabase SQL Editor and try again.';

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

function mapStatus(status: string | undefined, fallback: string): AsyncResult<never> | null {
  if (status === 'ok') return null;
  if (status === 'unauthenticated') {
    return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  }
  if (status === 'not_allowed') {
    return serviceFail('not_allowed', 'You do not have permission to change files in this project.');
  }
  if (status === 'not_found') {
    return serviceFail('not_found', 'This file or folder no longer exists. Reload the workspace.');
  }
  if (status === 'collaborative') {
    return serviceFail('conflict', 'This file uses live collaboration. Its changes save through the collaboration server.');
  }
  if (status === 'exists') {
    return serviceFail('conflict', 'A file or folder with this name already exists.');
  }
  // A revision conflict is a normal save outcome, not a service failure.
  if (status === 'conflict') return null;
  if (status === 'invalid_path') {
    return serviceFail('invalid_input', 'Check the name. Use letters, numbers, dots, dashes, underscores and / for folders.');
  }
  if (status === 'invalid_input') {
    return serviceFail('invalid_input', 'Check the name and the file size. Files can be up to 512 KB.');
  }
  return serviceFail('request_failed', fallback);
}

async function callRpc(
  name: string,
  args: Record<string, unknown>,
  fallback: string,
): Promise<AsyncResult<Record<string, unknown>>> {
  if (!supabase) return notConfigured();
  const uid = await currentUserId();
  if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (error.code === 'PGRST202') return serviceFail('not_configured', MISSING_FUNCTIONS);
    return { ok: false, error: mapDataError(error, fallback) };
  }
  const result = (data ?? {}) as Record<string, unknown>;
  const status = typeof result.status === 'string' ? result.status : undefined;
  const failed = mapStatus(status, fallback);
  if (failed) return failed;
  return serviceOk(result);
}

function toFileResult(result: Record<string, unknown>): FileChangeResult {
  return {
    fileId: String(result.file_id),
    path: String(result.path),
    language: String(result.language),
    revision: Number(result.revision),
    updatedAt: String(result.updated_at),
    content: String(result.content ?? ''),
  };
}

export function createSupabaseFileService(): FileService {
  return {
    async createFile(projectId, path, content) {
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const result = await callRpc(
        'create_file',
        { p_project_id: projectId, p_path: path, p_content: content },
        'The file could not be created. Try again.',
      );
      if (!result.ok) return result;
      return serviceOk({ ...toFileResult(result.data), content });
    },

    async createFolder(projectId, path) {
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const result = await callRpc(
        'create_folder',
        { p_project_id: projectId, p_path: path },
        'The folder could not be created. Try again.',
      );
      if (!result.ok) return result;
      return serviceOk({
        id: String(result.data.folder_id),
        path: String(result.data.path),
        createdAt: String(result.data.created_at),
      });
    },

    async saveFile(fileId, content, expectedRevision) {
      if (!isUuid(fileId)) return serviceFail('not_found', 'This file no longer exists. Reload the workspace.');
      const result = await callRpc(
        'save_file',
        { p_file_id: fileId, p_content: content, p_expected_revision: expectedRevision },
        'The file could not be saved. Try again.',
      );
      if (!result.ok) return result;
      const data = result.data;
      if (data.status === 'conflict') {
        return serviceOk({
          kind: 'conflict',
          currentRevision: Number(data.current_revision),
          currentContent: String(data.current_content ?? ''),
          currentUpdatedAt: String(data.current_updated_at ?? ''),
        });
      }
      return serviceOk({
        kind: 'saved',
        revision: Number(data.revision),
        updatedAt: String(data.updated_at),
      });
    },

    async renameFile(fileId, newPath) {
      if (!isUuid(fileId)) return serviceFail('not_found', 'This file no longer exists. Reload the workspace.');
      const result = await callRpc(
        'rename_file',
        { p_file_id: fileId, p_new_path: newPath },
        'The file could not be renamed. Try again.',
      );
      if (!result.ok) return result;
      return serviceOk(toFileResult(result.data));
    },

    async renameFolder(folderId, newPath) {
      if (!isUuid(folderId)) return serviceFail('not_found', 'This folder no longer exists. Reload the workspace.');
      const result = await callRpc(
        'rename_folder',
        { p_folder_id: folderId, p_new_path: newPath },
        'The folder could not be renamed. Try again.',
      );
      if (!result.ok) return result;
      return serviceOk({
        folderId: String(result.data.folder_id),
        path: String(result.data.path),
        renamedFiles: Number(result.data.renamed_files ?? 0),
        renamedFolders: Number(result.data.renamed_folders ?? 0),
      });
    },

    async deleteFile(fileId) {
      if (!isUuid(fileId)) return serviceFail('not_found', 'This file no longer exists. Reload the workspace.');
      const result = await callRpc('delete_file', { p_file_id: fileId }, 'The file could not be deleted. Try again.');
      if (!result.ok) return result;
      return serviceOk(null);
    },

    async deleteFolder(folderId) {
      if (!isUuid(folderId)) return serviceFail('not_found', 'This folder no longer exists. Reload the workspace.');
      const result = await callRpc(
        'delete_folder',
        { p_folder_id: folderId },
        'The folder could not be deleted. Try again.',
      );
      if (!result.ok) return result;
      return serviceOk({
        deletedFiles: Number(result.data.deleted_files ?? 0),
        deletedFolders: Number(result.data.deleted_folders ?? 0),
      });
    },
  };
}

/** Helper for callers that keep a ProjectFile and want the server copy after a save. */
export function applySavedFile(file: ProjectFile, outcome: Extract<SaveOutcome, { kind: 'saved' }>, content: string): ProjectFile {
  return { ...file, content, revision: outcome.revision, updatedAt: outcome.updatedAt };
}
