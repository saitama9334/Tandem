import type { GitConnectionStore } from './connections.js';
import {
  BranchExistsError,
  BranchNotFoundError,
  BranchOperationError,
  BranchProtectedError,
  BranchSwitchConflictError,
  GitAuthorizationError,
  GitCommandError,
  GitInputError,
  RepositoryConflictError,
  RepositoryEmptyError,
  RepositoryNotFoundError,
  WorkspaceSyncError,
  type BranchSwitchConflict,
} from './errors.js';
import { isValidBranchName } from './paths.js';
import type { GitRepositoryStore, RepositoryContext } from './repositoryStore.js';
import type { GitActor, RepositoryAuthorization } from './service.js';
import type { GitStagingStore } from './stagingStore.js';
import { DEFAULT_IMPORT_LIMITS, readTreeFiles, type TreeFile } from './treeFiles.js';
import type {
  BranchListResult,
  BranchSummary,
  BranchSwitchResult,
  RepositoryConnection,
} from './types.js';
import type {
  WorkspaceFileState,
  WorkspaceFolderState,
  WorkspaceGateway,
  WorkspaceSnapshot,
} from './workspaceGateway.js';

/**
 * Local Git branch management for Phase 12.3.
 *
 * Branches live in the project's bare repository. The workspace is the working
 * copy of the current branch. Switching branches synchronizes the workspace
 * before the current branch changes, blocks if local changes would be lost,
 * and rolls workspace edits back if synchronization fails.
 */

export interface GitBranchServiceOptions {
  store: GitRepositoryStore;
  connections: GitConnectionStore;
  access: RepositoryAuthorization;
  workspace: WorkspaceGateway;
  staging?: GitStagingStore;
}

interface BranchRefRecord {
  readonly name: string;
  readonly commitSha: string;
}

interface SwitchPlan {
  readonly conflicts: BranchSwitchConflict[];
  readonly desired: Map<string, string>;
  readonly deletes: WorkspaceFileState[];
  readonly updates: Array<{ file: WorkspaceFileState; content: string }>;
  readonly creates: Array<{ path: string; content: string }>;
  readonly foldersToDelete: WorkspaceFolderState[];
  readonly preservedChanges: number;
}

type RollbackOp =
  | { kind: 'deleteFile'; fileId: string }
  | { kind: 'saveFile'; fileId: string; path: string; content: string; expectedRevision: number }
  | { kind: 'createFile'; path: string; content: string }
  | { kind: 'createFolder'; path: string };

function validateBranchName(value: unknown): string {
  if (typeof value !== 'string' || !isValidBranchName(value)) {
    throw new GitInputError('Invalid branch name');
  }
  return value;
}

function pathDepth(value: string): number {
  return value.split('/').length;
}

/** All ancestor folder paths for a set of file paths. */
function ancestorFolders(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const filePath of paths) {
    const segments = filePath.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      folders.add(segments.slice(0, i).join('/'));
    }
  }
  return folders;
}

function conflictReason(
  base: string | undefined,
  target: string | undefined,
  workspace: WorkspaceFileState | undefined,
): string {
  if (workspace === undefined) {
    return 'You deleted this file in the workspace, but the target branch has a different version of it.';
  }
  if (target === undefined) {
    return 'You changed this file in the workspace, but the target branch deletes it.';
  }
  if (base === undefined) {
    return 'You added this file in the workspace, and the target branch adds a different version of it.';
  }
  return 'You changed this file in the workspace, and the target branch also changes it.';
}

/**
 * Build the workspace change plan and find paths where switching would lose
 * uncommitted workspace changes.
 */
export function planBranchSwitch(
  baselineFiles: TreeFile[],
  targetFiles: TreeFile[],
  snapshot: WorkspaceSnapshot,
  stagedPaths: ReadonlySet<string> = new Set(),
): SwitchPlan {
  const baseline = new Map(baselineFiles.map((file) => [file.path, file.content]));
  const target = new Map(targetFiles.map((file) => [file.path, file.content]));
  const workspaceFiles = new Map(snapshot.files.map((file) => [file.path, file]));

  const allPaths = new Set<string>([
    ...baseline.keys(),
    ...target.keys(),
    ...workspaceFiles.keys(),
  ]);

  const conflicts: BranchSwitchConflict[] = [];
  const desired = new Map<string, string>();
  let preservedChanges = 0;

  for (const filePath of Array.from(allPaths).sort()) {
    const base = baseline.get(filePath);
    const next = target.get(filePath);
    const current = workspaceFiles.get(filePath);
    const currentContent = current?.content;

    const dirty =
      base === undefined
        ? current !== undefined
        : current === undefined || currentContent !== base;
    const branchChanged = base !== next;

    if (dirty && branchChanged) {
      // A staged path has its own snapshot in the source branch's staging
      // state, so switching branches does not lose that change. Apply the
      // target version to the workspace and keep the staged snapshot.
      if (stagedPaths.has(filePath)) {
        if (next !== undefined) desired.set(filePath, next);
        continue;
      }
      const matchesTarget =
        current === undefined
          ? next === undefined
          : next !== undefined && currentContent === next;
      if (!matchesTarget) {
        conflicts.push({ path: filePath, reason: conflictReason(base, next, current) });
        continue;
      }
      if (current !== undefined) desired.set(filePath, current.content);
      continue;
    }

    if (dirty) {
      // Preserve uncommitted local changes on paths the target branch does not touch.
      preservedChanges += 1;
      if (current !== undefined) desired.set(filePath, current.content);
      continue;
    }

    if (next !== undefined) desired.set(filePath, next);
  }

  const deletes: WorkspaceFileState[] = [];
  const updates: Array<{ file: WorkspaceFileState; content: string }> = [];
  const creates: Array<{ path: string; content: string }> = [];

  if (conflicts.length === 0) {
    for (const file of snapshot.files) {
      if (!desired.has(file.path)) {
        deletes.push(file);
      } else {
        const content = desired.get(file.path);
        if (content !== undefined && content !== file.content) {
          updates.push({ file, content });
        }
      }
    }
    for (const [filePath, content] of desired) {
      if (!workspaceFiles.has(filePath)) creates.push({ path: filePath, content });
    }
    deletes.sort((a, b) => a.path.localeCompare(b.path));
    updates.sort((a, b) => a.file.path.localeCompare(b.file.path));
    creates.sort((a, b) => a.path.localeCompare(b.path));
  }

  // Remove folders that only held files deleted by this switch. User folders
  // that are still needed, or that hold other files or folders, stay.
  const foldersToDelete: WorkspaceFolderState[] = [];
  if (conflicts.length === 0 && snapshot.folderEntries && snapshot.folderEntries.length > 0) {
    const desiredAncestors = ancestorFolders(desired.keys());
    const candidateAncestors = ancestorFolders(deletes.map((file) => file.path));
    const candidates = snapshot.folderEntries.filter(
      (folder) => candidateAncestors.has(folder.path) && !desiredAncestors.has(folder.path),
    );
    const candidatePaths = new Set(candidates.map((folder) => folder.path));
    const deletable = candidates.filter((folder) => {
      for (const other of snapshot.folderEntries ?? []) {
        if (other.path === folder.path) continue;
        if (!other.path.startsWith(`${folder.path}/`)) continue;
        if (!candidatePaths.has(other.path)) return false;
      }
      return true;
    });
    deletable.sort(
      (a, b) => pathDepth(b.path) - pathDepth(a.path) || b.path.localeCompare(a.path),
    );
    foldersToDelete.push(...deletable);
  }

  return { conflicts, desired, deletes, updates, creates, foldersToDelete, preservedChanges };
}

export class GitBranchService {
  private readonly store: GitRepositoryStore;
  private readonly connections: GitConnectionStore;
  private readonly access: RepositoryAuthorization;
  private readonly workspace: WorkspaceGateway;
  private readonly staging: GitStagingStore | undefined;

  constructor(options: GitBranchServiceOptions) {
    this.store = options.store;
    this.connections = options.connections;
    this.access = options.access;
    this.workspace = options.workspace;
    this.staging = options.staging;
  }

  async listBranches(actor: GitActor): Promise<BranchListResult> {
    await this.access.requireRead(actor);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readBranchRefs(context);
      const currentBranch = this.resolveCurrentBranch(context, connection, refs);
      return this.buildList(context, refs, currentBranch);
    });
  }

  async getCurrentBranch(
    actor: GitActor,
  ): Promise<{ currentBranch: string | null; defaultBranch: string }> {
    await this.access.requireRead(actor);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readBranchRefs(context);
      return {
        currentBranch: this.resolveCurrentBranch(context, connection, refs),
        defaultBranch: context.metadata.defaultBranch,
      };
    });
  }

  async createBranch(
    actor: GitActor,
    input: { name?: unknown },
  ): Promise<BranchListResult> {
    await this.access.requireWrite(actor);
    const name = validateBranchName(input?.name);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readBranchRefs(context);
      if (refs.length === 0) {
        throw new RepositoryEmptyError(
          'This repository has no commits yet. A branch cannot be created until there is a commit.',
        );
      }
      const current = this.resolveCurrentBranch(context, connection, refs);
      if (!current) throw new RepositoryEmptyError();
      const conflict = this.findConflictingBranch(refs, name, null);
      if (conflict) {
        throw new BranchExistsError(
          conflict.toLowerCase() === name.toLowerCase()
            ? `A branch named "${conflict}" already exists`
            : `The branch name conflicts with the existing branch "${conflict}"`,
        );
      }
      const sha = await this.revParse(context, `refs/heads/${current}`);
      if (!sha) throw new BranchOperationError('The current branch could not be read.');
      await this.runGit(
        context,
        ['update-ref', `refs/heads/${name}`, sha],
        'The branch could not be created.',
      );
      const updatedRefs = [...refs, { name, commitSha: sha }].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      return this.buildList(context, updatedRefs, current);
    });
  }

  async renameBranch(
    actor: GitActor,
    input: { name?: unknown; newName?: unknown },
  ): Promise<BranchListResult> {
    await this.access.requireWrite(actor);
    const name = validateBranchName(input?.name);
    const newName = validateBranchName(input?.newName);
    if (name === newName) {
      throw new GitInputError('The new branch name must be different from the current name');
    }
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readBranchRefs(context);
      const target = refs.find((ref) => ref.name === name);
      if (!target) throw new BranchNotFoundError(`Branch "${name}" does not exist`);
      if (target.name === context.metadata.defaultBranch) {
        throw new BranchProtectedError('The default branch cannot be renamed.');
      }
      const conflict = this.findConflictingBranch(refs, newName, name);
      if (conflict) {
        throw new BranchExistsError(
          conflict.toLowerCase() === newName.toLowerCase()
            ? `A branch named "${conflict}" already exists`
            : `The branch name conflicts with the existing branch "${conflict}"`,
        );
      }
      const current = this.resolveCurrentBranch(context, connection, refs);
      await this.runGit(
        context,
        ['branch', '-m', name, newName],
        'The branch could not be renamed.',
      );

      const wasCurrent = current === name;
      if (wasCurrent) {
        try {
          await this.connections.put({
            ...connection,
            currentBranch: newName,
            updatedAt: new Date().toISOString(),
          });
        } catch (error) {
          // Keep Git and connection metadata consistent if the metadata write fails.
          await context
            .git(['branch', '-m', newName, name])
            .catch(() => undefined);
          throw error;
        }
      }

      if (this.staging) {
        try {
          await this.staging.renameBranch(context.projectId, name, newName);
        } catch {
          // Branch rename succeeded; staging state is best effort.
        }
      }

      const updatedRefs = refs
        .map((ref) => (ref.name === name ? { ...ref, name: newName } : ref))
        .sort((a, b) => a.name.localeCompare(b.name));
      return this.buildList(
        context,
        updatedRefs,
        wasCurrent ? newName : current,
      );
    });
  }

  async deleteBranch(
    actor: GitActor,
    input: { name?: unknown },
  ): Promise<BranchListResult> {
    await this.access.requireWrite(actor);
    const name = validateBranchName(input?.name);
    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readBranchRefs(context);
      const target = refs.find((ref) => ref.name === name);
      if (!target) throw new BranchNotFoundError(`Branch "${name}" does not exist`);
      if (target.name === context.metadata.defaultBranch) {
        throw new BranchProtectedError('The default branch cannot be deleted.');
      }
      const current = this.resolveCurrentBranch(context, connection, refs);
      if (current === name) {
        throw new BranchProtectedError(
          'The current branch cannot be deleted. Switch to another branch first.',
          'branch_checked_out',
        );
      }
      await this.runGit(
        context,
        ['update-ref', '-d', `refs/heads/${name}`],
        'The branch could not be deleted.',
      );
      if (this.staging) {
        try {
          await this.staging.deleteBranch(context.projectId, name);
        } catch {
          // Branch delete succeeded; staging state is best effort.
        }
      }
      return this.buildList(
        context,
        refs.filter((ref) => ref.name !== name),
        current,
      );
    });
  }

  async switchBranch(
    actor: GitActor,
    input: { name?: unknown },
  ): Promise<BranchSwitchResult> {
    await this.access.requireWrite(actor);
    const name = validateBranchName(input?.name);
    if (!actor.accessToken) {
      throw new GitAuthorizationError('Access token is required');
    }
    const accessToken = actor.accessToken;
    const projectId = actor.projectId;

    return this.store.withRepository(projectId, async (context) => {
      const connection = await this.requireConnection(projectId);
      const refs = await this.readBranchRefs(context);
      if (refs.length === 0) {
        throw new RepositoryEmptyError(
          'This repository has no commits yet. There are no branches to switch to.',
        );
      }
      const target = refs.find((ref) => ref.name === name);
      if (!target) throw new BranchNotFoundError(`Branch "${name}" does not exist`);
      const current = this.resolveCurrentBranch(context, connection, refs);
      if (!current) throw new RepositoryEmptyError();

      if (current === name) {
        return {
          ...this.buildList(context, refs, current),
          previousBranch: current,
          switched: false,
          workspaceChanges: { added: 0, updated: 0, deleted: 0, foldersDeleted: 0 },
          preservedChanges: 0,
        };
      }

      const baselineFiles = await this.readBranchFiles(context, current, 'current');
      const targetFiles = await this.readBranchFiles(context, name, 'target');
      const snapshot = await this.workspace.inspectProject(projectId, accessToken);
      let stagedPaths = new Set<string>();
      if (this.staging) {
        try {
          stagedPaths = new Set(Array.from((await this.staging.getBranch(projectId, current)).keys()));
        } catch {
          stagedPaths = new Set<string>();
        }
      }
      const plan = planBranchSwitch(baselineFiles, targetFiles, snapshot, stagedPaths);

      if (plan.conflicts.length > 0) {
        throw new BranchSwitchConflictError(
          `Switching to "${name}" would overwrite uncommitted workspace changes. Save, discard, or resolve them first.`,
          plan.conflicts,
        );
      }

      const rollback: RollbackOp[] = [];
      let added = 0;
      let updated = 0;
      let deleted = 0;
      let foldersDeleted = 0;

      try {
        for (const file of plan.deletes) {
          await this.workspace.deleteFile(file.id, accessToken);
          rollback.push({ kind: 'createFile', path: file.path, content: file.content });
          deleted += 1;
        }
        for (const change of plan.updates) {
          const saved = await this.workspace.saveFile(
            change.file.id,
            change.file.path,
            change.content,
            change.file.revision,
            accessToken,
          );
          rollback.push({
            kind: 'saveFile',
            fileId: change.file.id,
            path: change.file.path,
            content: change.file.content,
            expectedRevision: saved.revision,
          });
          updated += 1;
        }
        for (const create of plan.creates) {
          const made = await this.workspace.createFile(
            projectId,
            create.path,
            create.content,
            accessToken,
          );
          rollback.push({ kind: 'deleteFile', fileId: made.id });
          added += 1;
        }
        for (const folder of plan.foldersToDelete) {
          await this.workspace.deleteFolder(folder.id, accessToken);
          rollback.push({ kind: 'createFolder', path: folder.path });
          foldersDeleted += 1;
        }

        await this.connections.put({
          ...connection,
          currentBranch: name,
          updatedAt: new Date().toISOString(),
        });
      } catch (error) {
        const failures = await this.rollbackWorkspace(rollback, projectId, accessToken);
        // The current branch was not changed on success only; make sure the
        // stored connection still points at the original branch.
        await this.connections.put(connection).catch(() => undefined);

        if (failures > 0) {
          throw new WorkspaceSyncError(
            'The branch switch failed and the workspace could not be fully restored. Check your files and try again.',
          );
        }
        if (error instanceof GitAuthorizationError || error instanceof RepositoryConflictError) {
          throw error;
        }
        throw new WorkspaceSyncError('The branch could not be switched. Your workspace was restored.');
      }

      return {
        ...this.buildList(context, refs, name),
        previousBranch: current,
        switched: true,
        workspaceChanges: { added, updated, deleted, foldersDeleted },
        preservedChanges: plan.preservedChanges,
      };
    });
  }

  private async requireConnection(projectId: string): Promise<RepositoryConnection> {
    const connection = await this.connections.get(projectId);
    if (!connection) {
      throw new RepositoryNotFoundError('This project has no connected Git repository');
    }
    return connection;
  }

  private resolveCurrentBranch(
    context: RepositoryContext,
    connection: RepositoryConnection,
    refs: BranchRefRecord[],
  ): string | null {
    if (refs.length === 0) return null;
    const names = new Set(refs.map((ref) => ref.name));
    if (connection.currentBranch && names.has(connection.currentBranch)) {
      return connection.currentBranch;
    }
    if (names.has(context.metadata.defaultBranch)) return context.metadata.defaultBranch;
    return refs[0]?.name ?? null;
  }

  private buildList(
    context: RepositoryContext,
    refs: BranchRefRecord[],
    currentBranch: string | null,
  ): BranchListResult {
    const branches: BranchSummary[] = refs.map((ref) => ({
      name: ref.name,
      commitSha: ref.commitSha,
      isDefault: ref.name === context.metadata.defaultBranch,
      isCurrent: ref.name === currentBranch,
    }));
    return {
      defaultBranch: context.metadata.defaultBranch,
      currentBranch,
      branches,
    };
  }

  private findConflictingBranch(
    refs: BranchRefRecord[],
    name: string,
    ignoreName: string | null,
  ): string | null {
    const lower = name.toLowerCase();
    for (const ref of refs) {
      if (ignoreName !== null && ref.name === ignoreName) continue;
      const existing = ref.name.toLowerCase();
      if (
        existing === lower ||
        existing.startsWith(`${lower}/`) ||
        lower.startsWith(`${existing}/`)
      ) {
        return ref.name;
      }
    }
    return null;
  }

  private async readBranchRefs(context: RepositoryContext): Promise<BranchRefRecord[]> {
    const result = await this.runGit(
      context,
      ['for-each-ref', '--format=%(refname:short)%09%(objectname)', 'refs/heads'],
      'The branches could not be read.',
    );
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

  private async readBranchFiles(
    context: RepositoryContext,
    branch: string,
    label: 'current' | 'target',
  ): Promise<TreeFile[]> {
    try {
      const result = await readTreeFiles(
        context.git,
        `refs/heads/${branch}`,
        DEFAULT_IMPORT_LIMITS,
      );
      return result.files;
    } catch (error) {
      if (error instanceof GitCommandError) {
        throw new BranchOperationError(`The ${label} branch files could not be read.`);
      }
      throw error;
    }
  }

  private async revParse(context: RepositoryContext, ref: string): Promise<string | null> {
    try {
      const { stdout } = await context.git(['rev-parse', '--verify', '--quiet', ref]);
      const sha = stdout.trim();
      return sha.length > 0 ? sha : null;
    } catch {
      return null;
    }
  }

  private async runGit(
    context: RepositoryContext,
    args: string[],
    failureMessage: string,
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      return await context.git(args);
    } catch (error) {
      if (error instanceof GitCommandError) {
        throw new BranchOperationError(failureMessage);
      }
      throw error;
    }
  }

  private async rollbackWorkspace(
    rollback: RollbackOp[],
    projectId: string,
    accessToken: string,
  ): Promise<number> {
    let failures = 0;
    for (const op of [...rollback].reverse()) {
      try {
        if (op.kind === 'deleteFile') {
          await this.workspace.deleteFile(op.fileId, accessToken);
        } else if (op.kind === 'saveFile') {
          await this.workspace.saveFile(
            op.fileId,
            op.path,
            op.content,
            op.expectedRevision,
            accessToken,
          );
        } else if (op.kind === 'createFile') {
          await this.workspace.createFile(projectId, op.path, op.content, accessToken);
        } else {
          await this.workspace.createFolder(projectId, op.path, accessToken);
        }
      } catch {
        failures += 1;
      }
    }
    return failures;
  }
}
