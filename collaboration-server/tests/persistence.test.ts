import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Y from 'yjs';
import * as crypto from 'node:crypto';
import { DocumentPersistence } from '../src/persistence.js';

function sha256Base64(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('base64');
}

function snapshotData(doc: Y.Doc) {
  const bytes = Y.encodeStateAsUpdate(doc);
  return {
    data: Buffer.from(bytes).toString('base64'),
    sha256: sha256Base64(bytes),
  };
}

interface MockState {
  snapshot?: { data: string; sha256: string; through_seq: number };
  updates?: Array<{ seq: number; data: string; sha256: string }>;
  documentState?: string;
  fileStatus?: number;
  append?: (index: number) => Promise<Response> | Response;
  snapshotCreate?: () => Promise<Response> | Response;
  markRecoveryCalls?: number;
  appendCalls?: Array<Record<string, unknown>>;
  snapshotCalls?: Array<Record<string, unknown>>;
}

function installMockFetch(state: MockState = {}) {
  const empty = new Y.Doc();
  const defaultSnapshot = snapshotData(empty);
  empty.destroy();
  const snapshot = state.snapshot ?? { ...defaultSnapshot, through_seq: 0 };
  const updates = state.updates ?? [];
  let appendIndex = 0;

  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const textUrl = String(url);
    if (textUrl.includes('/rest/v1/project_files')) {
      return new Response(JSON.stringify([{ content: 'legacy text' }]), {
        status: state.fileStatus ?? 200,
      });
    }
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    if (textUrl.includes('/rpc/collab_get_or_create_document')) {
      return new Response(
        JSON.stringify({
          status: 'ok',
          state: state.documentState ?? 'collaborative',
          created: true,
          snapshot,
        }),
        { status: 200 },
      );
    }
    if (textUrl.includes('/rpc/collab_load_document')) {
      return new Response(
        JSON.stringify({
          status: 'ok',
          document: { state: state.documentState ?? 'collaborative' },
          snapshot,
          updates,
        }),
        { status: 200 },
      );
    }
    if (textUrl.includes('/rpc/collab_append_update')) {
      appendIndex += 1;
      state.appendCalls?.push(body);
      if (state.append) return state.append(appendIndex);
      return new Response(JSON.stringify({ status: 'ok', seq: 1 }), { status: 200 });
    }
    if (textUrl.includes('/rpc/collab_create_snapshot')) {
      state.snapshotCalls?.push(body);
      if (state.snapshotCreate) return state.snapshotCreate();
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    }
    if (textUrl.includes('/rpc/collab_mark_recovery')) {
      state.markRecoveryCalls = (state.markRecoveryCalls ?? 0) + 1;
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, snapshot };
}

function makePersistence(fetchImpl: typeof fetch, options: Record<string, unknown> = {}) {
  return new DocumentPersistence(
    { supabaseUrl: 'https://example.supabase.co', serviceRoleKey: 'service-role-key' },
    { fetchImpl, flushIntervalMs: 100000, retryDelayMs: 1, ...options },
  );
}

describe('DocumentPersistence', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loads snapshot plus later updates and does not seed stale legacy text', async () => {
    const snapshotDoc = new Y.Doc();
    snapshotDoc.getText('content').insert(0, 'hello');
    const world = new Y.Doc();
    Y.applyUpdate(world, Y.encodeStateAsUpdate(snapshotDoc));
    world.getText('content').insert(5, ' world');
    const updateBytes = Y.encodeStateAsUpdate(world, Y.encodeStateVector(snapshotDoc));
    const snap = snapshotData(snapshotDoc);
    const { fetchMock } = installMockFetch({
      snapshot: { ...snap, through_seq: 0 },
      updates: [{ seq: 1, data: Buffer.from(updateBytes).toString('base64'), sha256: sha256Base64(updateBytes) }],
    });

    const persistence = makePersistence(fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);

    expect(persistence.getRoomStatus('project-1', 'file-1')).toBe('ok');
    expect(doc.getText('content').toString()).toBe('hello world');
    snapshotDoc.destroy();
    world.destroy();
    doc.destroy();
  });

  it('acknowledges only after the persistence RPC confirms a commit', async () => {
    let release!: (value: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { fetchMock } = installMockFetch({ append: () => gate });
    const persistence = makePersistence(fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);

    doc.getText('content').insert(0, 'durable edit');
    let resolved = false;
    const ackPromise = persistence.requestDurableAck('project-1', 'file-1', 'probe-1').then((ack) => {
      resolved = true;
      return ack;
    });
    const flush = persistence.flushRoom('project-1', 'file-1');
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(false);

    release(new Response(JSON.stringify({ status: 'ok', seq: 1 }), { status: 200 }));
    await flush;
    await expect(ackPromise).resolves.toEqual({ probeId: 'probe-1', status: 'durable', seq: 1 });
    doc.destroy();
  });

  it('retries with the same batch id and accepts duplicate commit responses', async () => {
    const state = { appendCalls: [] as Array<Record<string, unknown>> };
    const mock = installMockFetch({
      appendCalls: state.appendCalls,
      append: (index) => {
        if (index < 3) return new Response('temporary', { status: 503 });
        return new Response(JSON.stringify({ status: 'duplicate', seq: 7 }), { status: 200 });
      },
    });
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);
    doc.getText('content').insert(0, 'retry me');

    const ackPromise = persistence.requestDurableAck('project-1', 'file-1', 'probe-retry');
    await persistence.flushRoom('project-1', 'file-1');
    await expect(ackPromise).resolves.toEqual({ probeId: 'probe-retry', status: 'durable', seq: 7 });
    expect(state.appendCalls).toHaveLength(3);
    expect(new Set(state.appendCalls.map((call) => call.p_batch_id)).size).toBe(1);
    expect(new Set(state.appendCalls.map((call) => call.p_sha256)).size).toBe(1);
    doc.destroy();
  });

  it('creates a snapshot from committed state and keeps the ack when snapshot fails', async () => {
    const state = { snapshotCalls: [] as Array<Record<string, unknown>> };
    const mock = installMockFetch({
      snapshotCalls: state.snapshotCalls,
      append: () => new Response(JSON.stringify({ status: 'ok', seq: 3 }), { status: 200 }),
      snapshotCreate: () => new Response('snapshot down', { status: 503 }),
    });
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch, { snapshotEvery: 1 });
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);
    doc.getText('content').insert(0, 'snapshot me');

    const ackPromise = persistence.requestDurableAck('project-1', 'file-1', 'probe-snapshot');
    await persistence.flushRoom('project-1', 'file-1');
    await expect(ackPromise).resolves.toEqual({ probeId: 'probe-snapshot', status: 'durable', seq: 3 });
    expect(state.snapshotCalls).toHaveLength(1);
    expect(state.snapshotCalls[0].p_through_seq).toBe(3);
    doc.destroy();
  });

  it('marks the room overloaded and notifies the lifecycle handler at the queue limit', async () => {
    const mock = installMockFetch({
      append: () => new Response(JSON.stringify({ status: 'ok', seq: 1 }), { status: 200 }),
    });
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch, {
      maxPendingUpdates: 2,
      flushIntervalMs: 100000,
    });
    const blocked: string[] = [];
    persistence.setLifecycleHandler({
      onRoomBlocked(room, reason) {
        blocked.push(`${room}:${reason}`);
      },
    });
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);
    doc.getText('content').insert(0, 'a');
    doc.getText('content').insert(1, 'b');
    doc.getText('content').insert(2, 'c');

    expect(persistence.getRoomStatus('project-1', 'file-1')).toBe('overloaded');
    expect(blocked).toContain('tandem:project-1:file-1:overloaded');
    doc.destroy();
  });

  it('reports an incomplete flush when persistence hangs past the timeout', async () => {
    const mock = installMockFetch({ append: () => new Promise<Response>(() => {}) });
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);
    doc.getText('content').insert(0, 'stuck');

    const report = await persistence.flushAll(20);
    expect(report.flushed).toBe(false);
    expect(report.outstanding).toBeGreaterThan(0);
    doc.destroy();
  });

  it('blocks a document marked needs_recovery without clearing the marker', async () => {
    const mock = installMockFetch({ documentState: 'needs_recovery' });
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);

    expect(persistence.getRoomStatus('project-1', 'file-1')).toBe('recovery');
    await expect(persistence.requestDurableAck('project-1', 'file-1', 'p1')).resolves.toMatchObject({
      status: 'recovery_required',
    });
    expect(mock.fetchMock.mock.calls.some(([url]) => String(url).includes('collab_clear_recovery'))).toBe(false);
    doc.destroy();
  });

  it('quarantines checksum integrity failure and makes a best-effort recovery marker', async () => {
    const snapshotDoc = new Y.Doc();
    snapshotDoc.getText('content').insert(0, 'bad hash');
    const snap = snapshotData(snapshotDoc);
    const state: MockState = {
      snapshot: { ...snap, sha256: Buffer.alloc(32, 1).toString('base64'), through_seq: 0 },
    };
    const mock = installMockFetch(state);
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);

    expect(persistence.getRoomStatus('project-1', 'file-1')).toBe('recovery');
    expect(state.markRecoveryCalls).toBe(1);
    expect(doc.getText('content').toString()).toBe('');
    snapshotDoc.destroy();
    doc.destroy();
  });

  it('treats a database outage as unavailable, not as corruption', async () => {
    const state: MockState = { fileStatus: 503 };
    const mock = installMockFetch(state);
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch);
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);

    expect(persistence.getRoomStatus('project-1', 'file-1')).toBe('unavailable');
    expect(state.markRecoveryCalls).toBeUndefined();
    await expect(persistence.requestDurableAck('project-1', 'file-1', 'p2')).resolves.toMatchObject({
      status: 'unavailable',
    });
    doc.destroy();
  });

  it('terminates a deleted document on append and rejects stale probes', async () => {
    const mock = installMockFetch({
      append: () => new Response(JSON.stringify({ status: 'not_found' }), { status: 200 }),
    });
    const persistence = makePersistence(mock.fetchMock as unknown as typeof fetch);
    const blocked: string[] = [];
    persistence.setLifecycleHandler({
      onRoomBlocked(room, reason) {
        blocked.push(`${room}:${reason}`);
      },
    });
    const doc = new Y.Doc();
    await persistence.loadIntoDocument('project-1', 'file-1', doc);
    doc.getText('content').insert(0, 'deleted soon');

    const ackPromise = persistence.requestDurableAck('project-1', 'file-1', 'probe-deleted');
    await persistence.flushRoom('project-1', 'file-1');
    await expect(ackPromise).resolves.toMatchObject({ status: 'deleted' });
    expect(persistence.getRoomStatus('project-1', 'file-1')).toBe('deleted');
    expect(blocked).toContain('tandem:project-1:file-1:deleted');
    doc.destroy();
  });
});
