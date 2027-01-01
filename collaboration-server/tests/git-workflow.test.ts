import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AuthorizationService, type CollaborationRole } from '../src/authorization.js';
import { AuthVerificationError, type Auth, type VerifiedJwt } from '../src/auth.js';
import { startLocalServer } from '../src/server.js';
import { runGit } from '../src/git/gitRunner.js';
import { GitRepositoryStore } from '../src/git/repositoryStore.js';
import { GitConnectionStore } from '../src/git/connections.js';
import { RepositoryAuthorization, type GitActor } from '../src/git/service.js';
import { GitBranchService } from '../src/git/branches.js';
import { GitStagingStore } from '../src/git/stagingStore.js';
import { GitWorkflowService } from '../src/git/workflow.js';
import {
  GitPushService,
  classifyPushFailure,
} from '../src/git/push.js';
import { diffTrees, gitBlobSha } from '../src/git/changes.js';
import type {
  WorkspaceGateway,
  WorkspaceSnapshot,
  WorkspaceCreatedFile,
  InitialVersionInput,
  InitialVersionOutcome,
} from '../src/git/workspaceGateway.js';
import {
  BranchRefConflictError,
  CommitFailedError,
  GitAuthorizationError,
  GitInputError,
  NoStagedChangesError,
  PushAuthenticationRequiredError,
  PushRejectedError,
  RepositoryConflictError,
  RepositoryImportError,
  RepositoryNotFoundError,
} from '../src/git/errors.js';
import { repositoryDirectory } from '../src/git/paths.js';
import { DEFAULT_IMPORT_LIMITS, readTreeFiles } from '../src/git/treeFiles.js';

const PROJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = '99999999-9999-4999-8999-999999999999';

interface FakeFile {
  id: string;
  path: string;
  revision: number;
  content: string;
}

class FakeWorkspace implements WorkspaceGateway {
  files = new Map<string, FakeFile>();
  folders = new Set<string>();
  hasVersions = false;
  private seq = 0;

  seed(files: Record<string, string>): void {
    this.files.clear();
    this.folders.clear();
    this.hasVersions = false;
    this.seq = 0;
    for (const [filePath, content] of Object.entries(files)) {
      this.setFile(filePath, content);
    }
  }

  setFile(filePath: string, content: string): void {
    const segments = filePath.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      this.folders.add(segments.slice(0, i).join('/'));
    }
    const existing = this.files.get(filePath);
    if (existing) {
      existing.content = content;
      existing.revision += 1;
      return;
    }
    this.files.set(filePath, {
      id: `file-${(this.seq += 1)}`,
      path: filePath,
      revision: 1,
      content,
    });
  }

  removeFile(filePath: string): void {
    this.files.delete(filePath);
  }

  async inspectProject(_projectId: string, _token: string): Promise<WorkspaceSnapshot> {
    return {
      files: Array.from(this.files.values()).map((file) => ({ ...file })),
      folders: Array.from(this.folders),
      folderEntries: Array.from(this.folders).map((folder) => ({ id: folder, path: folder })),
      hasVersions: this.hasVersions,
    };
  }

  async createFile(
    _projectId: string,
    filePath: string,
    content: string,
    _token: string,
  ): Promise<WorkspaceCreatedFile> {
    if (this.files.has(filePath)) {
      throw new RepositoryConflictError('A file with this path already exists.', [filePath]);
    }
    this.setFile(filePath, content);
    const file = this.files.get(filePath)!;
    return { id: file.id, path: filePath };
  }

  async saveFile(
    fileId: string,
    filePath: string,
    content: string,
    expectedRevision: number,
    _token: string,
  ): Promise<{ revision: number }> {
    const file = this.files.get(filePath);
    if (!file || file.id !== fileId) throw new RepositoryImportError(`missing file ${filePath}`);
    if (file.revision !== expectedRevision) {
      throw new RepositoryConflictError('The file changed.', [filePath]);
    }
    file.content = content;
    file.revision += 1;
    return { revision: file.revision };
  }

  async deleteFile(fileId: string, _token: string): Promise<void> {
    for (const [filePath, file] of this.files) {
      if (file.id === fileId) {
        this.files.delete(filePath);
        return;
      }
    }
    throw new RepositoryImportError('missing file');
  }

  async createFolder(_projectId: string, folderPath: string, _token: string): Promise<void> {
    this.folders.add(folderPath);
  }

  async deleteFolder(_folderId: string, _token: string): Promise<void> {
    // Not used by workflow tests.
  }

  async createInitialVersion(_input: InitialVersionInput): Promise<InitialVersionOutcome> {
    return { versionId: null, warning: 'skipped in tests' };
  }

  async resolveUserIdentity(
    _userId: string,
    _token: string,
  ): Promise<{ name: string; email: string } | null> {
    return { name: 'Ada Lovelace', email: 'ada@example.com' };
  }
}

let tempDirs: string[] = [];
let root: string;
let store: GitRepositoryStore;
let connections: GitConnectionStore;
let staging: GitStagingStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-git-workflow-'));
  tempDirs.push(root);
  store = new GitRepositoryStore({ repositoryRoot: root, commandTimeoutMs: 20000 });
  connections = new GitConnectionStore(root);
  staging = new GitStagingStore(root);
});

afterEach(async () => {
  for (const dir of tempDirs) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  tempDirs = [];
});

async function initWorkRepo(): Promise<string> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-workflow-work-'));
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

async function putConnection(
  projectId: string,
  repositoryId: string,
  options: { remoteUrl?: string; defaultBranch?: string } = {},
) {
  const now = new Date().toISOString();
  const defaultBranch = options.defaultBranch ?? 'main';
  await connections.put({
    repositoryId,
    projectId,
    provider: 'git',
    remoteUrl: options.remoteUrl ?? 'https://example.com/owner/repo.git',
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

const MAIN_FILES = {
  'README.md': '# Main\n',
  'src/app.ts': 'const app = 1;\n',
  'docs/guide.md': '# Guide\n',
  'old/remove.txt': 'remove me\n',
};

async function seedProject(
  projectId: string,
  mainFiles: Record<string, string> = MAIN_FILES,
  options: { branches?: Array<{ name: string; write?: Record<string, string> }>; remoteUrl?: string } = {},
): Promise<string> {
  const metadata = await store.initialize(projectId, { defaultBranch: 'main', name: 'repo' });
  const work = await initWorkRepo();
  await writeWorkFiles(work, mainFiles);
  await runGit(['add', '-A'], { cwd: work });
  await runGit(['commit', '-m', 'main commit'], { cwd: work });
  for (const branch of options.branches ?? []) {
    await runGit(['checkout', '-b', branch.name, 'main'], { cwd: work });
    if (branch.write) await writeWorkFiles(work, branch.write);
    await runGit(['add', '-A'], { cwd: work });
    await runGit(['commit', '--allow-empty', '-m', `${branch.name} commit`], { cwd: work });
    await runGit(['checkout', 'main'], { cwd: work });
  }
  const directory = repositoryDirectory(root, projectId);
  await runGit(['push', directory, '--all'], { cwd: work });
  await putConnection(projectId, metadata.identity.repositoryId, {
    remoteUrl: options.remoteUrl,
  });
  return directory;
}

async function seedEmptyProject(projectId: string): Promise<void> {
  const metadata = await store.initialize(projectId, { defaultBranch: 'main', name: 'repo' });
  await putConnection(projectId, metadata.identity.repositoryId);
}

async function initBareRemote(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-push-remote-'));
  tempDirs.push(dir);
  await runGit(['init', '--bare', '--initial-branch=main'], { cwd: dir });
  return dir;
}

function makeServices(
  roles: Record<string, CollaborationRole>,
  workspace: FakeWorkspace,
  options: { allowLocalRemotes?: boolean } = {},
) {
  const authorization = new AuthorizationService({
    auth: {} as unknown as Auth,
    getProjectRole: async (userId, projectId) => roles[`${projectId}:${userId}`] ?? null,
    verifyFile: async () => true,
  });
  const access = new RepositoryAuthorization(authorization);
  const workflow = new GitWorkflowService({
    store,
    connections,
    access,
    workspace,
    staging,
  });
  const push = new GitPushService({
    store,
    connections,
    access,
    allowLocalRemotes: options.allowLocalRemotes !== false,
  });
  const branches = new GitBranchService({
    store,
    connections,
    access,
    workspace,
    staging,
  });
  const actor = (projectId: string, userId = USER, token: string | null = 'token'): GitActor => {
    const jwt = {
      userId,
      issuer: 'test',
      audience: 'authenticated',
      subject: userId,
      expiresAt: 0,
    } as VerifiedJwt;
    return token === null ? { jwt, projectId } : { jwt, projectId, accessToken: token };
  };
  return { workflow, push, branches, actor };
}

async function branchHead(projectId: string, branch = 'main'): Promise<string | null> {
  const directory = repositoryDirectory(root, projectId);
  try {
    const { stdout } = await runGit(['rev-parse', '--verify', `refs/heads/${branch}`], {
      cwd: directory,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function treeContents(projectId: string, commitSha: string): Promise<Record<string, string>> {
  const directory = repositoryDirectory(root, projectId);
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-tree-check-'));
  tempDirs.push(work);
  await runGit(['clone', directory, work], { cwd: root });
  await runGit(['checkout', '--detach', commitSha], { cwd: work });
  const files: Record<string, string> = {};
  const entries = await fs.readdir(work, { withFileTypes: true });
  void entries;
  const result = await readTreeFiles(
    (args) => runGit(args, { cwd: directory }),
    commitSha,
    DEFAULT_IMPORT_LIMITS,
  );
  for (const file of result.files) files[file.path] = file.content;
  return files;
}

describe('Tandem Git commit and push workflow', () => {
  describe('change detection', () => {
    it('detects added, modified, deleted, renamed and already committed files', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const clean = await workflow.getChanges(actor(PROJECT_A));
      expect(clean.clean).toBe(true);
      expect(clean.branch).toBe('main');
      expect(clean.currentBranch).toBe('main');
      expect(clean.staged).toEqual([]);
      expect(clean.unstaged).toEqual([]);
      expect(clean.unchangedCount).toBe(Object.keys(MAIN_FILES).length);
      expect(clean.headSha).toMatch(/^[0-9a-f]{40}$/);

      workspace.setFile('README.md', '# Edited\n');
      workspace.setFile('new/file.txt', 'brand new\n');
      workspace.removeFile('old/remove.txt');
      workspace.removeFile('src/app.ts');
      workspace.setFile('src/renamed.ts', MAIN_FILES['src/app.ts']);

      const changes = await workflow.getChanges(actor(PROJECT_A));
      expect(changes.clean).toBe(false);
      expect(changes.staged).toEqual([]);
      expect(changes.unstaged).toEqual([
        { path: 'README.md', type: 'modified' },
        { path: 'new/file.txt', type: 'added' },
        { path: 'old/remove.txt', type: 'deleted' },
        { path: 'src/renamed.ts', type: 'renamed', fromPath: 'src/app.ts' },
      ]);
      expect(changes.unchangedCount).toBe(1);
    });

    it('pairs renames only when the content match is unambiguous', () => {
      const base = new Map([
        ['a.txt', gitBlobSha('same')],
        ['b.txt', gitBlobSha('same')],
        ['gone.txt', gitBlobSha('unique')],
      ]);
      const next = new Map([
        ['x.txt', gitBlobSha('same')],
        ['y.txt', gitBlobSha('same')],
        ['moved.txt', gitBlobSha('unique')],
      ]);
      const changes = diffTrees(base, next);
      expect(changes).toContainEqual({
        path: 'moved.txt',
        type: 'renamed',
        fromPath: 'gone.txt',
      });
      expect(changes.find((entry) => entry.path === 'a.txt')).toEqual({
        path: 'a.txt',
        type: 'deleted',
      });
      expect(changes.find((entry) => entry.path === 'x.txt')).toEqual({
        path: 'x.txt',
        type: 'added',
      });
      expect(changes.filter((entry) => entry.type === 'renamed')).toHaveLength(1);
    });
  });

  describe('staging and unstaging', () => {
    it('stages and unstages individual files, all files and keeps sections separate', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      workspace.setFile('README.md', '# Staged\n');
      workspace.setFile('src/app.ts', 'const app = 2;\n');
      workspace.removeFile('old/remove.txt');

      const stagedOne = await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      expect(stagedOne.staged).toEqual([{ path: 'README.md', type: 'modified' }]);
      expect(stagedOne.unstaged).toEqual([
        { path: 'old/remove.txt', type: 'deleted' },
        { path: 'src/app.ts', type: 'modified' },
      ]);

      const stagedAll = await workflow.stage(actor(PROJECT_A), { all: true });
      expect(stagedAll.staged.map((change) => change.path)).toEqual([
        'README.md',
        'old/remove.txt',
        'src/app.ts',
      ]);
      expect(stagedAll.unstaged).toEqual([]);
      expect(stagedAll.clean).toBe(false);

      const unstagedOne = await workflow.unstage(actor(PROJECT_A), { paths: ['README.md'] });
      expect(unstagedOne.staged.map((change) => change.path)).toEqual([
        'old/remove.txt',
        'src/app.ts',
      ]);
      expect(unstagedOne.unstaged).toEqual([{ path: 'README.md', type: 'modified' }]);

      const unstagedAll = await workflow.unstage(actor(PROJECT_A), { all: true });
      expect(unstagedAll.staged).toEqual([]);
      expect(unstagedAll.unstaged.map((change) => change.path)).toEqual([
        'README.md',
        'old/remove.txt',
        'src/app.ts',
      ]);
    });

    it('rejects invalid paths, unknown paths, unstaging an unstaged file and missing input', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      workspace.setFile('README.md', '# Edited\n');

      for (const badPath of ['../escape.txt', '/absolute.txt', 'bad name.txt', 'a\\b.txt', '']) {
        await expect(
          workflow.stage(actor(PROJECT_A), { paths: [badPath] }),
        ).rejects.toBeInstanceOf(GitInputError);
      }
      await expect(workflow.stage(actor(PROJECT_A), { paths: [] })).rejects.toBeInstanceOf(
        GitInputError,
      );
      await expect(
        workflow.stage(actor(PROJECT_A), { paths: ['missing.txt'] }),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        workflow.unstage(actor(PROJECT_A), { paths: ['README.md'] }),
      ).rejects.toBeInstanceOf(GitInputError);
      expect((await workflow.getChanges(actor(PROJECT_A))).staged).toEqual([]);
    });

    it('scopes staging to the selected branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, {
        branches: [{ name: 'feature', write: { 'feature.txt': 'feature\n' } }],
      });
      const { workflow, branches, actor } = makeServices(
        { [`${PROJECT_A}:${USER}`]: 'owner' },
        workspace,
      );

      await branches.switchBranch(actor(PROJECT_A), { name: 'feature' });
      expect(workspace.files.has('feature.txt')).toBe(true);
      workspace.setFile('docs/guide.md', 'local change on feature\n');
      const stagedFeature = await workflow.stage(actor(PROJECT_A), { paths: ['docs/guide.md'] });
      expect(stagedFeature.branch).toBe('feature');
      expect(stagedFeature.staged).toEqual([{ path: 'docs/guide.md', type: 'modified' }]);

      await branches.switchBranch(actor(PROJECT_A), { name: 'main' });
      const mainChanges = await workflow.getChanges(actor(PROJECT_A));
      expect(mainChanges.branch).toBe('main');
      expect(mainChanges.staged).toEqual([]);
      expect(mainChanges.unstaged).toEqual([{ path: 'docs/guide.md', type: 'modified' }]);

      await branches.switchBranch(actor(PROJECT_A), { name: 'feature' });
      expect((await workflow.getChanges(actor(PROJECT_A))).staged).toEqual([
        { path: 'docs/guide.md', type: 'modified' },
      ]);
    });

    it('moves and removes staging state when branches are renamed or deleted', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A, MAIN_FILES, {
        branches: [{ name: 'feature', write: { 'feature.txt': 'feature\n' } }],
      });
      const { workflow, branches, actor } = makeServices(
        { [`${PROJECT_A}:${USER}`]: 'owner' },
        workspace,
      );
      await branches.switchBranch(actor(PROJECT_A), { name: 'feature' });
      workspace.setFile('feature.txt', 'feature changed\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['feature.txt'] });

      await branches.renameBranch(actor(PROJECT_A), { name: 'feature', newName: 'feature-2' });
      const renamed = await workflow.getChanges(actor(PROJECT_A));
      expect(renamed.branch).toBe('feature-2');
      expect(renamed.staged).toEqual([{ path: 'feature.txt', type: 'modified' }]);
      expect(await staging.getBranch(PROJECT_A, 'feature')).toHaveProperty('size', 0);

      await branches.switchBranch(actor(PROJECT_A), { name: 'main' });
      await branches.deleteBranch(actor(PROJECT_A), { name: 'feature-2' });
      expect(await staging.getBranch(PROJECT_A, 'feature-2')).toHaveProperty('size', 0);
    });
  });

  describe('commit creation', () => {
    it('commits only the staged snapshot and leaves unstaged edits out', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const repo = await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const parentBefore = await branchHead(PROJECT_A);

      // Snapshot README when it is staged, then edit it again without restaging.
      workspace.setFile('README.md', '# Staged version\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      workspace.setFile('README.md', '# Edited after staging\n');
      workspace.setFile('new/file.txt', 'new staged file\n');
      workspace.removeFile('old/remove.txt');
      workspace.setFile('src/app.ts', 'const app = 999;\n'); // stays unstaged
      await workflow.stage(actor(PROJECT_A), { paths: ['new/file.txt', 'old/remove.txt'] });

      const changesBefore = await workflow.getChanges(actor(PROJECT_A));
      expect(changesBefore.staged.map((change) => change.path)).toEqual([
        'README.md',
        'new/file.txt',
        'old/remove.txt',
      ]);
      expect(changesBefore.unstaged).toEqual([
        { path: 'README.md', type: 'modified' },
        { path: 'src/app.ts', type: 'modified' },
      ]);

      const result = await workflow.commit(actor(PROJECT_A), {
        message: 'Add staged file and remove old file\n\nBody line.',
        expectedHeadSha: parentBefore!,
      });
      expect(result.sha).toMatch(/^[0-9a-f]{40}$/);
      expect(result.branch).toBe('main');
      expect(result.parentSha).toBe(parentBefore);
      expect(result.authorName).toBe('Ada Lovelace');
      expect(result.authorEmail).toBe('ada@example.com');
      expect(result.subject).toBe('Add staged file and remove old file');
      expect(result.filesChanged).toBe(3);
      expect(await branchHead(PROJECT_A)).toBe(result.sha);

      const tree = await treeContents(PROJECT_A, result.sha);
      expect(tree['README.md']).toBe('# Staged version\n');
      expect(tree['new/file.txt']).toBe('new staged file\n');
      expect(tree['old/remove.txt']).toBeUndefined();
      expect(tree['src/app.ts']).toBe(MAIN_FILES['src/app.ts']);
      expect(tree['docs/guide.md']).toBe(MAIN_FILES['docs/guide.md']);

      // The parent commit is preserved as the ancestor.
      const { stdout: parentLine } = await runGit(['rev-parse', `${result.sha}^`], { cwd: repo });
      expect(parentLine.trim()).toBe(parentBefore);

      const after = await workflow.getChanges(actor(PROJECT_A));
      expect(after.staged).toEqual([]);
      expect(after.unstaged).toEqual([
        { path: 'README.md', type: 'modified' },
        { path: 'src/app.ts', type: 'modified' },
      ]);
      expect(await staging.getBranch(PROJECT_A, 'main')).toHaveProperty('size', 0);
      expect(workspace.files.get('README.md')?.content).toBe('# Edited after staging\n');
    });

    it('commits staged renames and deletions with the correct tree', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      workspace.removeFile('src/app.ts');
      workspace.setFile('src/renamed.ts', MAIN_FILES['src/app.ts']);
      workspace.removeFile('docs/guide.md');

      const staged = await workflow.stage(actor(PROJECT_A), { all: true });
      expect(staged.staged).toEqual([
        { path: 'docs/guide.md', type: 'deleted' },
        { path: 'src/renamed.ts', type: 'renamed', fromPath: 'src/app.ts' },
      ]);
      const result = await workflow.commit(actor(PROJECT_A), { message: 'Rename app' });
      const tree = await treeContents(PROJECT_A, result.sha);
      expect(tree['src/app.ts']).toBeUndefined();
      expect(tree['src/renamed.ts']).toBe(MAIN_FILES['src/app.ts']);
      expect(tree['docs/guide.md']).toBeUndefined();
    });

    it('rejects empty commits and invalid commit messages', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const before = await branchHead(PROJECT_A);

      await expect(
        workflow.commit(actor(PROJECT_A), { message: 'Nothing staged' }),
      ).rejects.toBeInstanceOf(NoStagedChangesError);

      workspace.setFile('README.md', '# Edited\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      const invalidMessages: unknown[] = [
        '',
        '   ',
        'line\u0000break',
        'bad\u0007bell',
        'x'.repeat(2001),
        42,
        null,
        undefined,
      ];
      for (const message of invalidMessages) {
        await expect(
          workflow.commit(actor(PROJECT_A), { message }),
        ).rejects.toBeInstanceOf(GitInputError);
      }
      expect(await branchHead(PROJECT_A)).toBe(before);

      // Staging a file that equals the branch state leaves nothing to commit.
      workspace.setFile('README.md', MAIN_FILES['README.md']);
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      await expect(
        workflow.commit(actor(PROJECT_A), { message: 'No effective change' }),
      ).rejects.toBeInstanceOf(NoStagedChangesError);
      expect(await branchHead(PROJECT_A)).toBe(before);
    });

    it('creates the first commit and branch for an empty repository', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed({ 'README.md': '# Starter\n' });
      await seedEmptyProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      const initial = await workflow.getChanges(actor(PROJECT_A));
      expect(initial.currentBranch).toBeNull();
      expect(initial.branch).toBe('main');
      expect(initial.headSha).toBeNull();
      expect(initial.unstaged).toEqual([{ path: 'README.md', type: 'added' }]);

      await workflow.stage(actor(PROJECT_A), { all: true });
      const result = await workflow.commit(actor(PROJECT_A), { message: 'Initial commit' });
      expect(result.parentSha).toBeNull();
      expect(result.branch).toBe('main');
      expect(await branchHead(PROJECT_A, 'main')).toBe(result.sha);
      expect((await connections.get(PROJECT_A))?.currentBranch).toBe('main');

      const after = await workflow.getChanges(actor(PROJECT_A));
      expect(after.currentBranch).toBe('main');
      expect(after.headSha).toBe(result.sha);
      expect(after.clean).toBe(true);
      const history = await workflow.listHistory(actor(PROJECT_A));
      expect(history.commits.map((commit) => commit.subject)).toEqual(['Initial commit']);
    });

    it('rejects a stale expected head without changing the branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const before = await branchHead(PROJECT_A);
      workspace.setFile('README.md', '# Edited\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });

      await expect(
        workflow.commit(actor(PROJECT_A), {
          message: 'Stale commit',
          expectedHeadSha: 'f'.repeat(40),
        }),
      ).rejects.toBeInstanceOf(BranchRefConflictError);
      await expect(
        workflow.commit(actor(PROJECT_A), {
          message: 'Bad expected head',
          expectedHeadSha: 'not-a-sha',
        }),
      ).rejects.toBeInstanceOf(GitInputError);
      expect(await branchHead(PROJECT_A)).toBe(before);
      expect((await workflow.getChanges(actor(PROJECT_A))).staged).toHaveLength(1);
    });

    it('serializes concurrent commit attempts and allows only one commit', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const before = await branchHead(PROJECT_A);
      workspace.setFile('README.md', '# Edited\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });

      const outcomes = await Promise.allSettled([
        workflow.commit(actor(PROJECT_A), { message: 'First concurrent commit' }),
        workflow.commit(actor(PROJECT_A), { message: 'Second concurrent commit' }),
      ]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(NoStagedChangesError);

      const history = await workflow.listHistory(actor(PROJECT_A));
      expect(history.commits).toHaveLength(2);
      expect(history.commits[0]?.subject).toMatch(/concurrent commit$/);
      expect(history.commits[1]?.subject).toBe('main commit');
      const parentSha = (await branchHead(PROJECT_A))!;
      expect(parentSha).not.toBe(before);
      expect(history.commits[0]?.sha).toBe(parentSha);
    });
  });

  describe('commit history', () => {
    it('returns commit metadata with current branch context and pagination limits', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      workspace.setFile('README.md', '# One\n');
      await workflow.stage(actor(PROJECT_A), { all: true });
      const first = await workflow.commit(actor(PROJECT_A), { message: 'Second commit' });
      workspace.setFile('README.md', '# Two\n');
      await workflow.stage(actor(PROJECT_A), { all: true });
      const second = await workflow.commit(actor(PROJECT_A), { message: 'Third commit' });

      const page = await workflow.listHistory(actor(PROJECT_A), { limit: 2, offset: 0 });
      expect(page.branch).toBe('main');
      expect(page.currentBranch).toBe('main');
      expect(page.limit).toBe(2);
      expect(page.offset).toBe(0);
      expect(page.commits).toHaveLength(2);
      expect(page.hasMore).toBe(true);
      expect(page.commits[0]?.sha).toBe(second.sha);
      expect(page.commits[1]?.sha).toBe(first.sha);
      expect(page.commits[0]?.subject).toBe('Third commit');
      expect(page.commits[0]?.authorName).toBe('Ada Lovelace');
      expect(page.commits[0]?.authorEmail).toBe('ada@example.com');
      expect(page.commits[0]?.committedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      const nextPage = await workflow.listHistory(actor(PROJECT_A), { limit: 2, offset: 2 });
      expect(nextPage.commits).toHaveLength(1);
      expect(nextPage.commits[0]?.subject).toBe('main commit');
      expect(nextPage.hasMore).toBe(false);

      await expect(
        workflow.listHistory(actor(PROJECT_A), { limit: 1000 }),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        workflow.listHistory(actor(PROJECT_A), { offset: -1 }),
      ).rejects.toBeInstanceOf(GitInputError);
      await expect(
        workflow.listHistory(actor(PROJECT_A), { branch: 'missing' }),
      ).rejects.toMatchObject({ name: 'BranchNotFoundError' });
      await expect(
        workflow.listHistory(actor(PROJECT_A), { branch: 'bad name' }),
      ).rejects.toBeInstanceOf(GitInputError);
    });
  });

  describe('push workflow and credentials', () => {
    it('pushes the selected branch to a configured remote and detects up-to-date state', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const remote = await initBareRemote();
      await putConnection(PROJECT_A, (await connections.get(PROJECT_A))!.repositoryId, {
        remoteUrl: pathToFileURL(remote).href,
      });
      const { workflow, push, actor } = makeServices(
        { [`${PROJECT_A}:${USER}`]: 'owner' },
        workspace,
      );
      const localSha = await branchHead(PROJECT_A);

      const first = await push.push(actor(PROJECT_A));
      expect(first.branch).toBe('main');
      expect(first.commitSha).toBe(localSha);
      expect(first.pushed).toBe(true);
      expect(first.upToDate).toBe(false);
      expect(first.remoteBranchExisted).toBe(false);
      const remoteRef = await runGit(['rev-parse', '--verify', 'refs/heads/main'], { cwd: remote });
      expect(remoteRef.stdout.trim()).toBe(localSha);

      const noop = await push.push(actor(PROJECT_A));
      expect(noop.pushed).toBe(false);
      expect(noop.upToDate).toBe(true);
      expect(noop.remoteBranchExisted).toBe(true);
      const connection = await connections.get(PROJECT_A);
      expect(connection?.lastSyncCommit).toBe(localSha);
      expect(connection?.lastSyncedAt).not.toBeNull();

      workspace.setFile('README.md', '# Pushed update\n');
      await workflow.stage(actor(PROJECT_A), { all: true });
      const commit = await workflow.commit(actor(PROJECT_A), { message: 'Push update' });
      const second = await push.push(actor(PROJECT_A), { branch: 'main' });
      expect(second.pushed).toBe(true);
      expect(second.remoteBranchExisted).toBe(true);
      const remoteRefAfter = await runGit(['rev-parse', '--verify', 'refs/heads/main'], {
        cwd: remote,
      });
      expect(remoteRefAfter.stdout.trim()).toBe(commit.sha);
    });

    it('rejects non-fast-forward pushes without force-pushing or changing the remote', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const remote = await initBareRemote();
      await putConnection(PROJECT_A, (await connections.get(PROJECT_A))!.repositoryId, {
        remoteUrl: pathToFileURL(remote).href,
      });
      const { workflow, push, actor } = makeServices(
        { [`${PROJECT_A}:${USER}`]: 'owner' },
        workspace,
      );
      await push.push(actor(PROJECT_A));

      // Another developer pushes a commit to the remote.
      const other = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-other-dev-'));
      tempDirs.push(other);
      await runGit(['clone', remote, other], { cwd: root });
      await runGit(['config', 'user.name', 'Other'], { cwd: other });
      await runGit(['config', 'user.email', 'other@example.com'], { cwd: other });
      await writeWorkFiles(other, { 'other.txt': 'from another developer\n' });
      await runGit(['add', '-A'], { cwd: other });
      await runGit(['commit', '-m', 'Remote commit'], { cwd: other });
      await runGit(['push', 'origin', 'main'], { cwd: other });
      const remoteBefore = (
        await runGit(['rev-parse', '--verify', 'refs/heads/main'], { cwd: remote })
      ).stdout.trim();

      // Local branch makes a different commit from the old base.
      workspace.setFile('README.md', '# Local divergent\n');
      await workflow.stage(actor(PROJECT_A), { all: true });
      const localCommit = await workflow.commit(actor(PROJECT_A), {
        message: 'Local divergent commit',
      });

      await expect(push.push(actor(PROJECT_A))).rejects.toMatchObject({
        name: 'PushRejectedError',
        code: 'non_fast_forward',
      });
      const remoteAfter = (
        await runGit(['rev-parse', '--verify', 'refs/heads/main'], { cwd: remote })
      ).stdout.trim();
      expect(remoteAfter).toBe(remoteBefore);
      expect(remoteAfter).not.toBe(localCommit.sha);
      expect(await branchHead(PROJECT_A)).toBe(localCommit.sha);
    });

    it('requires credentials for HTTPS remotes and never stores or exposes them', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { push, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(push.push(actor(PROJECT_A))).rejects.toBeInstanceOf(
        PushAuthenticationRequiredError,
      );

      const connection = await connections.get(PROJECT_A);
      await putConnection(PROJECT_A, connection!.repositoryId, {
        remoteUrl: 'https://user:secret@example.com/owner/repo.git',
      });
      await expect(push.push(actor(PROJECT_A))).rejects.toBeInstanceOf(GitInputError);

      // Classification stays provider-independent and does not echo raw details.
      expect(classifyPushFailure('fatal: Authentication failed for https://example.com')).toBe(
        'auth',
      );
      expect(classifyPushFailure('! [rejected] main -> main (fetch first)')).toBe(
        'non_fast_forward',
      );
      expect(classifyPushFailure('fatal: unable to access: Could not resolve host')).toBe(
        'network',
      );
      expect(classifyPushFailure('remote: repository not found')).toBe('rejected');
    });

    it('rejects pushing an empty repository or missing branch', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const { push, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);

      await expect(push.push(actor(PROJECT_A))).rejects.toBeInstanceOf(RepositoryNotFoundError);

      await seedEmptyProject(PROJECT_A);
      await expect(push.push(actor(PROJECT_A))).rejects.toMatchObject({
        name: 'RepositoryEmptyError',
      });

      await store.delete(PROJECT_A);
      await seedProject(PROJECT_A);
      await expect(
        push.push(actor(PROJECT_A), { branch: 'missing' }),
      ).rejects.toMatchObject({ name: 'BranchNotFoundError' });
      await expect(
        push.push(actor(PROJECT_A), { branch: 'bad name' }),
      ).rejects.toBeInstanceOf(GitInputError);
    });

    it('reports a failed push to an inaccessible remote without changing local state', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const missingRemote = path.join(os.tmpdir(), `tandem-missing-remote-${Date.now()}`);
      await putConnection(PROJECT_A, (await connections.get(PROJECT_A))!.repositoryId, {
        remoteUrl: pathToFileURL(missingRemote).href,
      });
      const { push, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const before = await branchHead(PROJECT_A);

      await expect(push.push(actor(PROJECT_A))).rejects.toBeInstanceOf(PushRejectedError);
      expect(await branchHead(PROJECT_A)).toBe(before);
    });
  });

  describe('permissions and security', () => {
    it('enforces project roles for staging, commits, history and push', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      workspace.setFile('README.md', '# Edited\n');

      const viewer = makeServices({ [`${PROJECT_A}:${USER}`]: 'viewer' }, workspace);
      expect((await viewer.workflow.getChanges(viewer.actor(PROJECT_A))).unstaged).toHaveLength(1);
      expect((await viewer.workflow.listHistory(viewer.actor(PROJECT_A))).commits).toHaveLength(1);
      await expect(
        viewer.workflow.stage(viewer.actor(PROJECT_A), { paths: ['README.md'] }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(
        viewer.workflow.unstage(viewer.actor(PROJECT_A), { paths: ['README.md'] }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(
        viewer.workflow.commit(viewer.actor(PROJECT_A), { message: 'No' }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      await expect(viewer.push.push(viewer.actor(PROJECT_A))).rejects.toBeInstanceOf(
        GitAuthorizationError,
      );

      const owner = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      await expect(
        owner.workflow.getChanges(owner.actor(PROJECT_A, 'other-user')),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      const noToken = owner.actor(PROJECT_A, USER, null);
      await expect(owner.workflow.getChanges(noToken)).rejects.toBeInstanceOf(
        GitAuthorizationError,
      );
      await expect(
        owner.workflow.commit(noToken, { message: 'No token' }),
      ).rejects.toBeInstanceOf(GitAuthorizationError);
      expect(await branchHead(PROJECT_A)).toMatch(/^[0-9a-f]{40}$/);
    });

    it('allows members to stage and commit their changes', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'member' }, workspace);
      workspace.setFile('README.md', '# Member edit\n');
      await workflow.stage(actor(PROJECT_A), { all: true });
      const result = await workflow.commit(actor(PROJECT_A), { message: 'Member commit' });
      expect(result.branch).toBe('main');
    });
  });

  describe('repository corruption and failure recovery', () => {
    it('fails safely when a staged blob is missing, then recovers after restaging', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const repo = await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      const before = await branchHead(PROJECT_A);

      workspace.setFile('README.md', '# Staged\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      const entries = await staging.getBranch(PROJECT_A, 'main');
      const entry = entries.get('README.md');
      expect(entry && 'blobSha' in entry).toBe(true);
      if (!entry || !('blobSha' in entry)) throw new Error('missing staged blob');

      const objectFile = path.join(repo, 'objects', entry.blobSha.slice(0, 2), entry.blobSha.slice(2));
      await fs.rm(objectFile, { force: true });

      await expect(
        workflow.commit(actor(PROJECT_A), { message: 'Should fail' }),
      ).rejects.toBeInstanceOf(CommitFailedError);
      expect(await branchHead(PROJECT_A)).toBe(before);
      expect((await workflow.getChanges(actor(PROJECT_A))).staged).toEqual([
        { path: 'README.md', type: 'modified' },
      ]);

      // Stage again to write the missing snapshot, then commit succeeds.
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      const recovered = await workflow.commit(actor(PROJECT_A), { message: 'Recovered commit' });
      expect(await branchHead(PROJECT_A)).toBe(recovered.sha);
      const tree = await treeContents(PROJECT_A, recovered.sha);
      expect(tree['README.md']).toBe('# Staged\n');
    });

    it('fails safely when the repository is corrupt and keeps the branch unchanged', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      const repo = await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      workspace.setFile('README.md', '# Staged\n');
      await workflow.stage(actor(PROJECT_A), { paths: ['README.md'] });
      const before = await branchHead(PROJECT_A);

      await fs.rm(path.join(repo, 'objects'), { recursive: true, force: true });
      await expect(
        workflow.commit(actor(PROJECT_A), { message: 'Corrupt repo commit' }),
      ).rejects.toThrow();
      // Restore git refs check is not possible with objects gone; verify the
      // branch ref file itself is untouched.
      const headBefore = await fs.readFile(path.join(repo, 'refs', 'heads', 'main'), 'utf8');
      expect(headBefore.trim()).toBe(before);
    });

    it('rejects invalid staging state files safely', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
      const { workflow, actor } = makeServices({ [`${PROJECT_A}:${USER}`]: 'owner' }, workspace);
      await fs.writeFile(
        path.join(root, `${PROJECT_A}.staging.json`),
        JSON.stringify({ version: 1, branches: { main: { '../bad': { deleted: true } } } }),
        'utf8',
      );
      await expect(workflow.getChanges(actor(PROJECT_A))).rejects.toMatchObject({
        name: 'InvalidRepositoryError',
      });
    });
  });

  describe('HTTP workflow endpoints', () => {
    it('authenticates requests and exposes changes, staging, commit, history and push', async () => {
      const workspace = new FakeWorkspace();
      workspace.seed(MAIN_FILES);
      await seedProject(PROJECT_A);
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
          userId === USER && projectId === PROJECT_A ? 'member' : null,
        verifyFile: async () => true,
      });
      const access = new RepositoryAuthorization(authorization);
      const workflow = new GitWorkflowService({
        store,
        connections,
        access,
        workspace,
        staging,
      });
      const push = new GitPushService({ store, connections, access });
      const server = await startLocalServer({
        host: '127.0.0.1',
        port: 0,
        auth: fakeAuth,
        authorization,
        gitWorkflow: workflow,
        gitPush: push,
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
        expect((await call(`/git/changes?projectId=${PROJECT_A}`, {}, null)).status).toBe(401);
        const unauthStage = await call('/git/stage', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, all: true }),
        }, null);
        expect(unauthStage.status).toBe(401);

        const clean = await call(`/git/changes?projectId=${PROJECT_A}`);
        expect(clean.status).toBe(200);
        expect(await clean.json()).toMatchObject({ clean: true, branch: 'main' });

        // Empty commit returns a structured 409.
        const empty = await call('/git/commit', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, message: 'Empty' }),
        });
        expect(empty.status).toBe(409);
        expect(await empty.json()).toMatchObject({ code: 'no_staged_changes' });

        workspace.setFile('README.md', '# HTTP edit\n');
        const changes = await call(`/git/changes?projectId=${PROJECT_A}`);
        expect((await changes.json()) as { unstaged: unknown[] }).toMatchObject({
          unstaged: [{ path: 'README.md', type: 'modified' }],
        });

        const staged = await call('/git/stage', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, paths: ['README.md'] }),
        });
        expect(staged.status).toBe(200);
        expect(await staged.json()).toMatchObject({
          staged: [{ path: 'README.md', type: 'modified' }],
        });

        const invalid = await call('/git/stage', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, paths: ['../evil'] }),
        });
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toMatchObject({ code: 'invalid_input' });

        const committed = await call('/git/commit', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, message: 'HTTP commit' }),
        });
        expect(committed.status).toBe(200);
        const commitBody = (await committed.json()) as { sha: string; authorName: string };
        expect(commitBody.sha).toMatch(/^[0-9a-f]{40}$/);
        expect(commitBody.authorName).toBe('Ada Lovelace');

        const history = await call(`/git/commits?projectId=${PROJECT_A}&limit=1`);
        expect(history.status).toBe(200);
        const historyBody = (await history.json()) as {
          branch: string;
          commits: Array<{ sha: string; subject: string }>;
          hasMore: boolean;
        };
        expect(historyBody.branch).toBe('main');
        expect(historyBody.commits[0]?.sha).toBe(commitBody.sha);
        expect(historyBody.commits[0]?.subject).toBe('HTTP commit');
        expect(historyBody.hasMore).toBe(true);

        const badLimit = await call(`/git/commits?projectId=${PROJECT_A}&limit=9999`);
        expect(badLimit.status).toBe(400);

        const pushResult = await call('/git/push', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A }),
        });
        expect(pushResult.status).toBe(401);
        expect(await pushResult.json()).toMatchObject({
          code: 'push_authentication_required',
        });

        const unstaged = await call('/git/unstage', {
          method: 'POST',
          body: JSON.stringify({ projectId: PROJECT_A, all: true }),
        });
        expect(unstaged.status).toBe(200);
      } finally {
        await server.close();
      }
    });
  });
});
