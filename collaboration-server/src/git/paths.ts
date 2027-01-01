import path from 'node:path';
import { GitInputError } from './errors.js';

/**
 * Path and input validation for Git storage.
 *
 * Every repository path is derived from a validated UUID project id and is
 * checked to stay inside the configured storage root. Paths supplied by a
 * client are never used directly as filesystem paths.
 */

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

/**
 * Validate a Git branch name with a conservative subset of Git's
 * `check-ref-format` rules.
 */
export function isValidBranchName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  if (name.length === 0 || name.length > 200) return false;
  if (name === '@' || name.toUpperCase() === 'HEAD') return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/')) return false;
  if (name.endsWith('.') || name.endsWith('.lock')) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false;

  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return false;
    if (' ~^:?*[\\'.includes(ch)) return false;
  }

  for (const segment of name.split('/')) {
    if (!segment || segment.startsWith('.') || segment.endsWith('.lock')) return false;
  }

  return true;
}

/** Validate a remote name such as `origin`. */
export function isValidRemoteName(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name);
}

/**
 * Validate a remote URL.
 *
 * Only public network URLs are accepted. Local file URLs and plain filesystem
 * paths are rejected so a remote can never point at a server-local path.
 * Embedded HTTPS credentials are rejected to avoid storing secrets in Git
 * config.
 */
export function validateRemoteUrl(url: unknown): string {
  if (typeof url !== 'string') {
    throw new GitInputError('Invalid remote URL');
  }
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 500) {
    throw new GitInputError('Invalid remote URL');
  }
  if (trimmed.includes('\0') || /\s/.test(trimmed)) {
    throw new GitInputError('Invalid remote URL');
  }

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    if (!/^(https?|ssh):\/\//i.test(trimmed)) {
      throw new GitInputError('Unsupported remote URL scheme');
    }
    if (/^https?:\/\/[^/]*@/i.test(trimmed)) {
      throw new GitInputError('Remote URL must not contain credentials');
    }
    return trimmed;
  }

  // scp-like syntax, for example git@github.com:org/repo.git
  if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(trimmed)) {
    throw new GitInputError('Invalid remote URL');
  }
  return trimmed;
}

/**
 * Resolve the absolute storage root and reject empty values.
 */
export function resolveRepositoryRoot(rootPath: string): string {
  if (typeof rootPath !== 'string' || rootPath.trim() === '') {
    throw new GitInputError('Repository root is required');
  }
  return path.resolve(rootPath);
}

/**
 * Ensure `target` resolves strictly inside `root`. Rejects the root itself and
 * any path that escapes through `..`, an absolute path or a different drive.
 */
export function assertInsideRoot(root: string, target: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new GitInputError('Path escapes repository root');
  }
  return resolvedTarget;
}

/**
 * Directory for a project's bare repository. The project id must be a UUID,
 * so the directory name cannot contain separators or traversal segments.
 */
export function repositoryDirectory(root: string, projectId: string): string {
  if (!isUuid(projectId)) {
    throw new GitInputError('Invalid project id');
  }
  return assertInsideRoot(root, path.resolve(root, `${projectId}.git`));
}

/**
 * Sidecar metadata file for a project's repository.
 */
export function metadataFile(root: string, projectId: string): string {
  if (!isUuid(projectId)) {
    throw new GitInputError('Invalid project id');
  }
  return assertInsideRoot(root, path.resolve(root, `${projectId}.meta.json`));
}

/**
 * Sidecar connection file for a project's Git connection.
 */
export function connectionFile(root: string, projectId: string): string {
  if (!isUuid(projectId)) {
    throw new GitInputError('Invalid project id');
  }
  return assertInsideRoot(root, path.resolve(root, `${projectId}.connection.json`));
}

/**
 * Temporary staging directory for one import inside the storage root.
 */
export function importsDirectory(root: string, importId: string): string {
  if (!isUuid(importId)) {
    throw new GitInputError('Invalid import id');
  }
  return assertInsideRoot(root, path.resolve(root, '.imports', importId));
}

const TANDEM_PATH_SEGMENT = /^[A-Za-z0-9_@+.-]+$/;

/**
 * Validate a file path with the same rules as Tandems workspace files
 * (src/lib/files.ts and is_valid_file_path in schema.sql).
 */
export function isValidTandemFilePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 1 || value.length > 255) return false;
  if (value.includes('\\')) return false;
  if (value.startsWith('/') || value.endsWith('/')) return false;
  if (value !== value.trim()) return false;
  const segments = value.split('/');
  if (segments.length > 20) return false;
  for (const segment of segments) {
    if (segment.length < 1 || segment.length > 64) return false;
    if (segment === '.' || segment === '..') return false;
    if (!TANDEM_PATH_SEGMENT.test(segment)) return false;
  }
  return true;
}
