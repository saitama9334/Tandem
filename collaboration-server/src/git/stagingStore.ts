import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GitInputError, InvalidRepositoryError } from './errors.js';
import { assertInsideRoot, isUuid, isValidBranchName, isValidTandemFilePath } from './paths.js';

/**
 * File-backed staging state for Phase 12.4.
 *
 * Layout: `<repositoryRoot>/<projectId>.staging.json`.
 * Staging is scoped to a project and a branch. Each entry holds a snapshot of
 * the staged file as a Git blob SHA, or a deleted marker. Content snapshots
 * live in the project's bare repository object database, so staging never
 * becomes a second source of truth for file contents.
 *
 * All reads and writes run inside the per-project repository lock held by the
 * workflow or branch service.
 */

export type StagedEntry =
  | { readonly path: string; readonly deleted: true }
  | { readonly path: string; readonly blobSha: string };

interface StagingDocument {
  version: 1;
  branches: Record<string, Record<string, { deleted: true } | { blobSha: string }>>;
}

const blobShaPattern = /^[0-9a-f]{40}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stagingFilePath(root: string, projectId: string): string {
  if (!isUuid(projectId)) throw new GitInputError('Invalid project id');
  const resolvedRoot = path.resolve(root);
  const target = assertInsideRoot(resolvedRoot, path.resolve(resolvedRoot, `${projectId}.staging.json`));
  return target;
}

function parseStagingDocument(raw: string): StagingDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidRepositoryError('Staging state is invalid');
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.branches)) {
    throw new InvalidRepositoryError('Staging state is invalid');
  }
  const branches: StagingDocument['branches'] = {};
  for (const [branchName, rawEntries] of Object.entries(parsed.branches)) {
    if (!isValidBranchName(branchName)) {
      throw new InvalidRepositoryError('Staging state is invalid');
    }
    if (!isRecord(rawEntries)) {
      throw new InvalidRepositoryError('Staging state is invalid');
    }
    const entries: Record<string, { deleted: true } | { blobSha: string }> = {};
    for (const [filePath, rawEntry] of Object.entries(rawEntries)) {
      if (!isValidTandemFilePath(filePath) || !isRecord(rawEntry)) {
        throw new InvalidRepositoryError('Staging state is invalid');
      }
      if (rawEntry.deleted === true) {
        entries[filePath] = { deleted: true };
        continue;
      }
      if (typeof rawEntry.blobSha === 'string' && blobShaPattern.test(rawEntry.blobSha)) {
        entries[filePath] = { blobSha: rawEntry.blobSha };
        continue;
      }
      throw new InvalidRepositoryError('Staging state is invalid');
    }
    branches[branchName] = entries;
  }
  return { version: 1, branches };
}

async function readDocument(file: string): Promise<StagingDocument> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    return { version: 1, branches: {} };
  }
  return parseStagingDocument(raw);
}

async function writeDocument(file: string, document: StagingDocument): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const payload = JSON.stringify(document, null, 2);
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, payload, 'utf8');
    await fs.rename(temp, file);
  } catch {
    // Windows can refuse a rename over an existing file. Fall back to a
    // direct write while the repository lock still serializes writers.
    await fs.rm(temp, { force: true }).catch(() => undefined);
    await fs.writeFile(file, payload, 'utf8');
  }
}

export class GitStagingStore {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async getBranch(projectId: string, branch: string): Promise<Map<string, StagedEntry>> {
    if (!isValidBranchName(branch)) throw new GitInputError('Invalid branch name');
    const document = await readDocument(stagingFilePath(this.root, projectId));
    const rawEntries = document.branches[branch] ?? {};
    const entries = new Map<string, StagedEntry>();
    for (const [filePath, rawEntry] of Object.entries(rawEntries)) {
      if ('deleted' in rawEntry) entries.set(filePath, { path: filePath, deleted: true });
      else entries.set(filePath, { path: filePath, blobSha: rawEntry.blobSha });
    }
    return entries;
  }

  async setBranch(
    projectId: string,
    branch: string,
    entries: Map<string, StagedEntry>,
  ): Promise<void> {
    if (!isValidBranchName(branch)) throw new GitInputError('Invalid branch name');
    const file = stagingFilePath(this.root, projectId);
    const document = await readDocument(file);
    const record: Record<string, { deleted: true } | { blobSha: string }> = {};
    for (const entry of entries.values()) {
      if (!isValidTandemFilePath(entry.path)) {
        throw new InvalidRepositoryError('Staging state is invalid');
      }
      if ('deleted' in entry) record[entry.path] = { deleted: true };
      else if (blobShaPattern.test(entry.blobSha)) record[entry.path] = { blobSha: entry.blobSha };
      else throw new InvalidRepositoryError('Staging state is invalid');
    }
    if (Object.keys(record).length === 0) delete document.branches[branch];
    else document.branches[branch] = record;
    await writeDocument(file, document);
  }

  async renameBranch(projectId: string, from: string, to: string): Promise<void> {
    if (!isValidBranchName(from) || !isValidBranchName(to)) {
      throw new GitInputError('Invalid branch name');
    }
    const file = stagingFilePath(this.root, projectId);
    const document = await readDocument(file);
    const entries = document.branches[from];
    if (!entries) return;
    delete document.branches[from];
    document.branches[to] = entries;
    await writeDocument(file, document);
  }

  async deleteBranch(projectId: string, branch: string): Promise<void> {
    if (!isValidBranchName(branch)) throw new GitInputError('Invalid branch name');
    const file = stagingFilePath(this.root, projectId);
    const document = await readDocument(file);
    if (!document.branches[branch]) return;
    delete document.branches[branch];
    await writeDocument(file, document);
  }
}
