import type { ProjectFile } from '@/types/models';

/**
 * Pure state for one open file in the editor.
 *
 * The buffers know nothing about React or Supabase. The hook in
 * useWorkspaceFiles.ts calls these functions around each request. Keeping the
 * save rules pure makes them easy to test, including edits during a save and
 * stale conflicts.
 */

export type BufferStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

export interface BufferConflict {
  content: string;
  revision: number;
  updatedAt: string;
}

export interface FileBuffer {
  fileId: string;
  path: string;
  language: string;
  /** Text in the editor. */
  content: string;
  /** Text the server confirmed last. */
  savedContent: string;
  /** Server revision of savedContent. */
  revision: number;
  status: BufferStatus;
  error: string | null;
  lastSavedAt: string | null;
  conflict: BufferConflict | null;
  /** Increases on every edit. Lets a save detect edits made while it ran. */
  editSeq: number;
  /** Increases when the server text replaces the editor text, so the editor remounts. */
  docEpoch: number;
  /** True when durable collaboration owns the text. Legacy save is disabled. */
  collaborative: boolean;
}

export type SaveOutcomeResult =
  | { kind: 'saved'; revision: number; updatedAt: string }
  | { kind: 'conflict'; currentRevision: number; currentContent: string; currentUpdatedAt: string }
  | { kind: 'error'; message: string };

export interface SaveSnapshot {
  seq: number;
  content: string;
  expectedRevision: number;
  overwrite: boolean;
}

export function makeBuffer(file: ProjectFile): FileBuffer {
  return {
    fileId: file.id,
    path: file.path,
    language: file.language,
    content: file.content,
    savedContent: file.content,
    revision: file.revision,
    status: 'saved',
    error: null,
    lastSavedAt: file.updatedAt,
    conflict: null,
    editSeq: 0,
    docEpoch: 0,
    collaborative: false,
  };
}

export function isDirty(buffer: FileBuffer): boolean {
  return buffer.status !== 'saved' || buffer.content !== buffer.savedContent;
}

export function hasUnsavedChanges(buffer: FileBuffer): boolean {
  return buffer.content !== buffer.savedContent || buffer.status === 'error' || buffer.status === 'conflict' || buffer.status === 'saving';
}

/** Apply an editor change. Never clears an unresolved conflict by itself. */
export function editBuffer(buffer: FileBuffer, content: string): FileBuffer {
  if (content === buffer.content) return buffer;
  const next: FileBuffer = {
    ...buffer,
    content,
    editSeq: buffer.editSeq + 1,
    error: null,
  };
  if (buffer.status === 'conflict') return next;
  if (buffer.status === 'saving') return next;
  next.status = content === buffer.savedContent ? 'saved' : 'dirty';
  return next;
}

/**
 * Start a save. Returns null when no save should start:
 * - a save is already running for this buffer (no duplicate requests),
 * - the buffer has no unsaved changes,
 * - the buffer has a conflict and the user did not choose to overwrite.
 */
export function beginSave(
  buffer: FileBuffer,
  options: { overwrite?: boolean } = {},
): { buffer: FileBuffer; snapshot: SaveSnapshot } | null {
  const overwrite = options.overwrite === true;
  if (buffer.status === 'saving') return null;
  if (buffer.status === 'conflict') {
    if (!overwrite || !buffer.conflict) return null;
  } else if (buffer.status === 'saved' && buffer.content === buffer.savedContent) {
    return null;
  } else if (buffer.content === buffer.savedContent && buffer.status !== 'error') {
    return null;
  }

  const expectedRevision = overwrite && buffer.conflict ? buffer.conflict.revision : buffer.revision;
  const snapshot: SaveSnapshot = {
    seq: buffer.editSeq,
    content: buffer.content,
    expectedRevision,
    overwrite,
  };
  return {
    snapshot,
    buffer: { ...buffer, status: 'saving', error: null },
  };
}

/**
 * Apply the server answer to the buffer that started the save.
 * A late answer for a buffer that is no longer saving (for example after the
 * tab was reloaded from the server) is ignored.
 */
export function completeSave(buffer: FileBuffer, snapshot: SaveSnapshot, outcome: SaveOutcomeResult): FileBuffer {
  if (buffer.status !== 'saving') return buffer;

  if (outcome.kind === 'saved') {
    const clean = buffer.content === snapshot.content;
    return {
      ...buffer,
      savedContent: snapshot.content,
      revision: outcome.revision,
      lastSavedAt: outcome.updatedAt,
      status: buffer.editSeq === snapshot.seq && clean ? 'saved' : 'dirty',
      error: null,
      conflict: null,
    };
  }

  if (outcome.kind === 'conflict') {
    return {
      ...buffer,
      status: 'conflict',
      error: null,
      conflict: {
        content: outcome.currentContent,
        revision: outcome.currentRevision,
        updatedAt: outcome.currentUpdatedAt,
      },
    };
  }

  return {
    ...buffer,
    status: 'error',
    error: outcome.message,
  };
}

/** Replace the buffer with the server copy, for example after a conflict or a reload. */
export function reloadBuffer(buffer: FileBuffer, file: ProjectFile): FileBuffer {
  if (buffer.collaborative) {
    // Collaborative text is authoritative and must not be replaced by a stale
    // legacy server copy. Keep the collaborative text and update metadata only.
    return {
      ...buffer,
      path: file.path,
      language: file.language,
      revision: file.revision,
      lastSavedAt: file.updatedAt,
      status: 'saved',
      error: null,
      conflict: null,
      collaborative: true,
      docEpoch: buffer.docEpoch + 1,
    };
  }
  return {
    ...makeBuffer(file),
    editSeq: buffer.editSeq + 1,
    docEpoch: buffer.docEpoch + 1,
  };
}

/** Mark a buffer as collaborative without changing its text. */
export function markCollaborativeBuffer(buffer: FileBuffer): FileBuffer {
  if (buffer.collaborative) return buffer;
  return {
    ...buffer,
    status: 'saved',
    error: null,
    conflict: null,
    collaborative: true,
  };
}

/**
 * A rename or move changes path, language and revision but not the text.
 * If the server copy of the text also changed (someone else saved), a clean
 * buffer takes the server copy and a dirty buffer shows a conflict.
 */
export function applyFileMoved(
  buffer: FileBuffer,
  change: { path: string; language: string; revision: number; updatedAt: string; content: string },
): FileBuffer {
  if (buffer.collaborative) {
    // File identity stays the same across rename. Collaborative text is
    // authoritative, so stale legacy file content must not replace it.
    return {
      ...buffer,
      path: change.path,
      language: change.language,
      revision: change.revision,
      lastSavedAt: change.updatedAt,
      status: 'saved',
      error: null,
      conflict: null,
    };
  }
  const remoteChanged = change.content !== buffer.savedContent;
  if (remoteChanged) {
    if (!isDirty(buffer)) {
      return {
        ...reloadBuffer(buffer, {
          id: buffer.fileId,
          path: change.path,
          language: change.language,
          content: change.content,
          revision: change.revision,
          updatedAt: change.updatedAt,
        }),
      };
    }
    return {
      ...buffer,
      path: change.path,
      language: change.language,
      revision: change.revision,
      status: 'conflict',
      error: null,
      conflict: { content: change.content, revision: change.revision, updatedAt: change.updatedAt },
    };
  }
  return {
    ...buffer,
    path: change.path,
    language: change.language,
    revision: change.revision,
    lastSavedAt: buffer.status === 'saved' ? change.updatedAt : buffer.lastSavedAt,
  };
}

/** The file changed on the server (by someone else). Keep local text, update the base. */
export function applyRemoteFile(buffer: FileBuffer, file: ProjectFile): FileBuffer {
  if (buffer.collaborative) {
    return {
      ...buffer,
      path: file.path,
      language: file.language,
      revision: file.revision,
      lastSavedAt: file.updatedAt,
      status: 'saved',
      error: null,
      conflict: null,
    };
  }
  if (isDirty(buffer)) {
    return {
      ...buffer,
      path: file.path,
      language: file.language,
      status: 'conflict',
      error: null,
      conflict: {
        content: file.content,
        revision: file.revision,
        updatedAt: file.updatedAt,
      },
    };
  }
  return reloadBuffer(buffer, file);
}

export function statusLabel(buffer: FileBuffer): string {
  switch (buffer.status) {
    case 'saved':
      return 'Saved';
    case 'dirty':
      return 'Unsaved changes';
    case 'saving':
      return 'Saving…';
    case 'error':
      return 'Save failed';
    case 'conflict':
      return 'Changed on the server';
  }
}
