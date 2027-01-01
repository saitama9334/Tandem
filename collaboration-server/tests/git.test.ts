import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthorizationService, type CollaborationRole } from '../src/authorization.js';
import type { Auth, VerifiedJwt } from '../src/auth.js';
import { runGit } from '../src/git/gitRunner.js';
import { GitRepositoryStore } from '../src/git/repositoryStore.js';
import { createGitService, type GitActor } from '../src/git/service.js';
import {
  assertInsideRoot,
  isValidBranchName,
  repositoryDirectory,
  validateRemoteUrl,
} from '../src/git/paths.js';
import {
  GitAuthorizationError,
  GitInputError,
  InvalidRepositoryError,
  RepositoryExistsError,
  RepositoryNotFoundError,
} from '../src/git/errors.js';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let root: string;
let store: GitRepositoryStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-git-test-'));
  store = new GitRepositoryStore({ repositoryRoot: root, commandTimeoutMs: 15000 });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function makeService(roles: Record<string, CollaborationRole>) {
  const authorization = new AuthorizationService({
    auth: {} as unknown as Auth,
    getProjectRole: async (userId, projectId) => roles[`${projectId}:${userId}`] ?? null,
    verifyFile: async () => true,
  });
  const service = createGitService(store, authorization);
  const actor = (projectId: string, userId = 'user-1'): GitActor => ({
    jwt: {
      userId,
      issuer: 'test',
      audience: 'authenticated',
      subject: userId,
      expiresAt: 0,
    } as VerifiedJwt,
    projectId,
  });
  return { service, actor };
}

async function seedCommit(projectId: string, message = 'initial'): Promise<string> {
  const directory = repositoryDirectory(root, projectId);
  const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const { stdout } = await runGit(
    [
      '-c',
      'user.name=Tester',
      '-c',
      'user.email=tester@example.com',
      'commit-tree',
      emptyTree,
      '-m',
      message,
    ],
    { cwd: directory },
  );
  const sha = stdout.trim();
  await runGit(['update-ref', 'refs/heads/main', sha], { cwd: directory });
  return sha;
}

describe('Tandem Git repository foundation', () => {
  describe('repository initialization', () => {
    it('initializes an isolated bare repository with metadata', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'member' });

      const metadata = await service.initializeRepository(actor(PROJECT_A), {
        name: 'tandem-app',
      });

      expect(metadata.identity.projectId).toBe(PROJECT_A);
      expect(metadata.identity.repositoryId).toMatch(UUID_PATTERN);
      expect(metadata.identity.repositoryId).not.toBe(PROJECT_A);
      expect(metadata.name).toBe('tandem-app');
      expect(metadata.defaultBranch).toBe('main');
      expect(metadata.provider).toBe('local');

      const directory = repositoryDirectory(root, PROJECT_A);
      const stat = await fs.stat(directory);
      expect(stat.isDirectory()).toBe(true);

      const { stdout } = await runGit(['rev-parse', '--is-bare-repository'], {
        cwd: directory,
      });
      expect(stdout.trim()).toBe('true');
    });

    it('rejects duplicate initialization for the same project', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      await expect(service.initializeRepository(actor(PROJECT_A))).rejects.toBeInstanceOf(
        RepositoryExistsError,
      );
    });

    it('supports a custom default branch', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      const metadata = await service.initializeRepository(actor(PROJECT_A), {
        defaultBranch: 'trunk',
      });

      expect(metadata.defaultBranch).toBe('trunk');
      const { stdout } = await runGit(['symbolic-ref', 'HEAD'], {
        cwd: repositoryDirectory(root, PROJECT_A),
      });
      expect(stdout.trim()).toBe('refs/heads/trunk');
    });

    it('rejects an invalid default branch name', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await expect(
        service.initializeRepository(actor(PROJECT_A), { defaultBranch: '../bad' }),
      ).rejects.toBeInstanceOf(GitInputError);
    });
  });

  describe('repository identification', () => {
    it('returns a stable identity across reads', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      const first = await service.getRepository(actor(PROJECT_A));
      const second = await service.getRepository(actor(PROJECT_A));

      expect(first).toEqual(second);
      expect(first.identity.projectId).toBe(PROJECT_A);
      expect(first.identity.repositoryId).toMatch(UUID_PATTERN);
    });

    it('exposes branches, commits and commit details', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      // A fresh empty repository has no branch commits yet.
      expect(await service.listBranches(actor(PROJECT_A))).toEqual([]);
      expect(await service.listCommits(actor(PROJECT_A))).toEqual([]);

      const sha = await seedCommit(PROJECT_A, 'first commit');

      const branches = await service.listBranches(actor(PROJECT_A));
      expect(branches).toEqual([{ name: 'main', commitSha: sha, isDefault: true }]);

      const commits = await service.listCommits(actor(PROJECT_A));
      expect(commits).toHaveLength(1);
      expect(commits[0].sha).toBe(sha);
      expect(commits[0].subject).toBe('first commit');

      const commit = await service.getCommit(actor(PROJECT_A), sha);
      expect(commit.sha).toBe(sha);
      expect(commit.subject).toBe('first commit');
      expect(commit.authorName).toBe('Tester');
    });

    it('reports an unknown sync state without a remote branch', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      const sync = await service.getSyncStatus(actor(PROJECT_A));
      expect(sync.state).toBe('unknown');
      expect(sync.branch).toBe('main');
    });

    it('stores and lists validated remotes', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      const remote = await service.addRemote(actor(PROJECT_A), {
        name: 'origin',
        url: 'https://github.com/example/repo.git',
      });
      expect(remote).toEqual({
        name: 'origin',
        url: 'https://github.com/example/repo.git',
      });
      expect(await service.listRemotes(actor(PROJECT_A))).toEqual([remote]);
    });
  });

  describe('repository isolation', () => {
    it('keeps repositories separate per project', async () => {
      const { service, actor } = makeService({
        [`${PROJECT_A}:user-1`]: 'owner',
        [`${PROJECT_B}:user-1`]: 'owner',
      });

      const metaA = await service.initializeRepository(actor(PROJECT_A));
      const metaB = await service.initializeRepository(actor(PROJECT_B));

      expect(metaA.identity.repositoryId).not.toBe(metaB.identity.repositoryId);
      expect(repositoryDirectory(root, PROJECT_A)).not.toBe(repositoryDirectory(root, PROJECT_B));

      const shaA = await seedCommit(PROJECT_A, 'only in A');

      expect(await service.listCommits(actor(PROJECT_A))).toHaveLength(1);
      expect(await service.listCommits(actor(PROJECT_B))).toEqual([]);
      expect(await service.listBranches(actor(PROJECT_B))).toEqual([]);

      // Deleting one project's repository must not affect the other.
      await service.deleteRepository(actor(PROJECT_B));
      await expect(service.getRepository(actor(PROJECT_B))).rejects.toBeInstanceOf(
        RepositoryNotFoundError,
      );

      const kept = await service.getRepository(actor(PROJECT_A));
      expect(kept.identity.projectId).toBe(PROJECT_A);
      expect((await service.listBranches(actor(PROJECT_A)))[0].commitSha).toBe(shaA);
    });
  });

  describe('path validation', () => {
    it('rejects invalid project ids before touching storage', async () => {
      await expect(store.initialize('../escape')).rejects.toBeInstanceOf(GitInputError);
      await expect(store.initialize('')).rejects.toBeInstanceOf(GitInputError);
      await expect(store.get('not-a-uuid')).rejects.toBeInstanceOf(GitInputError);
    });

    it('keeps derived paths inside the storage root', () => {
      expect(() => repositoryDirectory(root, '../escape')).toThrow(GitInputError);
      expect(() => assertInsideRoot(root, path.join(root, '..', 'outside'))).toThrow(
        GitInputError,
      );
      expect(() => assertInsideRoot(root, root)).toThrow(GitInputError);
      expect(assertInsideRoot(root, path.join(root, 'sub', 'repo'))).toBe(
        path.resolve(root, 'sub', 'repo'),
      );
    });

    it('validates branch and remote names', () => {
      expect(isValidBranchName('main')).toBe(true);
      expect(isValidBranchName('feature/git-foundation')).toBe(true);
      expect(isValidBranchName('../main')).toBe(false);
      expect(isValidBranchName('-x')).toBe(false);
      expect(isValidBranchName('has space')).toBe(false);
      expect(isValidBranchName('')).toBe(false);
    });

    it('rejects dangerous remote URLs and names', async () => {
      expect(() => validateRemoteUrl('file:///etc/passwd')).toThrow(GitInputError);
      expect(() => validateRemoteUrl('https://user:secret@example.com/repo.git')).toThrow(
        GitInputError,
      );
      expect(() => validateRemoteUrl('/local/path/repo')).toThrow(GitInputError);
      expect(validateRemoteUrl('https://github.com/example/repo.git')).toBe(
        'https://github.com/example/repo.git',
      );
      expect(validateRemoteUrl('git@github.com:example/repo.git')).toBe(
        'git@github.com:example/repo.git',
      );

      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      await expect(
        service.addRemote(actor(PROJECT_A), {
          name: 'bad name',
          url: 'https://github.com/example/repo.git',
        }),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        service.addRemote(actor(PROJECT_A), {
          name: 'origin',
          url: 'file:///tmp/repo.git',
        }),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        service.listCommits(actor(PROJECT_A), { branch: '../main' }),
      ).rejects.toBeInstanceOf(GitInputError);
    });
  });

  describe('authorization', () => {
    it('rejects non-members from reading and writing', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      await expect(service.getRepository(actor(PROJECT_A, 'user-2'))).rejects.toBeInstanceOf(
        GitAuthorizationError,
      );
      await expect(
        service.initializeRepository(actor(PROJECT_B, 'user-2')),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
    });

    it('lets viewers read but not change the repository', async () => {
      const { service, actor } = makeService({
        [`${PROJECT_A}:user-1`]: 'owner',
        [`${PROJECT_A}:user-2`]: 'viewer',
        [`${PROJECT_B}:user-2`]: 'viewer',
      });
      await service.initializeRepository(actor(PROJECT_A));

      const viewer = actor(PROJECT_A, 'user-2');
      expect((await service.getRepository(viewer)).identity.projectId).toBe(PROJECT_A);
      expect(await service.listBranches(viewer)).toEqual([]);

      await expect(
        service.addRemote(viewer, {
          name: 'origin',
          url: 'https://github.com/example/repo.git',
        }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(service.deleteRepository(viewer)).rejects.toBeInstanceOf(
        GitAuthorizationError,
      );
      await expect(
        service.initializeRepository(actor(PROJECT_B, 'user-2')),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
    });

    it('lets members change the repository but only owners delete it', async () => {
      const { service, actor } = makeService({
        [`${PROJECT_A}:user-1`]: 'owner',
        [`${PROJECT_A}:user-2`]: 'member',
      });
      await service.initializeRepository(actor(PROJECT_A));

      const member = actor(PROJECT_A, 'user-2');
      await expect(
        service.addRemote(member, {
          name: 'origin',
          url: 'https://github.com/example/repo.git',
        }),
      ).resolves.toEqual({ name: 'origin', url: 'https://github.com/example/repo.git' });

      await expect(service.deleteRepository(member)).rejects.toBeInstanceOf(
        GitAuthorizationError,
      );
      await expect(service.deleteRepository(actor(PROJECT_A, 'user-1'))).resolves.toBeUndefined();
    });
  });

  describe('invalid repository handling', () => {
    it('reports a missing repository', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await expect(service.getRepository(actor(PROJECT_A))).rejects.toBeInstanceOf(
        RepositoryNotFoundError,
      );
      expect(await store.exists(PROJECT_A)).toBe(false);
    });

    it('rejects corrupt metadata', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      const metaPath = path.join(root, `${PROJECT_A}.meta.json`);
      await fs.writeFile(metaPath, 'not-json', 'utf8');

      await expect(service.getRepository(actor(PROJECT_A))).rejects.toBeInstanceOf(
        InvalidRepositoryError,
      );
    });

    it('rejects missing metadata when a directory exists', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await fs.mkdir(repositoryDirectory(root, PROJECT_A));

      await expect(service.getRepository(actor(PROJECT_A))).rejects.toBeInstanceOf(
        InvalidRepositoryError,
      );
    });

    it('rejects metadata whose storage directory is missing', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      await fs.rm(repositoryDirectory(root, PROJECT_A), { recursive: true, force: true });

      await expect(service.getRepository(actor(PROJECT_A))).rejects.toBeInstanceOf(
        InvalidRepositoryError,
      );
    });

    it('rejects a directory that is not a Git repository', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      const directory = repositoryDirectory(root, PROJECT_A);
      await fs.rm(directory, { recursive: true, force: true });
      await fs.mkdir(directory);

      await expect(service.getRepository(actor(PROJECT_A))).rejects.toBeInstanceOf(
        InvalidRepositoryError,
      );
    });
  });

  describe('concurrent operation safeguards', () => {
    it('serializes concurrent initialization for the same project', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });

      const results = await Promise.allSettled([
        service.initializeRepository(actor(PROJECT_A)),
        service.initializeRepository(actor(PROJECT_A)),
        service.initializeRepository(actor(PROJECT_A)),
      ]);

      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(2);
      for (const result of rejected) {
        expect(result.reason).toBeInstanceOf(RepositoryExistsError);
      }

      // The single repository is valid after the race.
      const metadata = await service.getRepository(actor(PROJECT_A));
      expect(metadata.identity.projectId).toBe(PROJECT_A);
    });

    it('allows concurrent initialization of different projects', async () => {
      const { service, actor } = makeService({
        [`${PROJECT_A}:user-1`]: 'owner',
        [`${PROJECT_B}:user-1`]: 'owner',
      });

      const [metaA, metaB] = await Promise.all([
        service.initializeRepository(actor(PROJECT_A)),
        service.initializeRepository(actor(PROJECT_B)),
      ]);

      expect(metaA.identity.projectId).toBe(PROJECT_A);
      expect(metaB.identity.projectId).toBe(PROJECT_B);
      expect(metaA.identity.repositoryId).not.toBe(metaB.identity.repositoryId);
    });

    it('serializes concurrent remote changes for the same repository', async () => {
      const { service, actor } = makeService({ [`${PROJECT_A}:user-1`]: 'owner' });
      await service.initializeRepository(actor(PROJECT_A));

      const remote = { name: 'origin', url: 'https://github.com/example/repo.git' };
      const results = await Promise.allSettled([
        service.addRemote(actor(PROJECT_A), remote),
        service.addRemote(actor(PROJECT_A), remote),
      ]);

      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(GitInputError);

      expect(await service.listRemotes(actor(PROJECT_A))).toHaveLength(1);
    });
  });
});
