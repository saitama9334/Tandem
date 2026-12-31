import { describe, expect, it } from 'vitest';
import { classifyFileChanges, countChanges, checkVersionCompatibility } from './versionDiff';
import type { ProjectVersionFile, ProjectVersionSummary } from '@/types/models';

function f(path: string, hash: string, language = 'TypeScript'): ProjectVersionFile {
  return {
    id: path,
    versionId: 'v',
    fileId: null,
    path,
    language,
    contentSha256: hash,
    byteSize: 10,
    isCollaborative: false,
    collaborativeSnapshotId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('classifyFileChanges', () => {
  it('classifies added, deleted, modified, unchanged', () => {
    const base = [f('a.ts', 'h1'), f('b.ts', 'h2'), f('c.ts', 'h3')];
    const compare = [f('a.ts', 'h1'), f('b.ts', 'h2x'), f('d.ts', 'h4')];
    const changes = classifyFileChanges(base, compare);
    const byPath = Object.fromEntries(changes.map((c) => [c.path, c.status]));
    expect(byPath['a.ts']).toBe('unchanged');
    expect(byPath['b.ts']).toBe('modified');
    expect(byPath['c.ts']).toBe('deleted');
    expect(byPath['d.ts']).toBe('added');
  });

  it('detects renames by hash', () => {
    const base = [f('old.ts', 'h1')];
    const compare = [f('new.ts', 'h1')];
    const changes = classifyFileChanges(base, compare);
    expect(changes).toHaveLength(1);
    expect(changes[0].status).toBe('renamed');
    expect(changes[0].oldPath).toBe('old.ts');
    expect(changes[0].newPath).toBe('new.ts');
  });

  it('does not treat empty-hash files as renamed', () => {
    const base = [f('old.ts', '')];
    const compare = [f('new.ts', '')];
    const changes = classifyFileChanges(base, compare);
    expect(changes.map((c) => c.status)).toContain('deleted');
    expect(changes.map((c) => c.status)).toContain('added');
  });

  it('counts changes', () => {
    const base = [f('a.ts', 'h1')];
    const compare = [f('a.ts', 'h2')];
    const changes = classifyFileChanges(base, compare);
    const counts = countChanges(changes);
    expect(counts.modified).toBe(1);
    expect(counts.all).toBe(1);
  });
});
function v(overrides: Partial<ProjectVersionSummary>): ProjectVersionSummary {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    projectId: '22222222-2222-2222-2222-222222222222',
    versionType: 'checkpoint',
    title: null,
    description: '',
    createdById: null,
    createdByName: 'System',
    scope: 'project',
    targetFileId: null,
    parentVersionId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    fileCount: 1,
    ...overrides,
  };
}

describe('checkVersionCompatibility', () => {
  it('rejects the same version', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
    const b = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(false);
  });

  it('rejects different projects', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', projectId: '33333333-3333-3333-3333-333333333333' });
    const b = v({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(false);
  });

  it('rejects base newer than compare', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', createdAt: '2026-02-01T00:00:00.000Z' });
    const b = v({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', createdAt: '2026-01-01T00:00:00.000Z' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(false);
  });

  it('rejects incompatible scopes', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', scope: 'project' });
    const b = v({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', scope: 'file', targetFileId: '55555555-5555-5555-5555-555555555555' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(false);
  });

  it('rejects file scope with different targets', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', scope: 'file', targetFileId: '55555555-5555-5555-5555-555555555555' });
    const b = v({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', scope: 'file', targetFileId: '66666666-6666-6666-6666-666666666666' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(false);
  });

  it('accepts compatible project versions', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', createdAt: '2026-01-01T00:00:00.000Z' });
    const b = v({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', createdAt: '2026-02-01T00:00:00.000Z' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(true);
  });

  it('accepts compatible file versions', () => {
    const a = v({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', createdAt: '2026-01-01T00:00:00.000Z', scope: 'file', targetFileId: '55555555-5555-5555-5555-555555555555' });
    const b = v({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', createdAt: '2026-02-01T00:00:00.000Z', scope: 'file', targetFileId: '55555555-5555-5555-5555-555555555555' });
    const r = checkVersionCompatibility(a, b);
    expect(r.ok).toBe(true);
  });
});
