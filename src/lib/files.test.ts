import { describe, expect, it } from 'vitest';
import type { ProjectFile, ProjectFolder } from '@/types/models';
import {
  ancestorPaths,
  buildTree,
  descendantsOf,
  detectLanguage,
  isSameOrInside,
  isValidEntryPath,
  joinPath,
  parentPath,
  pathConflict,
  validateEntryName,
  validateEntryPath,
  type TreeFolderNode,
} from './files';

function file(id: string, path: string, content = ''): ProjectFile {
  return { id, path, language: detectLanguage(path), content, revision: 1, updatedAt: '2026-01-01T00:00:00Z' };
}

function folder(id: string, path: string): ProjectFolder {
  return { id, path, createdAt: '2026-01-01T00:00:00Z' };
}

describe('entry path validation', () => {
  it('accepts normal nested paths', () => {
    for (const path of ['README.md', 'src/app.tsx', 'src/lib/use-x.ts', '.gitignore', 'a.b/c-d_e@1+f.ts', 'v1.0/index.html']) {
      expect(isValidEntryPath(path), path).toBe(true);
      expect(validateEntryPath(path, 'file'), path).toBeNull();
    }
  });

  it('rejects unsafe and malformed paths', () => {
    const bad = [
      '',
      '   ',
      '/etc/passwd',
      'src/',
      'src//app.ts',
      'src\\app.ts',
      '../secret',
      'src/../secret',
      'src/./app.ts',
      '.',
      '..',
      'my file.ts',
      'src/my file.ts',
      'src/app.ts ',
      ' src/app.ts',
      'src/na\u0000me.ts',
      'caf\u00e9.ts',
      'a'.repeat(65) + '.ts',
      'src/' + 'a'.repeat(65),
      Array.from({ length: 21 }, () => 'a').join('/'),
      'a'.repeat(256),
    ];
    for (const path of bad) {
      expect(isValidEntryPath(path), JSON.stringify(path)).toBe(false);
      expect(validateEntryPath(path, 'file'), JSON.stringify(path)).not.toBeNull();
    }
  });

  it('validates a name typed in a dialog', () => {
    expect(validateEntryName('app.tsx', 'file')).toBeNull();
    expect(validateEntryName('src', 'folder')).toBeNull();
    expect(validateEntryName('', 'file')).toBe('Enter a name.');
    expect(validateEntryName('   ', 'file')).toBe('Enter a name.');
    expect(validateEntryName('a/b.tsx', 'file')).toContain('only the name');
    expect(validateEntryName('a\\b.tsx', 'file')).toContain('only the name');
    expect(validateEntryName('..', 'folder')).not.toBeNull();
    expect(validateEntryName('my file.ts', 'file')).not.toBeNull();
  });
});

describe('path helpers', () => {
  it('splits paths', () => {
    expect(parentPath('src/app.tsx')).toBe('src');
    expect(parentPath('README.md')).toBe('');
    expect(joinPath('', 'a.ts')).toBe('a.ts');
    expect(joinPath('src', 'a.ts')).toBe('src/a.ts');
    expect(ancestorPaths('a/b/c.ts')).toEqual(['a', 'a/b']);
    expect(ancestorPaths('c.ts')).toEqual([]);
  });

  it('checks containment without prefix traps', () => {
    expect(isSameOrInside('src/a.ts', 'src')).toBe(true);
    expect(isSameOrInside('src', 'src')).toBe(true);
    expect(isSameOrInside('src2/a.ts', 'src')).toBe(false);
    expect(isSameOrInside('README.md', 'src')).toBe(false);
  });
});

describe('language detection', () => {
  it('maps extensions to the same labels as the database', () => {
    expect(detectLanguage('README.md')).toBe('Markdown');
    expect(detectLanguage('docs/notes.markdown')).toBe('Markdown');
    expect(detectLanguage('src/App.tsx')).toBe('TSX');
    expect(detectLanguage('src/main.ts')).toBe('TypeScript');
    expect(detectLanguage('src/a.mts')).toBe('TypeScript');
    expect(detectLanguage('src/ui.jsx')).toBe('JSX');
    expect(detectLanguage('src/ui.js')).toBe('JavaScript');
    expect(detectLanguage('index.HTML')).toBe('HTML');
    expect(detectLanguage('styles.css')).toBe('CSS');
    expect(detectLanguage('package.json')).toBe('JSON');
    expect(detectLanguage('app.py')).toBe('Python');
    expect(detectLanguage('queries.sql')).toBe('SQL');
    expect(detectLanguage('icon.xml')).toBe('XML');
    expect(detectLanguage('.gitignore')).toBe('Plain text');
    expect(detectLanguage('Makefile')).toBe('Plain text');
    expect(detectLanguage('notes.txt')).toBe('Plain text');
    expect(detectLanguage('trailing.')).toBe('Plain text');
  });
});

describe('project tree', () => {
  const files = [
    file('f1', 'README.md'),
    file('f2', 'src/app.tsx'),
    file('f3', 'src/lib/util.ts'),
    file('f4', 'src/lib/deep/a.ts'),
    file('f5', 'docs/intro.md'),
  ];
  const folders = [folder('d1', 'src'), folder('d2', 'src/lib'), folder('d3', 'src/lib/deep'), folder('d4', 'docs'), folder('d5', 'empty')];

  it('builds a nested tree with folders first and names sorted', () => {
    const tree = buildTree(files, folders);
    expect(tree.map((node) => `${node.kind}:${node.path}`)).toEqual([
      'folder:docs',
      'folder:empty',
      'folder:src',
      'file:README.md',
    ]);

    const src = tree.find((node) => node.path === 'src') as TreeFolderNode;
    expect(src.children.map((node) => node.path)).toEqual(['src/lib', 'src/app.tsx']);

    const lib = src.children[0] as TreeFolderNode;
    expect(lib.children.map((node) => node.path)).toEqual(['src/lib/deep', 'src/lib/util.ts']);

    const docs = tree.find((node) => node.path === 'docs') as TreeFolderNode;
    expect(docs.children.map((node) => node.path)).toEqual(['docs/intro.md']);
    expect(docs.folder?.id).toBe('d4');
  });

  it('creates placeholder folders for paths without a folder row', () => {
    const tree = buildTree([file('x', 'assets/img/logo.png')], []);
    const assets = tree[0] as TreeFolderNode;
    expect(assets.kind).toBe('folder');
    expect(assets.path).toBe('assets');
    expect(assets.folder).toBeNull();
    const img = assets.children[0] as TreeFolderNode;
    expect(img.path).toBe('assets/img');
    expect(img.children[0].path).toBe('assets/img/logo.png');
  });

  it('lists descendants of a folder only', () => {
    const inside = descendantsOf('src', files, folders);
    expect(inside.files.map((item) => item.id).sort()).toEqual(['f2', 'f3', 'f4']);
    expect(inside.folders.map((item) => item.id).sort()).toEqual(['d2', 'd3']);
    expect(descendantsOf('src/lib', files, folders).files.map((item) => item.id).sort()).toEqual(['f3', 'f4']);
    // "src" must not match "src2".
    expect(descendantsOf('sr', files, folders).files).toEqual([]);
  });

  it('finds path conflicts and can ignore the entry being renamed', () => {
    expect(pathConflict('README.md', files, folders)).toBe('file');
    expect(pathConflict('src', files, folders)).toBe('folder');
    expect(pathConflict('src/new.ts', files, folders)).toBeNull();
    expect(pathConflict('README.md', files, folders, { fileId: 'f1' })).toBeNull();
    expect(pathConflict('src', files, folders, { folderId: 'd1' })).toBeNull();
  });
});
