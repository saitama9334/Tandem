import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  GitCommandError,
  GitInputError,
  InvalidRepositoryError,
  RepositoryImportError,
} from './errors.js';
import { runGit } from './gitRunner.js';
import {
  importsDirectory,
  isUuid,
  isValidBranchName,
  validateRemoteUrl,
} from './paths.js';
import {
  DEFAULT_IMPORT_LIMITS,
  readTreeFiles,
  type ImportLimits,
} from './treeFiles.js';
import type {
  CommitRef,
  RemoteRepositoryPreview,
  RepositoryFileEntry,
} from './types.js';

export { DEFAULT_IMPORT_LIMITS, type ImportLimits } from './treeFiles.js';

/**
 * Secure server-side Git import engine.
 *
 * It clones a remote into an isolated staging directory inside the repository
 * storage root, validates everything before adoption, reads the default branch
 * files, and cleans up staging on failure.
 *
 * Safety rules:
 * - Remote URL validation blocks local file URLs and embedded credentials.
 * - Git runs through the shared safe runner (argument array, no shell).
 * - Git hooks are disabled with `core.hooksPath` pointing at an empty dir.
 * - Submodules and symlinks are rejected.
 * - File paths must match Tandem's workspace path rules.
 * - File count, file size, total size and branch count have hard limits.
 */

export interface GitImportEngineOptions {
  root: string;
  timeoutMs?: number;
  limits?: Partial<ImportLimits>;
  /**
   * Test-only hook. When true, `file://` remotes are accepted so tests can use
   * temporary local repositories. Public service wiring never enables this.
   */
  allowLocalRemotes?: boolean;
}

export interface ImportedRepositoryFile {
  readonly path: string;
  readonly size: number;
  readonly content: string;
}

export interface PreparedRepositoryImport {
  readonly preview: RemoteRepositoryPreview;
  readonly files: ImportedRepositoryFile[];
  readonly stagingDirectory: string;
  cleanup(): Promise<void>;
}

function validateImportRemoteUrl(url: unknown, allowLocalRemotes: boolean): string {
  if (allowLocalRemotes && typeof url === 'string') {
    const trimmed = url.trim();
    if (/^file:\/\//i.test(trimmed)) {
      if (trimmed.length > 500 || trimmed.includes('\0') || /\s/.test(trimmed)) {
        throw new GitInputError('Invalid remote URL');
      }
      return trimmed;
    }
  }
  return validateRemoteUrl(url);
}

/** Derive a display owner and repository name from a remote URL. */
export function parseRemoteOwnerAndName(url: string): { owner: string | null; name: string } {
  let pathPart = '';
  const scp = /^[^@\s]+@[^:\s]+:(.+)$/.exec(url);
  if (scp) {
    pathPart = scp[1];
  } else {
    try {
      pathPart = new URL(url).pathname;
    } catch {
      pathPart = url;
    }
  }
  const parts = pathPart
    .replace(/\.git$/i, '')
    .split('/')
    .filter((part) => part.length > 0 && part !== '.' && part !== '..');
  const name = (parts[parts.length - 1] ?? 'repository').slice(0, 100);
  const owner = parts.length > 1 ? (parts[parts.length - 2] ?? '').slice(0, 100) || null : null;
  return { owner, name };
}

export class GitImportEngine {
  readonly root: string;
  private readonly timeoutMs: number;
  private readonly limits: ImportLimits;
  private readonly allowLocalRemotes: boolean;

  constructor(options: GitImportEngineOptions) {
    this.root = path.resolve(options.root);
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.limits = { ...DEFAULT_IMPORT_LIMITS, ...(options.limits ?? {}) };
    this.allowLocalRemotes = options.allowLocalRemotes === true;
  }

  /** Inspect a remote repository and discard the staging clone. */
  async inspect(remoteUrl: string, authToken?: string): Promise<RemoteRepositoryPreview> {
    const prepared = await this.prepare(remoteUrl, authToken);
    try {
      return prepared.preview;
    } finally {
      await prepared.cleanup();
    }
  }

  /**
   * Clone and validate a remote repository into a staging directory.
   * The caller must adopt the staging directory or call cleanup().
   *
   * `authToken`, when provided, is passed to Git through an environment
   * variable only (never through the URL or process arguments) so private
   * repositories can be cloned without leaking credentials.
   */
  async prepare(remoteUrl: string, authToken?: string): Promise<PreparedRepositoryImport> {
    const url = validateImportRemoteUrl(remoteUrl, this.allowLocalRemotes);
    const { owner, name } = parseRemoteOwnerAndName(url);

    await fs.mkdir(this.root, { recursive: true });
    const hooksDirectory = path.join(this.root, '.nohooks');
    await fs.mkdir(hooksDirectory, { recursive: true });

    const stagingDirectory = importsDirectory(this.root, randomUUID());
    await fs.mkdir(path.dirname(stagingDirectory), { recursive: true });

    const cleanup = async (): Promise<void> => {
      await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
    };

    const git = (
      args: string[],
      options: { maxBuffer?: number } = {},
    ): Promise<{ stdout: string; stderr: string }> =>
      runGit(['-c', `core.hooksPath=${hooksDirectory}`, ...args], {
        cwd: stagingDirectory,
        timeoutMs: this.timeoutMs,
        maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      });

    try {
      const cloneArgs = ['-c', `core.hooksPath=${hooksDirectory}`];
      if (this.allowLocalRemotes) {
        cloneArgs.push('-c', 'protocol.file.allow=always');
      }
      const cloneEnv: Record<string, string> = {};
      if (authToken) {
        const token = Buffer.from(`x-access-token:${authToken}`, 'utf8').toString('base64');
        cloneEnv.GIT_CONFIG_COUNT = '1';
        cloneEnv.GIT_CONFIG_KEY_0 = 'http.extraHeader';
        cloneEnv.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${token}`;
      }
      cloneArgs.push('clone', '--bare', '--no-hardlinks', '--quiet', url, stagingDirectory);
      await runGit(cloneArgs, { cwd: this.root, timeoutMs: this.timeoutMs, env: cloneEnv });

      const bare = await git(['rev-parse', '--is-bare-repository']);
      if (bare.stdout.trim() !== 'true') {
        throw new RepositoryImportError('The repository is not a bare Git repository.');
      }

      const branchOutput = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
      const branches = branchOutput.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (branches.length > this.limits.maxBranches) {
        throw new RepositoryImportError(
          `The repository has too many branches (limit ${this.limits.maxBranches}).`,
        );
      }

      let defaultBranch = '';
      try {
        defaultBranch = (await git(['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
      } catch {
        defaultBranch = '';
      }

      const isEmpty = branches.length === 0;
      if (isEmpty) {
        if (!isValidBranchName(defaultBranch)) defaultBranch = 'main';
      } else if (!branches.includes(defaultBranch)) {
        defaultBranch = branches[0];
      }
      if (!isValidBranchName(defaultBranch)) {
        throw new RepositoryImportError('The repository default branch is not valid.');
      }

      let latestCommit: CommitRef | null = null;
      let commitCount = 0;
      if (!isEmpty) {
        const log = (await git(['log', '-1', '--format=%H%x09%s%x09%an%x09%ae%x09%cI', defaultBranch])).stdout.trim();
        const [sha, subject, authorName, authorEmail, committedAt] = log.split('\t');
        if (sha) {
          latestCommit = {
            sha,
            subject: subject ?? '',
            authorName: authorName ?? '',
            authorEmail: authorEmail ?? '',
            committedAt: committedAt ?? '',
          };
        }
        const count = (await git(['rev-list', '--count', defaultBranch])).stdout.trim();
        const parsedCount = Number.parseInt(count, 10);
        commitCount = Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : 0;
      }

      let files: ImportedRepositoryFile[] = [];
      let totalBytes = 0;
      if (!isEmpty) {
        const treeFiles = await readTreeFiles(git, defaultBranch, this.limits);
        files = treeFiles.files;
        totalBytes = treeFiles.totalBytes;
      }

      const fileEntries: RepositoryFileEntry[] = files.map((entry) => ({
        path: entry.path,
        size: entry.size,
      }));
      const preview: RemoteRepositoryPreview = {
        remoteUrl: url,
        owner,
        name,
        defaultBranch,
        isEmpty,
        branches,
        commitCount,
        latestCommit,
        fileCount: fileEntries.length,
        totalBytes,
        files: fileEntries,
      };

      return { preview, files, stagingDirectory, cleanup };
    } catch (error) {
      await cleanup();
      if (
        error instanceof GitInputError ||
        error instanceof RepositoryImportError ||
        error instanceof InvalidRepositoryError
      ) {
        throw error;
      }
      if (error instanceof GitCommandError) {
        throw new RepositoryImportError(
          'Could not read the Git repository. Check the URL and that the repository is accessible.',
        );
      }
      throw new RepositoryImportError('The repository could not be imported.');
    }
  }
}

/** Small helper used by tests and diagnostics. */
export function isValidImportId(value: unknown): value is string {
  return isUuid(value);
}
