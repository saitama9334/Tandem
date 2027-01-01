import type {
  GitHubBranchSummary,
  GitHubCommentSummary,
  GitHubPullRequestDetail,
  GitHubPullRequestFile,
  GitHubPullRequestSummary,
  GitHubRepositorySummary,
  GitHubReviewSummary,
  GitHubSyncStatus,
} from './githubTypes.js';

export class GitHubApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

export class GitHubAuthError extends GitHubApiError {
  constructor(message = 'GitHub credentials are invalid or expired') {
    super(message, 401);
    this.name = 'GitHubAuthError';
  }
}

export class GitHubRateLimitError extends GitHubApiError {
  readonly resetAt: string | null;
  constructor(message = 'GitHub rate limit exceeded', resetAt: string | null = null) {
    super(message, 429);
    this.name = 'GitHubRateLimitError';
    this.resetAt = resetAt;
  }
}

export class GitHubNotFoundError extends GitHubApiError {
  constructor(message = 'GitHub resource not found') {
    super(message, 404);
    this.name = 'GitHubNotFoundError';
  }
}

export interface GitHubApiClientOptions {
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

export class GitHubApiClient {
  readonly token: string;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(options: GitHubApiClientOptions) {
    this.token = options.token;
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.userAgent = options.userAgent ?? 'Tandem-Collaboration-Server';
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = `${this.apiBaseUrl}${path}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          Authorization: `Bearer ${this.token}`,
          'User-Agent': this.userAgent,
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new GitHubApiError('GitHub request failed', 0);
    }

    if (response.status === 401) {
      throw new GitHubAuthError();
    }
    if (response.status === 403) {
      const remaining = response.headers.get('x-ratelimit-remaining');
      const reset = response.headers.get('x-ratelimit-reset');
      if (remaining === '0' || response.headers.get('retry-after')) {
        const resetAt = reset ? new Date(Number(reset) * 1000).toISOString() : null;
        throw new GitHubRateLimitError('GitHub rate limit exceeded', resetAt);
      }
      throw new GitHubApiError('GitHub access denied', 403);
    }
    if (response.status === 404) {
      throw new GitHubNotFoundError();
    }
    if (response.status === 429) {
      const reset = response.headers.get('retry-after');
      throw new GitHubRateLimitError('GitHub rate limit exceeded', reset);
    }
    if (!response.ok) {
      let message = `GitHub request failed (${response.status})`;
      try {
        const body = (await response.json()) as { message?: unknown };
        if (typeof body?.message === 'string') message = body.message;
      } catch {
        // Ignore body parse errors.
      }
      throw new GitHubApiError(message, response.status);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  async getAuthenticatedUser(): Promise<{ id: number; login: string }> {
    const body = await this.request<{ id: number; login: string }>('/user');
    return { id: body.id, login: body.login };
  }

  async listRepositories(page = 1, perPage = 50): Promise<GitHubRepositorySummary[]> {
    const body = await this.request<
      Array<{
        id: number;
        name: string;
        full_name: string;
        default_branch: string;
        private: boolean;
        html_url: string;
        clone_url: string;
        owner: { login: string };
      }>
    >(`/user/repos?per_page=${perPage}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
    return body.map((repo) => ({
      id: repo.id,
      owner: repo.owner.login,
      name: repo.name,
      fullName: repo.full_name,
      defaultBranch: repo.default_branch || 'main',
      private: repo.private,
      htmlUrl: repo.html_url,
      cloneUrl: repo.clone_url,
    }));
  }

  async getRepository(owner: string, repo: string): Promise<GitHubRepositorySummary> {
    const body = await this.request<{
      id: number;
      name: string;
      full_name: string;
      default_branch: string;
      private: boolean;
      html_url: string;
      clone_url: string;
      owner: { login: string };
    }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
    return {
      id: body.id,
      owner: body.owner.login,
      name: body.name,
      fullName: body.full_name,
      defaultBranch: body.default_branch || 'main',
      private: body.private,
      htmlUrl: body.html_url,
      cloneUrl: body.clone_url,
    };
  }

  async listBranches(owner: string, repo: string): Promise<GitHubBranchSummary[]> {
    const body = await this.request<
      Array<{ name: string; commit: { sha: string }; protected: boolean }>
    >(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`);
    return body.map((branch) => ({
      name: branch.name,
      commitSha: branch.commit.sha,
      protected: branch.protected,
    }));
  }

  async listPullRequests(
    owner: string,
    repo: string,
    state: 'open' | 'closed' | 'all' = 'open',
  ): Promise<GitHubPullRequestSummary[]> {
    const body = await this.request<
      Array<{
        number: number;
        title: string;
        body: string | null;
        state: string;
        draft: boolean;
        head: { ref: string };
        base: { ref: string };
        user: { login: string } | null;
        created_at: string;
        updated_at: string;
      }>
    >(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=${state}&per_page=50`);
    return body.map((pr) => ({
      number: pr.number,
      title: pr.title,
      body: pr.body,
      state: pr.state === 'closed' ? 'closed' : 'open',
      draft: pr.draft,
      head: pr.head.ref,
      base: pr.base.ref,
      user: pr.user?.login ?? null,
      createdAt: pr.created_at,
      updatedAt: pr.updated_at,
    }));
  }

  async getPullRequest(owner: string, repo: string, number: number): Promise<GitHubPullRequestDetail> {
    const body = await this.request<{
      number: number;
      title: string;
      body: string | null;
      state: string;
      draft: boolean;
      head: { ref: string };
      base: { ref: string };
      user: { login: string } | null;
      created_at: string;
      updated_at: string;
      mergeable: boolean | null;
      changed_files: number;
      additions: number;
      deletions: number;
      commits: number;
      html_url: string;
    }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`);
    // review state is fetched separately by caller if needed; default null
    return {
      number: body.number,
      title: body.title,
      body: body.body,
      state: body.state === 'closed' ? 'closed' : 'open',
      draft: body.draft,
      head: body.head.ref,
      base: body.base.ref,
      user: body.user?.login ?? null,
      createdAt: body.created_at,
      updatedAt: body.updated_at,
      mergeable: body.mergeable,
      changedFiles: body.changed_files,
      additions: body.additions,
      deletions: body.deletions,
      commits: body.commits,
      reviewState: null,
      htmlUrl: body.html_url,
    };
  }

  async createPullRequest(
    owner: string,
    repo: string,
    input: { title: string; body?: string; head: string; base: string },
  ): Promise<GitHubPullRequestSummary> {
    const body = await this.request<{
      number: number;
      title: string;
      body: string | null;
      state: string;
      draft: boolean;
      head: { ref: string };
      base: { ref: string };
      user: { login: string } | null;
      created_at: string;
      updated_at: string;
    }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: input.title, body: input.body ?? '', head: input.head, base: input.base }),
    });
    return {
      number: body.number,
      title: body.title,
      body: body.body,
      state: body.state === 'closed' ? 'closed' : 'open',
      draft: body.draft,
      head: body.head.ref,
      base: body.base.ref,
      user: body.user?.login ?? null,
      createdAt: body.created_at,
      updatedAt: body.updated_at,
    };
  }

  async listPullRequestFiles(owner: string, repo: string, number: number): Promise<GitHubPullRequestFile[]> {
    const body = await this.request<
      Array<{ filename: string; status: string; additions: number; deletions: number; patch?: string }>
    >(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/files?per_page=100`);
    return body.map((file) => ({
      filename: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: file.patch,
    }));
  }

  async listReviews(owner: string, repo: string, number: number): Promise<GitHubReviewSummary[]> {
    const body = await this.request<
      Array<{ id: number; user: { login: string } | null; state: string; body: string | null; submitted_at: string | null }>
    >(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/reviews?per_page=50`);
    return body.map((review) => ({
      id: review.id,
      user: review.user?.login ?? null,
      state: review.state,
      body: review.body,
      submittedAt: review.submitted_at,
    }));
  }

  async createReview(
    owner: string,
    repo: string,
    number: number,
    input: { body?: string; event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT' },
  ): Promise<GitHubReviewSummary> {
    const body = await this.request<{
      id: number;
      user: { login: string } | null;
      state: string;
      body: string | null;
      submitted_at: string | null;
    }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: input.body ?? '', event: input.event }),
    });
    return {
      id: body.id,
      user: body.user?.login ?? null,
      state: body.state,
      body: body.body,
      submittedAt: body.submitted_at,
    };
  }

  async listComments(owner: string, repo: string, number: number): Promise<GitHubCommentSummary[]> {
    const body = await this.request<
      Array<{ id: number; user: { login: string } | null; body: string; path: string | null; line: number | null; created_at: string }>
    >(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/comments?per_page=50`);
    return body.map((comment) => ({
      id: comment.id,
      user: comment.user?.login ?? null,
      body: comment.body,
      path: comment.path,
      line: comment.line,
      createdAt: comment.created_at,
    }));
  }

  async createComment(
    owner: string,
    repo: string,
    number: number,
    body: string,
  ): Promise<GitHubCommentSummary> {
    const result = await this.request<{
      id: number;
      user: { login: string } | null;
      body: string;
      path: string | null;
      line: number | null;
      created_at: string;
    }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    });
    return {
      id: result.id,
      user: result.user?.login ?? null,
      body: result.body,
      path: result.path,
      line: result.line,
      createdAt: result.created_at,
    };
  }

  async getBranch(owner: string, repo: string, branch: string): Promise<{ name: string; commitSha: string } | null> {
    try {
      const body = await this.request<{ name: string; commit: { sha: string } }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`,
      );
      return { name: body.name, commitSha: body.commit.sha };
    } catch (error) {
      if (error instanceof GitHubNotFoundError) return null;
      throw error;
    }
  }

  async compareCommits(
    owner: string,
    repo: string,
    base: string,
    head: string,
  ): Promise<{ aheadBy: number; behindBy: number; status: string }> {
    const body = await this.request<{ ahead_by: number; behind_by: number; status: string }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
    );
    return { aheadBy: body.ahead_by, behindBy: body.behind_by, status: body.status };
  }

  static async revokeToken(clientId: string, clientSecret: string, token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
    const url = 'https://api.github.com/applications/' + encodeURIComponent(clientId) + '/token';
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    await fetchImpl(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ access_token: token }),
    });
  }
}
