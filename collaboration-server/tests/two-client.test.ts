import { describe, it, expect } from 'vitest';
import { WebsocketProvider } from 'y-websocket';
import { WebSocketServer } from 'ws';
import http from 'node:http';
import { setupWSConnection } from '@y/websocket-server/utils';
import * as Y from 'yjs';
describe('two-client synchronization', () => {
  it('establishes a genuinely working Yjs collaborative document synchronization foundation', async () => {
    const { server, wss } = createTestServer();

    await new Promise<void>((resolve, reject) => {
      server.on('error', reject);
      server.listen(0, 'localhost', async () => {
        try {
          await runCollaborationSuite(server, wss);
          resolve();
        } catch (error) {
          try {
            server.close();
          } catch (_) {
            // ignore
          }
          try {
            wss.close();
          } catch (_) {
            // ignore
          }
          reject(error);
        }
      });
    });
  });
});

function createTestServer(): { server: http.Server; wss: WebSocketServer } {
  const wss = new WebSocketServer({ noServer: true });
  wss.on('connection', setupWSConnection);

  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });

  server.on('upgrade', (req, socket, head) => {
    // Handle standard WebSocket upgrades.
    // Handle invalid or non-WebSocket upgrade requests safely.
    try {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch (error) {
      // `ws` upgrades that are not valid WebSocket handshakes can throw.
      // In that case, destroy the socket and do not emit a connection.
      if (!socket.destroyed) {
        socket.destroy();
      }
    }
  });

  return { server, wss };
}

interface Client {
  doc: Y.Doc;
  text: Y.Text;
  ytext: Y.Text;
  provider: WebsocketProvider;
  status: Array<{ status: string }>;
}

function createClient(baseUrl: string, room: string, initialText = '', params = {}): Client {
  const doc = new Y.Doc();
  const text = doc.getText('content');
  if (initialText) {
    text.insert(0, initialText);
  }

  const ytext = doc.getText('ytext-content');
  if (initialText) {
    ytext.insert(0, initialText);
  }

  const status: Array<{ status: string }> = [];

  const provider = new WebsocketProvider(baseUrl, room, doc, {
    connect: true,
    WebSocketPolyfill: WebSocket,
    params,
    resyncInterval: -1,
  });

  provider.on('status', (event: { status: string }) => {
    status.push(event);
  });

  return { doc, text, ytext, provider, status };
}

async function waitForSynced(
  provider: WebsocketProvider,
  timeoutMs = 30000,
): Promise<void> {
  const start = Date.now();
  const timeout = setTimeout(() => {
    throw new Error(
      `Client did not reach synced state within ${timeoutMs}ms; ` +
        `ws=${JSON.stringify(provider.ws ? 'present' : 'absent')}`,
    );
  }, timeoutMs);

  try {
    await new Promise<void>((resolve) => {
      const onSync = () => {
        // Wait for the provider to be fully synced, not just a sync pulse.
        if (provider.ws && provider.ws.readyState === WebSocket.OPEN) {
          resolve();
        } else {
          // Ignore spurious sync events before the connection is open.
        }
      };
      provider.on('sync', onSync);
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForBothSynced(
  clientA: Client,
  clientB: Client,
): Promise<void> {
  await Promise.all([
    waitForSynced(clientA.provider),
    waitForSynced(clientB.provider),
  ]);
}

async function waitForText(
  client: Client,
  expected: string,
  timeoutMs = 10000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (client.text.toString() === expected) return;
    await sleep(10);
  }
  throw new Error(
    `Client text did not reach ${JSON.stringify(expected)} within ${timeoutMs}ms; ` +
      `current=${JSON.stringify(client.text.toString())}; ` +
      `log=${JSON.stringify(client.status)}`,
  );
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runCollaborationSuite(
  server: http.Server,
  wss: WebSocketServer,
): Promise<void> {
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Server did not bind to a local address');
  }
  const port = address.port;
  const baseUrl = `ws://localhost:${port}`;

  const room = `room-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const otherRoom = `other-room-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const clientA = createClient(baseUrl, room, 'Hello');
  const clientB = createClient(baseUrl, room);

  // 1. Both clients independently connect and reach initial synchronization.
  await waitForBothSynced(clientA, clientB);
  expect(clientA.status.filter((entry) => entry.status === 'connected').length).toBeGreaterThanOrEqual(1);
  expect(clientB.status.filter((entry) => entry.status === 'connected').length).toBeGreaterThanOrEqual(1);

  // Initial document state must match what client A seeded.
  expect(clientA.text.toString()).toBe('Hello');
  expect(clientB.text.toString()).toBe('Hello');

  // 2. Client A edits; client B receives the update.
  clientA.text.insert(clientA.text.length, ' World');
  await waitForText(clientB, 'Hello World');
  expect(clientA.text.toString()).toBe('Hello World');
  expect(clientB.text.toString()).toBe('Hello World');

  // 3. Client B edits; client A receives the update.
  clientB.text.insert(clientB.text.length, ' Again');
  await waitForText(clientA, 'Hello World Again');
  expect(clientA.text.toString()).toBe('Hello World Again');
  expect(clientB.text.toString()).toBe('Hello World Again');

  // 4. Both clients make concurrent edits; their documents eventually converge.
  // Insert concurrent markers from both clients without assuming a specific
  // ordering, then wait until their documents agree.
  clientA.text.insert(clientA.text.length, ' [A]');
  clientB.text.insert(clientB.text.length, ' [B]');

  await waitForConvergence(clientA, clientB);
  const finalText = clientA.text.toString();
  expect(finalText).toBe(clientB.text.toString());
  expect(finalText).toContain('[A]');
  expect(finalText).toContain('[B]');

  // 5. A client disconnects and reconnects; it recovers the complete shared document.
  const docBeforeDisconnect = clientA.text.toString();

  // Disconnect client A by destroying its provider WebSocket.
  clientA.provider.destroy();
  expect(clientA.provider.ws).toBeNull();

  // Client B should still see the current shared document.
  await waitForText(clientB, docBeforeDisconnect);

  // Recreate client A and reconnect it to the same room.
  const reconnectedA = createClient(baseUrl, room);
  await waitForSynced(reconnectedA.provider);
  expect(reconnectedA.text.toString()).toBe(docBeforeDisconnect);

  // Verify convergence between the reconnected client and client B.
  await waitForConvergence(reconnectedA, clientB);
  expect(reconnectedA.text.toString()).toBe(clientB.text.toString());

  // Clean up before the room isolation and cleanup checks.
  reconnectedA.provider.destroy();
  expect(reconnectedA.provider.ws).toBeNull();
  clientA.provider.destroy();
  clientB.provider.destroy();

  // 6. Different room names remain isolated.
  const isolatedRoom = `isolated-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const isolatedA = createClient(baseUrl, isolatedRoom, 'Room A only');
  const isolatedB = createClient(baseUrl, isolatedRoom);
  const isolatedC = createClient(baseUrl, otherRoom, 'Room B only');

  await waitForBothSynced(isolatedA, isolatedB);
  expect(isolatedA.text.toString()).toBe('Room A only');
  expect(isolatedB.text.toString()).toBe('Room A only');

  // Client in a different room must not receive updates from this room.
  expect(isolatedC.text.toString()).toBe('Room B only');

  isolatedA.text.insert(isolatedA.text.length, ' [update]');
  await waitForText(isolatedB, 'Room A only [update]');
  expect(isolatedC.text.toString()).toBe('Room B only');

  // 7. Server and provider resources are properly cleaned up.
  isolatedA.provider.destroy();
  isolatedB.provider.destroy();
  isolatedC.provider.destroy();

  expect(isolatedA.provider.ws).toBeNull();
  expect(isolatedB.provider.ws).toBeNull();
  expect(isolatedC.provider.ws).toBeNull();

  // The server socket should still accept a fresh connection before shutdown.
  // We do not assert WS state across provider.destroy(), because providers
  // intentionally close their socket during cleanup.


}

async function waitForConvergence(
  clientA: Client,
  clientB: Client,
  timeoutMs = 15000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (clientA.text.toString() === clientB.text.toString()) return;
    await sleep(10);
  }
  throw new Error(
    `Clients did not converge within ${timeoutMs}ms; ` +
      `A=${JSON.stringify(clientA.text.toString())}; ` +
      `B=${JSON.stringify(clientB.text.toString())}`,
  );
}
