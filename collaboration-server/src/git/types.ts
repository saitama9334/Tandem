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
