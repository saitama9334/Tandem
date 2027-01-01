import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthorizationService } from '../authorization.js';
import type { Auth, VerifiedJwt } from '../auth.js';
import { GitAuthorizationError, GitInputError } from './errors.js';
import { GitHubAccountStore } from './githubAccountStore.js';
import { GitHubApiClient, GitHubApiError, GitHubAuthError, GitHubNotFoundError, GitHubRateLimitError } from './githubApi.js';
import type {
  GitHubAccountRecord,
  GitHubBranchSummary,
  GitHubCommentSummary,
  GitHubOAuthConfig,
  GitHubPublicAccount,
  GitHubPullRequestDetail,
  GitHubPullRequestFile,
  GitHubPullRequestSummary,
  GitHubRepositorySummary,
  GitHubReviewSummary,
  GitHubSyncStatus,
} from './githubTypes.js';
import type { GitRepositoryStore } from './repositoryStore.js';
import type { GitConnectionStore } from './connections.js';
import { githubGitProvider } from './provider.js';

interface OAuthStateEntry {
  state: string;
  userId: string;
  createdAt: number;
  used: boolean;
}

interface OAuthStateFile {
  version: 1;
  states: OAuthStateEntry[];
}

export interface GitHubIntegrationServiceOptions {
  accountStore: GitHubAccountStore;
  gitStore: GitRepositoryStore;
  connections: GitConnectionStore;
  authorization: AuthorizationService;
  auth: Auth;
  config: GitHubOAuthConfig;
  fetchImpl?: typeof fetch;
  allowLocalRemotes?: boolean;
}

const STATE_TTL_MS = 10 * 60 * 1000;

export class GitHubIntegrationService {
  private readonly accountStore: GitHubAccountStore;
  private readonly gitStore: GitRepositoryStore;
  private readonly connections: GitConnectionStore;
  private readonly authorization: AuthorizationService;
  private readonly auth: Auth;
  private readonly config: GitHubOAuthConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly stateFilePath: string;

  constructor(options: GitHubIntegrationServiceOptions) {
    this.accountStore = options.accountStore;
    this.gitStore = options.gitStore;
    this.connections = options.connections;
    this.authorization = options.authorization;
    this.auth = options.auth;
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.stateFilePath = path.join(this.accountStore.root, 'github-oauth-states.json');
  }

  private loadOAuthStates(): OAuthStateEntry[] {
    try {
      const raw = fs.readFileSync(this.stateFilePath, 'utf8');
      const parsed = JSON.parse(raw) as OAuthStateFile;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.states)) return [];
      const now = Date.now();
      return parsed.states.filter((entry) => {
        if (!entry || typeof entry.state !== 'string') return false;
        if (typeof entry.userId !== 'string') return false;
        if (typeof entry.createdAt !== 'number') return false;
        if (now - entry.createdAt > STATE_TTL_MS * 2) return false;
        return true;
      });
    } catch {
      return [];
    }
  }

  private saveOAuthStates(states: OAuthStateEntry[]): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
      const payload: OAuthStateFile = { version: 1, states };
      const temp = `${this.stateFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(temp, this.stateFilePath);
    } catch {
      try {
        fs.writeFileSync(this.stateFilePath, JSON.stringify({ version: 1, states }, null, 2), 'utf8');
      } catch {
        // Best effort; OAuth state remains in memory for this request only.
      }
    }
  }

  private apiFor(record: GitHubAccountRecord): GitHubApiClient {
    return new GitHubApiClient({
      token: record.accessToken,
      apiBaseUrl: this.config.apiBaseUrl,
      fetchImpl: this.fetchImpl,
      userAgent: this.config.userAgent,
    });
  }

  private async requireAccount(userId: string): Promise<GitHubAccountRecord> {
    const record = await this.accountStore.get(userId);
    if (!record) throw new GitHubAuthError('GitHub account is not connected');
    return record;
  }

  private async requireProjectAccess(jwt: VerifiedJwt, projectId: string, token: string): Promise<void> {
    try {
      await this.authorization.verifyProjectRole(jwt, projectId, token);
    } catch (error) {
      throw new GitAuthorizationError(
        error instanceof Error ? error.message : 'Not a project member',
      );
    }
  }

  private async requireProjectManage(jwt: VerifiedJwt, projectId: string, token: string): Promise<void> {
    const role = await this.requireProjectRole(jwt, projectId, token);
    if (role !== 'owner' && role !== 'admin') {
      throw new GitAuthorizationError('Only the project owner or an admin can manage this repository');
    }
  }

  private async requireProjectRole(jwt: VerifiedJwt, projectId: string, token: string): Promise<string> {
    try {
      return await this.authorization.verifyProjectRole(jwt, projectId, token);
    } catch (error) {
      throw new GitAuthorizationError(error instanceof Error ? error.message : 'Not a project member');
    }
  }

  // --- Account ---

  async getAccountStatus(userId: string): Promise<GitHubPublicAccount> {
    return this.accountStore.publicStatus(userId);
  }

  async getAccessToken(userId: string): Promise<string> {
    const record = await this.requireAccount(userId);
    return record.accessToken;
  }

  startOAuth(userId: string): { authorizationUrl: string; state: string } {
    const state = crypto.randomBytes(32).toString('hex');
    const states = this.loadOAuthStates();
    states.push({ state, userId, createdAt: Date.now(), used: false });
    // Keep only recent, unused states to bound the file.
    const cutoff = Date.now() - STATE_TTL_MS * 2;
    const trimmed = states.filter((entry) => entry.createdAt >= cutoff).slice(-1000);
    this.saveOAuthStates(trimmed);
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.config.scopes.join(' '),
      state,
    });
    const url = `${this.config.authorizationUrl}?${params.toString()}`;
    return { authorizationUrl: url, state };
  }

  async completeOAuth(userId: string, code: string, state: string): Promise<GitHubPublicAccount> {
    if (typeof code !== 'string' || code.trim() === '') throw new GitInputError('Missing OAuth code');
    const states = this.loadOAuthStates();
    const entry = states.find((item) => item.state === state);
    if (!entry || entry.used || entry.userId !== userId) {
      throw new GitInputError('Invalid or expired OAuth state');
    }
    if (Date.now() - entry.createdAt > STATE_TTL_MS) {
      const remaining = states.filter((item) => item.state !== state);
      this.saveOAuthStates(remaining);
      throw new GitInputError('OAuth state expired');
    }
    // Single-use: mark used and persist before exchanging the code.
    entry.used = true;
    this.saveOAuthStates(states);

    // Exchange code for token
    const tokenResponse = await this.fetchImpl(this.config.tokenUrl, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code,
        redirect_uri: this.config.redirectUri,
        state,
      }),
    });
    if (!tokenResponse.ok) {
      throw new GitHubApiError('GitHub token exchange failed', tokenResponse.status);
    }
    const tokenBody = (await tokenResponse.json()) as { access_token?: string; scope?: string };
    if (!tokenBody.access_token) throw new GitHubApiError('GitHub did not return an access token', 502);
    const accessToken = tokenBody.access_token;
    const scopes = (tokenBody.scope ?? this.config.scopes.join(',')).split(/[,\s]+/).filter(Boolean);

    const api = new GitHubApiClient({ token: accessToken, apiBaseUrl: this.config.apiBaseUrl, fetchImpl: this.fetchImpl, userAgent: this.config.userAgent });
    const user = await api.getAuthenticatedUser();

    const now = new Date().toISOString();
    const existing = await this.accountStore.get(userId);
    const record: GitHubAccountRecord = {
      userId,
      githubUserId: String(user.id),
      login: user.login,
      scopes,
      connectedAt: existing?.connectedAt ?? now,
      updatedAt: now,
      accessToken,
    };
    await this.accountStore.put(record);
    const remaining = this.loadOAuthStates().filter((item) => item.state !== state);
    this.saveOAuthStates(remaining);
    return {
      connected: true,
      githubUserId: record.githubUserId,
      login: record.login,
      scopes: record.scopes,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
    };
  }

  async disconnect(userId: string): Promise<void> {
    const record = await this.accountStore.get(userId);
    if (record && this.config.clientId && this.config.clientSecret) {
      try {
        await GitHubApiClient.revokeToken(this.config.clientId, this.config.clientSecret, record.accessToken, this.fetchImpl);
      } catch {
        // Revocation is best effort.
      }
    }
    await this.accountStore.delete(userId);
  }

  // --- Repositories ---

  async listRepositories(userId: string): Promise<GitHubRepositorySummary[]> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.listRepositories();
  }

  async getRepository(userId: string, owner: string, repo: string): Promise<GitHubRepositorySummary> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.getRepository(owner, repo);
  }

  async listBranches(userId: string, owner: string, repo: string): Promise<GitHubBranchSummary[]> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.listBranches(owner, repo);
  }

  // --- Project connection ---

  async connectRepositoryToProject(
    jwt: VerifiedJwt,
    accessToken: string,
    projectId: string,
    userId: string,
    input: { owner: string; repo: string; remoteUrl?: string },
  ): Promise<{ repository: GitHubRepositorySummary; cloneUrl: string }> {
    if (!this.isUuid(projectId)) throw new GitInputError('Invalid project id');
    await this.requireProjectManage(jwt, projectId, accessToken);
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    const repository = await api.getRepository(input.owner, input.repo);
    // verify branch access
    await api.listBranches(repository.owner, repository.name);
    const cloneUrl = input.remoteUrl?.trim() || repository.cloneUrl;
    return { repository, cloneUrl };
  }

  private isUuid(value: unknown): boolean {
    return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  }

  // --- Pull requests ---

  async listPullRequests(userId: string, owner: string, repo: string, state: 'open' | 'closed' | 'all' = 'open'): Promise<GitHubPullRequestSummary[]> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.listPullRequests(owner, repo, state);
  }

  async getPullRequest(userId: string, owner: string, repo: string, number: number): Promise<GitHubPullRequestDetail> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    const detail = await api.getPullRequest(owner, repo, number);
    const reviews = await api.listReviews(owner, repo, number);
    const lastReview = reviews.length > 0 ? reviews[reviews.length - 1] : null;
    return { ...detail, reviewState: lastReview?.state ?? null };
  }

  async createPullRequest(
    userId: string,
    owner: string,
    repo: string,
    input: { title: string; body?: string; head: string; base: string },
  ): Promise<GitHubPullRequestSummary> {
    if (!input.title?.trim()) throw new GitInputError('Pull request title is required');
    if (!input.head?.trim() || !input.base?.trim()) throw new GitInputError('Source and target branches are required');
    if (input.head === input.base) throw new GitInputError('Source and target branches must differ');

    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);

    // verify branches belong to repo
    const branches = await api.listBranches(owner, repo);
    const names = new Set(branches.map((b) => b.name));
    if (!names.has(input.head)) throw new GitInputError('Source branch does not belong to this repository');
    if (!names.has(input.base)) throw new GitInputError('Target branch does not belong to this repository');

    // prevent duplicates
    const existing = await api.listPullRequests(owner, repo, 'open');
    const duplicate = existing.find((pr) => pr.head === input.head && pr.base === input.base);
    if (duplicate) throw new GitInputError('An open pull request already exists for these branches');

    return api.createPullRequest(owner, repo, {
      title: input.title.trim(),
      body: input.body,
      head: input.head,
      base: input.base,
    });
  }

  async listPullRequestFiles(userId: string, owner: string, repo: string, number: number): Promise<GitHubPullRequestFile[]> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.listPullRequestFiles(owner, repo, number);
  }

  async listReviews(userId: string, owner: string, repo: string, number: number): Promise<GitHubReviewSummary[]> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.listReviews(owner, repo, number);
  }

  async submitReview(
    userId: string,
    owner: string,
    repo: string,
    number: number,
    input: { body?: string; event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT' },
  ): Promise<GitHubReviewSummary> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.createReview(owner, repo, number, input);
  }

  async listComments(userId: string, owner: string, repo: string, number: number): Promise<GitHubCommentSummary[]> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.listComments(owner, repo, number);
  }

  async addComment(userId: string, owner: string, repo: string, number: number, body: string): Promise<GitHubCommentSummary> {
    if (!body?.trim()) throw new GitInputError('Comment body is required');
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    return api.createComment(owner, repo, number, body.trim());
  }

  // --- Sync status ---

  async getSyncStatus(
    userId: string,
    owner: string,
    repo: string,
    branch: string,
    localSha: string | null,
  ): Promise<GitHubSyncStatus> {
    const record = await this.requireAccount(userId);
    const api = this.apiFor(record);
    const remoteBranch = await api.getBranch(owner, repo, branch);
    const remoteSha = remoteBranch?.commitSha ?? null;
    if (!localSha || !remoteSha) {
      return { branch, localSha, remoteSha, state: 'unknown', aheadBy: 0, behindBy: 0 };
    }
    if (localSha === remoteSha) {
      return { branch, localSha, remoteSha, state: 'in_sync', aheadBy: 0, behindBy: 0 };
    }
    try {
      const comparison = await api.compareCommits(owner, repo, remoteSha, localSha);
      const aheadBy = comparison.aheadBy;
      const behindBy = comparison.behindBy;
      let state: GitHubSyncStatus['state'];
      if (aheadBy > 0 && behindBy > 0) state = 'diverged';
      else if (aheadBy > 0) state = 'ahead';
      else if (behindBy > 0) state = 'behind';
      else state = 'in_sync';
      return { branch, localSha, remoteSha, state, aheadBy, behindBy };
    } catch {
      return { branch, localSha, remoteSha, state: 'unknown', aheadBy: 0, behindBy: 0 };
    }
  }

  // --- helpers for server wiring ---
  static createOAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GitHubOAuthConfig {
    const clientId = env.GITHUB_CLIENT_ID?.trim() ?? '';
    const clientSecret = env.GITHUB_CLIENT_SECRET?.trim() ?? '';
    const redirectUri = env.GITHUB_OAUTH_REDIRECT_URI?.trim() ?? 'http://localhost:5173/auth/github/callback';
    const scopes = (env.GITHUB_OAUTH_SCOPES?.trim() ?? 'repo read:user').split(/\s+/).filter(Boolean);
    return {
      clientId,
      clientSecret,
      redirectUri,
      scopes: scopes.length > 0 ? scopes : ['repo', 'read:user'],
      authorizationUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      apiBaseUrl: env.GITHUB_API_BASE_URL?.trim() || 'https://api.github.com',
      userAgent: 'Tandem-Collaboration-Server',
    };
  }
}
