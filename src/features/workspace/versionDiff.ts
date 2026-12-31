import type { ProjectVersionFile, ProjectVersionSummary } from '@/types/models';

export type FileChangeStatus = 'added' | 'modified' | 'deleted' | 'unchanged' | 'renamed';

export interface FileChange {
  /** Display path. For renamed files this is the new path. */
  path: string;
  status: FileChangeStatus;
  language?: string;
  oldHash?: string;
  newHash?: string;
  /** For renamed files, the original path. */
  oldPath?: string;
  /** For renamed files, the new path (same as path). */
  newPath?: string;
}

/**
 * Classify files between a base (older) version and a comparison (newer)
 * version using only paths and content hashes. No file contents are loaded.
 *
 * Rename detection pairs deleted and added files with identical content hashes.
 */
export function classifyFileChanges(
  baseFiles: ProjectVersionFile[],
  compareFiles: ProjectVersionFile[],
): FileChange[] {
  const baseByPath = new Map(baseFiles.map((f) => [f.path, f]));
  const compareByPath = new Map(compareFiles.map((f) => [f.path, f]));

  const changes: FileChange[] = [];
  const deleted: ProjectVersionFile[] = [];
  const added: ProjectVersionFile[] = [];

  // Paths present in both or only one side.
  const allPaths = new Set<string>([...baseByPath.keys(), ...compareByPath.keys()]);
  for (const path of allPaths) {
    const base = baseByPath.get(path);
    const compare = compareByPath.get(path);
    if (base && compare) {
      if (base.contentSha256 === compare.contentSha256) {
        changes.push({
          path,
          status: 'unchanged',
          language: compare.language,
          oldHash: base.contentSha256,
          newHash: compare.contentSha256,
        });
      } else {
        changes.push({
          path,
          status: 'modified',
          language: compare.language ?? base.language,
          oldHash: base.contentSha256,
          newHash: compare.contentSha256,
        });
      }
    } else if (base && !compare) {
      deleted.push(base);
    } else if (!base && compare) {
      added.push(compare);
    }
  }

  // Rename detection: pair deleted + added with identical hash.
  const usedAdded = new Set<number>();
  const usedDeleted = new Set<number>();
  const renamePairs: Array<{ oldFile: ProjectVersionFile; newFile: ProjectVersionFile }> = [];
  for (let di = 0; di < deleted.length; di++) {
    for (let ai = 0; ai < added.length; ai++) {
      if (usedAdded.has(ai)) continue;
      if (deleted[di].contentSha256 !== added[ai].contentSha256) continue;
      if (deleted[di].contentSha256 === '') continue;
      renamePairs.push({ oldFile: deleted[di], newFile: added[ai] });
      usedAdded.add(ai);
      usedDeleted.add(di);
      break;
    }
  }

  for (const pair of renamePairs) {
    changes.push({
      path: pair.newFile.path,
      status: 'renamed',
      language: pair.newFile.language,
      oldHash: pair.oldFile.contentSha256,
      newHash: pair.newFile.contentSha256,
      oldPath: pair.oldFile.path,
      newPath: pair.newFile.path,
    });
  }

  for (let di = 0; di < deleted.length; di++) {
    if (usedDeleted.has(di)) continue;
    const f = deleted[di];
    changes.push({
      path: f.path,
      status: 'deleted',
      language: f.language,
      oldHash: f.contentSha256,
    });
  }

  for (let ai = 0; ai < added.length; ai++) {
    if (usedAdded.has(ai)) continue;
    const f = added[ai];
    changes.push({
      path: f.path,
      status: 'added',
      language: f.language,
      newHash: f.contentSha256,
    });
  }

  // Sort for stable display: by path.
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return changes;
}

export interface VersionCompatibilityResult {
  ok: boolean;
  reason: string | null;
}

export function checkVersionCompatibility(
  base: ProjectVersionSummary,
  compare: ProjectVersionSummary,
): VersionCompatibilityResult {
  if (base.id === compare.id) return { ok: false, reason: 'Choose two different versions.' };
  if (base.projectId !== compare.projectId) {
    return { ok: false, reason: 'These versions belong to different projects.' };
  }
  if (new Date(base.createdAt).getTime() > new Date(compare.createdAt).getTime()) {
    return { ok: false, reason: 'The base version must be older than the comparison version.' };
  }
  if (base.scope !== compare.scope) {
    return { ok: false, reason: 'These versions have different scopes and cannot be compared.' };
  }
  if (base.scope === 'file' && base.targetFileId !== compare.targetFileId) {
    return { ok: false, reason: 'These file-scoped versions target different files.' };
  }
  return { ok: true, reason: null };
}

export function countChanges(changes: FileChange[]): Record<FileChangeStatus | 'all', number> {
  const counts: Record<FileChangeStatus | 'all', number> = {
    all: changes.length,
    added: 0,
    modified: 0,
    deleted: 0,
    unchanged: 0,
    renamed: 0,
  };
  for (const c of changes) counts[c.status]++;
  return counts;
}
