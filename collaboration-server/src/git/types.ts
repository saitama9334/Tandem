/**
 * Provider-independent Git domain types.
 *
 * Nothing here refers to GitHub. A Git provider (for example GitHub in a later
 * phase) is a separate concern from local repository storage and core Git
 * operations.
 */

export const DEFAULT_BRANCH = 'main';

/** Stable identity of a project's repository. */
export interface RepositoryIdentity {
  /** The Tandem project that owns this repository. */
  readonly projectId: string;
  /** Internal repository id, stable for the lifetime of the repository. */
  readonly repositoryId: string;
}

/** Metadata stored next to each bare repository. */
export interface RepositoryMetadata {
  readonly identity: RepositoryIdentity;
  readonly name: string;
  /** Storage / remote provider label. `local` means Tandem's own bare storage. */
  readonly provider: string;
  readonly defaultBranch: string;
  readonly createdAt: string;
}

export interface BranchRef {
  readonly name: string;
  readonly commitSha: string;
  readonly isDefault: boolean;
}

export interface BranchSummary extends BranchRef {
  readonly isCurrent: boolean;
}

export interface BranchListResult {
  readonly defaultBranch: string;
  readonly currentBranch: string | null;
  readonly branches: BranchSummary[];
}

export interface BranchSwitchChanges {
  readonly added: number;
  readonly updated: number;
  readonly deleted: number;
  readonly foldersDeleted: number;
}

export interface BranchSwitchResult extends BranchListResult {
  readonly previousBranch: string;
  readonly switched: boolean;
  readonly workspaceChanges: BranchSwitchChanges;
  readonly preservedChanges: number;
}

export interface CommitRef {
  readonly sha: string;
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly committedAt: string;
}

export interface RemoteConfig {
  readonly name: string;
  readonly url: string;
}

export type SyncState = 'unknown' | 'in_sync' | 'ahead' | 'behind' | 'diverged';

export interface RepositorySyncStatus {
  readonly branch: string;
  readonly state: SyncState;
  readonly localSha: string | null;
  readonly remoteSha: string | null;
}

export type ChangeType = 'added' | 'modified' | 'deleted' | 'renamed';

export interface WorkspaceChange {
  readonly path: string;
  readonly type: ChangeType;
  readonly fromPath?: string;
}

export interface ChangesResult {
  /** The branch that was compared with the workspace. */
  readonly branch: string;
  readonly currentBranch: string | null;
  readonly defaultBranch: string;
  readonly headSha: string | null;
  readonly clean: boolean;
  readonly unchangedCount: number;
  readonly staged: WorkspaceChange[];
  readonly unstaged: WorkspaceChange[];
}

export interface CommitResult {
  readonly sha: string;
  readonly branch: string;
  readonly message: string;
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly committedAt: string;
  readonly parentSha: string | null;
  readonly treeSha: string;
  readonly filesChanged: number;
}

export interface CommitHistoryResult {
  readonly branch: string | null;
  readonly currentBranch: string | null;
  readonly defaultBranch: string;
  readonly headSha: string | null;
  readonly commits: CommitRef[];
  readonly hasMore: boolean;
  readonly limit: number;
  readonly offset: number;
}

export interface PushResult {
  readonly branch: string;
  readonly commitSha: string;
  readonly remoteUrl: string;
  readonly remoteBranchExisted: boolean;
  readonly upToDate: boolean;
  readonly pushed: boolean;
}

export interface InitializeRepositoryInput {
  readonly name?: string;
  readonly defaultBranch?: string;
}

export interface ListCommitsOptions {
  readonly branch?: string;
  readonly limit?: number;
}

export interface AddRemoteInput {
  readonly name: string;
  readonly url: string;
}

export type ConnectionStatus = 'connected' | 'syncing' | 'error' | 'disconnected';

/**
 * A project's connection to an external Git repository.
 *
 * Remote and provider details live here and stay separate from the
 * provider-independent repository metadata in RepositoryMetadata.
 */
export interface RepositoryConnection {
  readonly repositoryId: string;
  readonly projectId: string;
  /** Provider type. `git` is provider-neutral until a provider subphase adds more. */
  readonly provider: string;
  readonly remoteUrl: string;
  readonly owner: string | null;
  readonly name: string;
  readonly defaultBranch: string;
  readonly currentBranch: string;
  readonly status: ConnectionStatus;
  readonly lastSyncedAt: string | null;
  readonly lastSyncCommit: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Provider-specific data, kept separate from core Git repository info. */
  readonly providerMetadata: Record<string, unknown>;
}

export interface RepositoryFileEntry {
  readonly path: string;
  readonly size: number;
}

/** Safe preview of a remote repository before import. */
export interface RemoteRepositoryPreview {
  readonly remoteUrl: string;
  readonly owner: string | null;
  readonly name: string;
  readonly defaultBranch: string;
  readonly isEmpty: boolean;
  readonly branches: string[];
  readonly commitCount: number;
  readonly latestCommit: CommitRef | null;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly files: RepositoryFileEntry[];
}
