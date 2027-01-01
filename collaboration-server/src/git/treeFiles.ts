import { GitInputError } from './errors.js';
import { isValidTandemFilePath } from './paths.js';

/**
 * Shared safe tree reader for Git repositories.
 *
 * Used by the import engine and by branch switching. It reads every blob of a
 * commit tree with the same validation rules:
 * - no symbolic links or submodules
 * - Tandem workspace path rules only
 * - file count, file size and total size limits
 * - no binary files
 */

export interface ImportLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxBranches: number;
}

export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxFiles: 200,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
  maxBranches: 200,
};

export interface TreeFile {
  readonly path: string;
  readonly size: number;
  readonly content: string;
}

export interface TreeFilesResult {
  readonly files: TreeFile[];
  readonly totalBytes: number;
}

export type GitTreeRunner = (
  args: string[],
  options?: { maxBuffer?: number },
) => Promise<{ stdout: string; stderr: string }>;

export async function readTreeFiles(
  git: GitTreeRunner,
  commitRef: string,
  limits: ImportLimits,
): Promise<TreeFilesResult> {
  const entries: Array<{ path: string; sha: string; size: number }> = [];
  let totalBytes = 0;

  const tree = await git(['ls-tree', '-r', '-l', '-z', commitRef], {
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const record of tree.stdout.split('\0')) {
    if (record.length === 0) continue;
    const tabIndex = record.indexOf('\t');
    if (tabIndex < 0) continue;
    const meta = record.slice(0, tabIndex).trim().split(/\s+/);
    const entryPath = record.slice(tabIndex + 1);
    const [mode, type, sha, rawSize] = meta;

    if (mode === '120000') {
      throw new GitInputError('Repositories with symbolic links are not supported.');
    }
    if (mode === '160000' || type === 'commit') {
      throw new GitInputError('Repositories with submodules are not supported.');
    }
    if (type !== 'blob') {
      throw new GitInputError('The repository contains an unsupported entry type.');
    }
    if (!isValidTandemFilePath(entryPath)) {
      const shown = String(entryPath).slice(0, 80);
      throw new GitInputError(`The repository contains a path Tandem cannot store: ${shown}`);
    }
    const size = Number.parseInt(rawSize ?? '', 10);
    if (!Number.isFinite(size) || size < 0) {
      throw new GitInputError('The repository contains an entry with an invalid size.');
    }
    if (size > limits.maxFileBytes) {
      const shown = entryPath.slice(0, 80);
      throw new GitInputError(`A file is larger than the 512 KB limit: ${shown}`);
    }
    totalBytes += size;
    if (totalBytes > limits.maxTotalBytes) {
      throw new GitInputError('The repository is too large to import (limit 10 MB).');
    }
    entries.push({ path: entryPath, sha, size });
    if (entries.length > limits.maxFiles) {
      throw new GitInputError(
        `The repository has too many files to import (limit ${limits.maxFiles}).`,
      );
    }
  }

  const files: TreeFile[] = [];
  for (const entry of entries) {
    const blob = await git(['cat-file', 'blob', entry.sha], {
      maxBuffer: limits.maxFileBytes * 2 + 65_536,
    });
    if (blob.stdout.includes('\0')) {
      const shown = entry.path.slice(0, 80);
      throw new GitInputError(`Binary files cannot be imported: ${shown}`);
    }
    files.push({ path: entry.path, size: entry.size, content: blob.stdout });
  }

  return { files, totalBytes };
}
