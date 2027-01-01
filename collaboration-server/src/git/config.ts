import os from 'node:os';
import path from 'node:path';
import { GitInputError } from './errors.js';
import { isValidBranchName } from './paths.js';
import { DEFAULT_BRANCH } from './types.js';

/**
 * Configuration for server-side Git storage.
 *
 * All values come from the server environment only. The browser never chooses
 * the storage root.
 */
export interface GitConfig {
  repositoryRoot: string;
  defaultBranch: string;
  commandTimeoutMs: number;
}

export function loadGitConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GitConfig {
  const rawRoot = env.GIT_REPOSITORY_ROOT?.trim();
  const defaultRoot = path.join(os.tmpdir(), 'tandem-git-repositories');
  const repositoryRoot = path.resolve(rawRoot && rawRoot.length > 0 ? rawRoot : defaultRoot);

  const defaultBranch = env.GIT_DEFAULT_BRANCH?.trim() || DEFAULT_BRANCH;
  if (!isValidBranchName(defaultBranch)) {
    throw new GitInputError('Invalid GIT_DEFAULT_BRANCH value');
  }

  let commandTimeoutMs = 30_000;
  const rawTimeout = env.GIT_COMMAND_TIMEOUT_MS?.trim();
  if (rawTimeout) {
    const parsed = Number(rawTimeout);
    if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 600_000) {
      throw new GitInputError('Invalid GIT_COMMAND_TIMEOUT_MS value');
    }
    commandTimeoutMs = parsed;
  }

  return { repositoryRoot, defaultBranch, commandTimeoutMs };
}
