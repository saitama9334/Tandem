import fs from 'node:fs/promises';
import path from 'node:path';
import type { GitConnectionStore } from './connections.js';
import { applyStagedEntries, diffTrees, gitBlobSha } from './changes.js';
import {
  BranchNotFoundError,
  BranchOperationError,
  BranchRefConflictError,
  CommitFailedError,
  GitAuthorizationError,
  GitCommandError,
  GitInputError,
  InvalidRepositoryError,
  NoStagedChangesError,
  RepositoryNotFoundError,
  StagingError,
} from './errors.js';
import { isValidBranchName, isValidTandemFilePath } from './paths.js';
import type { GitRepositoryStore, RepositoryContext } from './repositoryStore.js';
import type { GitActor, RepositoryAuthorization } from './service.js';
import type { GitStagingStore, StagedEntry } from './stagingStore.js';
import { DEFAULT_IMPORT_LIMITS, readTreeFiles } from './treeFiles.js';
import type {
  ChangesResult,
  CommitHistoryResult,
  CommitResult,
  RepositoryConnection,
  WorkspaceChange,
} from './types.js';
import type { WorkspaceGateway } from './workspaceGateway.js';

/**
 * Workspace change detection, staging, commit creation and commit history for
 * Phase 12.4.
 *
 * The workspace is the working copy. The selected branch in the project's bare
 * repository is the committed baseline. Staged changes are snapshots stored as
 * Git blobs, so a commit contains exactly the staged snapshot and never
 * silently includes unstaged workspace edits.
 */

export interface GitWorkflowServiceOptions {
  store: GitRepositoryStore;
  connections: GitConnectionStore;
  access: RepositoryAuthorization;
  workspace: WorkspaceGateway;
  staging: GitStagingStore;
}

interface BranchRefRecord {
  readonly name: string;
  readonly commitSha: string;
}

interface SelectedBranch {
  readonly branch: string;
  readonly currentBranch: string | null;
  readonly headSha: string | null;
}

interface WorkspaceState {
  readonly content: Map<string, string>;
  readonly shas: Map<string, string>;
}

interface StagingInput {
  path?: unknown;
  paths?: unknown;
  all?: unknown;
}

const zeroSha = '0000000000000000000000000000000000000000';
const shaPattern = /^[0-9a-f]{40}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStagingInput(input: StagingInput): { all: boolean; paths: string[] } {
  if (isRecord(input) && input.all === true) {
    return { all: true, paths: [] };
  }
  const rawPaths: unknown[] = [];
  if (isRecord(input) && Array.isArray(input.paths)) rawPaths.push(...input.paths);
  if (isRecord(input) && input.path !== undefined) rawPaths.push(input.path);
  if (rawPaths.length === 0) {
    throw new GitInputError('Select at least one file.');
  }
  if (rawPaths.length > 500) {
    throw new GitInputError('Too many files were selected.');
  }
  const paths = new Set<string>();
  for (const raw of rawPaths) {
    if (typeof raw !== 'string' || !isValidTandemFilePath(raw)) {
      throw new GitInputError('Invalid file path');
    }
    paths.add(raw);
  }
  return { all: false, paths: Array.from(paths) };
}

function parseBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  if (value === undefined || value === null || value === '') return fallback;
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isInteger(numeric) || numeric < min || numeric > max) {
    throw new GitInputError(`Invalid ${label}`);
  }
  return numeric;
}

function validateCommitMessage(value: unknown): string {
  if (typeof value !== 'string') {
    throw new GitInputError('Enter a commit message');
  }
  const message = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (message.length === 0) {
    throw new GitInputError('Enter a commit message');
  }
  if (message.length > 2000) {
    throw new GitInputError('Commit message must be 2000 characters or fewer');
  }
  for (const ch of message) {
    const code = ch.charCodeAt(0);
    if (code === 0 || code === 0x7f || (code < 0x20 && ch !== '\n' && ch !== '\t')) {
      throw new GitInputError('Commit message has invalid characters');
    }
  }
  return message;
}

function sanitizeAuthorName(value: string | undefined, fallback: string): string {
  const cleaned = (value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeAuthorEmail(value: string | undefined, fallback: string): string {
  const candidate = (value ?? '').trim().slice(0, 200);
  if (/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(candidate)) {
    return candidate;
  }
  return fallback;
}

export class GitWorkflowService {
  private readonly store: GitRepositoryStore;
  private readonly connections: GitConnectionStore;
  private readonly access: RepositoryAuthorization;
  private readonly workspace: WorkspaceGateway;
  private readonly staging: GitStagingStore;

  constructor(options: GitWorkflowServiceOptions) {
    this.store = options.store;
    this.connections = options.connections;
    this.access = options.access;
    this.workspace = options.workspace;
    this.staging = options.staging;
  }

  async getChanges(actor: GitActor): Promise<ChangesResult> {
    await this.access.requireRead(actor);
    const token = this.requireToken(actor);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const state = await this.resolveSelectedBranch(context, connection);
      const baseline = await this.readBaseline(context, state.headSha);
      const workspace = await this.readWorkspace(actor.projectId, token);
      const entries = await this.staging.getBranch(actor.projectId, state.branch);
      const stagedTree = applyStagedEntries(baseline.shas, entries);
      return this.buildResult(
        connection,
        state,
        baseline.shas,
        stagedTree,
        workspace.shas,
      );
    });
  }

  async stage(actor: GitActor, input: StagingInput): Promise<ChangesResult> {
    await this.access.requireWrite(actor);
    const token = this.requireToken(actor);
    const parsed = parseStagingInput(input);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const state = await this.resolveSelectedBranch(context, connection);
      const baseline = await this.readBaseline(context, state.headSha);
      const workspace = await this.readWorkspace(actor.projectId, token);
      const entries = await this.staging.getBranch(actor.projectId, state.branch);
      const nextEntries = new Map(entries);

      if (parsed.all) {
        const allPaths = new Set<string>([
          ...baseline.shas.keys(),
          ...workspace.shas.keys(),
          ...entries.keys(),
        ]);
        for (const filePath of Array.from(allPaths).sort()) {
          const next = await this.computeStagedEntry(
            context,
            filePath,
            baseline.shas,
            workspace,
            entries.get(filePath),
          );
          if (next) nextEntries.set(filePath, next);
          else nextEntries.delete(filePath);
        }
      } else {
        for (const filePath of parsed.paths) {
          if (!workspace.shas.has(filePath) && !baseline.shas.has(filePath) && !entries.has(filePath)) {
            throw new GitInputError(`This file does not exist in the workspace or branch: ${filePath}`);
          }
          const next = await this.computeStagedEntry(
            context,
            filePath,
            baseline.shas,
            workspace,
            entries.get(filePath),
          );
          if (next) nextEntries.set(filePath, next);
          else nextEntries.delete(filePath);
        }
      }

      await this.staging.setBranch(actor.projectId, state.branch, nextEntries);
      const stagedTree = applyStagedEntries(baseline.shas, nextEntries);
      return this.buildResult(connection, state, baseline.shas, stagedTree, workspace.shas);
    });
  }

  async unstage(actor: GitActor, input: StagingInput): Promise<ChangesResult> {
    await this.access.requireWrite(actor);
    const token = this.requireToken(actor);
    const parsed = parseStagingInput(input);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const state = await this.resolveSelectedBranch(context, connection);
      const baseline = await this.readBaseline(context, state.headSha);
      const workspace = await this.readWorkspace(actor.projectId, token);
      const entries = await this.staging.getBranch(actor.projectId, state.branch);
      const nextEntries = new Map(entries);

      if (parsed.all) {
        nextEntries.clear();
      } else {
        for (const filePath of parsed.paths) {
          if (!nextEntries.has(filePath)) {
            throw new GitInputError(`This file is not staged: ${filePath}`);
          }
          nextEntries.delete(filePath);
        }
      }

      await this.staging.setBranch(actor.projectId, state.branch, nextEntries);
      const stagedTree = applyStagedEntries(baseline.shas, nextEntries);
      return this.buildResult(connection, state, baseline.shas, stagedTree, workspace.shas);
    });
  }

  async commit(
    actor: GitActor,
    input: { message?: unknown; expectedHeadSha?: unknown } = {},
  ): Promise<CommitResult> {
    await this.access.requireWrite(actor);
    const token = this.requireToken(actor);
    const message = validateCommitMessage(input?.message);
    let expectedHeadSha: string | null = null;
    if (input?.expectedHeadSha !== undefined && input.expectedHeadSha !== null && input.expectedHeadSha !== '') {
      if (typeof input.expectedHeadSha !== 'string' || !/^[0-9a-f]{40}$/i.test(input.expectedHeadSha)) {
        throw new GitInputError('Invalid expected head commit');
      }
      expectedHeadSha = input.expectedHeadSha.toLowerCase();
    }
    const author = await this.resolveAuthor(actor, token);

    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const state = await this.resolveSelectedBranch(context, connection);
      const currentHead = state.headSha ?? '';
      if (expectedHeadSha !== null && expectedHeadSha !== currentHead.toLowerCase()) {
        throw new BranchRefConflictError(
          'The branch changed after the changes were loaded. Refresh and try again.',
        );
      }

      const baseline = await this.readBaseline(context, state.headSha);
      const entries = await this.staging.getBranch(actor.projectId, state.branch);
      const stagedTree = applyStagedEntries(baseline.shas, entries);
      const stagedChanges = diffTrees(baseline.shas, stagedTree);
      if (stagedChanges.length === 0) {
        throw new NoStagedChangesError('There are no staged changes to commit. Stage files first.');
      }

      const tempRoot = path.join(context.root, '.tmp');
      await fs.mkdir(tempRoot, { recursive: true });
      const tempDirectory = await fs.mkdtemp(path.join(tempRoot, 'commit-'));
      const indexFile = path.join(tempDirectory, 'index');
      const messageFile = path.join(tempDirectory, 'message.txt');

      try {
        // A temporary work tree lets update-index run in the bare repository.
        // The index and the work tree are throwaway; nothing outside them changes.
        const env = { GIT_INDEX_FILE: indexFile, GIT_WORK_TREE: tempDirectory };
        if (state.headSha) {
          await context.git(['read-tree', state.headSha], { env });
        } else {
          await context.git(['read-tree', '--empty'], { env });
        }

        for (const entry of Array.from(entries.values()).sort((a, b) =>
          a.path.localeCompare(b.path),
        )) {
          if (!isValidTandemFilePath(entry.path)) {
            throw new CommitFailedError('A staged path is invalid. Nothing was changed.');
          }
          if ('deleted' in entry) {
            await context.git(['update-index', '--force-remove', '--', entry.path], { env });
          } else {
            if (!shaPattern.test(entry.blobSha)) {
              throw new CommitFailedError('A staged snapshot is invalid. Stage the files again.');
            }
            try {
              await context.git(['cat-file', '-e', `${entry.blobSha}^{blob}`]);
            } catch {
              throw new CommitFailedError(
                'A staged file snapshot is missing. Stage the files again.',
              );
            }
            await context.git(
              ['update-index', '--add', '--cacheinfo', `100644,${entry.blobSha},${entry.path}`],
              { env },
            );
          }
        }

        const treeSha = (await context.git(['write-tree'], { env })).stdout.trim();
        if (!shaPattern.test(treeSha)) {
          throw new CommitFailedError('The commit tree could not be created. Nothing was changed.');
        }
        const parentTree = state.headSha
          ? (await context.git(['rev-parse', `${state.headSha}^{tree}`])).stdout.trim()
          : '';
        if (parentTree === treeSha) {
          throw new NoStagedChangesError('There are no staged changes to commit. Stage files first.');
        }

        await fs.writeFile(messageFile, message, 'utf8');
        const commitArgs = [
          '-c',
          `user.name=${author.name}`,
          '-c',
          `user.email=${author.email}`,
          'commit-tree',
          treeSha,
        ];
        if (state.headSha) commitArgs.push('-p', state.headSha);
        commitArgs.push('-F', messageFile);

        let newSha: string;
        try {
          newSha = (await context.git(commitArgs)).stdout.trim();
        } catch (error) {
          if (error instanceof GitCommandError) {
            throw new CommitFailedError('The commit could not be created. Nothing was changed.');
          }
          throw error;
        }
        if (!shaPattern.test(newSha)) {
          throw new CommitFailedError('The commit could not be created. Nothing was changed.');
        }

        const oldSha = state.headSha ?? zeroSha;
        try {
          await context.git(['update-ref', `refs/heads/${state.branch}`, newSha, oldSha]);
        } catch (error) {
          if (error instanceof GitCommandError) throw new BranchRefConflictError();
          throw error;
        }

        // The branch now points at the new commit. Clearing staged entries is
        // safe to retry; if it failed, the entries would be no-ops anyway.
        try {
          await this.staging.setBranch(actor.projectId, state.branch, new Map());
        } catch {
          // Ignore: the committed content now matches the staged snapshots.
        }
        if (state.currentBranch === null) {
          try {
            await this.connections.put({
              ...connection,
              currentBranch: state.branch,
              updatedAt: new Date().toISOString(),
            });
          } catch {
            // The resolver falls back to the default branch.
          }
        }

        let committedAt = new Date().toISOString();
        try {
          committedAt =
            (await context.git(['show', '-s', '--format=%cI', newSha])).stdout.trim() || committedAt;
        } catch {
          // Keep the local timestamp.
        }
        const subject = message.split('\n')[0] ?? '';
        return {
          sha: newSha,
          branch: state.branch,
          message,
          subject,
          authorName: author.name,
          authorEmail: author.email,
          committedAt,
          parentSha: state.headSha,
          treeSha,
          filesChanged: stagedChanges.length,
        };
      } catch (error) {
        if (error instanceof GitCommandError) {
          throw new CommitFailedError('The commit could not be created. Nothing was changed.');
        }
        throw error;
      } finally {
        await fs.rm(tempDirectory, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  async listHistory(
    actor: GitActor,
    input: { branch?: unknown; limit?: unknown; offset?: unknown } = {},
  ): Promise<CommitHistoryResult> {
    await this.access.requireRead(actor);
    let branchFilter: string | undefined;
    if (input?.branch !== undefined && input.branch !== null && input.branch !== '') {
      if (!isValidBranchName(input.branch)) throw new GitInputError('Invalid branch name');
      branchFilter = input.branch;
    }
    const limit = parseBoundedInt(input?.limit, 20, 1, 100, 'limit');
    const offset = parseBoundedInt(input?.offset, 0, 0, 100_000, 'offset');

    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readRefs(context);
      if (refs.length === 0) {
        if (branchFilter) {
          throw new BranchNotFoundError(`Branch "${branchFilter}" does not exist`);
        }
        return {
          branch: null,
          currentBranch: null,
          defaultBranch: connection.defaultBranch,
          headSha: null,
          commits: [],
          hasMore: false,
          limit,
          offset,
        };
      }
      const state = this.selectBranch(context, connection, refs);
      let selected: string;
      if (branchFilter) {
        if (!refs.some((ref) => ref.name === branchFilter)) {
          throw new BranchNotFoundError(`Branch "${branchFilter}" does not exist`);
        }
        selected = branchFilter;
      } else if (state.currentBranch) {
        selected = state.currentBranch;
      } else {
        throw new BranchNotFoundError('No branch is available');
      }
      const headSha = refs.find((ref) => ref.name === selected)?.commitSha ?? null;
      if (!headSha) {
        return {
          branch: selected,
          currentBranch: state.currentBranch,
          defaultBranch: connection.defaultBranch,
          headSha: null,
          commits: [],
          hasMore: false,
          limit,
          offset,
        };
      }

      let stdout: string;
      try {
        stdout = (
          await context.git([
            'log',
            `--skip=${offset}`,
            `-n${limit + 1}`,
            '--format=%H%x1f%s%x1f%an%x1f%ae%x1f%cI',
            `refs/heads/${selected}`,
          ])
        ).stdout;
      } catch (error) {
        if (error instanceof GitCommandError) {
          throw new BranchOperationError('The commit history could not be read.');
        }
        throw error;
      }

      const records = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
          const [sha, subject, authorName, authorEmail, committedAt] = line.split('\x1f');
          return {
            sha: sha ?? '',
            subject: subject ?? '',
            authorName: authorName ?? '',
            authorEmail: authorEmail ?? '',
            committedAt: committedAt ?? '',
          };
        })
        .filter((commit) => shaPattern.test(commit.sha));
      const hasMore = records.length > limit;
      return {
        branch: selected,
        currentBranch: state.currentBranch,
        defaultBranch: connection.defaultBranch,
        headSha,
        commits: records.slice(0, limit),
        hasMore,
        limit,
        offset,
      };
    });
  }

  private requireToken(actor: GitActor): string {
    if (!actor.accessToken) {
      throw new GitAuthorizationError('Access token is required');
    }
    return actor.accessToken;
  }

  private async requireConnection(projectId: string): Promise<RepositoryConnection> {
    const connection = await this.connections.get(projectId);
    if (!connection) {
      throw new RepositoryNotFoundError('This project has no connected Git repository');
    }
    return connection;
  }

  private async readRefs(context: RepositoryContext): Promise<BranchRefRecord[]> {
    const result = await context.git([
      'for-each-ref',
      '--format=%(refname:short)%09%(objectname)',
      'refs/heads',
    ]);
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const [name, commitSha] = line.split('\t');
        return { name: name ?? '', commitSha: commitSha ?? '' };
      })
      .filter((ref) => isValidBranchName(ref.name));
  }

  private selectBranch(
    context: RepositoryContext,
    connection: RepositoryConnection,
    refs: BranchRefRecord[],
  ): SelectedBranch {
    if (refs.length === 0) {
      return { branch: connection.defaultBranch, currentBranch: null, headSha: null };
    }
    const names = new Set(refs.map((ref) => ref.name));
    let current: string | null = null;
    if (connection.currentBranch && names.has(connection.currentBranch)) {
      current = connection.currentBranch;
    } else if (names.has(context.metadata.defaultBranch)) {
      current = context.metadata.defaultBranch;
    } else {
      current = refs[0]?.name ?? null;
    }
    if (!current) {
      return { branch: connection.defaultBranch, currentBranch: null, headSha: null };
    }
    const headSha = refs.find((ref) => ref.name === current)?.commitSha ?? null;
    return { branch: current, currentBranch: current, headSha };
  }

  private async resolveSelectedBranch(
    context: RepositoryContext,
    connection: RepositoryConnection,
  ): Promise<SelectedBranch> {
    const refs = await this.readRefs(context);
    return this.selectBranch(context, connection, refs);
  }

  private async readBaseline(
    context: RepositoryContext,
    headSha: string | null,
  ): Promise<{ shas: Map<string, string>; content: Map<string, string> }> {
    const shas = new Map<string, string>();
    const content = new Map<string, string>();
    if (!headSha) return { shas, content };
    if (!shaPattern.test(headSha)) {
      throw new InvalidRepositoryError('The branch commit is invalid.');
    }
    try {
      const result = await readTreeFiles(context.git, headSha, DEFAULT_IMPORT_LIMITS);
      for (const file of result.files) {
        shas.set(file.path, gitBlobSha(file.content));
        content.set(file.path, file.content);
      }
    } catch (error) {
      if (error instanceof GitCommandError) {
        throw new BranchOperationError('The branch files could not be read.');
      }
      throw error;
    }
    return { shas, content };
  }

  private async readWorkspace(projectId: string, accessToken: string): Promise<WorkspaceState> {
    const content = new Map<string, string>();
    const shas = new Map<string, string>();
    const snapshot = await this.workspace.inspectProject(projectId, accessToken);
    for (const file of snapshot.files) {
      if (!isValidTandemFilePath(file.path)) {
        throw new InvalidRepositoryError('The workspace contains an invalid file path.');
      }
      content.set(file.path, file.content);
      shas.set(file.path, gitBlobSha(file.content));
    }
    return { content, shas };
  }

  private buildResult(
    connection: RepositoryConnection,
    state: SelectedBranch,
    baselineShas: Map<string, string>,
    stagedTree: Map<string, string>,
    workspaceShas: Map<string, string>,
  ): ChangesResult {
    const staged = diffTrees(baselineShas, stagedTree);
    const unstaged = diffTrees(stagedTree, workspaceShas);
    const changedPaths = new Set<string>();
    for (const change of [...staged, ...unstaged]) {
      changedPaths.add(change.path);
      if (change.fromPath) changedPaths.add(change.fromPath);
    }
    let unchangedCount = 0;
    const allPaths = new Set<string>([...baselineShas.keys(), ...workspaceShas.keys()]);
    for (const filePath of allPaths) {
      if (changedPaths.has(filePath)) continue;
      if (
        baselineShas.get(filePath) === workspaceShas.get(filePath) &&
        stagedTree.get(filePath) === workspaceShas.get(filePath)
      ) {
        unchangedCount += 1;
      }
    }
    return {
      branch: state.branch,
      currentBranch: state.currentBranch,
      defaultBranch: connection.defaultBranch,
      headSha: state.headSha,
      clean: staged.length === 0 && unstaged.length === 0,
      unchangedCount,
      staged,
      unstaged,
    };
  }

  private async computeStagedEntry(
    context: RepositoryContext,
    filePath: string,
    baselineShas: Map<string, string>,
    workspace: WorkspaceState,
    existing: StagedEntry | undefined,
  ): Promise<StagedEntry | null> {
    const workspaceSha = workspace.shas.get(filePath);
    const baseSha = baselineShas.get(filePath);
    if (workspaceSha === undefined) {
      if (baseSha !== undefined) return { path: filePath, deleted: true };
      return null;
    }
    if (baseSha === workspaceSha) return null;
    const content = workspace.content.get(filePath) ?? '';
    const blobSha = await this.writeBlob(context, content);
    if (blobSha !== workspaceSha) {
      throw new StagingError('The file snapshot could not be stored.');
    }
    if (existing && !('deleted' in existing) && existing.blobSha === blobSha) {
      return existing;
    }
    return { path: filePath, blobSha };
  }

  private async writeBlob(context: RepositoryContext, content: string): Promise<string> {
    const tempRoot = path.join(context.root, '.tmp');
    await fs.mkdir(tempRoot, { recursive: true });
    const tempDirectory = await fs.mkdtemp(path.join(tempRoot, 'stage-'));
    const filePath = path.join(tempDirectory, 'blob');
    try {
      await fs.writeFile(filePath, content, 'utf8');
      const result = await context.git(['hash-object', '-w', '--no-filters', filePath]);
      const sha = result.stdout.trim();
      if (!shaPattern.test(sha)) {
        throw new StagingError('The file snapshot could not be stored.');
      }
      return sha;
    } catch (error) {
      if (error instanceof GitCommandError) {
        throw new StagingError('The file snapshot could not be stored.');
      }
      throw error;
    } finally {
      await fs.rm(tempDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async resolveAuthor(
    actor: GitActor,
    accessToken: string,
  ): Promise<{ name: string; email: string }> {
    const userId = actor.jwt.userId;
    const fallbackEmail = `${userId}@users.tandem.local`;
    let identity: { name?: string; email?: string } | null = null;
    if (this.workspace.resolveUserIdentity) {
      try {
        identity = await this.workspace.resolveUserIdentity(userId, accessToken);
      } catch {
        identity = null;
      }
    }
    return {
      name: sanitizeAuthorName(identity?.name, 'Tandem user'),
      email: sanitizeAuthorEmail(identity?.email, fallbackEmail),
    };
  }
}

export type { WorkspaceChange };
