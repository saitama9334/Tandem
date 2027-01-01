import fs from 'node:fs/promises';
import { GitInputError, InvalidRepositoryError } from './errors.js';
import { connectionFile, isUuid, isValidBranchName } from './paths.js';
import type { ConnectionStatus, RepositoryConnection } from './types.js';

/**
 * File-backed storage for repository connections.
 *
 * Layout: `<repositoryRoot>/<projectId>.connection.json`.
 * One project has at most one connection. No database table is added.
 * Provider-specific data stays inside the separate `providerMetadata` object.
 */

const STATUSES: ReadonlySet<ConnectionStatus> = new Set([
  'connected',
  'syncing',
  'error',
  'disconnected',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseConnection(raw: string, expectedProjectId: string): RepositoryConnection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (!isRecord(parsed)) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  const { repositoryId, projectId, provider, remoteUrl, owner, name, defaultBranch, status } = parsed;
  const { currentBranch } = parsed;
  const { lastSyncedAt, lastSyncCommit, createdBy, createdAt, updatedAt, providerMetadata } = parsed;
  if (!isUuid(repositoryId) || projectId !== expectedProjectId) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (typeof provider !== 'string' || provider.trim() === '') {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (typeof remoteUrl !== 'string' || remoteUrl.trim() === '') {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (owner !== null && typeof owner !== 'string') {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (typeof name !== 'string' || name.trim() === '') {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (!isValidBranchName(defaultBranch)) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  const resolvedCurrentBranch = currentBranch === undefined ? defaultBranch : currentBranch;
  if (!isValidBranchName(resolvedCurrentBranch)) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (typeof status !== 'string' || !STATUSES.has(status as ConnectionStatus)) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (lastSyncedAt !== null && typeof lastSyncedAt !== 'string') {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (lastSyncCommit !== null && typeof lastSyncCommit !== 'string') {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (
    typeof createdBy !== 'string' ||
    typeof createdAt !== 'string' ||
    typeof updatedAt !== 'string'
  ) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  if (!isRecord(providerMetadata)) {
    throw new InvalidRepositoryError('Repository connection metadata is invalid');
  }
  return {
    repositoryId,
    projectId: expectedProjectId,
    provider,
    remoteUrl,
    owner: owner ?? null,
    name,
    defaultBranch,
    currentBranch: resolvedCurrentBranch,
    status: status as ConnectionStatus,
    lastSyncedAt: lastSyncedAt ?? null,
    lastSyncCommit: lastSyncCommit ?? null,
    createdBy,
    createdAt,
    updatedAt,
    providerMetadata,
  };
}

export class GitConnectionStore {
  constructor(readonly root: string) {}

  private requireProjectId(projectId: unknown): string {
    if (!isUuid(projectId)) throw new GitInputError('Invalid project id');
    return projectId;
  }

  async get(projectId: string): Promise<RepositoryConnection | null> {
    const id = this.requireProjectId(projectId);
    let raw: string;
    try {
      raw = await fs.readFile(connectionFile(this.root, id), 'utf8');
    } catch {
      return null;
    }
    return parseConnection(raw, id);
  }

  async put(connection: RepositoryConnection): Promise<void> {
    const id = this.requireProjectId(connection.projectId);
    await fs.mkdir(this.root, { recursive: true });
    await fs.writeFile(
      connectionFile(this.root, id),
      JSON.stringify(connection, null, 2),
      'utf8',
    );
  }

  async delete(projectId: string): Promise<void> {
    const id = this.requireProjectId(projectId);
    await fs.rm(connectionFile(this.root, id), { force: true });
  }

  async list(): Promise<RepositoryConnection[]> {
    await fs.mkdir(this.root, { recursive: true });
    let entries: string[];
    try {
      entries = await fs.readdir(this.root);
    } catch {
      return [];
    }
    const results: RepositoryConnection[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.connection.json')) continue;
      const id = entry.slice(0, -'.connection.json'.length);
      if (!isUuid(id)) continue;
      try {
        const connection = await this.get(id);
        if (connection) results.push(connection);
      } catch {
        // Skip invalid connection files instead of failing the listing.
      }
    }
    return results;
  }
}
