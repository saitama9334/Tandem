// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { UseEditorCollaborationOptions, EditorCollaborationState } from './useEditorCollaboration';

interface FakeProviderLike {
  serverUrl: string;
  room: string;
  doc: unknown;
  options: { awareness: unknown; params: Record<string, string>; disableBc: boolean };
  destroyed: boolean;
  connectCalls: number;
  messageHandlers: Array<((encoder: unknown, decoder: decoding.Decoder) => void) | undefined>;
  ws: { readyState: number; send(data: Uint8Array): void } | null;
  sent: Uint8Array[];
  emit(event: string, ...args: unknown[]): void;
}

const mocks = vi.hoisted(() => ({
  providers: [] as FakeProviderLike[],
  token: 'test-token' as string | null,
}));

vi.mock('./config', () => ({
  getCollaborationServerUrl: () => 'ws://test-server',
  collaborationRoom: (projectId: string, fileId: string) => `tandem:${projectId}:${fileId}`,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: mocks.token ? { access_token: mocks.token } : null },
        error: null,
      })),
    },
  },
}));

vi.mock('y-websocket', () => {
  class FakeWebsocketProvider implements FakeProviderLike {
    serverUrl: string;
    room: string;
    doc: unknown;
    options: { awareness: unknown; params: Record<string, string>; disableBc: boolean };
    destroyed = false;
    connectCalls = 0;
    messageHandlers: Array<((encoder: unknown, decoder: decoding.Decoder) => void) | undefined> = [];
    sent: Uint8Array[] = [];
    ws: { readyState: number; send(data: Uint8Array): void } | null = null;
    private handlers = new Map<string, Array<(...args: unknown[]) => void>>();

    constructor(
      serverUrl: string,
      room: string,
      doc: unknown,
      options: { awareness: unknown; params: Record<string, string>; disableBc: boolean },
    ) {
      this.serverUrl = serverUrl;
      this.room = room;
      this.doc = doc;
      this.options = options;
      this.ws = {
        readyState: 1,
        send: (data: Uint8Array) => {
          this.sent.push(data);
        },
      };
      mocks.providers.push(this);
    }

    on(event: string, callback: (...args: unknown[]) => void): void {
      const list = this.handlers.get(event) ?? [];
      list.push(callback);
      this.handlers.set(event, list);
    }

    emit(event: string, ...args: unknown[]): void {
      for (const callback of this.handlers.get(event) ?? []) callback(...args);
    }

    connect(): void {
      this.connectCalls += 1;
    }

    destroy(): void {
      this.destroyed = true;
    }
  }
  return { WebsocketProvider: FakeWebsocketProvider };
});

import { useEditorCollaboration, INITIAL_SYNC_TIMEOUT_MS } from './useEditorCollaboration';

function lastProbeId(provider: FakeProviderLike): string | null {
  const frame = provider.sent[provider.sent.length - 1];
  if (!frame) return null;
  const decoder = decoding.createDecoder(frame);
  if (decoding.readVarUint(decoder) !== 4) return null;
  const payload = JSON.parse(new TextDecoder().decode(decoding.readVarUint8Array(decoder))) as { probeId?: string };
  return payload.probeId ?? null;
}

function emitAck(provider: FakeProviderLike, ack: Record<string, unknown>): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify(ack)));
  const decoder = decoding.createDecoder(encoding.toUint8Array(encoder));
  provider.messageHandlers[5]?.(null, decoder);
}

let latest: EditorCollaborationState | null = null;
let renders: EditorCollaborationState[] = [];

function Probe(props: UseEditorCollaborationOptions) {
  const value = useEditorCollaboration(props);
  latest = value;
  renders.push(value);
  return null;
}

const baseProps: UseEditorCollaborationOptions = {
  projectId: 'project-1',
  fileId: 'file-a',
  canEdit: true,
  user: { id: 'user-1', name: 'Editor One', email: 'editor@example.test' } as never,
  members: [{ userId: 'user-1', name: 'Editor One', role: 'member' } as never],
  seedContent: 'Original file text',
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(props: UseEditorCollaborationOptions): Promise<void> {
  await act(async () => {
    root!.render(createElement(Probe, props));
  });
}

async function rerender(props: UseEditorCollaborationOptions): Promise<void> {
  await act(async () => {
    root!.render(createElement(Probe, props));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  mocks.providers.length = 0;
  mocks.token = 'test-token';
  latest = null;
  renders = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  vi.useRealTimers();
});

describe('useEditorCollaboration session lifecycle', () => {
  it('falls back to local editing after the 3 second sync timeout and ignores a late sync', async () => {
    await mount(baseProps);
    expect(mocks.providers).toHaveLength(1);
    const provider = mocks.providers[0];
    expect(latest!.status).toBe('connecting');
    expect(latest!.binding).toBeNull();

    act(() => {
      vi.advanceTimersByTime(INITIAL_SYNC_TIMEOUT_MS - 1);
    });
    expect(latest!.status).toBe('connecting');
    expect(latest!.binding).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(latest!.status).toBe('unavailable');
    expect(latest!.binding).toBeNull();
    expect(provider.destroyed).toBe(true);

    // A sync event that arrives after the timeout must not replace local text.
    act(() => {
      provider.emit('sync', true);
      provider.emit('status', { status: 'connected' });
    });
    expect(latest!.status).toBe('unavailable');
    expect(latest!.binding).toBeNull();
  });

  it('marks the session unavailable if the first sync never arrives while connecting', async () => {
    mocks.token = null;
    await mount(baseProps);
    expect(latest!.status).toBe('unavailable');
    expect(latest!.binding).toBeNull();
    expect(mocks.providers).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(INITIAL_SYNC_TIMEOUT_MS + 1000);
    });
    expect(latest!.status).toBe('unavailable');
  });

  it('never exposes the old file binding while switching files', async () => {
    await mount(baseProps);
    const providerA = mocks.providers[0];
    act(() => {
      providerA.emit('sync', true);
    });
    expect(latest!.status).toBe('live');
    const bindingA = latest!.binding;
    expect(bindingA).not.toBeNull();
    expect(providerA.room).toBe('tandem:project-1:file-a');

    const renderStart = renders.length;
    await rerender({ ...baseProps, fileId: 'file-b', seedContent: 'Second file text' });

    // The first render with the new file must not carry file A's binding.
    const firstNewRender = renders[renderStart];
    expect(firstNewRender.status).toBe('connecting');
    expect(firstNewRender.binding).toBeNull();
    expect(providerA.destroyed).toBe(true);
    expect(mocks.providers).toHaveLength(2);
    const providerB = mocks.providers[1];
    expect(providerB.room).toBe('tandem:project-1:file-b');
    expect(latest!.binding).toBeNull();

    // A late sync from file A does not attach file A's document to file B.
    act(() => {
      providerA.emit('sync', true);
    });
    expect(latest!.binding).toBeNull();

    act(() => {
      providerB.emit('sync', true);
    });
    expect(latest!.status).toBe('live');
    expect(latest!.binding).not.toBeNull();
    expect(latest!.binding).not.toBe(bindingA);

    // The new room with no collaborative content receives the new file seed.
    expect(latest!.binding!.ytext.toString()).toBe('Second file text');
  });

  it('clears pending durability only when the matching durable acknowledgement arrives', async () => {
    await mount(baseProps);
    const provider = mocks.providers[0];
    act(() => {
      provider.emit('sync', true);
    });
    expect(latest!.status).toBe('live');
    expect(latest!.durability).toBe('awaiting_durable');

    const baselineProbe = lastProbeId(provider);
    expect(baselineProbe).not.toBeNull();
    act(() => {
      emitAck(provider, { probeId: baselineProbe, status: 'durable', seq: 0 });
    });
    expect(latest!.durability).toBe('durably_saved');
    expect(latest!.durableSeq).toBe(0);

    act(() => {
      latest!.binding!.ytext.insert(0, 'local edit');
    });
    expect(latest!.durability).toBe('awaiting_durable');
    const editProbe = lastProbeId(provider);
    expect(editProbe).not.toBeNull();
    expect(editProbe).not.toBe(baselineProbe);

    // A duplicate or old ack cannot advance the newer pending edit.
    act(() => {
      emitAck(provider, { probeId: baselineProbe, status: 'durable', seq: 99 });
    });
    expect(latest!.durability).toBe('awaiting_durable');

    act(() => {
      emitAck(provider, { probeId: editProbe, status: 'failed', message: 'database down' });
    });
    expect(latest!.durability).toBe('unavailable');

    // A later edit starts a new probe and a matching durable ack clears it.
    act(() => {
      latest!.binding!.ytext.insert(0, 'more');
    });
    const retryProbe = lastProbeId(provider);
    expect(retryProbe).not.toBeNull();
    act(() => {
      emitAck(provider, { probeId: retryProbe, status: 'durable', seq: 4 });
    });
    expect(latest!.durability).toBe('durably_saved');
    expect(latest!.durableSeq).toBe(4);
  });

  it('maps recovery and persistence close codes to explicit blocked states', async () => {
    await mount(baseProps);
    const provider = mocks.providers[0];
    act(() => {
      provider.emit('sync', true);
    });
    expect(latest!.binding).not.toBeNull();
    act(() => {
      provider.emit('closed', { code: 4412 });
    });
    expect(latest!.status).toBe('recovery_required');
    expect(latest!.durability).toBe('recovery_required');
    expect(latest!.binding).toBeNull();

    await rerender({ ...baseProps, fileId: 'file-b' });
    const providerB = mocks.providers[1];
    act(() => {
      providerB.emit('sync', true);
      providerB.emit('closed', { code: 4503 });
    });
    expect(latest!.status).toBe('persistence_unavailable');
    expect(latest!.durability).toBe('unavailable');
    expect(latest!.binding).toBeNull();
  });

  it('keeps the same document and local edits through a transient reconnect', async () => {
    await mount(baseProps);
    const provider = mocks.providers[0];
    act(() => {
      provider.emit('sync', true);
    });
    const binding = latest!.binding!;
    expect(binding.ytext.toString()).toBe('Original file text');

    // Simulate a live session, disconnect, local edits, then reconnect.
    act(() => {
      provider.emit('status', { status: 'disconnected' });
    });
    expect(latest!.status).toBe('reconnecting');
    expect(latest!.binding).toBe(binding);
    binding.ytext.insert(binding.ytext.length, ' + offline edit');

    act(() => {
      provider.emit('status', { status: 'connected' });
      provider.emit('sync', false);
      provider.emit('sync', true);
    });
    expect(latest!.status).toBe('live');
    expect(latest!.binding).toBe(binding);
    expect(mocks.providers).toHaveLength(1);
    expect(provider.destroyed).toBe(false);
    expect(binding.ytext.toString()).toBe('Original file text + offline edit');
  });
});
