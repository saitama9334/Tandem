import type { DocumentIdentity, IdentityResult } from './types.js';
import { IDENTITY_ERRORS } from './types.js';

/**
 * Build a stable document identity from project and file ids.
 *
 * The identity is derived from the real project and file ids, not from the
 * current browser tab, file path, or UI state. That keeps the collaborative
 * document tied to the actual file across renames and across the workspace
 * lifecycle.
 */
export function buildDocumentIdentity(
  projectId: unknown,
  fileId: unknown,
): IdentityResult {
  if (typeof projectId !== 'string' || projectId.length === 0) {
    return { ok: false, reason: IDENTITY_ERRORS.missingProjectId };
  }
  if (typeof fileId !== 'string' || fileId.length === 0) {
    return { ok: false, reason: IDENTITY_ERRORS.missingFileId };
  }

  return {
    ok: true,
    identity: {
      projectId,
      fileId,
    },
  };
}

/** Create a room/path identifier from a document identity for provider routing. */
export function documentIdentityToRoom(identity: DocumentIdentity): string {
  return `tandem:${identity.projectId}:${identity.fileId}`;
}

export type { DocumentIdentity, IdentityResult };
export { IDENTITY_ERRORS };
