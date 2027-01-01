import { AuthAuthorizationError, type VerifiedJwt } from '../auth.js';
import { AuthorizationService, type CollaborationRole } from '../authorization.js';
import { GitAuthorizationError } from './errors.js';
import { GitRepositoryStore } from './repositoryStore.js';
import type {
  AddRemoteInput,
  BranchRef,
  CommitRef,
  InitializeRepositoryInput,
  ListCommitsOptions,
  RemoteConfig,
  RepositoryMetadata,
  RepositorySyncStatus,
} from './types.js';

/**
 * Authorized Git service layer.
 *
 * Repository operations stay provider-independent. Project access reuses the
 * existing Tandem authorization model (project_members via the verified JWT),
 * so Git has no separate permission system.
 */

export interface GitActor {
  readonly jwt: VerifiedJwt;
  readonly projectId: string;
  readonly accessToken?: string;
}

export class RepositoryAuthorization {
  constructor(private readonly authorization: AuthorizationService) {}

  async requireRead(actor: GitActor): Promise<CollaborationRole> {
    try {
      return await this.authorization.verifyProjectRole(
        actor.jwt,
        actor.projectId,
        actor.accessToken,
      );
    } catch (error) {
      if (error instanceof AuthAuthorizationError) {
        throw new GitAuthorizationError(error.message);
      }
      throw error;
    }
  }

  async requireWrite(actor: GitActor): Promise<CollaborationRole> {
    const role = await this.requireRead(actor);
    if (!AuthorizationService.isEditableRole(role)) {
      throw new GitAuthorizationError('User does not have permission to change this repository');
    }
    return role;
  }

  async requireManage(actor: GitActor): Promise<CollaborationRole> {
    const role = await this.requireRead(actor);
    if (role !== 'owner' && role !== 'admin') {
      throw new GitAuthorizationError('Only the project owner or an admin can manage this repository');
    }
    return role;
  }

  async requireOwner(actor: GitActor): Promise<CollaborationRole> {
    const role = await this.requireRead(actor);
    if (role !== 'owner') {
      throw new GitAuthorizationError('Only the project owner can manage this repository');
    }
    return role;
  }
}

export class GitService {
  constructor(
    private readonly store: GitRepositoryStore,
    private readonly access: RepositoryAuthorization,
  ) {}

  async initializeRepository(
    actor: GitActor,
    input: InitializeRepositoryInput = {},
  ): Promise<RepositoryMetadata> {
    await this.access.requireWrite(actor);
    return this.store.initialize(actor.projectId, input);
  }

  async getRepository(actor: GitActor): Promise<RepositoryMetadata> {
    await this.access.requireRead(actor);
    return this.store.get(actor.projectId);
  }

  async listBranches(actor: GitActor): Promise<BranchRef[]> {
    await this.access.requireRead(actor);
    return this.store.listBranches(actor.projectId);
  }

  async listCommits(
    actor: GitActor,
    options: ListCommitsOptions = {},
  ): Promise<CommitRef[]> {
    await this.access.requireRead(actor);
    return this.store.listCommits(actor.projectId, options);
  }

  async getCommit(actor: GitActor, sha: string): Promise<CommitRef> {
    await this.access.requireRead(actor);
    return this.store.getCommit(actor.projectId, sha);
  }

  async addRemote(actor: GitActor, remote: AddRemoteInput): Promise<RemoteConfig> {
    await this.access.requireWrite(actor);
    return this.store.addRemote(actor.projectId, remote);
  }

  async listRemotes(actor: GitActor): Promise<RemoteConfig[]> {
    await this.access.requireRead(actor);
    return this.store.listRemotes(actor.projectId);
  }

  async getSyncStatus(actor: GitActor, branch?: string): Promise<RepositorySyncStatus> {
    await this.access.requireRead(actor);
    return this.store.getSyncStatus(actor.projectId, branch);
  }

  async deleteRepository(actor: GitActor): Promise<void> {
    await this.access.requireOwner(actor);
    await this.store.delete(actor.projectId);
  }
}

export function createGitService(
  store: GitRepositoryStore,
  authorization: AuthorizationService,
): GitService {
  return new GitService(store, new RepositoryAuthorization(authorization));
}
