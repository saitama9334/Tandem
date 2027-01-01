import type { GitConnectionStore } from './connections.js';
import {
  BranchNotFoundError,
  GitCommandError,
  GitInputError,
  PushAuthenticationError,
  PushAuthenticationRequiredError,
  PushError,
  PushNetworkError,
  PushRejectedError,
  RepositoryEmptyError,
  RepositoryNotFoundError,
} from './errors.js';
import { isValidBranchName, validateRemoteUrl } from './paths.js';
import type { GitRepositoryStore, RepositoryContext } from './repositoryStore.js';
import {
  noRemoteCredentials,
  type RemoteCredentialProvider,
  type RemoteCredentials,
} from './remoteCredentials.js';
import type { GitActor, RepositoryAuthorization } from './service.js';
import type { PushResult, RepositoryConnection } from './types.js';

/**
 * Provider-independent remote push for Phase 12.4.
 *
 * Push talks to the connection's configured remote URL with Git itself. It
 * never force-pushes. Credentials come only from a RemoteCredentialProvider
 * and are passed to Git through environment configuration for one command
 * only, so they never appear in process arguments, responses or logs.
 * When no provider supplies credentials for an HTTP(S) remote, push stops with
 * an explicit authentication-required error.
 */

export interface GitPushServiceOptions {
  store: GitRepositoryStore;
  connections: GitConnectionStore;
  access: RepositoryAuthorization;
  credentials?: RemoteCredentialProvider;
  /**
   * Test-only hook. When true, local filesystem remotes are accepted so tests
   * can push to temporary bare repositories. Public wiring never enables it.
   */
  allowLocalRemotes?: boolean;
}

interface BranchRefRecord {
  readonly name: string;
  readonly commitSha: string;
}

const shaPattern = /^[0-9a-f]{40}$/;

export type RemoteFailureKind = 'auth' | 'non_fast_forward' | 'network' | 'rejected';

/** Classify a Git remote error text without exposing it in responses. */
export function classifyPushFailure(text: string): RemoteFailureKind {
  const lower = text.toLowerCase();
  if (
    /authentication failed|could not read username|could not read password|invalid username or password|permission denied|access denied|http basic: access denied|403 forbidden|401 unauthorized|terminal prompts disabled|support for password authentication was removed/.test(
      lower,
    )
  ) {
    return 'auth';
  }
  if (
    /non-fast-forward|non fast forward|fetch first|\[rejected\]|updates were rejected|remote contains work that you do not/.test(
      lower,
    )
  ) {
    return 'non_fast_forward';
  }
  if (
    /could not resolve host|unable to access|connection timed out|connection refused|network is unreachable|failed to connect|operation timed out|operation too slow|timed out|\bssl\b|\btls\b|proxy/.test(
      lower,
    )
  ) {
    return 'network';
  }
  return 'rejected';
}

function remoteFailure(error: GitCommandError, action: 'ls-remote' | 'push'): Error {
  const kind = classifyPushFailure(`${error.stderr}\n${error.message}`);
  if (kind === 'auth') {
    return new PushAuthenticationError(
      'The remote rejected authentication. Check the configured credentials and try again.',
    );
  }
  if (kind === 'non_fast_forward') {
    return new PushRejectedError(
      'The remote branch has commits that your local branch does not have. Pull or merge those changes before pushing. Tandem never force-pushes.',
      'non_fast_forward',
    );
  }
  if (kind === 'network') {
    return new PushNetworkError();
  }
  return new PushRejectedError(
    action === 'ls-remote'
      ? 'Could not read the remote repository. Check the remote URL and your access.'
      : 'The remote repository rejected the push.',
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validatePushRemoteUrl(url: unknown, allowLocalRemotes: boolean): string {
  if (allowLocalRemotes && typeof url === 'string') {
    const trimmed = url.trim();
    const looksHttp = /^https?:\/\//i.test(trimmed);
    const looksSsh = /^ssh:\/\//i.test(trimmed) || /^[^@\s]+@[^:\s]+:/.test(trimmed);
    if (
      trimmed.length > 0 &&
      trimmed.length <= 500 &&
      !trimmed.includes('\0') &&
      !looksHttp &&
      !looksSsh
    ) {
      return trimmed;
    }
  }
  return validateRemoteUrl(url);
}

function remoteScheme(url: string): 'http' | 'ssh' | 'local' {
  if (/^https?:\/\//i.test(url)) return 'http';
  if (/^ssh:\/\//i.test(url) || /^[^@\s]+@[^:\s]+:/.test(url)) return 'ssh';
  return 'local';
}

function credentialEnv(credentials: RemoteCredentials): Record<string, string> {
  const token = Buffer.from(
    `${credentials.username}:${credentials.password}`,
    'utf8',
  ).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${token}`,
  };
}

export class GitPushService {
  private readonly store: GitRepositoryStore;
  private readonly connections: GitConnectionStore;
  private readonly access: RepositoryAuthorization;
  private readonly credentials: RemoteCredentialProvider;
  private readonly allowLocalRemotes: boolean;

  constructor(options: GitPushServiceOptions) {
    this.store = options.store;
    this.connections = options.connections;
    this.access = options.access;
    this.credentials = options.credentials ?? noRemoteCredentials;
    this.allowLocalRemotes = options.allowLocalRemotes === true;
  }

  async push(actor: GitActor, input: { branch?: unknown } = {}): Promise<PushResult> {
    await this.access.requireWrite(actor);
    let requestedBranch: string | undefined;
    if (input?.branch !== undefined && input.branch !== null && input.branch !== '') {
      if (!isValidBranchName(input.branch)) throw new GitInputError('Invalid branch name');
      requestedBranch = input.branch;
    }

    return this.store.withRepository(actor.projectId, async (context) => {
      const connection = await this.requireConnection(context.projectId);
      const refs = await this.readRefs(context);
      if (refs.length === 0) {
        throw new RepositoryEmptyError('This repository has no commits to push yet.');
      }
      const current = this.resolveCurrentBranch(context, connection, refs);
      if (!current) throw new RepositoryEmptyError();
      const branch = requestedBranch ?? current.currentBranch;
      if (!branch) throw new RepositoryEmptyError();
      const ref = refs.find((item) => item.name === branch);
      if (!ref) throw new BranchNotFoundError(`Branch "${branch}" does not exist`);
      if (!shaPattern.test(ref.commitSha)) {
        throw new PushError('The local branch could not be read.');
      }
      const localSha = ref.commitSha;

      const remoteUrl = validatePushRemoteUrl(connection.remoteUrl, this.allowLocalRemotes);
      const scheme = remoteScheme(remoteUrl);
      const localAllowArgs =
        this.allowLocalRemotes && scheme === 'local'
          ? ['-c', 'protocol.file.allow=always']
          : [];
      let env: Record<string, string> = {};
      if (scheme === 'http') {
        let credentials: RemoteCredentials | null;
        try {
          credentials = await this.credentials.getCredentials({
            projectId: context.projectId,
            remoteUrl,
            branch,
          });
        } catch {
          throw new PushError('Remote credentials could not be loaded.');
        }
        if (!credentials) {
          throw new PushAuthenticationRequiredError();
        }
        if (
          typeof credentials.username !== 'string' ||
          typeof credentials.password !== 'string' ||
          credentials.username.length === 0 ||
          credentials.password.length === 0
        ) {
          throw new PushAuthenticationError('The credential provider returned invalid credentials.');
        }
        env = credentialEnv(credentials);
      }

      let remoteSha: string | null = null;
      try {
        const listed = await context.git(
          [
            ...localAllowArgs,
            '-c',
            'credential.helper=',
            'ls-remote',
            '--heads',
            remoteUrl,
            `refs/heads/${branch}`,
          ],
          { env },
        );
        for (const line of listed.stdout.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed.endsWith(`refs/heads/${branch}`)) continue;
          const [sha, refName] = trimmed.split(/\s+/);
          if (refName === `refs/heads/${branch}` && sha && shaPattern.test(sha)) {
            remoteSha = sha;
            break;
          }
        }
      } catch (error) {
        if (error instanceof GitCommandError) throw remoteFailure(error, 'ls-remote');
        throw error;
      }

      const now = new Date().toISOString();
      if (remoteSha === localSha) {
        await this.updateAfterPush(context, connection, branch, localSha, now);
        return {
          branch,
          commitSha: localSha,
          remoteUrl,
          remoteBranchExisted: true,
          upToDate: true,
          pushed: false,
        };
      }

      try {
        await context.git(
          [
            ...localAllowArgs,
            '-c',
            'credential.helper=',
            'push',
            '--porcelain',
            remoteUrl,
            `refs/heads/${branch}:refs/heads/${branch}`,
          ],
          { env },
        );
      } catch (error) {
        if (error instanceof GitCommandError) throw remoteFailure(error, 'push');
        throw error;
      }

      await this.updateAfterPush(context, connection, branch, localSha, now);
      return {
        branch,
        commitSha: localSha,
        remoteUrl,
        remoteBranchExisted: remoteSha !== null,
        upToDate: false,
        pushed: true,
      };
    });
  }

  private async updateAfterPush(
    context: RepositoryContext,
    connection: RepositoryConnection,
    branch: string,
    sha: string,
    now: string,
  ): Promise<void> {
    try {
      await context.git(['update-ref', `refs/remotes/origin/${branch}`, sha]);
    } catch {
      // The tracking ref is optional; the push already succeeded.
    }
    try {
      await this.connections.put({
        ...connection,
        lastSyncedAt: now,
        lastSyncCommit: sha,
        status: 'connected',
        updatedAt: now,
      });
    } catch {
      // The push already succeeded; metadata is refreshed best effort.
    }
  }

  private async requireConnection(projectId: string): Promise<RepositoryConnection> {
    const connection = await this.connections.get(projectId);
    if (!connection) {
      throw new RepositoryNotFoundError('This project has no connected Git repository');
    }
    return connection;
  }

  private async readRefs(context: RepositoryContext): Promise<BranchRefRecord[]> {
    const result = await context.git([
      'for-each-ref',
      '--format=%(refname:short)%09%(objectname)',
      'refs/heads',
    ]);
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

  private resolveCurrentBranch(
    context: RepositoryContext,
    connection: RepositoryConnection,
    refs: BranchRefRecord[],
  ): { currentBranch: string | null } {
    if (refs.length === 0) return { currentBranch: null };
    const names = new Set(refs.map((ref) => ref.name));
    if (connection.currentBranch && names.has(connection.currentBranch)) {
      return { currentBranch: connection.currentBranch };
    }
    if (names.has(context.metadata.defaultBranch)) {
      return { currentBranch: context.metadata.defaultBranch };
    }
    return { currentBranch: refs[0]?.name ?? null };
  }
}

