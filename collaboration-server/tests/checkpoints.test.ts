import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'node:crypto';
import {
  CheckpointEngine,
  type CheckpointDataSource,
  type CheckpointFile,
} from '../src/checkpoints.js';

function sha(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function makeFile(path: string, content: string): CheckpointFile {
  return {
    fileId: `file-${path}`,
    path,
    language: 'TypeScript',
    content,
    collaborative: false,
    collaborativeSnapshotId: null,
  };
}

interface TestSource extends CheckpointDataSource {
  createCalls: Array<{ projectId: string; createdBy: string; files: CheckpointFile[]; contributors: string[] }>;
}

function makeSource(overrides: Partial<CheckpointDataSource> = {}): TestSource {
  const createCalls: TestSource['createCalls'] = [];
  let last: { versionId: string; createdAt: string; files: Array<{ path: string; contentSha256: string }> } | null = null;
  const base: CheckpointDataSource = {
    async listProjectFiles() {
      return [makeFile('src/app.ts', 'hello')];
    },
    async getLastCheckpoint() {
      return last;
    },
    async createNamedVersion(input) {
      return { status: 'created', versionId: 'named-1', createdAt: new Date().toISOString() };
    },
    async createCheckpoint(input) {
      createCalls.push({
        projectId: input.projectId,
        createdBy: input.createdBy,
        files: input.files,
        contributors: input.contributors,
      });
      const versionId = `version-${createCalls.length}`;
      const createdAt = new Date(Date.now()).toISOString();
      last = {
        versionId,
        createdAt,
        files: input.files.map((file) => ({ path: file.path, contentSha256: sha(file.content) })),
      };
      return { status: 'created', versionId, createdAt };
    },
  };
  return Object.assign(base, overrides, { createCalls }) as TestSource;
}

function makeEngine(dataSource: CheckpointDataSource, options: Record<string, unknown> = {}) {
  return new CheckpointEngine({
    dataSource,
    minCheckpointIntervalMs: 0,
    inactivityMs: 10,
    significantChangeCount: 100,
    significantChangeBytes: 100000,
    debounceMs: 0,
    ...options,
  });
}

describe('CheckpointEngine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a checkpoint after a meaningful editing session', async () => {
    const source = makeSource();
    const engine = makeEngine(source);

    engine.recordEdit('project-1', 'user-1', { count: 1, bytes: 5 });
    const result = await engine.completeSession('project-1', 'user-1');

    expect(result.status).toBe('created');
    expect(source.createCalls).toHaveLength(1);
    engine.dispose();
  });

  it('creates a checkpoint after inactivity', async () => {
    const source = makeSource();
    const engine = makeEngine(source);

    engine.recordEdit('project-1', 'user-1', { count: 1, bytes: 5 });
    await vi.advanceTimersByTimeAsync(60);

    expect(source.createCalls).toHaveLength(1);
    engine.dispose();
  });

  it('respects the minimum checkpoint interval', async () => {
    const source = makeSource();
    const engine = makeEngine(source, { minCheckpointIntervalMs: 100000 });

    await engine.requestCheckpoint('project-1', 'user-1', 'first', true);
    const second = await engine.requestCheckpoint('project-1', 'user-1', 'second', false);

    expect(second.status).toBe('skipped');
    expect(second.reason).toBe('too_soon');
    expect(source.createCalls).toHaveLength(1);
    engine.dispose();
  });

  it('prevents duplicate checkpoints for unchanged files', async () => {
    const source = makeSource();
    const engine = makeEngine(source);

    await engine.requestCheckpoint('project-1', 'user-1', 'first', true);
    const second = await engine.requestCheckpoint('project-1', 'user-1', 'second', false);

    expect(second.status).toBe('skipped');
    expect(second.reason).toBe('no_changes');
    expect(source.createCalls).toHaveLength(1);
    engine.dispose();
  });

  it('creates a checkpoint for significant accumulated changes', async () => {
    const source = makeSource();
    const engine = makeEngine(source, { significantChangeCount: 2 });

    engine.recordEdit('project-1', 'user-1', { count: 1, bytes: 5 });
    engine.recordEdit('project-1', 'user-1', { count: 1, bytes: 5 });

    // Flush the debounced async request.
    await vi.advanceTimersByTimeAsync(1);

    expect(source.createCalls.length).toBeGreaterThanOrEqual(1);
    engine.dispose();
  });

  it('includes all project files in one checkpoint', async () => {
    const files = [makeFile('a.ts', 'one'), makeFile('b.ts', 'two')];
    const source = makeSource({ async listProjectFiles() { return files; } });
    const engine = makeEngine(source);

    await engine.requestCheckpoint('project-1', 'user-1', 'explicit', true);

    expect(source.createCalls[0].files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
    engine.dispose();
  });

  it('serializes concurrent checkpoint requests', async () => {
    let calls = 0;
    let release!: (value: { status: 'created'; versionId: string; createdAt: string }) => void;
    const gate = new Promise<{ status: 'created'; versionId: string; createdAt: string }>((resolve) => {
      release = resolve;
    });
    let last: { versionId: string; createdAt: string; files: Array<{ path: string; contentSha256: string }> } | null = null;

    const source = makeSource({
      async getLastCheckpoint() {
        return last;
      },
      async createCheckpoint(input) {
        calls += 1;
        await gate;
        const versionId = `v${calls}`;
        const createdAt = new Date(Date.now()).toISOString();
        last = {
          versionId,
          createdAt,
          files: input.files.map((file) => ({ path: file.path, contentSha256: sha(file.content) })),
        };
        return { status: 'created' as const, versionId, createdAt };
      },
    });
    const engine = makeEngine(source);

    const first = engine.requestCheckpoint('project-1', 'user-1', 'first', true);
    const second = engine.requestCheckpoint('project-1', 'user-1', 'second', false);

    release({ status: 'created', versionId: 'v1', createdAt: new Date().toISOString() });
    const [r1, r2] = await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(r1.status).toBe('created');
    expect(r2.status).toBe('skipped');
    engine.dispose();
  });

  it('tracks multiple contributors separately from the initiator', async () => {
    const source = makeSource();
    const engine = makeEngine(source);

    engine.recordEdit('project-1', 'user-1', { count: 1, bytes: 5 });
    engine.recordEdit('project-1', 'user-2', { count: 1, bytes: 5 });
    await engine.requestCheckpoint('project-1', 'user-3', 'explicit', true);

    expect(source.createCalls[0].createdBy).toBe('user-3');
    expect(source.createCalls[0].contributors).toEqual(['user-1', 'user-2']);
    engine.dispose();
  });

  it('detects deleted and renamed files as changes', async () => {
    let files = [makeFile('old.ts', 'same')];
    const source = makeSource({ async listProjectFiles() { return files; } });
    const engine = makeEngine(source);

    await engine.requestCheckpoint('project-1', 'user-1', 'first', true);
    files = [makeFile('new.ts', 'same')];
    const result = await engine.requestCheckpoint('project-1', 'user-1', 'second', false);

    expect(result.status).toBe('created');
    expect(source.createCalls).toHaveLength(2);
    engine.dispose();
  });

  it('returns failed when checkpoint creation fails', async () => {
    const source = makeSource({
      async createCheckpoint() {
        throw new Error('database down');
      },
    });
    const engine = makeEngine(source);

    const result = await engine.requestCheckpoint('project-1', 'user-1', 'explicit', true);
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('database down');
    engine.dispose();
  });

  it('retries after a failed checkpoint when requested again', async () => {
    let fail = true;
    let calls = 0;
    const source = makeSource({
      async createCheckpoint(input) {
        calls += 1;
        if (fail) {
          fail = false;
          throw new Error('temporary');
        }
        return {
          status: 'created' as const,
          versionId: 'v2',
          createdAt: new Date().toISOString(),
        };
      },
    });
    const engine = makeEngine(source);

    const first = await engine.requestCheckpoint('project-1', 'user-1', 'first', true);
    const second = await engine.requestCheckpoint('project-1', 'user-1', 'second', true);

    expect(first.status).toBe('failed');
    expect(second.status).toBe('created');
    expect(calls).toBe(2);
    engine.dispose();
  });
});

import { SupabaseCheckpointDataSource } from '../src/checkpoints.js';

describe('SupabaseCheckpointDataSource', () => {
  it('uses collaborative content from the content provider', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/rest/v1/project_files')) {
        return new Response(JSON.stringify([{ id: 'file-1', path: 'a.ts', language: 'TypeScript', content: 'stale' }]), { status: 200 });
      }
      if (String(url).includes('/rest/v1/collaborative_documents')) {
        return new Response(JSON.stringify([{ file_id: 'file-1', current_snapshot_id: 'snap-1' }]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const source = new SupabaseCheckpointDataSource(
      'https://example.supabase.co',
      'service-role-key',
      fetchMock as unknown as typeof fetch,
      () => 'live collaborative text',
    );
    const files = await source.listProjectFiles('project-1');
    expect(files[0].content).toBe('live collaborative text');
    expect(files[0].collaborative).toBe(true);
    expect(files[0].collaborativeSnapshotId).toBe('snap-1');
  });

  it('throws when checkpoint creation is not allowed', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ status: 'not_allowed' }), { status: 200 }),
    );
    const source = new SupabaseCheckpointDataSource(
      'https://example.supabase.co',
      'service-role-key',
      fetchMock as unknown as typeof fetch,
    );
    await expect(
      source.createCheckpoint({
        projectId: 'project-1',
        createdBy: 'user-1',
        description: 'test',
        files: [
          {
            fileId: 'file-1',
            path: 'a.ts',
            language: 'TypeScript',
            content: 'hello',
            collaborative: false,
            collaborativeSnapshotId: null,
          },
        ],
        contributors: [],
      }),
    ).rejects.toThrow();
  });
});
