import type { VerifiedJwt } from '../auth.js';
import type { GitConnectionStore } from './connections.js';
import {
  GitAuthorizationError,
  GitInputError,
  RepositoryConflictError,
  RepositoryExistsError,
} from './errors.js';
import type { GitImportEngine } from './importEngine.js';
import { isUuid } from './paths.js';
import type { GitRepositoryStore } from './repositoryStore.js';
import type { RepositoryAuthorization, GitActor } from './service.js';
import type {
  RemoteRepositoryPreview,
  RepositoryConnection,
  RepositoryMetadata,
} from './types.js';
import type { WorkspaceGateway, WorkspaceSnapshot } from './workspaceGateway.js';

/**
 * Repository connection service for Phase 12.2.
 *
 * Coordinator between the provider-independent Git storage, the import engine,
 * connection metadata and the Tandem project workspace. It adds the two
 * connection flows:
 *   - inspect + import into a newly created project
 *   - inspect + connect an existing project (no overwrite on conflict)
 *
 * Ongoing synchronization is out of scope for this phase.
 */

export interface RepositoryConnectionServiceOptions {
  store: GitRepositoryStore;
  connections: GitConnectionStore;
  access: RepositoryAuthorization;
  engine: GitImportEngine;
  workspace: WorkspaceGateway;
}

export interface ImportRepositoryInput {
  remoteUrl: string;
  replaceStarterReadme?: boolean;
  provider?: string;
  providerMetadata?: Record<string, unknown>;
  authToken?: string;
}

export interface InspectRepositoryResult extends RemoteRepositoryPreview {
  conflicts: string[];
  starterReadmeWillBeReplaced: boolean;
}

export interface RepositoryImportResult {
  connection: RepositoryConnection;
  repository: RepositoryMetadata;
  importedFiles: number;
  branches: string[];
  defaultBranch: string;
  isEmpty: boolean;
  commitCount: number;
  initialVersionId: string | null;
  warnings: string[];
  replacedStarterReadme: boolean;
}

function isStarterProject(snapshot: WorkspaceSnapshot): boolean {
  return (
    snapshot.files.length === 1 &&
    snapshot.files[0].path === 'README.md' &&
    snapshot.folders.length === 0 &&
    !snapshot.hasVersions
  );
}

/**
 * Find paths where imported files would collide with existing project content.
 * Detects exact file/folder collisions and file-versus-folder conflicts.
 */
export function computeWorkspaceConflicts(
  snapshot: WorkspaceSnapshot,
  incomingPaths: string[],
): string[] {
  const existingFiles = new Set(snapshot.files.map((file) => file.path));
  const existingFolders = new Set(snapshot.folders);
  const conflicts = new Set<string>();

  for (const incoming of incomingPaths) {
    if (existingFiles.has(incoming) || existingFolders.has(incoming)) {
      conflicts.add(incoming);
    }
    const segments = incoming.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      const ancestor = segments.slice(0, i).join('/');
      if (existingFiles.has(ancestor)) conflicts.add(ancestor);
    }
  }

  return Array.from(conflicts).sort();
}

export class RepositoryConnectionService {
  private readonly store: GitRepositoryStore;
  private readonly connections: GitConnectionStore;
  private readonly access: RepositoryAuthorization;
  private readonly engine: GitImportEngine;
  private readonly workspace: WorkspaceGateway;

  constructor(options: RepositoryConnectionServiceOptions) {
    this.store = options.store;
    this.connections = options.connections;
    this.access = options.access;
    this.engine = options.engine;
    this.workspace = options.workspace;
  }

  /**
   * Inspect a remote repository. Any signed-in user may inspect. When
   * projectId is supplied, membership is checked and conflicts are reported.
   */
  async inspectRemote(
    jwt: VerifiedJwt,
    accessToken: string | undefined,
    remoteUrl: string,
    projectId?: string,
    authToken?: string,
  ): Promise<InspectRepositoryResult> {
    const preview = await this.engine.inspect(remoteUrl, authToken);
    let conflicts: string[] = [];
    let starterReadmeWillBeReplaced = false;

    if (projectId !== undefined && projectId !== '') {
      if (!isUuid(projectId)) throw new GitInputError('Invalid project id');
      if (!accessToken) {
        throw new GitAuthorizationError('Access token is required');
      }
      await this.access.requireRead({ jwt, projectId, accessToken });
      const snapshot = await this.workspace.inspectProject(projectId, accessToken);
      conflicts = computeWorkspaceConflicts(
        snapshot,
        preview.files.map((file) => file.path),
      );
      starterReadmeWillBeReplaced =
        isStarterProject(snapshot) &&
        conflicts.length === 1 &&
        conflicts[0] === 'README.md';
    }

    return { ...preview, conflicts, starterReadmeWillBeReplaced };
  }

  async getConnection(actor: GitActor): Promise<RepositoryConnection | null> {
    await this.access.requireRead(actor);
    return this.connections.get(actor.projectId);
  }

  /**
   * Import a remote repository into the actor's project.
   *
   * Existing project content is never overwritten. The only exception is an
   * explicit `replaceStarterReadme` for a brand-new starter project whose only
   * file is the untouched starter README.
   */
  async importRepository(
    actor: GitActor,
    input: ImportRepositoryInput,
  ): Promise<RepositoryImportResult> {
    await this.access.requireManage(actor);
    if (!isUuid(actor.projectId)) throw new GitInputError('Invalid project id');
    if (!actor.accessToken) {
      throw new GitAuthorizationError('Access token is required');
    }
    const projectId = actor.projectId;
    const accessToken = actor.accessToken;

    if ((await this.connections.get(projectId)) !== null || (await this.store.exists(projectId))) {
      throw new RepositoryExistsError('This project is already connected to a repository');
    }

    const snapshot = await this.workspace.inspectProject(projectId, accessToken);
    const prepared = await this.engine.prepare(input.remoteUrl, input.authToken);

    try {
      const preview = prepared.preview;
      const conflicts = computeWorkspaceConflicts(
        snapshot,
        preview.files.map((file) => file.path),
      );
      const starter = isStarterProject(snapshot);
      let replacingStarterReadme = false;

      if (conflicts.length > 0) {
        if (
          input.replaceStarterReadme === true &&
          starter &&
          conflicts.length === 1 &&
          conflicts[0] === 'README.md'
        ) {
          replacingStarterReadme = true;
        } else {
          throw new RepositoryConflictError(
            'The repository conflicts with existing project files.',
            conflicts,
          );
        }
      }

      // Adopt the validated staging clone into the project's repository slot.
      const repository = await this.store.adoptClonedRepository(
        projectId,
        prepared.stagingDirectory,
        {
          name: preview.name,
          defaultBranch: preview.defaultBranch,
          provider: input.provider ?? 'local',
        },
      );



      const starterFile = replacingStarterReadme
        ? snapshot.files.find((file) => file.path === 'README.md') ?? null
        : null;
      const created: Array<{ id: string; path: string }> = [];
      let starterDeleted = false;
      let replacementCreated = false;
      const warnings: string[] = [];

      try {
        const replacementFile = replacingStarterReadme
          ? prepared.files.find((file) => file.path === 'README.md') ?? null
          : null;

        for (const file of prepared.files) {
          if (replacingStarterReadme && file.path === 'README.md') continue;
          const made = await this.workspace.createFile(
            projectId,
            file.path,
            file.content,
            accessToken,
          );
          created.push(made);
        }

        if (replacingStarterReadme && replacementFile) {
          if (starterFile) {
            await this.workspace.deleteFile(starterFile.id, accessToken);
            starterDeleted = true;
          }
          const made = await this.workspace.createFile(
            projectId,
            replacementFile.path,
            replacementFile.content,
            accessToken,
          );
          created.push(made);
          replacementCreated = true;
        }

        const contentByPath = new Map(prepared.files.map((file) => [file.path, file.content]));
        let initialVersionId: string | null = null;
        if (created.length > 0) {
          const outcome = await this.workspace.createInitialVersion({
            projectId,
            userId: actor.jwt.userId,
            title: `Imported from ${preview.name}`.slice(0, 120),
            description: `Initial import from ${preview.remoteUrl}`.slice(0, 240),
            files: created.map((file) => ({
              fileId: file.id,
              path: file.path,
              content: contentByPath.get(file.path) ?? '',
            })),
          });
          initialVersionId = outcome.versionId;
          if (outcome.warning) warnings.push(outcome.warning);
        } else {
          warnings.push('The repository is empty. No files were imported.');
        }

        const now = new Date().toISOString();
        const connection: RepositoryConnection = {
          repositoryId: repository.identity.repositoryId,
          projectId,
          provider: input.provider ?? 'git',
          remoteUrl: preview.remoteUrl,
          owner: preview.owner,
          name: preview.name,
          defaultBranch: repository.defaultBranch,
          currentBranch: repository.defaultBranch,
          status: 'connected',
          lastSyncedAt: now,
          lastSyncCommit: preview.latestCommit?.sha ?? null,
          createdBy: actor.jwt.userId,
          createdAt: now,
          updatedAt: now,
          providerMetadata: input.providerMetadata ?? {},
        };
        await this.connections.put(connection);

        return {
          connection,
          repository,
          importedFiles: created.length,
          branches: preview.branches,
          defaultBranch: repository.defaultBranch,
          isEmpty: preview.isEmpty,
          commitCount: preview.commitCount,
          initialVersionId,
          warnings,
          replacedStarterReadme: replacingStarterReadme,
        };
      } catch (error) {
        // Best-effort cleanup: remove imported workspace files, the adopted
        // repository and any connection metadata.
        for (const made of [...created].reverse()) {
          try {
            await this.workspace.deleteFile(made.id, accessToken);
          } catch {
            // Keep cleaning up.
          }
        }
        if (starterDeleted && !replacementCreated && starterFile) {
          try {
            await this.workspace.createFile(
              projectId,
              starterFile.path,
              starterFile.content,
              accessToken,
            );
          } catch {
            // Keep cleaning up.
          }
        }
        try {
          await this.connections.delete(projectId);
        } catch {
          // Keep cleaning up.
        }
        try {
          await this.store.delete(projectId);
        } catch {
          // Keep cleaning up.
        }
        throw error;
      }
    } finally {
      await prepared.cleanup();
    }
  }
}
