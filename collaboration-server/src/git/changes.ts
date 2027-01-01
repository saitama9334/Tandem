import { createHash } from 'node:crypto';
import type { StagedEntry } from './stagingStore.js';
import type { WorkspaceChange } from './types.js';

/**
 * Pure change detection helpers for Phase 12.4.
 *
 * A tree is a map of valid Tandem file path to Git blob SHA. Diffs compare
 * blob SHAs only, so change detection never needs to trust client state.
 * Exact-content renames are paired only when the match is unambiguous.
 */

/** Deterministic code-point order, independent of the system locale. */
function compareCodePoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function gitBlobSha(content: string): string {
  const buffer = Buffer.from(content, 'utf8');
  return createHash('sha1')
    .update(`blob ${buffer.length}\0`)
    .update(buffer)
    .digest('hex');
}

export function applyStagedEntries(
  baseline: Map<string, string>,
  entries: Map<string, StagedEntry>,
): Map<string, string> {
  const tree = new Map(baseline);
  for (const entry of entries.values()) {
    if ('deleted' in entry) tree.delete(entry.path);
    else tree.set(entry.path, entry.blobSha);
  }
  return tree;
}

export function diffTrees(from: Map<string, string>, to: Map<string, string>): WorkspaceChange[] {
  const modified: WorkspaceChange[] = [];
  const deleted: Array<{ path: string; sha: string }> = [];
  const added: Array<{ path: string; sha: string }> = [];
  const paths = new Set<string>([...from.keys(), ...to.keys()]);

  for (const filePath of Array.from(paths).sort()) {
    const before = from.get(filePath);
    const after = to.get(filePath);
    if (before === after) continue;
    if (before === undefined && after !== undefined) {
      added.push({ path: filePath, sha: after });
    } else if (before !== undefined && after === undefined) {
      deleted.push({ path: filePath, sha: before });
    } else if (before !== undefined && after !== undefined) {
      modified.push({ path: filePath, type: 'modified' });
    }
  }

  const addedBySha = new Map<string, string[]>();
  const deletedBySha = new Map<string, string[]>();
  for (const item of added) {
    const list = addedBySha.get(item.sha) ?? [];
    list.push(item.path);
    addedBySha.set(item.sha, list);
  }
  for (const item of deleted) {
    const list = deletedBySha.get(item.sha) ?? [];
    list.push(item.path);
    deletedBySha.set(item.sha, list);
  }

  const renamedTo = new Set<string>();
  const renamedFrom = new Set<string>();
  const renames: WorkspaceChange[] = [];
  for (const [sha, addedPaths] of addedBySha) {
    const deletedPaths = deletedBySha.get(sha);
    if (addedPaths.length === 1 && deletedPaths && deletedPaths.length === 1) {
      renamedTo.add(addedPaths[0]!);
      renamedFrom.add(deletedPaths[0]!);
      renames.push({ path: addedPaths[0]!, type: 'renamed', fromPath: deletedPaths[0]! });
    }
  }

  const result: WorkspaceChange[] = [...modified, ...renames];
  for (const item of added) {
    if (!renamedTo.has(item.path)) result.push({ path: item.path, type: 'added' });
  }
  for (const item of deleted) {
    if (!renamedFrom.has(item.path)) result.push({ path: item.path, type: 'deleted' });
  }
  result.sort((a, b) => compareCodePoint(a.path, b.path) || compareCodePoint(a.type, b.type));
  return result;
}
