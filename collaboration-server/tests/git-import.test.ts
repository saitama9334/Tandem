import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AuthorizationService, type CollaborationRole } from '../src/authorization.js';
import type { Auth, VerifiedJwt } from '../src/auth.js';
import { runGit } from '../src/git/gitRunner.js';
import { GitRepositoryStore } from '../src/git/repositoryStore.js';
import { GitConnectionStore } from '../src/git/connections.js';
import { GitImportEngine } from '../src/git/importEngine.js';
import { RepositoryAuthorization, type GitActor } from '../src/git/service.js';
import {
  RepositoryConnectionService,
  computeWorkspaceConflicts,
} from '../src/git/connectionService.js';
import type {
  WorkspaceGateway,
  WorkspaceSnapshot,
  WorkspaceCreatedFile,
  InitialVersionInput,
  InitialVersionOutcome,
} from '../src/git/workspaceGateway.js';
import {
  GitAuthorizationError,
  GitInputError,
  RepositoryConflictError,
  RepositoryExistsError,
  RepositoryImportError,
} from '../src/git/errors.js';
import { isValidTandemFilePath, repositoryDirectory } from '../src/git/paths.js';

const PROJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER = '99999999-9999-4999-8999-999999999999';

class FakeWorkspace implements WorkspaceGateway {
  files = new Map<string, { id: string; path: string; content: string }>();
  folders = new Set<string>();
  hasVersions = false;
  failOnCreatePath: string | null = null;
  private failedOnce = false;
  private seq = 0;
  deleted: string[] = [];
  created: string[] = [];
  versions: InitialVersionInput[] = [];

  seedFile(filePath: string, content = ''): string {
    const id = `file-${(this.seq += 1)}`;
    this.files.set(filePath, { id, path: filePath, content });
    return id;
  }

  seedStarterProject(): void {
    this.files.clear();
    this.folders.clear();
    this.hasVersions = false;
    this.seedFile('README.md', '# Starter\n');
  }

  async inspectProject(_projectId: string, _token: string): Promise<WorkspaceSnapshot> {
    return {
      files: Array.from(this.files.values()).map((file) => ({
        id: file.id,
        path: file.path,
        revision: 1,
        content: file.content,
      })),
      folders: Array.from(this.folders),
      hasVersions: this.hasVersions,
    };
  }

  async createFile(
    _projectId: string,
    filePath: string,
    content: string,
    _token: string,
  ): Promise<WorkspaceCreatedFile> {
    if (this.failOnCreatePath === filePath && !this.failedOnce) {
      this.failedOnce = true;
      throw new RepositoryImportError(`simulated failure for ${filePath}`);
    }
    const id = `file-${(this.seq += 1)}`;
    this.files.set(filePath, { id, path: filePath, content });
    this.created.push(filePath);
    return { id, path: filePath };
  }

  async deleteFile(fileId: string, _token: string): Promise<void> {
    for (const [filePath, file] of this.files) {
      if (file.id === fileId) {
        this.files.delete(filePath);
        this.deleted.push(filePath);
        return;
      }
    }
  }

  async saveFile(
    fileId: string,
    _path: string,
    content: string,
    _expectedRevision: number,
    _token: string,
  ): Promise<{ revision: number }> {
    for (const file of this.files.values()) {
      if (file.id === fileId) {
        file.content = content;
        return { revision: 2 };
      }
    }
    throw new RepositoryImportError('missing file');
  }

  async createFolder(_projectId: string, path: string, _token: string): Promise<void> {
    this.folders.add(path);
  }

  async deleteFolder(_folderId: string, _token: string): Promise<void> {
    // Not used by import tests.
  }

  async createInitialVersion(input: InitialVersionInput): Promise<InitialVersionOutcome> {
    this.versions.push(input);
    return { versionId: `version-${this.versions.length}` };
  }
}

let tempDirs: string[] = [];
let root: string;
let store: GitRepositoryStore;
let connections: GitConnectionStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-git-import-'));
  tempDirs.push(root);
  store = new GitRepositoryStore({ repositoryRoot: root, commandTimeoutMs: 20000 });
  connections = new GitConnectionStore(root);
});

afterEach(async () => {
  for (const dir of tempDirs) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  tempDirs = [];
});

function commitArgs(message: string): string[] {
  return ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.com', 'commit', '-m', message];
}

async function initBareRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-remote-'));
  tempDirs.push(dir);
  await runGit(['init', '--bare', '--initial-branch=main'], { cwd: dir });
  return dir;
}

async function initWorkRepo(): Promise<string> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-work-'));
  tempDirs.push(work);
  await runGit(['init', '--initial-branch=main'], { cwd: work });
  await runGit(['config', 'core.autocrlf', 'false'], { cwd: work });
  return work;
}

async function writeFiles(work: string, files: Record<string, string>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(work, relative);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, content, 'utf8');
  }
}

async function createRemote(
  files: Record<string, string>,
  options: {
    secondCommit?: Record<string, string>;
    branch?: { name: string; files: Record<string, string> };
  } = {},
): Promise<string> {
  const bare = await initBareRepo();
  const work = await initWorkRepo();

  await writeFiles(work, files);
  await runGit(['add', '-A'], { cwd: work });
  await runGit(commitArgs('first commit'), { cwd: work });

  if (options.secondCommit) {
    await writeFiles(work, options.secondCommit);
    await runGit(['add', '-A'], { cwd: work });
    await runGit(commitArgs('second commit'), { cwd: work });
  }

  if (options.branch) {
    await runGit(['checkout', '-b', options.branch.name], { cwd: work });
    await writeFiles(work, options.branch.files);
    await runGit(['add', '-A'], { cwd: work });
    await runGit(commitArgs('branch commit'), { cwd: work });
    await runGit(['checkout', 'main'], { cwd: work });
  }

  await runGit(['push', bare, '--all'], { cwd: work });
  return bare;
}

async function createRemoteWithSpecialEntry(mode: '120000' | '160000'): Promise<string> {
  const bare = await initBareRepo();
  const work = await initWorkRepo();
  await writeFiles(work, { 'README.md': '# ok\n' });
  await runGit(['add', 'README.md'], { cwd: work });
  await runGit(commitArgs('initial'), { cwd: work });

  let objectSha: string;
  if (mode === '120000') {
    await writeFiles(work, { 'blob-source.txt': 'target/content' });
    objectSha = (await runGit(['hash-object', '-w', 'blob-source.txt'], { cwd: work })).stdout.trim();
  } else {
    objectSha = (await runGit(['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();
  }
  const targetPath = mode === '120000' ? 'link.txt' : 'submodule';
  await runGit(['update-index', '--add', '--cacheinfo', `${mode},${objectSha},${targetPath}`], {
    cwd: work,
  });
  await runGit(commitArgs('add special entry'), { cwd: work });
  await runGit(['push', bare, 'main'], { cwd: work });
  return bare;
}

function makeService(
  roles: Record<string, CollaborationRole>,
  workspace: FakeWorkspace,
  options: { allowLocalRemotes?: boolean } = {},
) {
  const authorization = new AuthorizationService({
    auth: {} as unknown as Auth,
    getProjectRole: async (userId, projectId) => roles[`${projectId}:${userId}`] ?? null,
    verifyFile: async () => true,
  });
  const engine = new GitImportEngine({
    root,
    timeoutMs: 20000,
    allowLocalRemotes: options.allowLocalRemotes !== false,
  });
  const service = new RepositoryConnectionService({
    store,
    connections,
    access: new RepositoryAuthorization(authorization),
    engine,
    workspace,
  });
  const actor = (projectId: string, userId = USER, accessToken = 'token'): GitActor => ({
    jwt: {
      userId,
      issuer: 'test',
      audience: 'authenticated',
      subject: userId,
      expiresAt: 0,
    } as VerifiedJwt,
    projectId,
    accessToken,
  });
  return { service, actor };
}

async function stagingEntries(): Promise<string[]> {
  try {
    return await fs.readdir(path.join(root, '.imports'));
  } catch {
    return [];
  }
}

describe('Tandem repository connection and import', () => {
  describe('remote validation', () => {
    it('rejects local and credential-bearing remote URLs by default', async () => {
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace, { allowLocalRemotes: false });
      const jwt = actor(PROJECT_A).jwt;

      await expect(
        service.inspectRemote(jwt, 'token', 'file:///etc/passwd'),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        service.inspectRemote(jwt, 'token', 'https://user:secret@example.com/repo.git'),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        service.inspectRemote(jwt, 'token', 'not a url'),
      ).rejects.toBeInstanceOf(GitInputError);
    });

    it('validates workspace paths and rejects traversal', () => {
      expect(isValidTandemFilePath('src/app.ts')).toBe(true);
      expect(isValidTandemFilePath('docs/read me.md')).toBe(false);
      expect(isValidTandemFilePath('../escape.ts')).toBe(false);
      expect(isValidTandemFilePath('a/../../b')).toBe(false);
      expect(isValidTandemFilePath('/etc/passwd')).toBe(false);
      expect(isValidTandemFilePath('dir\\file.ts')).toBe(false);
    });

    it('rejects a repository with a path Tandem cannot store', async () => {
      const remote = await createRemote({ 'bad name.txt': 'content' });
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace);
      const url = pathToFileURL(remote).href;

      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', url),
      ).rejects.toBeInstanceOf(GitInputError);
      expect(await stagingEntries()).toEqual([]);
    });
  });

  describe('import success and history', () => {
    it('imports files, commits and connections into the project workspace', async () => {
      const remote = await createRemote(
        { 'README.md': '# Repo\n', 'src/app.ts': 'export const value = 1;\n' },
        {
          secondCommit: { 'src/app.ts': 'export const value = 2;\n' },
          branch: { name: 'feature', files: { 'feature.txt': 'branch\n' } },
        },
      );
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const url = pathToFileURL(remote).href;

      const inspected = await service.inspectRemote(actor(PROJECT_A).jwt, 'token', url, PROJECT_A);
      expect(inspected.defaultBranch).toBe('main');
      expect(inspected.isEmpty).toBe(false);
      expect(inspected.branches).toEqual(expect.arrayContaining(['main', 'feature']));
      expect(inspected.fileCount).toBe(2);
      expect(inspected.commitCount).toBe(2);
      expect(inspected.latestCommit?.subject).toBe('second commit');
      expect(inspected.conflicts).toEqual([]);

      const result = await service.importRepository(actor(PROJECT_A), { remoteUrl: url });
      expect(result.importedFiles).toBe(2);
      expect(result.initialVersionId).toBe('version-1');
      expect(result.replacedStarterReadme).toBe(false);
      expect(result.defaultBranch).toBe('main');
      expect(result.connection.status).toBe('connected');
      expect(result.connection.remoteUrl).toBe(url);

      expect(workspace.files.get('README.md')?.content).toBe('# Repo\n');
      expect(workspace.files.get('src/app.ts')?.content).toBe('export const value = 2;\n');
      expect(workspace.versions).toHaveLength(1);
      expect(workspace.versions[0].files.map((file) => file.path).sort()).toEqual([
        'README.md',
        'src/app.ts',
      ]);

      // Git history and branch references are preserved in the bare repository.
      const branches = await store.listBranches(PROJECT_A);
      expect(branches).toHaveLength(2);
      expect(branches.find((branch) => branch.name === 'main')?.isDefault).toBe(true);
      expect(branches.some((branch) => branch.name === 'feature')).toBe(true);
      const commits = await store.listCommits(PROJECT_A);
      expect(commits).toHaveLength(2);
      expect(commits[0].subject).toBe('second commit');
      expect(commits[1].subject).toBe('first commit');

      const connection = await connections.get(PROJECT_A);
      expect(connection?.status).toBe('connected');
      expect(connection?.defaultBranch).toBe('main');
      expect(connection?.createdBy).toBe(USER);
      expect(connection?.lastSyncCommit).toBe(inspected.latestCommit?.sha);
      expect(connection?.provider).toBe('git');
      expect(connection?.providerMetadata).toEqual({});
      expect(await stagingEntries()).toEqual([]);
    });

    it('handles an empty repository', async () => {
      const remote = await initBareRepo();
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const url = pathToFileURL(remote).href;

      const inspected = await service.inspectRemote(actor(PROJECT_A).jwt, 'token', url, PROJECT_A);
      expect(inspected.isEmpty).toBe(true);
      expect(inspected.branches).toEqual([]);
      expect(inspected.fileCount).toBe(0);
      expect(inspected.conflicts).toEqual([]);

      const result = await service.importRepository(actor(PROJECT_A), { remoteUrl: url });
      expect(result.isEmpty).toBe(true);
      expect(result.importedFiles).toBe(0);
      expect(result.initialVersionId).toBeNull();
      expect(result.warnings.join(' ')).toContain('empty');
      expect(workspace.files.size).toBe(0);
      expect(await store.exists(PROJECT_A)).toBe(true);
      expect(await connections.get(PROJECT_A)).not.toBeNull();
    });

    it('rejects an inaccessible repository safely', async () => {
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace);
      const missing = pathToFileURL(
        path.join(os.tmpdir(), `tandem-missing-${Date.now()}`),
      ).href;

      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', missing),
      ).rejects.toBeInstanceOf(RepositoryImportError);
      expect(await stagingEntries()).toEqual([]);
    });
  });

  describe('workspace conflicts and starter README', () => {
    it('replaces the untouched starter README for a new project', async () => {
      const remote = await createRemote({
        'README.md': '# Imported\n',
        'index.ts': 'export {};\n',
      });
      const workspace = new FakeWorkspace();
      workspace.seedStarterProject();
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const url = pathToFileURL(remote).href;

      const inspected = await service.inspectRemote(actor(PROJECT_A).jwt, 'token', url, PROJECT_A);
      expect(inspected.conflicts).toEqual(['README.md']);
      expect(inspected.starterReadmeWillBeReplaced).toBe(true);

      const result = await service.importRepository(actor(PROJECT_A), {
        remoteUrl: url,
        replaceStarterReadme: true,
      });
      expect(result.replacedStarterReadme).toBe(true);
      expect(workspace.deleted).toContain('README.md');
      expect(workspace.files.get('README.md')?.content).toBe('# Imported\n');
      expect(workspace.files.get('index.ts')?.content).toBe('export {};\n');
    });

    it('rejects overwriting existing project files without explicit starter replacement', async () => {
      const remote = await createRemote({
        'README.md': '# Imported\n',
        'src/app.ts': 'export {};\n',
      });
      const workspace = new FakeWorkspace();
      workspace.seedStarterProject();
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const url = pathToFileURL(remote).href;

      await expect(
        service.importRepository(actor(PROJECT_A), { remoteUrl: url }),
      ).rejects.toMatchObject({
        name: 'RepositoryConflictError',
        conflicts: ['README.md'],
      });
      expect(workspace.files.get('README.md')?.content).toBe('# Starter\n');
      expect(workspace.files.has('src/app.ts')).toBe(false);
      expect(await store.exists(PROJECT_A)).toBe(false);
      expect(await connections.get(PROJECT_A)).toBeNull();
      expect(await stagingEntries()).toEqual([]);
    });

    it('never overwrites a project that already has content or history', async () => {
      const remote = await createRemote({ 'README.md': '# Imported\n' });
      const workspace = new FakeWorkspace();
      workspace.seedStarterProject();
      workspace.hasVersions = true;
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const url = pathToFileURL(remote).href;

      await expect(
        service.importRepository(actor(PROJECT_A), {
          remoteUrl: url,
          replaceStarterReadme: true,
        }),
      ).rejects.toBeInstanceOf(RepositoryConflictError);
      expect(workspace.files.get('README.md')?.content).toBe('# Starter\n');
      expect(await store.exists(PROJECT_A)).toBe(false);
    });

    it('detects file and folder conflicts', () => {
      const snapshot: WorkspaceSnapshot = {
        files: [{ id: '1', path: 'src/app.ts', revision: 1, content: '' }],
        folders: ['docs'],
        hasVersions: false,
      };
      expect(computeWorkspaceConflicts(snapshot, ['src/app.ts'])).toEqual(['src/app.ts']);
      expect(computeWorkspaceConflicts(snapshot, ['src/app.ts/child.ts'])).toEqual([
        'src/app.ts',
      ]);
      expect(computeWorkspaceConflicts(snapshot, ['docs/new.md'])).toEqual([]);
      expect(computeWorkspaceConflicts(snapshot, ['docs'])).toEqual(['docs']);
      expect(computeWorkspaceConflicts(snapshot, ['other/file.ts'])).toEqual([]);
    });
  });

  describe('unsafe repository content', () => {
    it('rejects symbolic links in repositories', async () => {
      const remote = await createRemoteWithSpecialEntry('120000');
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace);
      const url = pathToFileURL(remote).href;

      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', url),
      ).rejects.toThrow(/symbolic links/i);
      expect(await stagingEntries()).toEqual([]);
    });

    it('rejects submodules in repositories', async () => {
      const remote = await createRemoteWithSpecialEntry('160000');
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace);
      const url = pathToFileURL(remote).href;

      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', url),
      ).rejects.toThrow(/submodules/i);
      expect(await stagingEntries()).toEqual([]);
    });

    it('rejects a file that exceeds the 512 KB limit', async () => {
      const remote = await createRemote({ 'big.txt': 'a'.repeat(520 * 1024) });
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace);
      const url = pathToFileURL(remote).href;

      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', url),
      ).rejects.toThrow(/512 KB/i);
      expect(await stagingEntries()).toEqual([]);
    });
  });

  describe('authorization', () => {
    it('requires owner or admin to connect a repository', async () => {
      const remote = await createRemote({ 'a.txt': 'a' });
      const url = pathToFileURL(remote).href;

      for (const role of ['viewer', 'member'] as CollaborationRole[]) {
        const workspace = new FakeWorkspace();
        const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: role }, workspace);
        await expect(
          service.importRepository(actor(PROJECT_A), { remoteUrl: url }),
        ).rejects.toBeInstanceOf(GitAuthorizationError);
        expect(workspace.files.size).toBe(0);
      }

      const adminWorkspace = new FakeWorkspace();
      const { service, actor } = makeService(
        { [`${PROJECT_A}:${USER}`]: 'admin' },
        adminWorkspace,
      );
      await expect(
        service.importRepository(actor(PROJECT_A), { remoteUrl: url }),
      ).resolves.toMatchObject({ importedFiles: 1 });
    });

    it('rejects non-members from reading connections or inspecting project conflicts', async () => {
      const remote = await createRemote({ 'a.txt': 'a' });
      const url = pathToFileURL(remote).href;
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({}, workspace);

      await expect(
        service.getConnection(actor(PROJECT_A)),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', url, PROJECT_A),
      ).rejects.toBeInstanceOf(GitAuthorizationError);

      // Any signed-in user may inspect a public remote without a project.
      await expect(
        service.inspectRemote(actor(PROJECT_A).jwt, 'token', url),
      ).resolves.toMatchObject({ fileCount: 1 });
    });

    it('rejects requests without an access token', async () => {
      const remote = await createRemote({ 'a.txt': 'a' });
      const url = pathToFileURL(remote).href;
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const noToken = actor(PROJECT_A, USER, '');
      Object.assign(noToken, { accessToken: undefined });

      await expect(
        service.importRepository(noToken, { remoteUrl: url }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
    });
  });

  describe('isolation and duplicate connections', () => {
    it('rejects a duplicate connection for the same project', async () => {
      const remote = await createRemote({ 'README.md': '# Repo\n' });
      const url = pathToFileURL(remote).href;
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await service.importRepository(actor(PROJECT_A), { remoteUrl: url });
      expect(workspace.files.size).toBe(1);

      await expect(
        service.importRepository(actor(PROJECT_A), { remoteUrl: url }),
      ).rejects.toBeInstanceOf(RepositoryExistsError);
      expect(workspace.files.size).toBe(1);
      expect((await connections.list()).length).toBe(1);
    });

    it('keeps repositories and connections isolated per project', async () => {
      const remoteA = await createRemote({ 'a/one.txt': 'one' });
      const remoteB = await createRemote({ 'b/two.txt': 'two' });
      const urlA = pathToFileURL(remoteA).href;
      const urlB = pathToFileURL(remoteB).href;
      const workspace = new FakeWorkspace();
      const { service, actor } = makeService(
        {
          [`${PROJECT_A}:${USER}`]: 'owner',
          [`${PROJECT_B}:${USER}`]: 'owner',
        },
        workspace,
      );

      const resultA = await service.importRepository(actor(PROJECT_A), { remoteUrl: urlA });
      const resultB = await service.importRepository(actor(PROJECT_B), { remoteUrl: urlB });

      expect(resultA.repository.identity.repositoryId).not.toBe(
        resultB.repository.identity.repositoryId,
      );
      expect(repositoryDirectory(root, PROJECT_A)).not.toBe(
        repositoryDirectory(root, PROJECT_B),
      );
      expect((await connections.get(PROJECT_A))?.remoteUrl).toBe(urlA);
      expect((await connections.get(PROJECT_B))?.remoteUrl).toBe(urlB);
      expect((await store.listCommits(PROJECT_A))[0].subject).toBe('first commit');
      expect((await store.listCommits(PROJECT_B))[0].subject).toBe('first commit');
    });
  });

  describe('import failures and cleanup', () => {
    it('rolls back workspace files and repository when a file write fails', async () => {
      const remote = await createRemote({ 'a.txt': 'a', 'b.txt': 'b' });
      const url = pathToFileURL(remote).href;
      const workspace = new FakeWorkspace();
      workspace.failOnCreatePath = 'b.txt';
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(
        service.importRepository(actor(PROJECT_A), { remoteUrl: url }),
      ).rejects.toBeInstanceOf(RepositoryImportError);

      expect(workspace.files.size).toBe(0);
      expect(workspace.deleted).toContain('a.txt');
      expect(await store.exists(PROJECT_A)).toBe(false);
      expect(await connections.get(PROJECT_A)).toBeNull();
      expect(await stagingEntries()).toEqual([]);
    });

    it('restores the starter README when replacement fails', async () => {
      const remote = await createRemote({ 'README.md': '# Imported\n', 'a.txt': 'a' });
      const url = pathToFileURL(remote).href;
      const workspace = new FakeWorkspace();
      workspace.seedStarterProject();
      workspace.failOnCreatePath = 'README.md';
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(
        service.importRepository(actor(PROJECT_A), {
          remoteUrl: url,
          replaceStarterReadme: true,
        }),
      ).rejects.toBeInstanceOf(RepositoryImportError);

      expect(workspace.files.get('README.md')?.content).toBe('# Starter\n');
      expect(workspace.files.has('a.txt')).toBe(false);
      expect(await store.exists(PROJECT_A)).toBe(false);
      expect(await connections.get(PROJECT_A)).toBeNull();
      expect(await stagingEntries()).toEqual([]);
    });
  });
});
