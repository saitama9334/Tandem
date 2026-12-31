import { createWebsocketProvider } from '../src/index.js';
import { YjsCollaborationProvider } from '../src/document.js';
import type { ProviderStatus } from '../src/types.js';
import * as Y from 'yjs';

/**
 * Shared test helpers for the Milestone A integration tests.
 *
 * These helpers start a real local y-websocket server and connect real
 * y-websocket clients to it. The synchronization tests use these helpers to
 * prove actual WebSocket synchronization, not mocked providers.
 */

export function createClient(serverUrl: string, room: string, initialText = ''): ClientState {
  const doc = new Y.Doc();
  const ytext = doc.getText('content');
  if (initialText) {
    ytext.insert(0, initialText);
  }

  const provider = createWebsocketProvider(serverUrl, {
    projectId: 'test-project',
    fileId: room,
  });

  const statusLog: ProviderStatus[] = [];

  provider.onStatus((status: ProviderStatus) => {
    statusLog.push(status);
  });

  return {
    doc,
    ytext,
    provider,
    room,
    statusLog,
  };
}

export interface ClientState {
  doc: Y.Doc;
  ytext: Y.Text;
  provider: YjsCollaborationProvider;
  room: string;
  statusLog: ProviderStatus[];
}

export async function waitForSynced(client: ClientState, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (true) {
    const current = client.provider.status;
    if (current.kind === 'connected' && current.synced) {
      return;
    }
    await sleep(20);
    if (Date.now() - start > timeoutMs) {
      const last = client.provider.status;
      throw new Error(
        `Client did not reach synced state within ${timeoutMs}ms; last=${JSON.stringify(last)}; log=${JSON.stringify(client.statusLog)}`,
      );
    }
  }
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function textOf(ytext: Y.Text): string {
  return ytext.toString();
}

export function lastProviderStatus(client: ClientState): ProviderStatus {
  return client.provider.status;
}
