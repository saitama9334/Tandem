import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runGit } from './gitRunner.js';
import {
  GitError,
  GitInputError,
  InvalidRepositoryError,
  RepositoryExistsError,
  RepositoryNotFoundError,
} from './errors.js';
import {
  assertInsideRoot,
  isUuid,
  isValidBranchName,
  isValidRemoteName,
  metadataFile,
  repositoryDirectory,
  validateRemoteUrl,
} from './paths.js';
import {
  DEFAULT_BRANCH,
  type AddRemoteInput,
  type BranchRef,
  type CommitRef,
  type InitializeRepositoryInput,
  type ListCommitsOptions,
  type RemoteConfig,
  type RepositoryMetadata,
  type RepositorySyncStatus,
  type SyncState,
} from './types.js';

/**
 * Filesystem-backed bare repository storage for Tandem projects.
 *
 * Layout:
 *   <repositoryRoot>/<projectId>.git        bare Git repository
 *   <repositoryRoot>/<projectId>.meta.json  repository metadata
 *
 * One project maps to one repository. Project ids must be UUIDs, so a storage
 * path can never contain traversal segments. All operations for one project
 * run through an in-process mutex so concurrent calls are serialized.
 */

export interface GitRepositoryStoreOptions {
  repositoryRoot: string;
  defaultBranch?: string;
  commandTimeoutMs?: number;
}

interface OpenedRepository {
  metadata: RepositoryMetadata;
  directory: string;
}

export interface RepositoryContext {
  readonly projectId: string;
  readonly metadata: RepositoryMetadata;
  readonly directory: string;
  readonly root: string;
  git(
    args: string[],
    options?: { maxBuffer?: number; env?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string }>;
}

class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

function normalizeName(input: string | undefined, projectId: string): string {
  if (input === undefined) return projectId;
  if (typeof input !== 'string') throw new GitInputError('Invalid repository name');
  const trimmed = input.trim();
  if (trimmed.length < 1 || trimmed.length > 100) {
    throw new GitInputError('Repository name must be 1 to 100 characters');
  }
  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      throw new GitInputError('Repository name has invalid characters');
    }
  }
  return trimmed;
}

function parseRepositoryMetadata(raw: string, expectedProjectId: string): RepositoryMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidRepositoryError('Repository metadata is invalid');
  }
  if (!isRecord(parsed)) throw new InvalidRepositoryError('Repository metadata is invalid');
  const identity = parsed.identity;
  if (!isRecord(identity)) throw new InvalidRepositoryError('Repository metadata is invalid');
  if (identity.projectId !== expectedProjectId) {
    throw new InvalidRepositoryError('Repository metadata does not match the project');
  }
  if (!isUuid(identity.repositoryId)) {
    throw new InvalidRepositoryError('Repository identity is invalid');
  }
  const { name, provider, defaultBranch, createdAt } = parsed;
  if (typeof name !== 'string' || name.trim() === '') {
    throw new InvalidRepositoryError('Repository metadata is invalid');
  }
  if (typeof provider !== 'string' || provider.trim() === '') {
    throw new InvalidRepositoryError('Repository metadata is invalid');
  }
  if (!isValidBranchName(defaultBranch)) {
    throw new InvalidRepositoryError('Repository metadata has an invalid default branch');
  }
  if (typeof createdAt !== 'string' || createdAt.trim() === '') {
    throw new InvalidRepositoryError('Repository metadata is invalid');
  }
  return {
    identity: { projectId: expectedProjectId, repositoryId: identity.repositoryId },
    name,
    provider,
    defaultBranch,
    createdAt,
  };
}

export class GitRepositoryStore {
  readonly root: string;
  private readonly defaultBranch: string;
  private readonly timeoutMs: number;
  private readonly locks = new Map<string, Mutex>();

  constructor(options: GitRepositoryStoreOptions) {
    if (
      !options ||
      typeof options.repositoryRoot !== 'string' ||
      options.repositoryRoot.trim() === ''
    ) {
      throw new GitInputError('Repository root is required');
    }
    this.root = path.resolve(options.repositoryRoot);
    const branch = options.defaultBranch ?? DEFAULT_BRANCH;
    if (!isValidBranchName(branch)) {
      throw new GitInputError('Invalid default branch name');
    }
    this.defaultBranch = branch;
    const timeout = options.commandTimeoutMs ?? 30_000;
    if (!Number.isInteger(timeout) || timeout <= 0) {
      throw new GitInputError('Invalid Git command timeout');
    }
    this.timeoutMs = timeout;
  }

  private mutexFor(projectId: string): Mutex {
    let mutex = this.locks.get(projectId);
    if (!mutex) {
      mutex = new Mutex();
      this.locks.set(projectId, mutex);
    }
    return mutex;
  }

  private requireProjectId(projectId: unknown): string {
    if (!isUuid(projectId)) throw new GitInputError('Invalid project id');
    return projectId;
  }

  private async ensureRoot(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
  }

  private git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
    return runGit(args, { cwd, timeoutMs: this.timeoutMs });
  }

  async initialize(
    projectId: string,
    input: InitializeRepositoryInput = {},
  ): Promise<RepositoryMetadata> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      await this.ensureRoot();
      const directory = repositoryDirectory(this.root, id);
      const metaPath = metadataFile(this.root, id);
      if ((await pathExists(directory)) || (await pathExists(metaPath))) {
        throw new RepositoryExistsError('A repository already exists for this project');
      }

      const name = normalizeName(input.name, id);
      const branch = input.defaultBranch ?? this.defaultBranch;
      if (!isValidBranchName(branch)) {
        throw new GitInputError('Invalid default branch name');
      }

      await fs.mkdir(directory);
      try {
        await this.git(['init', '--bare', `--initial-branch=${branch}`], directory);
        const metadata: RepositoryMetadata = {
          identity: { projectId: id, repositoryId: randomUUID() },
          name,
          provider: 'local',
          defaultBranch: branch,
          createdAt: new Date().toISOString(),
        };
        await fs.writeFile(metaPath, JSON.stringify(metadata, null, 2), 'utf8');
        return metadata;
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
        await fs.rm(metaPath, { force: true }).catch(() => undefined);
        throw error;
      }
    });
  }

  async get(projectId: string): Promise<RepositoryMetadata> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => (await this.openRepository(id)).metadata);
  }

  async exists(projectId: string): Promise<boolean> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      try {
        await this.openRepository(id);
        return true;
      } catch {
        return false;
      }
    });
  }

  async list(): Promise<RepositoryMetadata[]> {
    await this.ensureRoot();
    let entries: string[];
    try {
      entries = await fs.readdir(this.root);
    } catch {
      return [];
    }
    const results: RepositoryMetadata[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.meta.json')) continue;
      const id = entry.slice(0, -'.meta.json'.length);
      if (!isUuid(id)) continue;
      try {
        results.push(await this.get(id));
      } catch {
        // Skip invalid or partial repositories instead of failing the listing.
      }
    }
    results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return results;
  }

  async delete(projectId: string): Promise<void> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      const directory = repositoryDirectory(this.root, id);
      const metaPath = metadataFile(this.root, id);
      // Verify the repository is valid before removing anything.
      await this.openRepository(id);
      await this.assertRealPathInsideRoot(directory);
      await fs.rm(directory, { recursive: true, force: true });
      await fs.rm(metaPath, { force: true });
      await fs.rm(path.join(this.root, `${id}.staging.json`), { force: true }).catch(() => undefined);
    });
  }

  async listBranches(projectId: string): Promise<BranchRef[]> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      const { metadata, directory } = await this.openRepository(id);
      const { stdout } = await this.git(
        ['for-each-ref', '--format=%(refname:short)%09%(objectname)', 'refs/heads'],
        directory,
      );
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
          const [name, commitSha] = line.split('\t');
          return {
            name: name ?? '',
            commitSha: commitSha ?? '',
            isDefault: name === metadata.defaultBranch,
          };
        });
    });
  }

  async listCommits(projectId: string, options: ListCommitsOptions = {}): Promise<CommitRef[]> {
    const id = this.requireProjectId(projectId);
    const branch = options.branch;
    if (branch !== undefined && !isValidBranchName(branch)) {
      throw new GitInputError('Invalid branch name');
    }
    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new GitInputError('Invalid commit limit');
    }
    return this.mutexFor(id).run(async () => {
      const { metadata, directory } = await this.openRepository(id);
      const ref = branch ?? metadata.defaultBranch;
      const verified = await this.revParse(directory, `refs/heads/${ref}`);
      if (!verified) return [];
      const { stdout } = await this.git(
        ['log', `-n${limit}`, '--format=%H%x09%s%x09%an%x09%ae%x09%cI', ref],
        directory,
      );
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
          const [sha, subject, authorName, authorEmail, committedAt] = line.split('\t');
          return {
            sha: sha ?? '',
            subject: subject ?? '',
            authorName: authorName ?? '',
            authorEmail: authorEmail ?? '',
            committedAt: committedAt ?? '',
          };
        });
    });
  }

  async getCommit(projectId: string, sha: string): Promise<CommitRef> {
    const id = this.requireProjectId(projectId);
    if (typeof sha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sha)) {
      throw new GitInputError('Invalid commit sha');
    }
    return this.mutexFor(id).run(async () => {
      const { directory } = await this.openRepository(id);
      try {
        const { stdout } = await this.git(
          ['show', '-s', '--format=%H%x09%s%x09%an%x09%ae%x09%cI', sha],
          directory,
        );
        const line = stdout.trim();
        const [fullSha, subject, authorName, authorEmail, committedAt] = line.split('\t');
        if (!fullSha) throw new Error('empty commit');
        return {
          sha: fullSha,
          subject: subject ?? '',
          authorName: authorName ?? '',
          authorEmail: authorEmail ?? '',
          committedAt: committedAt ?? '',
        };
      } catch {
        throw new GitError('Commit not found', 'not_found');
      }
    });
  }

  async addRemote(projectId: string, remote: AddRemoteInput): Promise<RemoteConfig> {
    const id = this.requireProjectId(projectId);
    if (!isValidRemoteName(remote?.name)) throw new GitInputError('Invalid remote name');
    const url = validateRemoteUrl(remote?.url);
    const name = remote.name;
    return this.mutexFor(id).run(async () => {
      const { directory } = await this.openRepository(id);
      const existing = await this.listRemotesInternal(directory);
      if (existing.some((item) => item.name === name)) {
        throw new GitInputError('Remote already exists');
      }
      await this.git(['remote', 'add', name, url], directory);
      return { name, url };
    });
  }

  async listRemotes(projectId: string): Promise<RemoteConfig[]> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      const { directory } = await this.openRepository(id);
      return this.listRemotesInternal(directory);
    });
  }

  async getSyncStatus(projectId: string, branch?: string): Promise<RepositorySyncStatus> {
    const id = this.requireProjectId(projectId);
    if (branch !== undefined && !isValidBranchName(branch)) {
      throw new GitInputError('Invalid branch name');
    }
    return this.mutexFor(id).run(async () => {
      const { metadata, directory } = await this.openRepository(id);
      const target = branch ?? metadata.defaultBranch;
      const localRef = `refs/heads/${target}`;
      const remoteRef = `refs/remotes/origin/${target}`;
      const localSha = await this.revParse(directory, localRef);
      const remoteSha = await this.revParse(directory, remoteRef);
      if (!localSha || !remoteSha) {
        return { branch: target, state: 'unknown', localSha, remoteSha };
      }
      const { stdout } = await this.git(
        ['rev-list', '--left-right', '--count', `${localRef}...${remoteRef}`],
        directory,
      );
      const [aheadRaw, behindRaw] = stdout.trim().split(/\s+/);
      const ahead = Number(aheadRaw ?? 0);
      const behind = Number(behindRaw ?? 0);
      let state: SyncState;
      if (ahead === 0 && behind === 0) state = 'in_sync';
      else if (behind === 0) state = 'ahead';
      else if (ahead === 0) state = 'behind';
      else state = 'diverged';
      return { branch: target, state, localSha, remoteSha };
    });
  }

  /**
   * Adopt a validated bare repository cloned into the storage root.
   *
   * The staging directory is moved into the project's final repository path
   * atomically within the same storage root. The operation rejects when a
   * repository already exists for the project.
   */
  async adoptClonedRepository(
    projectId: string,
    stagingDirectory: string,
    input: { name?: string; defaultBranch?: string; provider?: string } = {},
  ): Promise<RepositoryMetadata> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      await this.ensureRoot();
      const directory = repositoryDirectory(this.root, id);
      const metaPath = metadataFile(this.root, id);
      if ((await pathExists(directory)) || (await pathExists(metaPath))) {
        throw new RepositoryExistsError('A repository already exists for this project');
      }

      const name = normalizeName(input.name, id);
      const branch = input.defaultBranch ?? this.defaultBranch;
      if (!isValidBranchName(branch)) {
        throw new GitInputError('Invalid default branch name');
      }
      const provider =
        typeof input.provider === 'string' && input.provider.trim() !== ''
          ? input.provider.trim()
          : 'local';

      const staging = assertInsideRoot(this.root, path.resolve(stagingDirectory));
      const stat = await fs.stat(staging).catch(() => null);
      if (!stat || !stat.isDirectory()) {
        throw new InvalidRepositoryError('Import staging repository is missing');
      }
      const { stdout } = await this.git(['rev-parse', '--is-bare-repository'], staging);
      if (stdout.trim() !== 'true') {
        throw new InvalidRepositoryError('Import staging path is not a bare Git repository');
      }

      await fs.rename(staging, directory);
      const metadata: RepositoryMetadata = {
        identity: { projectId: id, repositoryId: randomUUID() },
        name,
        provider,
        defaultBranch: branch,
        createdAt: new Date().toISOString(),
      };
      try {
        await fs.writeFile(metaPath, JSON.stringify(metadata, null, 2), 'utf8');
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
        await fs.rm(metaPath, { force: true }).catch(() => undefined);
        throw error;
      }
      return metadata;
    });
  }

  /**
   * Run a callback for one project while holding the per-project lock.
   *
   * The callback receives the repository directory and a Git runner with hooks
   * disabled. Do not call other locking store methods from inside the callback.
   */
  async withRepository<T>(
    projectId: string,
    fn: (context: RepositoryContext) => Promise<T>,
  ): Promise<T> {
    const id = this.requireProjectId(projectId);
    return this.mutexFor(id).run(async () => {
      const opened = await this.openRepository(id);
      const hooksDirectory = path.join(this.root, '.nohooks');
      await fs.mkdir(hooksDirectory, { recursive: true });
      const git = (args: string[], options: { maxBuffer?: number; env?: Record<string, string> } = {}) =>
        runGit(['-c', `core.hooksPath=${hooksDirectory}`, ...args], {
          cwd: opened.directory,
          timeoutMs: this.timeoutMs,
          maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
          env: options.env,
        });
      return fn({
        projectId: id,
        metadata: opened.metadata,
        directory: opened.directory,
        root: this.root,
        git,
      });
    });
  }

  private async openRepository(projectId: string): Promise<OpenedRepository> {
    const directory = repositoryDirectory(this.root, projectId);
    const metaPath = metadataFile(this.root, projectId);

    let raw: string;
    try {
      raw = await fs.readFile(metaPath, 'utf8');
    } catch {
      if (await pathExists(directory)) {
        throw new InvalidRepositoryError('Repository metadata is missing');
      }
      throw new RepositoryNotFoundError();
    }
    const metadata = parseRepositoryMetadata(raw, projectId);

    const stat = await fs.stat(directory).catch(() => null);
    if (!stat || !stat.isDirectory()) {
      throw new InvalidRepositoryError('Repository storage is missing');
    }

    try {
      await this.assertRealPathInsideRoot(directory);
    } catch {
      throw new InvalidRepositoryError('Repository path escapes the storage root');
    }

    let isBare = false;
    try {
      const { stdout } = await this.git(['rev-parse', '--is-bare-repository'], directory);
      isBare = stdout.trim() === 'true';
    } catch {
      throw new InvalidRepositoryError('Repository is not a valid Git repository');
    }
    if (!isBare) {
      throw new InvalidRepositoryError('Repository is not a bare Git repository');
    }

    return { metadata, directory };
  }

  private async assertRealPathInsideRoot(directory: string): Promise<void> {
    await this.ensureRoot();
    const [realRoot, realDirectory] = await Promise.all([
      fs.realpath(this.root),
      fs.realpath(directory),
    ]);
    assertInsideRoot(realRoot, realDirectory);
  }

  private async listRemotesInternal(directory: string): Promise<RemoteConfig[]> {
    const { stdout } = await this.git(['remote', '-v'], directory);
    const seen = new Map<string, RemoteConfig>();
    for (const line of stdout.split('\n')) {
      const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
      if (match && !seen.has(match[1])) {
        seen.set(match[1], { name: match[1], url: match[2] });
      }
    }
    return Array.from(seen.values());
  }

  private async revParse(directory: string, ref: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(['rev-parse', '--verify', '--quiet', ref], directory);
      const sha = stdout.trim();
      return sha.length > 0 ? sha : null;
    } catch {
      return null;
    }
  }
}
