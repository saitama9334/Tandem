export interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  authorizationUrl: string;
  tokenUrl: string;
  apiBaseUrl: string;
  userAgent: string;
}

export interface GitHubAccountRecord {
  readonly userId: string;
  readonly githubUserId: string;
  readonly login: string;
  readonly scopes: readonly string[];
  readonly connectedAt: string;
  readonly updatedAt: string;
  readonly accessToken: string; // plaintext only in memory; persisted encrypted
}

export interface GitHubPublicAccount {
  readonly connected: boolean;
  readonly githubUserId?: string;
  readonly login?: string;
  readonly scopes?: readonly string[];
  readonly connectedAt?: string;
  readonly updatedAt?: string;
}

export interface GitHubRepositorySummary {
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly private: boolean;
  readonly htmlUrl: string;
  readonly cloneUrl: string;
}

export interface GitHubBranchSummary {
  readonly name: string;
  readonly commitSha: string;
  readonly protected: boolean;
}

export interface GitHubPullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly state: 'open' | 'closed';
  readonly draft: boolean;
  readonly head: string;
  readonly base: string;
  readonly user: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GitHubPullRequestDetail extends GitHubPullRequestSummary {
  readonly mergeable: boolean | null;
  readonly changedFiles: number;
  readonly additions: number;
  readonly deletions: number;
  readonly commits: number;
  readonly reviewState: string | null;
  readonly htmlUrl: string;
}

export interface GitHubPullRequestFile {
  readonly filename: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch?: string;
}

export interface GitHubReviewSummary {
  readonly id: number;
  readonly user: string | null;
  readonly state: string;
  readonly body: string | null;
  readonly submittedAt: string | null;
}

export interface GitHubCommentSummary {
  readonly id: number;
  readonly user: string | null;
  readonly body: string;
  readonly path: string | null;
  readonly line: number | null;
  readonly createdAt: string;
}

export interface GitHubSyncStatus {
  readonly branch: string;
  readonly localSha: string | null;
  readonly remoteSha: string | null;
  readonly state: 'unknown' | 'in_sync' | 'ahead' | 'behind' | 'diverged';
  readonly aheadBy: number;
  readonly behindBy: number;
}

export type GitHubReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
