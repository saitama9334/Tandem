import type {
  AsyncResult,
  BranchListResult,
  BranchSwitchResult,
  GitChangesResult,
  GitCommitHistoryResult,
  GitCommitResult,
  GitPushResult,
  InspectRepositoryPreview,
  RepositoryConnection,
  RepositoryImportResult,
  ServiceError,
  GitHubAccountStatus,
  GitHubRepositorySummary,
  GitHubPullRequestSummary,
  GitHubPullRequestDetail,
  GitHubPullRequestFile,
  GitHubReviewSummary,
  GitHubCommentSummary,
  GitHubBranchSummary,
} from '@/types/models';
import { serviceFail, serviceOk, supabase } from '@/lib/supabase';

/**
 * Client for the server-side Git repository endpoints.
 *
 * All Git work runs in the collaboration server. This service only sends the
 * signed-in user's access token and the remote URL; the server verifies
 * authentication and project authorization for every request.
 */

export interface RepositoryService {
  isAvailable(): boolean;
  inspect(remoteUrl: string, projectId?: string): Promise<AsyncResult<InspectRepositoryPreview>>;
  getConnection(projectId: string): Promise<AsyncResult<RepositoryConnection | null>>;
  importRepository(
    projectId: string,
    remoteUrl: string,
    options?: { replaceStarterReadme?: boolean },
  ): Promise<AsyncResult<RepositoryImportResult>>;
  listBranches(projectId: string): Promise<AsyncResult<BranchListResult>>;
  getCurrentBranch(
    projectId: string,
  ): Promise<AsyncResult<{ currentBranch: string | null; defaultBranch: string }>>;
  createBranch(projectId: string, name: string): Promise<AsyncResult<BranchListResult>>;
  switchBranch(projectId: string, name: string): Promise<AsyncResult<BranchSwitchResult>>;
  renameBranch(
    projectId: string,
    name: string,
    newName: string,
  ): Promise<AsyncResult<BranchListResult>>;
  deleteBranch(projectId: string, name: string): Promise<AsyncResult<BranchListResult>>;
  getChanges(projectId: string): Promise<AsyncResult<GitChangesResult>>;
  stage(
    projectId: string,
    input: { path?: string; paths?: string[]; all?: boolean },
  ): Promise<AsyncResult<GitChangesResult>>;
  unstage(
    projectId: string,
    input: { path?: string; paths?: string[]; all?: boolean },
  ): Promise<AsyncResult<GitChangesResult>>;
  commit(
    projectId: string,
    message: string,
    expectedHeadSha?: string,
  ): Promise<AsyncResult<GitCommitResult>>;
  listCommits(
    projectId: string,
    options?: { branch?: string; limit?: number; offset?: number },
  ): Promise<AsyncResult<GitCommitHistoryResult>>;
  push(projectId: string, branch?: string): Promise<AsyncResult<GitPushResult>>;

  // GitHub integration
  getGitHubAccountStatus(): Promise<AsyncResult<GitHubAccountStatus>>;
  startGitHubOAuth(): Promise<AsyncResult<{ authorizationUrl: string; state: string }>>;
  completeGitHubOAuth(code: string, state: string): Promise<AsyncResult<GitHubAccountStatus>>;
  disconnectGitHub(): Promise<AsyncResult<{ disconnected: true }>>;
  listGitHubRepositories(): Promise<AsyncResult<GitHubRepositorySummary[]>>;
  listGitHubBranches(owner: string, repo: string): Promise<AsyncResult<GitHubBranchSummary[]>>;
  listGitHubPullRequests(
    owner: string,
    repo: string,
    state?: 'open' | 'closed' | 'all',
  ): Promise<AsyncResult<GitHubPullRequestSummary[]>>;
  getGitHubPullRequest(
    owner: string,
    repo: string,
    number: number,
  ): Promise<AsyncResult<{ pullRequest: GitHubPullRequestDetail; files: GitHubPullRequestFile[] }>>;
  createGitHubPullRequest(input: {
    projectId?: string;
    owner: string;
    repo: string;
    title: string;
    body?: string;
    head: string;
    base: string;
  }): Promise<AsyncResult<GitHubPullRequestSummary>>;
  listGitHubReviews(owner: string, repo: string, number: number): Promise<AsyncResult<GitHubReviewSummary[]>>;
  submitGitHubReview(input: {
    owner: string;
    repo: string;
    number: number;
    body?: string;
    event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
  }): Promise<AsyncResult<GitHubReviewSummary>>;
  listGitHubComments(owner: string, repo: string, number: number): Promise<AsyncResult<GitHubCommentSummary[]>>;
  addGitHubComment(owner: string, repo: string, number: number, body: string): Promise<AsyncResult<GitHubCommentSummary>>;
  connectGitHubRepositoryToProject(input: {
    projectId: string;
    owner: string;
    repo: string;
  }): Promise<AsyncResult<RepositoryImportResult>>;
}

function serverBaseUrl(): string | null {
  const raw = import.meta.env.VITE_COLLABORATION_URL?.trim();
  if (!raw) return null;
  return raw.replace(/^wss?:\/\//i, 'http://').replace(/\/+$/, '');
}

function mapServerError(status: number, raw: string, code: string): string {
  if (code === 'push_authentication_required' || code === 'push_authentication_failed') {
    return raw || 'This remote needs credentials before you can push.';
  }
  if (status === 401) return 'Your session has ended. Sign in again.';
  if (status === 403) {
    return 'You do not have permission to do this. Ask the project owner or an admin.';
  }
  if (status === 503) return 'The repository server is not available.';
  if (status === 409) {
    return raw && raw !== 'conflict'
      ? raw
      : 'The repository conflicts with existing project content.';
  }
  if (status === 400 || status === 422) return raw || 'The repository could not be validated.';
  return raw || 'The repository request failed. Try again.';
}

async function request<T>(
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<AsyncResult<T>> {
  const base = serverBaseUrl();
  if (!base) {
    return serviceFail(
      'not_configured',
      'The repository server is not configured. Set VITE_COLLABORATION_URL and restart the app.',
    );
  }
  if (!supabase) return serviceFail('not_configured', 'The backend is not configured.');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  }

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return serviceFail(
      'network',
      'Could not reach the repository server. Check that it is running and try again.',
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const record = (
      typeof body === 'object' && body !== null ? body : {}
    ) as Record<string, unknown>;
    const rawError = typeof record.error === 'string' ? record.error : '';
    const conflicts = Array.isArray(record.conflicts)
      ? record.conflicts.filter((value): value is string => typeof value === 'string')
      : undefined;
    const conflictDetails = Array.isArray(record.conflictDetails)
      ? record.conflictDetails
          .filter(
            (value): value is { path: string; reason: string } =>
              typeof value === 'object' &&
              value !== null &&
              typeof (value as { path?: unknown }).path === 'string' &&
              typeof (value as { reason?: unknown }).reason === 'string',
          )
          .map((value) => ({ path: value.path, reason: value.reason }))
      : undefined;
    const error: ServiceError = {
      code: typeof record.code === 'string' ? record.code : 'request_failed',
      message: mapServerError(
        response.status,
        rawError,
        typeof record.code === 'string' ? record.code : '',
      ),
    };
    if (conflicts && conflicts.length > 0) error.conflicts = conflicts;
    if (conflictDetails && conflictDetails.length > 0) error.conflictDetails = conflictDetails;
    return { ok: false, error };
  }

  return serviceOk(body as T);
}

export function createRepositoryService(): RepositoryService {
  return {
    isAvailable() {
      return serverBaseUrl() !== null;
    },

    async inspect(remoteUrl, projectId) {
      return request<InspectRepositoryPreview>('/git/inspect-repository', {
        method: 'POST',
        body: projectId ? { remoteUrl, projectId } : { remoteUrl },
      });
    },

    async getConnection(projectId) {
      const result = await request<{ connection: RepositoryConnection | null }>(
        `/git/connection?projectId=${encodeURIComponent(projectId)}`,
        { method: 'GET' },
      );
      if (!result.ok) return result;
      return serviceOk(result.data.connection ?? null);
    },

    async importRepository(projectId, remoteUrl, options) {
      return request<RepositoryImportResult>('/git/import-repository', {
        method: 'POST',
        body: {
          projectId,
          remoteUrl,
          replaceStarterReadme: options?.replaceStarterReadme === true,
        },
      });
    },

    async listBranches(projectId) {
      return request<BranchListResult>(
        `/git/branches?projectId=${encodeURIComponent(projectId)}`,
        { method: 'GET' },
      );
    },

    async getCurrentBranch(projectId) {
      return request<{ currentBranch: string | null; defaultBranch: string }>(
        `/git/current-branch?projectId=${encodeURIComponent(projectId)}`,
        { method: 'GET' },
      );
    },

    async createBranch(projectId, name) {
      return request<BranchListResult>('/git/branches/create', {
        method: 'POST',
        body: { projectId, name },
      });
    },

    async switchBranch(projectId, name) {
      return request<BranchSwitchResult>('/git/branches/switch', {
        method: 'POST',
        body: { projectId, name },
      });
    },

    async renameBranch(projectId, name, newName) {
      return request<BranchListResult>('/git/branches/rename', {
        method: 'POST',
        body: { projectId, name, newName },
      });
    },

    async deleteBranch(projectId, name) {
      return request<BranchListResult>('/git/branches/delete', {
        method: 'POST',
        body: { projectId, name },
      });
    },

    async getChanges(projectId) {
      return request<GitChangesResult>(
        `/git/changes?projectId=${encodeURIComponent(projectId)}`,
        { method: 'GET' },
      );
    },

    async stage(projectId, input) {
      return request<GitChangesResult>('/git/stage', {
        method: 'POST',
        body: { projectId, ...input },
      });
    },

    async unstage(projectId, input) {
      return request<GitChangesResult>('/git/unstage', {
        method: 'POST',
        body: { projectId, ...input },
      });
    },

    async commit(projectId, message, expectedHeadSha) {
      return request<GitCommitResult>('/git/commit', {
        method: 'POST',
        body: { projectId, message, expectedHeadSha },
      });
    },

    async listCommits(projectId, options) {
      const params = new URLSearchParams({ projectId });
      if (options?.branch) params.set('branch', options.branch);
      if (options?.limit !== undefined) params.set('limit', String(options.limit));
      if (options?.offset !== undefined) params.set('offset', String(options.offset));
      return request<GitCommitHistoryResult>(`/git/commits?${params.toString()}`, {
        method: 'GET',
      });
    },

    async push(projectId, branch) {
      return request<GitPushResult>('/git/push', {
        method: 'POST',
        body: branch ? { projectId, branch } : { projectId },
      });
    },

    async getGitHubAccountStatus() {
      return request<GitHubAccountStatus>('/github/account/status', { method: 'GET' });
    },

    async startGitHubOAuth() {
      return request<{ authorizationUrl: string; state: string }>('/github/oauth/start', {
        method: 'POST',
        body: {},
      });
    },

    async completeGitHubOAuth(code, state) {
      return request<GitHubAccountStatus>('/github/oauth/callback', {
        method: 'POST',
        body: { code, state },
      });
    },

    async disconnectGitHub() {
      return request<{ disconnected: true }>('/github/disconnect', { method: 'POST', body: {} });
    },

    async listGitHubRepositories() {
      const res = await request<{ repositories: GitHubRepositorySummary[] }>('/github/repositories', { method: 'GET' });
      if (!res.ok) return res;
      return serviceOk(res.data.repositories ?? []);
    },

    async listGitHubBranches(owner, repo) {
      const params = new URLSearchParams({ owner, repo });
      const res = await request<{ branches: GitHubBranchSummary[] }>(`/github/branches?${params.toString()}`, { method: 'GET' });
      if (!res.ok) return res;
      return serviceOk(res.data.branches ?? []);
    },

    async listGitHubPullRequests(owner, repo, state) {
      const params = new URLSearchParams({ owner, repo });
      if (state) params.set('state', state);
      const res = await request<{ pullRequests: GitHubPullRequestSummary[] }>(`/github/pull-requests?${params.toString()}`, { method: 'GET' });
      if (!res.ok) return res;
      return serviceOk(res.data.pullRequests ?? []);
    },

    async getGitHubPullRequest(owner, repo, number) {
      const params = new URLSearchParams({ owner, repo });
      return request<{ pullRequest: GitHubPullRequestDetail; files: GitHubPullRequestFile[] }>(`/github/pull-requests/${number}?${params.toString()}`, { method: 'GET' });
    },

    async createGitHubPullRequest(input) {
      const res = await request<{ pullRequest: GitHubPullRequestSummary }>('/github/pull-requests', {
        method: 'POST',
        body: {
          projectId: input.projectId,
          owner: input.owner,
          repo: input.repo,
          title: input.title,
          body: input.body,
          head: input.head,
          base: input.base,
        },
      });
      if (!res.ok) return res;
      return serviceOk(res.data.pullRequest);
    },

    async listGitHubReviews(owner, repo, number) {
      const params = new URLSearchParams({ owner, repo });
      const res = await request<{ reviews: GitHubReviewSummary[] }>(`/github/pull-requests/${number}/reviews?${params.toString()}`, { method: 'GET' });
      if (!res.ok) return res;
      return serviceOk(res.data.reviews ?? []);
    },

    async submitGitHubReview(input) {
      const params = new URLSearchParams({ owner: input.owner, repo: input.repo });
      const res = await request<{ review: GitHubReviewSummary }>(`/github/pull-requests/${input.number}/reviews?${params.toString()}`, {
        method: 'POST',
        body: { body: input.body, event: input.event },
      });
      if (!res.ok) return res;
      return serviceOk(res.data.review);
    },

    async listGitHubComments(owner, repo, number) {
      const params = new URLSearchParams({ owner, repo });
      const res = await request<{ comments: GitHubCommentSummary[] }>(`/github/pull-requests/${number}/comments?${params.toString()}`, { method: 'GET' });
      if (!res.ok) return res;
      return serviceOk(res.data.comments ?? []);
    },

    async addGitHubComment(owner, repo, number, body) {
      const params = new URLSearchParams({ owner, repo });
      const res = await request<{ comment: GitHubCommentSummary }>(`/github/pull-requests/${number}/comments?${params.toString()}`, {
        method: 'POST',
        body: { body },
      });
      if (!res.ok) return res;
      return serviceOk(res.data.comment);
    },

    async connectGitHubRepositoryToProject(input) {
      const res = await request<RepositoryImportResult>('/github/connect-repository', {
        method: 'POST',
        body: { projectId: input.projectId, owner: input.owner, repo: input.repo },
      });
      return res;
    },
  };
}
