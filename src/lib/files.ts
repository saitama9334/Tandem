import type { ProjectFile, ProjectFolder } from '@/types/models';

/**
 * Shared file path rules, language detection and tree helpers.
 *
 * These rules must match the database functions in supabase/schema.sql
 * (is_valid_file_path and file_language_for_path). The client checks them
 * for fast feedback; the database checks them again for every change.
 */

export const MAX_PATH_LENGTH = 255;
export const MAX_SEGMENTS = 20;
export const MAX_SEGMENT_LENGTH = 64;
/** Largest file the editor will save (bytes, UTF-8). Matches the database limit. */
export const MAX_FILE_BYTES = 512 * 1024;
/** Above this many characters the editor opens the file read-only. */
export const MAX_EDITABLE_CHARS = 250_000;

const SEGMENT_RE = /^[A-Za-z0-9_@+.-]+$/;

export const PATH_HINT = 'Use letters, numbers, dots, dashes, underscores and @ or +. Use / for folders. No spaces.';

/** Split a path into segments, or null when the path is not valid. */
export function splitEntryPath(path: string): string[] | null {
  if (typeof path !== 'string') return null;
  if (path.length < 1 || path.length > MAX_PATH_LENGTH) return null;
  if (path.includes('\\')) return null;
  if (path.startsWith('/') || path.endsWith('/')) return null;
  if (path !== path.trim()) return null;
  const segments = path.split('/');
  if (segments.length > MAX_SEGMENTS) return null;
  for (const segment of segments) {
    if (segment.length < 1 || segment.length > MAX_SEGMENT_LENGTH) return null;
    if (segment === '.' || segment === '..') return null;
    if (!SEGMENT_RE.test(segment)) return null;
  }
  return segments;
}

export function isValidEntryPath(path: string): boolean {
  return splitEntryPath(path) !== null;
}

/** Returns a short user-facing error, or null when the path is valid. */
export function validateEntryPath(path: string, kind: 'file' | 'folder'): string | null {
  if (path.length === 0) return 'Enter a name.';
  if (path.includes('\\')) return 'Use / between folders, not \\\\.';
  if (path.startsWith('/') || path.endsWith('/')) return 'Do not start or end the path with /.';
  if (/\s/.test(path)) return 'Do not use spaces. ' + PATH_HINT;
  if (path.length > MAX_PATH_LENGTH) return `Use ${MAX_PATH_LENGTH} characters or fewer.`;
  const segments = path.split('/');
  if (segments.length > MAX_SEGMENTS) return `Use ${MAX_SEGMENTS} folder levels or fewer.`;
  for (const segment of segments) {
    if (segment.length === 0) return 'Do not use two / in a row.';
    if (segment === '.' || segment === '..') return 'Do not use . or .. in a path.';
    if (segment.length > MAX_SEGMENT_LENGTH) return `Keep each name to ${MAX_SEGMENT_LENGTH} characters or fewer.`;
    if (!SEGMENT_RE.test(segment)) {
      return `"${segment}" has characters that are not allowed. ${PATH_HINT}`;
    }
  }
  if (kind === 'folder' && path.includes('.')) {
    // Folders with dots are allowed (for example "v1.0"), so this is not an error.
  }
  return null;
}

/** Name typed into the create or rename dialog (no slashes). */
export function validateEntryName(name: string, kind: 'file' | 'folder'): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return 'Enter a name.';
  if (trimmed.includes('/') || trimmed.includes('\\')) return 'Enter only the name here. Pick the folder separately.';
  return validateEntryPath(trimmed, kind);
}

const EXTENSION_LANGUAGES: Array<{ ext: string; language: string }> = [
  { ext: 'tsx', language: 'TSX' },
  { ext: 'jsx', language: 'JSX' },
  { ext: 'ts', language: 'TypeScript' },
  { ext: 'mts', language: 'TypeScript' },
  { ext: 'cts', language: 'TypeScript' },
  { ext: 'js', language: 'JavaScript' },
  { ext: 'mjs', language: 'JavaScript' },
  { ext: 'cjs', language: 'JavaScript' },
  { ext: 'html', language: 'HTML' },
  { ext: 'htm', language: 'HTML' },
  { ext: 'css', language: 'CSS' },
  { ext: 'json', language: 'JSON' },
  { ext: 'md', language: 'Markdown' },
  { ext: 'markdown', language: 'Markdown' },
  { ext: 'py', language: 'Python' },
  { ext: 'sql', language: 'SQL' },
  { ext: 'xml', language: 'XML' },
];

export const PLAIN_TEXT = 'Plain text';

export function detectLanguage(path: string): string {
  const name = baseName(path).toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return PLAIN_TEXT;
  const ext = name.slice(dot + 1);
  return EXTENSION_LANGUAGES.find((item) => item.ext === ext)?.language ?? PLAIN_TEXT;
}

export function baseName(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

export function parentPath(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

/** Join a folder path ('' for the project root) and a name. */
export function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

/** True when path is the ancestor itself or any entry inside it. */
export function isSameOrInside(path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(`${ancestor}/`);
}

/** Every ancestor folder path, from the top down: "a/b/c.ts" -> ["a", "a/b"]. */
export function ancestorPaths(path: string): string[] {
  const segments = path.split('/');
  const result: string[] = [];
  for (let i = 1; i < segments.length; i += 1) result.push(segments.slice(0, i).join('/'));
  return result;
}

export interface TreeFileNode {
  kind: 'file';
  path: string;
  name: string;
  file: ProjectFile;
}

export interface TreeFolderNode {
  kind: 'folder';
  path: string;
  name: string;
  /** Null for a folder that only exists as a prefix of a file path. */
  folder: ProjectFolder | null;
  children: TreeNode[];
}

export type TreeNode = TreeFolderNode | TreeFileNode;

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}

/**
 * Build a stable nested tree from the flat file and folder lists.
 * Folders come before files. Names sort alphabetically.
 */
export function buildTree(files: ProjectFile[], folders: ProjectFolder[]): TreeNode[] {
  const root: TreeFolderNode = { kind: 'folder', path: '', name: '', folder: null, children: [] };
  const folderNodes = new Map<string, TreeFolderNode>();
  folderNodes.set('', root);

  function ensureFolder(path: string, folder: ProjectFolder | null): TreeFolderNode {
    const existing = folderNodes.get(path);
    if (existing) {
      if (folder && !existing.folder) existing.folder = folder;
      return existing;
    }
    const parent = ensureFolder(parentPath(path), null);
    const node: TreeFolderNode = { kind: 'folder', path, name: baseName(path), folder, children: [] };
    folderNodes.set(path, node);
    parent.children.push(node);
    return node;
  }

  for (const folder of folders) {
    if (isValidEntryPath(folder.path)) ensureFolder(folder.path, folder);
  }
  for (const file of files) {
    if (!isValidEntryPath(file.path)) continue;
    const parent = ensureFolder(parentPath(file.path), null);
    parent.children.push({ kind: 'file', path: file.path, name: baseName(file.path), file });
  }

  function sort(node: TreeFolderNode) {
    node.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return compareNames(a.name, b.name);
    });
    for (const child of node.children) if (child.kind === 'folder') sort(child);
  }
  sort(root);

  return root.children;
}

/** Files and folders inside a folder, not including the folder itself. */
export function descendantsOf(
  path: string,
  files: ProjectFile[],
  folders: ProjectFolder[],
): { files: ProjectFile[]; folders: ProjectFolder[] } {
  return {
    files: files.filter((file) => file.path.startsWith(`${path}/`)),
    folders: folders.filter((folder) => folder.path.startsWith(`${path}/`)),
  };
}

/** Path conflict checks shared by the dialogs (the database checks again). */
export function pathConflict(
  path: string,
  files: ProjectFile[],
  folders: ProjectFolder[],
  ignore?: { fileId?: string; folderId?: string },
): 'file' | 'folder' | null {
  if (files.some((file) => file.path === path && file.id !== ignore?.fileId)) return 'file';
  if (folders.some((folder) => folder.path === path && folder.id !== ignore?.folderId)) return 'folder';
  return null;
}
