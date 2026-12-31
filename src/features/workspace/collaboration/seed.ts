import * as Y from 'yjs';

/**
 * Deterministic document bootstrap for a new collaborative room.
 *
 * The Phase 9.3 server keeps Yjs documents in memory, so a new room starts
 * empty. When a file is first opened, the editor seeds the empty room with
 * the current file text from Supabase. Both clients that seed at the same
 * time generate the exact same Yjs update when they share the same file
 * snapshot (fixed seed client id derived from the file id and content), so
 * Yjs merges them without duplicating the text.
 *
 * When two clients seed different snapshots at the same time, their seed
 * client ids differ, so Yjs keeps both inserts in a deterministic order
 * instead of corrupting a shared client id. This is a bootstrap from the
 * existing file-of-record, not durable collaborative persistence. Durable
 * storage is out of scope for Phase 9.4.
 */

const SEED_ORIGIN = 'tandem-seed';

export function seedClientId(fileId: string, content?: string): number {
  const input =
    content === undefined ? `tandem-seed:${fileId}` : `tandem-seed:${fileId}:${content}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * True only when the Yjs document has never received any operation.
 *
 * Checking the state vector instead of the text length prevents re-seeding a
 * room whose text was intentionally deleted or cleared by collaborators.
 * An already-used room keeps its Yjs history even when the visible text is
 * empty, so stale Supabase content cannot come back.
 */
export function isCollaborationDocEmpty(doc: Y.Doc): boolean {
  const stateVector = Y.encodeStateVector(doc);
  return stateVector.length === 1 && stateVector[0] === 0;
}

export function encodeDeterministicSeed(fileId: string, content: string): Uint8Array | null {
  if (!content) return null;
  const seed = new Y.Doc();
  try {
    seed.clientID = seedClientId(fileId, content);
    seed.getText('content').insert(0, content);
    return Y.encodeStateAsUpdate(seed);
  } finally {
    seed.destroy();
  }
}

/**
 * Seed an empty collaborative document from file text.
 *
 * Returns false when the document already has Yjs history (another session
 * or collaborators got there first, even if the text is now empty) or when
 * there is nothing to seed.
 */
export function applyDeterministicSeed(doc: Y.Doc, fileId: string, content: string): boolean {
  if (!content || !isCollaborationDocEmpty(doc)) return false;
  const update = encodeDeterministicSeed(fileId, content);
  if (!update) return false;
  Y.applyUpdate(doc, update, SEED_ORIGIN);
  return true;
}
