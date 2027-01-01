import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthorizationService } from '../src/authorization.js';
import type { Auth, VerifiedJwt } from '../src/auth.js';
import { GitRepositoryStore } from '../src/git/repositoryStore.js';
import { GitConnectionStore } from '../src/git/connections.js';
import { GitHubAccountStore } from '../src/git/githubAccountStore.js';
import { GitHubIntegrationService } from '../src/git/githubService.js';
import { GitInputError, GitAuthorizationError } from '../src/git/errors.js';
import { GitHubApiError, GitHubAuthError, GitHubRateLimitError, GitHubNotFoundError } from '../src/git/githubApi.js';

const PROJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = '99999999-9999-4999-8999-999999999999';

function makeAuth(): Auth {
  return {} as unknown as Auth;
}

function makeAuthorization(roles: Record<string, string | null>) {
  return new AuthorizationService({
    auth: {} as unknown as Auth,
    getProjectRole: async (userId, projectId) => (roles[`${projectId}:${userId}`] ?? null) as 'owner' | 'admin' | 'member' | 'viewer' | null,
    verifyFile: async () => true,
  });
}

let tempDirs: string[] = [];
let root: string;
let store: GitRepositoryStore;
let connections: GitConnectionStore;
let accountStore: GitHubAccountStore;
let service: GitHubIntegrationService;

function jwt(userId = USER): VerifiedJwt {
  return {
    userId,
    issuer: 'test',
    audience: 'authenticated',
    subject: userId,
    expiresAt: 0,
  } as VerifiedJwt;
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    return handler(url, init);
  }) as unknown as typeof fetch;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-github-'));
  tempDirs.push(root);
  store = new GitRepositoryStore({ repositoryRoot: root, commandTimeoutMs: 20000 });
  connections = new GitConnectionStore(root);
  accountStore = new GitHubAccountStore({ storageRoot: root, encryptionKey: 'test-key' });
  service = new GitHubIntegrationService({
    accountStore,
    gitStore: store,
    connections,
    authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
    auth: makeAuth(),
    config: {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'http://localhost/cb',
      scopes: ['repo', 'read:user'],
      authorizationUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      apiBaseUrl: 'https://api.github.com',
      userAgent: 'Tandem-Test',
    },
    fetchImpl: mockFetch(() => new Response('{}', { status: 200 })),
  });
});

afterEach(async () => {
  for (const dir of tempDirs) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  tempDirs = [];
  vi.restoreAllMocks();
});

describe('GitHub OAuth state validation', () => {
  it('generates an authorization URL with state', () => {
    const result = service.startOAuth(USER);
    expect(result.authorizationUrl).toContain('client_id=client-id');
    expect(result.state).toHaveLength(64);
  });

  it('rejects an invalid state on callback', async () => {
    await expect(
      service.completeOAuth(USER, 'code', 'not-a-state'),
    ).rejects.toBeInstanceOf(GitInputError);
  });

  it('rejects state belonging to another user', async () => {
    const { state } = service.startOAuth('other-user');
    await expect(service.completeOAuth(USER, 'code', state)).rejects.toBeInstanceOf(GitInputError);
  });

  it('completes OAuth and stores an encrypted account', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes('access_token')) {
        return new Response(JSON.stringify({ access_token: 'ghp_secret', scope: 'repo' }), { status: 200 });
      }
      if (url.endsWith('/user')) {
        return new Response(JSON.stringify({ id: 42, login: 'octocat' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo', 'read:user'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const { state } = service.startOAuth(USER);
    const status = await service.completeOAuth(USER, 'code123', state);
    expect(status.connected).toBe(true);
    expect(status.login).toBe('octocat');

    const stored = await accountStore.get(USER);
    expect(stored?.accessToken).toBe('ghp_secret');
    // file must not contain plaintext token
    const raw = await fs.readFile(path.join(root, 'github-accounts.json'), 'utf8');
    expect(raw).not.toContain('ghp_secret');
  });

  it('disconnects and removes stored account', async () => {
    const fetchImpl = mockFetch(() => new Response('{}', { status: 200 }));
    // seed account
    await accountStore.put({
      userId: USER,
      githubUserId: '42',
      login: 'octocat',
      scopes: ['repo'],
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      accessToken: 'ghp_secret',
    });
    await service.disconnect(USER);
    const status = await service.getAccountStatus(USER);
    expect(status.connected).toBe(false);
  });
});

describe('GitHub repository listing and access', () => {
  beforeEach(async () => {
    await accountStore.put({
      userId: USER,
      githubUserId: '42',
      login: 'octocat',
      scopes: ['repo'],
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      accessToken: 'ghp_secret',
    });
  });

  it('lists repositories for connected account', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes('/user/repos')) {
        return new Response(JSON.stringify([{ id: 1, name: 'repo', full_name: 'octocat/repo', default_branch: 'main', private: false, html_url: 'u', clone_url: 'c', owner: { login: 'octocat' } }]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const repos = await service.listRepositories(USER);
    expect(repos).toHaveLength(1);
    expect(repos[0].name).toBe('repo');
  });

  it('throws auth error when account not connected', async () => {
    await accountStore.delete(USER);
    await expect(service.listRepositories(USER)).rejects.toBeInstanceOf(GitHubAuthError);
  });

  it('handles rate limits', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes('/user/repos')) {
        return new Response(JSON.stringify({ message: 'rate limited' }), { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    await expect(service.listRepositories(USER)).rejects.toBeInstanceOf(GitHubRateLimitError);
  });
});

describe('GitHub pull requests', () => {
  beforeEach(async () => {
    await accountStore.put({
      userId: USER,
      githubUserId: '42',
      login: 'octocat',
      scopes: ['repo'],
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      accessToken: 'ghp_secret',
    });
  });

  it('creates a pull request with valid branches', async () => {
    const fetchImpl = mockFetch((url, init) => {
      if (url.includes('/branches?')) {
        const branches = [{ name: 'feature' }, { name: 'main' }].map((b) => ({ name: b.name, commit: { sha: 's' }, "protected": false }));
        return new Response(JSON.stringify(branches), { status: 200 });
      }
      if (url.includes('/pulls') && init?.method === 'POST') {
        return new Response(JSON.stringify({ number: 7, title: 'PR', body: 'desc', state: 'open', draft: false, head: { ref: 'feature' }, base: { ref: 'main' }, user: { login: 'octocat' }, created_at: 'now', updated_at: 'now' }), { status: 201 });
      }
      if (url.includes('/pulls?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const pr = await service.createPullRequest(USER, 'octocat', 'repo', {
      title: 'PR',
      body: 'desc',
      head: 'feature',
      base: 'main',
    });
    expect(pr.number).toBe(7);
  });

  it('rejects invalid source branch', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes('/branches?')) {
        return new Response(JSON.stringify([{ name: 'main', commit: { sha: 's' }, "protected": false }]), { status: 200 });
      }
      if (url.includes('/pulls?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    await expect(
      service.createPullRequest(USER, 'octocat', 'repo', { title: 'PR', head: 'nope', base: 'main' }),
    ).rejects.toBeInstanceOf(GitInputError);
  });

  it('prevents duplicate pull requests', async () => {
    const fetchImpl = mockFetch((url, init) => {
      if (url.includes('/branches?')) {
        return new Response(JSON.stringify([{ name: 'feature', commit: { sha: 's' }, "protected": false }, { name: 'main', commit: { sha: 's' }, "protected": false }]), { status: 200 });
      }
      if (url.includes('/pulls?')) {
        return new Response(JSON.stringify([{ number: 1, title: 'existing', body: '', state: 'open', draft: false, head: { ref: 'feature' }, base: { ref: 'main' }, user: { login: 'x' }, created_at: 'n', updated_at: 'n' }]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    await expect(
      service.createPullRequest(USER, 'octocat', 'repo', { title: 'PR', head: 'feature', base: 'main' }),
    ).rejects.toBeInstanceOf(GitInputError);
  });

  it('retrieves pull request details', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.match(/\/pulls\/\d+$/)) {
        return new Response(JSON.stringify({ number: 7, title: 'PR', body: 'desc', state: 'open', draft: false, head: { ref: 'feature' }, base: { ref: 'main' }, user: { login: 'octocat' }, created_at: 'now', updated_at: 'now', mergeable: true, changed_files: 2, additions: 5, deletions: 1, commits: 1, html_url: 'url' }), { status: 200 });
      }
      if (url.includes('/reviews?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const detail = await service.getPullRequest(USER, 'octocat', 'repo', 7);
    expect(detail.number).toBe(7);
    expect(detail.changedFiles).toBe(2);
  });
});

describe('GitHub review workflow and permissions', () => {
  beforeEach(async () => {
    await accountStore.put({
      userId: USER,
      githubUserId: '42',
      login: 'octocat',
      scopes: ['repo'],
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      accessToken: 'ghp_secret',
    });
  });

  it('submits an approval', async () => {
    const fetchImpl = mockFetch((url, init) => {
      if (url.includes('/reviews') && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 9, user: { login: 'octocat' }, state: 'APPROVED', body: 'lgtm', submitted_at: 'now' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const review = await service.submitReview(USER, 'octocat', 'repo', 1, { event: 'APPROVE', body: 'lgtm' });
    expect(review.state).toBe('APPROVED');
  });

  it('handles 404 on missing PR', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.match(/\/pulls\/\d+$/)) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      if (url.includes('/reviews?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    await expect(service.getPullRequest(USER, 'octocat', 'repo', 999)).rejects.toBeInstanceOf(GitHubNotFoundError);
  });
});

describe('GitHub unauthorized project access', () => {
  it('enforces Tandem project permissions independently', async () => {
    const authz = makeAuthorization({}); // no roles
    const svc = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: authz,
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl: mockFetch(() => new Response('{}', { status: 200 })),
    });
    await expect(
      svc.connectRepositoryToProject(jwt(), 'token', PROJECT_A, USER, { owner: 'o', repo: 'r' }),
    ).rejects.toBeInstanceOf(GitAuthorizationError);
  });
});

describe('GitHub sync status', () => {
  beforeEach(async () => {
    await accountStore.put({
      userId: USER,
      githubUserId: '42',
      login: 'octocat',
      scopes: ['repo'],
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      accessToken: 'ghp_secret',
    });
  });

  it('reports in_sync when SHAs match', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes('/branches/')) {
        return new Response(JSON.stringify({ name: 'main', commit: { sha: 'abc' } }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const status = await service.getSyncStatus(USER, 'octocat', 'repo', 'main', 'abc');
    expect(status.state).toBe('in_sync');
  });

  it('reports ahead/behind via compare', async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes('/branches/')) {
        return new Response(JSON.stringify({ name: 'main', commit: { sha: 'remote' } }), { status: 200 });
      }
      if (url.includes('/compare/')) {
        return new Response(JSON.stringify({ ahead_by: 2, behind_by: 1, status: 'diverged' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    service = new GitHubIntegrationService({
      accountStore,
      gitStore: store,
      connections,
      authorization: makeAuthorization({ [`${PROJECT_A}:${USER}`]: 'owner' }),
      auth: makeAuth(),
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://localhost/cb',
        scopes: ['repo'],
        authorizationUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        apiBaseUrl: 'https://api.github.com',
        userAgent: 'Tandem-Test',
      },
      fetchImpl,
    });
    const status = await service.getSyncStatus(USER, 'octocat', 'repo', 'main', 'local');
    expect(status.state).toBe('diverged');
    expect(status.aheadBy).toBe(2);
    expect(status.behindBy).toBe(1);
  });
});

describe('Token storage protection', () => {
  it('does not store plaintext token in account file', async () => {
    await accountStore.put({
      userId: USER,
      githubUserId: '42',
      login: 'octocat',
      scopes: ['repo'],
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      accessToken: 'super-secret-token',
    });
    const raw = await fs.readFile(path.join(root, 'github-accounts.json'), 'utf8');
    expect(raw).not.toContain('super-secret-token');
    const record = await accountStore.get(USER);
    expect(record?.accessToken).toBe('super-secret-token');
  });
});
