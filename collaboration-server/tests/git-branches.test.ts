import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthorizationService, type CollaborationRole } from '../src/authorization.js';
import { AuthVerificationError, type Auth, type VerifiedJwt } from '../src/auth.js';
import { startLocalServer } from '../src/server.js';
import { runGit } from '../src/git/gitRunner.js';
import { GitRepositoryStore } from '../src/git/repositoryStore.js';
import { GitConnectionStore } from '../src/git/connections.js';
import { RepositoryAuthorization, type GitActor } from '../src/git/service.js';
import { GitBranchService, planBranchSwitch } from '../src/git/branches.js';
import type {
  WorkspaceGateway,
  WorkspaceSnapshot,
  WorkspaceCreatedFile,
  InitialVersionInput,
  InitialVersionOutcome,
} from '../src/git/workspaceGateway.js';
import {
  BranchExistsError,
  BranchNotFoundError,
  GitAuthorizationError,
  GitInputError,
  RepositoryConflictError,
  RepositoryEmptyError,
  RepositoryImportError,
  RepositoryNotFoundError,
  WorkspaceSyncError,
} from '../src/git/errors.js';
import { repositoryDirectory } from '../src/git/paths.js';

const PROJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER = '99999999-9999-4999-8999-999999999999';

interface FakeFile {
  id: string;
  path: string;
  revision: number;
  content: string;
}

interface FakeFolder {
  id: string;
  path: string;
}

class FakeWorkspace implements WorkspaceGateway {
  files = new Map<string, FakeFile>();
  folders = new Map<string, FakeFolder>();
  hasVersions = false;
  private seq = 0;
  private failures = new Map<string, number>();
  created: string[] = [];
  saved: string[] = [];
  deleted: string[] = [];
  deletedFolders: string[] = [];
  createdFolders: string[] = [];

  failNext(kind: 'save' | 'create' | 'delete' | 'deleteFolder' | 'createFolder', targetPath: string): void {
    this.failures.set(`${kind}:${targetPath}`, 1);
  }

  private maybeFail(kind: string, targetPath: string): void {
    const key = `${kind}:${targetPath}`;
    const remaining = this.failures.get(key) ?? 0;
    if (remaining > 0) {
      this.failures.set(key, remaining - 1);
      throw new RepositoryImportError(`simulated ${kind} failure`);
    }
  }

  private ensureAncestorFolders(filePath: string): void {
    const segments = filePath.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      const folderPath = segments.slice(0, i).join('/');
      if (!this.folders.has(folderPath)) {
        this.folders.set(folderPath, { id: `folder-${(this.seq += 1)}`, path: folderPath });
      }
    }
  }

  seed(files: Record<string, string>): void {
    this.files.clear();
    this.folders.clear();
    this.hasVersions = false;
    this.created = [];
    this.saved = [];
    this.deleted = [];
    this.deletedFolders = [];
    this.createdFolders = [];
    this.failures.clear();
    for (const [filePath, content] of Object.entries(files)) {
      this.ensureAncestorFolders(filePath);
      this.files.set(filePath, {
        id: `file-${(this.seq += 1)}`,
        path: filePath,
        revision: 1,
        content,
      });
    }
  }

  async inspectProject(_projectId: string, _token: string): Promise<WorkspaceSnapshot> {
    return {
      files: Array.from(this.files.values()).map((file) => ({ ...file })),
      folders: Array.from(this.folders.keys()),
      folderEntries: Array.from(this.folders.values()).map((folder) => ({ ...folder })),
      hasVersions: this.hasVersions,
    };
  }

  async createFile(
    _projectId: string,
    filePath: string,
    content: string,
    _token: string,
  ): Promise<WorkspaceCreatedFile> {
    this.maybeFail('create', filePath);
    if (this.files.has(filePath) || this.folders.has(filePath)) {
      throw new RepositoryConflictError('A file with this path already exists.', [filePath]);
    }
    this.ensureAncestorFolders(filePath);
    const id = `file-${(this.seq += 1)}`;
    this.files.set(filePath, { id, path: filePath, revision: 1, content });
    this.created.push(filePath);
    return { id, path: filePath };
  }

  async saveFile(
    fileId: string,
    filePath: string,
    content: string,
    expectedRevision: number,
    _token: string,
  ): Promise<{ revision: number }> {
    this.maybeFail('save', filePath);
    const file = this.files.get(filePath);
    if (!file || file.id !== fileId) {
      throw new RepositoryImportError(`missing file ${filePath}`);
    }
    if (file.revision !== expectedRevision) {
      throw new RepositoryConflictError('The file changed.', [filePath]);
    }
    file.content = content;
    file.revision += 1;
    this.saved.push(filePath);
    return { revision: file.revision };
  }

  async deleteFile(fileId: string, _token: string): Promise<void> {
    for (const [filePath, file] of this.files) {
      if (file.id === fileId) {
        this.maybeFail('delete', filePath);
        this.files.delete(filePath);
        this.deleted.push(filePath);
        return;
      }
    }
    throw new RepositoryImportError('missing file');
  }

  async deleteFolder(folderId: string, _token: string): Promise<void> {
    const folder = Array.from(this.folders.values()).find((item) => item.id === folderId);
    if (!folder) return;
    this.maybeFail('deleteFolder', folder.path);
    this.deletedFolders.push(folder.path);
    for (const filePath of Array.from(this.files.keys())) {
      if (filePath.startsWith(`${folder.path}/`)) this.files.delete(filePath);
    }
    for (const folderPath of Array.from(this.folders.keys())) {
      if (folderPath === folder.path || folderPath.startsWith(`${folder.path}/`)) {
        this.folders.delete(folderPath);
      }
    }
  }

  async createFolder(_projectId: string, folderPath: string, _token: string): Promise<void> {
    this.maybeFail('createFolder', folderPath);
    this.ensureAncestorFolders(`${folderPath}/placeholder`);
    if (!this.folders.has(folderPath)) {
      this.folders.set(folderPath, { id: `folder-${(this.seq += 1)}`, path: folderPath });
    }
    this.createdFolders.push(folderPath);
  }

  async createInitialVersion(_input: InitialVersionInput): Promise<InitialVersionOutcome> {
    return { versionId: null, warning: 'skipped in tests' };
  }
}

let tempDirs: string[] = [];
let root: string;
let store: GitRepositoryStore;
let connections: GitConnectionStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-git-branches-'));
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

async function initWorkRepo(): Promise<string> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-branch-work-'));
  tempDirs.push(work);
  await runGit(['init', '--initial-branch=main'], { cwd: work });
  await runGit(['config', 'core.autocrlf', 'false'], { cwd: work });
  await runGit(['config', 'user.name', 'Tester'], { cwd: work });
  await runGit(['config', 'user.email', 'tester@example.com'], { cwd: work });
  return work;
}

async function writeWorkFiles(work: string, files: Record<string, string>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(work, relative);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, content, 'utf8');
  }
}

interface BranchSpec {
  name: string;
  write?: Record<string, string>;
  remove?: string[];
}

async function putConnection(projectId: string, repositoryId: string, defaultBranch = 'main') {
  const now = new Date().toISOString();
  await connections.put({
    repositoryId,
    projectId,
    provider: 'git',
    remoteUrl: 'https://example.com/owner/repo.git',
    owner: 'owner',
    name: 'repo',
    defaultBranch,
    currentBranch: defaultBranch,
    status: 'connected',
    lastSyncedAt: now,
    lastSyncCommit: null,
    createdBy: USER,
    createdAt: now,
    updatedAt: now,
    providerMetadata: {},
  });
}

async function seedProject(
  projectId: string,
  mainFiles: Record<string, string>,
  branches: BranchSpec[] = [],
): Promise<void> {
  const metadata = await store.initialize(projectId, { defaultBranch: 'main', name: 'repo' });
  const work = await initWorkRepo();
  await writeWorkFiles(work, mainFiles);
  await runGit(['add', '-A'], { cwd: work });
  await runGit(['commit', '-m', 'main commit'], { cwd: work });

  for (const branch of branches) {
    await runGit(['checkout', '-b', branch.name, 'main'], { cwd: work });
    if (branch.write) await writeWorkFiles(work, branch.write);
    for (const relative of branch.remove ?? []) {
      await fs.rm(path.join(work, relative), { force: true });
    }
    await runGit(['add', '-A'], { cwd: work });
    await runGit(['commit', '--allow-empty', '-m', `${branch.name} commit`], { cwd: work });
    await runGit(['checkout', 'main'], { cwd: work });
  }

  const directory = repositoryDirectory(root, projectId);
  await runGit(['push', directory, '--all'], { cwd: work });
  await putConnection(projectId, metadata.identity.repositoryId);
}

async function seedEmptyProject(projectId: string): Promise<void> {
  const metadata = await store.initialize(projectId, { defaultBranch: 'main', name: 'repo' });
  await putConnection(projectId, metadata.identity.repositoryId);
}

async function addSymlinkBranch(projectId: string): Promise<void> {
  const directory = repositoryDirectory(root, projectId);
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-symlink-work-'));
  tempDirs.push(clone);
  await runGit(['clone', directory, clone], { cwd: root });
  await runGit(['config', 'core.autocrlf', 'false'], { cwd: clone });
  await runGit(['config', 'user.name', 'Tester'], { cwd: clone });
  await runGit(['config', 'user.email', 'tester@example.com'], { cwd: clone });
  await runGit(['checkout', '-b', 'unsafe'], { cwd: clone });
  await fs.writeFile(path.join(clone, 'blob-source.txt'), 'target', 'utf8');
  const blobSha = (await runGit(['hash-object', '-w', 'blob-source.txt'], { cwd: clone })).stdout.trim();
  await runGit(['update-index', '--add', '--cacheinfo', `120000,${blobSha},link.txt`], {
    cwd: clone,
  });
  await runGit(['commit', '-m', 'unsafe symlink'], { cwd: clone });
  await runGit(['push', directory, 'unsafe'], { cwd: clone });
}

function makeService(
  roles: Record<string, CollaborationRole>,
  workspace: FakeWorkspace,
) {
  const authorization = new AuthorizationService({
    auth: {} as unknown as Auth,
    getProjectRole: async (userId, projectId) => roles[`${projectId}:${userId}`] ?? null,
    verifyFile: async () => true,
  });
  const service = new GitBranchService({
    store,
    connections,
    access: new RepositoryAuthorization(authorization),
    workspace,
  });
  const actor = (projectId: string, userId = USER, token: string | null = 'token'): GitActor => {
    const jwt = {
      userId,
      issuer: 'test',
      audience: 'authenticated',
      subject: userId,
      expiresAt: 0,
    } as VerifiedJwt;
    return token === null
      ? { jwt, projectId }
      : { jwt, projectId, accessToken: token };
  };
  return { service, actor };
}

async function gitBranchNames(projectId: string): Promise<string[]> {
  const directory = repositoryDirectory(root, projectId);
  const { stdout } = await runGit(
    ['for-each-ref', '--format=%(refname:short)', 'refs/heads'],
    { cwd: directory },
  );
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort();
}

const MAIN_FILES = {
  'README.md': '# Main\n',
  'src/app.ts': 'main app\n',
  'main-only.txt': 'only main\n',
  'docs/guide.md': 'main guide\n',
  'remove/old.txt': 'old\n',
};

describe('Tandem Git branch management', () => {
  describe('listing and current branch', () => {
    it('lists branches with default and current indicators', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [
        { name: 'feature', write: { 'feature.txt': 'feature\n' } },
        { name: 'release', write: { 'release.txt': 'release\n' } },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const list = await service.listBranches(actor(PROJECT_A));
      expect(list.defaultBranch).toBe('main');
      expect(list.currentBranch).toBe('main');
      expect(list.branches.map((branch) => branch.name).sort()).toEqual([
        'feature',
        'main',
        'release',
      ]);
      const main = list.branches.find((branch) => branch.name === 'main');
      expect(main?.isDefault).toBe(true);
      expect(main?.isCurrent).toBe(true);
      expect(list.branches.find((branch) => branch.name === 'feature')?.isDefault).toBe(false);
      expect(list.branches.find((branch) => branch.name === 'feature')?.isCurrent).toBe(false);

      const current = await service.getCurrentBranch(actor(PROJECT_A));
      expect(current).toEqual({ currentBranch: 'main', defaultBranch: 'main' });
    });
  });

  describe('branch creation', () => {
    it('creates a branch from the current branch without changing the workspace', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'member' }, workspace);
      const before = await service.listBranches(actor(PROJECT_A));
      const mainSha = before.branches.find((branch) => branch.name === 'main')?.commitSha;

      const result = await service.createBranch(actor(PROJECT_A), { name: 'feature/new-ui' });
      expect(result.currentBranch).toBe('main');
      expect(result.branches.some((branch) => branch.name === 'feature/new-ui')).toBe(true);
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature/new-ui', 'main']);
      const created = result.branches.find((branch) => branch.name === 'feature/new-ui');
      expect(created?.commitSha).toBe(mainSha);
      expect(created?.isCurrent).toBe(false);
      expect(workspace.created).toEqual([]);
      expect(workspace.saved).toEqual([]);
      expect(workspace.deleted).toEqual([]);
    });

    it('rejects duplicate and prefix-conflicting branch names', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [{ name: 'feature' }]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(
        service.createBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(BranchExistsError);
      await expect(
        service.createBranch(actor(PROJECT_A), { name: 'feature/sub' }),
      ).rejects.toBeInstanceOf(BranchExistsError);
      await expect(
        service.createBranch(actor(PROJECT_A), { name: 'FEATURE' }),
      ).rejects.toBeInstanceOf(BranchExistsError);
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
    });

    it('rejects invalid branch names and non-string input', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const invalidNames: unknown[] = [
        '',
        ' ',
        'bad name',
        '..',
        'a..b',
        '-lead',
        'trail/',
        'foo.lock',
        'a//b',
        'bad~name',
        'bad^name',
        'bad:name',
        'bad?name',
        'bad*name',
        'bad[name',
        'bad\\name',
        'HEAD',
        'head',
        '@',
        '@{up}',
        'a'.repeat(201),
        123,
        null,
        undefined,
      ];

      for (const name of invalidNames) {
        await expect(
          service.createBranch(actor(PROJECT_A), { name }),
        ).rejects.toBeInstanceOf(GitInputError);
      }
      expect(await gitBranchNames(PROJECT_A)).toEqual(['main']);
    });
  });

  describe('rename and delete', () => {
    it('renames a non-current branch and keeps the workspace unchanged', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [{ name: 'feature' }]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const before = await service.listBranches(actor(PROJECT_A));
      const featureSha = before.branches.find((branch) => branch.name === 'feature')?.commitSha;

      const result = await service.renameBranch(actor(PROJECT_A), {
        name: 'feature',
        newName: 'feature-renamed',
      });
      expect(result.currentBranch).toBe('main');
      expect(result.branches.some((branch) => branch.name === 'feature')).toBe(false);
      expect(result.branches.find((branch) => branch.name === 'feature-renamed')?.commitSha).toBe(
        featureSha,
      );
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature-renamed', 'main']);
      expect(workspace.created).toEqual([]);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
    });

    it('renames the current branch and updates the stored current branch', async () => {
      const workspace = new FakeWorkspace();
      const mainFiles = { 'README.md': '# Main\n' };
      const featureFiles = { 'README.md': '# Feature\n', 'feature.txt': 'feature\n' };
      workspace.seed(mainFiles);
      await seedProject(PROJECT_A, mainFiles, [
        { name: 'feature', write: featureFiles },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await service.switchBranch(actor(PROJECT_A), { name: 'feature' });
      const result = await service.renameBranch(actor(PROJECT_A), {
        name: 'feature',
        newName: 'feature-v2',
      });
      expect(result.currentBranch).toBe('feature-v2');
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature-v2', 'main']);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('feature-v2');
      expect(workspace.files.get('README.md')?.content).toBe('# Feature\n');
    });

    it('rejects renaming a missing branch, the same name, or an existing name', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [{ name: 'feature' }]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'missing', newName: 'other' }),
      ).rejects.toBeInstanceOf(BranchNotFoundError);
      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'feature', newName: 'feature' }),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'feature', newName: 'main' }),
      ).rejects.toBeInstanceOf(BranchExistsError);
      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'feature', newName: 'bad name' }),
      ).rejects.toBeInstanceOf(GitInputError);
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
    });

    it('deletes a non-current branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [{ name: 'feature' }]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const result = await service.deleteBranch(actor(PROJECT_A), { name: 'feature' });
      expect(result.branches.map((branch) => branch.name)).toEqual(['main']);
      expect(await gitBranchNames(PROJECT_A)).toEqual(['main']);
      expect(result.currentBranch).toBe('main');
    });

    it('rejects deleting the current branch without changing anything', async () => {
      const workspace = new FakeWorkspace();
      const mainFiles = { 'README.md': '# Main\n' };
      workspace.seed(mainFiles);
      await seedProject(PROJECT_A, mainFiles, [
        { name: 'feature', write: { 'README.md': '# Feature\n' } },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await service.switchBranch(actor(PROJECT_A), { name: 'feature' });
      await expect(
        service.deleteBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toMatchObject({ name: 'BranchProtectedError', code: 'branch_checked_out' });
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('feature');
      expect(workspace.files.get('README.md')?.content).toBe('# Feature\n');
      await expect(
        service.deleteBranch(actor(PROJECT_A), { name: 'missing' }),
      ).rejects.toBeInstanceOf(BranchNotFoundError);
    });
  });

  describe('default branch protection', () => {
    it('prevents renaming or deleting the default branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [{ name: 'feature' }]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(
        service.deleteBranch(actor(PROJECT_A), { name: 'main' }),
      ).rejects.toMatchObject({ name: 'BranchProtectedError', code: 'branch_protected' });
      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'main', newName: 'trunk' }),
      ).rejects.toMatchObject({ name: 'BranchProtectedError', code: 'branch_protected' });
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
      expect((await connections.get(PROJECT_A))?.defaultBranch).toBe('main');
    });
  });

  describe('permissions', () => {
    it('allows viewers to read branches but not change them', async () => {
      const workspace = new FakeWorkspace();
      const mainFiles = { 'README.md': '# Main\n' };
      workspace.seed(mainFiles);
      await seedProject(PROJECT_A, mainFiles, [
        { name: 'feature', write: { 'README.md': '# Feature\n' } },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'viewer' }, workspace);

      const list = await service.listBranches(actor(PROJECT_A));
      expect(list.branches).toHaveLength(2);
      expect((await service.getCurrentBranch(actor(PROJECT_A))).currentBranch).toBe('main');

      await expect(
        service.createBranch(actor(PROJECT_A), { name: 'other' }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'feature', newName: 'renamed' }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(
        service.deleteBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      expect(workspace.files.get('README.md')?.content).toBe('# Main\n');
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
    });

    it('allows members and admins to manage branches', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES);
      const { service, actor } = makeService(
        { [`${PROJECT_A}:${USER}`]: 'member', [`${PROJECT_B}:${USER}`]: 'admin' },
        workspace,
      );

      await service.createBranch(actor(PROJECT_A), { name: 'temp' });
      await service.switchBranch(actor(PROJECT_A), { name: 'temp' });
      await service.renameBranch(actor(PROJECT_A), { name: 'temp', newName: 'temp-2' });
      await service.switchBranch(actor(PROJECT_A), { name: 'main' });
      await service.deleteBranch(actor(PROJECT_A), { name: 'temp-2' });
      expect(await gitBranchNames(PROJECT_A)).toEqual(['main']);

      const metadataB = await store.initialize(PROJECT_B, { defaultBranch: 'main' });
      await putConnection(PROJECT_B, metadataB.identity.repositoryId);
      const workspaceB = new FakeWorkspace();
      workspaceB.seed(MAIN_FILES);
      // The admin role check happens before the repository state is touched.
      await expect(
        service.createBranch(actor(PROJECT_B), { name: 'admin-branch' }),
      ).rejects.toBeInstanceOf(RepositoryEmptyError);
    });

    it('rejects non-members and requests without a token', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [{ name: 'feature' }]);

      const outsider = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      await expect(
        outsider.service.listBranches(outsider.actor(PROJECT_A, 'other-user')),
      ).rejects.toBeInstanceOf(GitAuthorizationError);

      await expect(
        outsider.service.switchBranch(outsider.actor(PROJECT_A, USER, null), {
          name: 'feature',
        }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
    });
  });

  describe('switching branches and workspace synchronization', () => {
    it('updates files, contents, folders and deletions to match the target branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const featureFiles = {
        'README.md': '# Feature\n',
        'src/app.ts': 'feature app\n',
        'docs/guide.md': 'main guide\n',
        'features/new.txt': 'new feature\n',
      };
      await seedProject(PROJECT_A, MAIN_FILES, [
        {
          name: 'feature',
          write: { 'README.md': '# Feature\n', 'src/app.ts': 'feature app\n', 'features/new.txt': 'new feature\n' },
          remove: ['main-only.txt', 'remove/old.txt'],
        },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const mainBefore = await service.listBranches(actor(PROJECT_A));

      const result = await service.switchBranch(actor(PROJECT_A), { name: 'feature' });
      expect(result.switched).toBe(true);
      expect(result.previousBranch).toBe('main');
      expect(result.currentBranch).toBe('feature');
      expect(result.defaultBranch).toBe('main');
      expect(result.workspaceChanges).toEqual({
        added: 1,
        updated: 2,
        deleted: 2,
        foldersDeleted: 1,
      });
      expect(result.preservedChanges).toBe(0);
      expect(result.branches.find((branch) => branch.name === 'feature')?.isCurrent).toBe(true);
      expect(result.branches.find((branch) => branch.name === 'main')?.isCurrent).toBe(false);

      const filesAfter = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      expect(filesAfter).toEqual(featureFiles);
      const foldersAfter = Array.from(workspace.folders.keys()).sort();
      expect(foldersAfter).toEqual(['docs', 'features', 'src']);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('feature');
      expect((await connections.get(PROJECT_A))?.defaultBranch).toBe('main');
      expect((await service.getCurrentBranch(actor(PROJECT_A))).currentBranch).toBe('feature');

      // Git refs do not change during a switch.
      const mainAfter = await service.listBranches(actor(PROJECT_A));
      expect(mainAfter.branches.find((branch) => branch.name === 'main')?.commitSha).toBe(
        mainBefore.branches.find((branch) => branch.name === 'main')?.commitSha,
      );
      expect(mainAfter.branches.find((branch) => branch.name === 'feature')?.commitSha).toBe(
        mainBefore.branches.find((branch) => branch.name === 'feature')?.commitSha,
      );

      const back = await service.switchBranch(actor(PROJECT_A), { name: 'main' });
      expect(back.currentBranch).toBe('main');
      expect(back.previousBranch).toBe('feature');
      expect(back.workspaceChanges.added).toBe(2);
      expect(back.workspaceChanges.updated).toBe(2);
      expect(back.workspaceChanges.deleted).toBe(1);
      expect(back.workspaceChanges.foldersDeleted).toBe(1);
      const filesBack = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      expect(filesBack).toEqual(MAIN_FILES);
      expect(Array.from(workspace.folders.keys()).sort()).toEqual([
        'docs',
        'remove',
        'src',
      ]);
    });

    it('treats switching to the current branch as a no-op', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const result = await service.switchBranch(actor(PROJECT_A), { name: 'main' });
      expect(result.switched).toBe(false);
      expect(result.currentBranch).toBe('main');
      expect(workspace.created).toEqual([]);
      expect(workspace.saved).toEqual([]);
      expect(workspace.deleted).toEqual([]);
    });

    it('rejects missing branches and unsafe branch content safely', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES);
      await addSymlinkBranch(PROJECT_A);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const snapshotBefore = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );

      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'missing' }),
      ).rejects.toBeInstanceOf(BranchNotFoundError);
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'unsafe' }),
      ).rejects.toThrow(/symbolic links/i);

      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
      expect(
        Object.fromEntries(
          Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
        ),
      ).toEqual(snapshotBefore);
      expect(workspace.created).toEqual([]);
      expect(workspace.deleted).toEqual([]);
    });
  });

  describe('uncommitted workspace changes and conflict protection', () => {
    it('preserves local changes on paths the target branch does not touch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const targetFiles = {
        'README.md': '# Feature\n',
        'src/app.ts': 'main app\n',
        'main-only.txt': 'only main\n',
        'docs/guide.md': 'main guide\n',
        'remove/old.txt': 'old\n',
        'feature.txt': 'feature\n',
      };
      await seedProject(PROJECT_A, MAIN_FILES, [
        { name: 'feature', write: { 'README.md': '# Feature\n', 'feature.txt': 'feature\n' } },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      // Saved workspace edits, not committed to Git.
      const app = workspace.files.get('src/app.ts');
      app!.content = 'local edit\n';
      const localId = 'file-local';
      workspace.files.set('local.txt', {
        id: localId,
        path: 'local.txt',
        revision: 1,
        content: 'local only\n',
      });
      workspace.files.delete('docs/guide.md');

      const result = await service.switchBranch(actor(PROJECT_A), { name: 'feature' });
      expect(result.switched).toBe(true);
      expect(result.preservedChanges).toBe(3);
      expect(result.workspaceChanges).toEqual({
        added: 1,
        updated: 1,
        deleted: 0,
        foldersDeleted: 0,
      });

      const filesAfter = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      expect(filesAfter).toEqual({
        'README.md': '# Feature\n',
        'src/app.ts': 'local edit\n',
        'main-only.txt': 'only main\n',
        'remove/old.txt': 'old\n',
        'local.txt': 'local only\n',
        'feature.txt': 'feature\n',
      });
      expect(filesAfter['docs/guide.md']).toBeUndefined();
      expect(workspace.folders.has('docs')).toBe(true);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('feature');

      // The target branch files were still applied.
      const updated = await Promise.all(
        Object.entries(targetFiles).map(async ([filePath, content]) => {
          if (filePath === 'src/app.ts' || filePath === 'docs/guide.md') return true;
          return workspace.files.get(filePath)?.content === content;
        }),
      );
      expect(updated.every(Boolean)).toBe(true);
    });

    it('blocks a switch that would overwrite local edits and explains the conflict', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [
        { name: 'feature', write: { 'src/app.ts': 'feature app\n' } },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      workspace.files.get('src/app.ts')!.content = 'my local edit\n';
      const before = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );

      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toMatchObject({
        name: 'BranchSwitchConflictError',
        code: 'switch_conflict',
        conflicts: [
          {
            path: 'src/app.ts',
            reason: 'You changed this file in the workspace, and the target branch also changes it.',
          },
        ],
      });
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
      expect(await service.getCurrentBranch(actor(PROJECT_A))).toMatchObject({
        currentBranch: 'main',
      });
      expect(
        Object.fromEntries(
          Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
        ),
      ).toEqual(before);
      expect(workspace.created).toEqual([]);
      expect(workspace.saved).toEqual([]);
      expect(workspace.deleted).toEqual([]);
    });

    it('blocks local deletion, local add, and local edit conflicts with target changes', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [
        {
          name: 'feature',
          write: {
            'src/app.ts': 'feature app\n',
            'main-only.txt': 'main only changed\n',
            'docs/guide.md': 'feature guide\n',
            'feature.txt': 'feature\n',
          },
          remove: ['remove/old.txt'],
        },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      // Local deletion vs target change.
      workspace.files.delete('src/app.ts');
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toMatchObject({
        conflicts: [
          {
            path: 'src/app.ts',
            reason:
              'You deleted this file in the workspace, but the target branch has a different version of it.',
          },
        ],
      });
      workspace.seed(MAIN_FILES);

      // Local addition vs target addition with different content.
      workspace.files.set('feature.txt', {
        id: 'file-local',
        path: 'feature.txt',
        revision: 1,
        content: 'local\n',
      });
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toMatchObject({
        conflicts: [
          {
            path: 'feature.txt',
            reason:
              'You added this file in the workspace, and the target branch adds a different version of it.',
          },
        ],
      });
      workspace.seed(MAIN_FILES);

      // Local change vs target deletion.
      workspace.files.get('remove/old.txt')!.content = 'local old\n';
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toMatchObject({
        conflicts: [
          {
            path: 'remove/old.txt',
            reason: 'You changed this file in the workspace, but the target branch deletes it.',
          },
        ],
      });
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
    });

    it('allows a switch when the local change already matches the target branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [
        { name: 'feature', write: { 'src/app.ts': 'same change\n' } },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      workspace.files.get('src/app.ts')!.content = 'same change\n';

      const result = await service.switchBranch(actor(PROJECT_A), { name: 'feature' });
      expect(result.switched).toBe(true);
      expect(result.currentBranch).toBe('feature');
      expect(workspace.files.get('src/app.ts')?.content).toBe('same change\n');
    });

    it('reports file and folder conflicts in the pure planner', () => {
      const snapshot: WorkspaceSnapshot = {
        files: [{ id: '1', path: 'a.txt', revision: 1, content: 'local' }],
        folders: [],
        hasVersions: false,
      };
      const plan = planBranchSwitch(
        [{ path: 'a.txt', size: 4, content: 'base' }],
        [{ path: 'a.txt', size: 6, content: 'target' }],
        snapshot,
      );
      expect(plan.conflicts).toEqual([
        {
          path: 'a.txt',
          reason: 'You changed this file in the workspace, and the target branch also changes it.',
        },
      ]);
    });
  });

  describe('rollback after failed synchronization', () => {
    it('restores files after a failed create later in the switch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, [
        {
          name: 'feature',
          write: {
            'README.md': '# Feature\n',
            'src/app.ts': 'feature app\n',
            'alpha.txt': 'alpha\n',
            'zeta-fail.txt': 'zeta\n',
          },
          remove: ['main-only.txt'],
        },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const beforeFiles = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      const beforeFolders = Array.from(workspace.folders.keys()).sort();
      workspace.failNext('create', 'zeta-fail.txt');

      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(WorkspaceSyncError);

      const afterFiles = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      expect(afterFiles).toEqual(beforeFiles);
      expect(Array.from(workspace.folders.keys()).sort()).toEqual(beforeFolders);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
      expect(await service.getCurrentBranch(actor(PROJECT_A))).toMatchObject({
        currentBranch: 'main',
      });
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
      expect(workspace.files.has('alpha.txt')).toBe(false);
      expect(workspace.files.has('zeta-fail.txt')).toBe(false);
    });

    it('restores folders and files when a later folder deletion fails', async () => {
      const workspace = new FakeWorkspace();
      const mainFiles = {
        'keep.txt': 'keep\n',
        'x/one.txt': 'x one\n',
        'y/two.txt': 'y two\n',
      };
      workspace.seed(mainFiles);
      await seedProject(PROJECT_A, mainFiles, [
        {
          name: 'feature',
          write: { 'keep.txt': 'keep feature\n' },
          remove: ['x/one.txt', 'y/two.txt'],
        },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const beforeFiles = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      workspace.failNext('deleteFolder', 'x');

      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(WorkspaceSyncError);

      const afterFiles = Object.fromEntries(
        Array.from(workspace.files.values()).map((file) => [file.path, file.content]),
      );
      expect(afterFiles).toEqual(beforeFiles);
      expect(Array.from(workspace.folders.keys()).sort()).toEqual(['x', 'y']);
      expect(workspace.files.get('x/one.txt')?.content).toBe('x one\n');
      expect(workspace.files.get('y/two.txt')?.content).toBe('y two\n');
      expect(workspace.files.get('keep.txt')?.content).toBe('keep\n');
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
    });
  });

  describe('concurrency', () => {
    it('serializes concurrent branch creation and rejects the duplicate safely', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const outcomes = await Promise.allSettled([
        service.createBranch(actor(PROJECT_A), { name: 'feature' }),
        service.createBranch(actor(PROJECT_A), { name: 'feature' }),
      ]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(BranchExistsError);
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main']);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');
    });

    it('serializes concurrent switches and keeps workspace and branch state consistent', async () => {
      const workspace = new FakeWorkspace();
      const mainFiles = { 'README.md': '# Main\n' };
      const featureFiles = { 'README.md': '# Feature\n', 'feature.txt': 'feature\n' };
      workspace.seed(mainFiles);
      await seedProject(PROJECT_A, mainFiles, [
        { name: 'feature', write: featureFiles },
      ]);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const outcomes = await Promise.allSettled([
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
        service.switchBranch(actor(PROJECT_A), { name: 'main' }),
        service.createBranch(actor(PROJECT_A), { name: 'parallel' }),
      ]);
      expect(outcomes.every((outcome) => outcome.status === 'fulfilled')).toBe(true);

      const list = await service.listBranches(actor(PROJECT_A));
      const connection = await connections.get(PROJECT_A);
      expect(connection?.currentBranch).toBe(list.currentBranch);
      expect(list.branches.filter((branch) => branch.isCurrent)).toHaveLength(1);
      const current = list.currentBranch;
      if (current === 'feature') {
        expect(workspace.files.get('README.md')?.content).toBe('# Feature\n');
        expect(workspace.files.get('feature.txt')?.content).toBe('feature\n');
      } else {
        expect(current).toBe('main');
        expect(workspace.files.get('README.md')?.content).toBe('# Main\n');
        expect(workspace.files.has('feature.txt')).toBe(false);
      }
      expect(await gitBranchNames(PROJECT_A)).toEqual(['feature', 'main', 'parallel']);
    });
  });

  describe('empty repositories and missing connections', () => {
    it('rejects branch operations when no repository or connection exists', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(service.listBranches(actor(PROJECT_A))).rejects.toBeInstanceOf(
        RepositoryNotFoundError,
      );
      await expect(service.getCurrentBranch(actor(PROJECT_A))).rejects.toBeInstanceOf(
        RepositoryNotFoundError,
      );
      await expect(
        service.createBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(RepositoryNotFoundError);
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(RepositoryNotFoundError);
      await expect(
        service.renameBranch(actor(PROJECT_A), { name: 'main', newName: 'trunk' }),
      ).rejects.toBeInstanceOf(RepositoryNotFoundError);
      await expect(
        service.deleteBranch(actor(PROJECT_A), { name: 'main' }),
      ).rejects.toBeInstanceOf(RepositoryNotFoundError);
      expect(workspace.created).toEqual([]);
    });

    it('rejects branch operations when a repository exists without a connection', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await store.initialize(PROJECT_A, { defaultBranch: 'main' });
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(service.listBranches(actor(PROJECT_A))).rejects.toBeInstanceOf(
        RepositoryNotFoundError,
      );
      await expect(service.getCurrentBranch(actor(PROJECT_A))).rejects.toBeInstanceOf(
        RepositoryNotFoundError,
      );
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'main' }),
      ).rejects.toBeInstanceOf(RepositoryNotFoundError);
    });

    it('handles a connected empty repository without guessing branches', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed({});
      await seedEmptyProject(PROJECT_A);
      const { service, actor } = makeService({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const list = await service.listBranches(actor(PROJECT_A));
      expect(list).toEqual({ defaultBranch: 'main', currentBranch: null, branches: [] });
      expect(await service.getCurrentBranch(actor(PROJECT_A))).toEqual({
        currentBranch: null,
        defaultBranch: 'main',
      });

      await expect(
        service.createBranch(actor(PROJECT_A), { name: 'feature' }),
      ).rejects.toBeInstanceOf(RepositoryEmptyError);
      await expect(
        service.switchBranch(actor(PROJECT_A), { name: 'main' }),
      ).rejects.toBeInstanceOf(RepositoryEmptyError);
      expect(await gitBranchNames(PROJECT_A)).toEqual([]);
      expect(workspace.created).toEqual([]);
    });
  });

  describe('HTTP branch endpoints', () => {
    it('authenticates branch requests and returns structured errors', async () => {
      const workspace = new FakeWorkspace();
      const mainFiles = { 'README.md': '# Main\n' };
      workspace.seed(mainFiles);
      await seedProject(PROJECT_A, mainFiles, [
        { name: 'feature', write: { 'README.md': '# Feature\n', 'feature.txt': 'feature\n' } },
      ]);

      const jwt = {
        userId: USER,
        issuer: 'test',
        audience: 'authenticated',
        subject: USER,
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      } as VerifiedJwt;
      const fakeAuth = {
        verify: async (token: string) => {
          if (token !== 'good-token') throw new AuthVerificationError('bad token');
          return jwt;
        },
      } as unknown as Auth;
      const authorization = new AuthorizationService({
        auth: fakeAuth,
        getProjectRole: async (userId, projectId) =>
          userId === USER && projectId === PROJECT_A ? 'owner' : null,
        verifyFile: async () => true,
      });
      const branchService = new GitBranchService({
        store,
        connections,
        access: new RepositoryAuthorization(authorization),
        workspace,
      });
      const server = await startLocalServer({
        host: '127.0.0.1',
        port: 0,
        auth: fakeAuth,
        authorization,
        gitBranches: branchService,
      });
      const base = `http://127.0.0.1:${server.port}`;
      const call = (pathName: string, init: RequestInit = {}, token: string | null = 'good-token') =>
        fetch(`${base}${pathName}`, {
          ...init,
          headers: {
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });

      try {
        const unauthenticated = await call(`/git/branches?projectId=${PROJECT_A}`, {}, null);
        expect(unauthenticated.status).toBe(401);
        const badToken = await call(`/git/branches?projectId=${PROJECT_A}`, {}, 'bad-token');
        expect(badToken.status).toBe(401);

        const listed = await call(`/git/branches?projectId=${PROJECT_A}`);
        expect(listed.status).toBe(200);
        const listedBody = (await listed.json()) as {
          currentBranch: string;
          defaultBranch: string;
          branches: Array<{ name: string }>;
        };
        expect(listedBody.currentBranch).toBe('main');
        expect(listedBody.defaultBranch).toBe('main');
        expect(listedBody.branches.map((branch) => branch.name).sort()).toEqual(['feature', 'main']);

        const current = await call(`/git/current-branch?projectId=${PROJECT_A}`);
        expect(current.status).toBe(200);
        expect(await current.json()).toEqual({ currentBranch: 'main', defaultBranch: 'main' });

        const created = await call('/git/branches/create', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, name: 'http-branch' }),
        });
        expect(created.status).toBe(200);
        const duplicate = await call('/git/branches/create', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, name: 'http-branch' }),
        });
        expect(duplicate.status).toBe(409);
        expect(await duplicate.json()).toMatchObject({ code: 'branch_exists' });

        const invalid = await call('/git/branches/create', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, name: 'bad name' }),
        });
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toMatchObject({ code: 'invalid_input' });

        const protectedDelete = await call('/git/branches/delete', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, name: 'main' }),
        });
        expect(protectedDelete.status).toBe(409);
        expect(await protectedDelete.json()).toMatchObject({ code: 'branch_protected' });

        const switched = await call('/git/branches/switch', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, name: 'feature' }),
        });
        expect(switched.status).toBe(200);
        expect(await switched.json()).toMatchObject({ currentBranch: 'feature', switched: true });
        expect(workspace.files.get('README.md')?.content).toBe('# Feature\n');

        // A local edit to a path the target branch changes returns structured conflicts.
        workspace.files.get('README.md')!.content = '# Local edit\n';
        const conflicted = await call('/git/branches/switch', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, name: 'main' }),
        });
        expect(conflicted.status).toBe(409);
        const conflictBody = (await conflicted.json()) as {
          code: string;
          conflicts: string[];
          conflictDetails: Array<{ path: string; reason: string }>;
        };
        expect(conflictBody.code).toBe('switch_conflict');
        expect(conflictBody.conflicts).toEqual(['README.md']);
        expect(conflictBody.conflictDetails[0]?.path).toBe('README.md');
        expect(conflictBody.conflictDetails[0]?.reason).toMatch(/changed this file/i);
        expect((await connections.get(PROJECT_A))?.currentBranch).toBe('feature');
      } finally {
        await server.close();
      }
    });
  });
});
