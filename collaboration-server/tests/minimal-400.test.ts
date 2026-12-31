import { describe, it } from 'vitest';
import { WebsocketProvider } from 'y-websocket';
import { WebSocketServer } from 'ws';
import http from 'node:http';
import { setupWSConnection } from '@y/websocket-server/utils';
import * as Y from 'yjs';

describe.concurrent('minimal 400 diagnostic', () => {
  it('fails when the client cannot complete the HTTP upgrade to a WebSocket connection', async () => {
    const wss = new WebSocketServer({ noServer: true });
    const server = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
    wss.on('connection', setupWSConnection);
    server.on('upgrade', (req, socket, head) => {
      console.log('SERVER_UPGRADE', { url: req.url, upgrade: req.headers?.upgrade ?? null });
      wss.handleUpgrade(req, socket, head, (ws2) => {
        wss.emit('connection', ws2, req);
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, 'localhost', async () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          throw new Error('Server did not bind to a local address');
        }
        const port = (address as { port: number }).port;
        const baseUrl = `ws://localhost:${port}`;
        console.log('SERVER_BASE', baseUrl);

        const doc = new Y.Doc();
        const text = doc.getText('content');
        text.insert(0, 'Hello');

        const provider = new WebsocketProvider(baseUrl, 'room-1', doc, {
          connect: true,
          WebSocketPolyfill: WebSocket,
          params: {},
          resyncInterval: -1,
        });
        console.log('PROVIDER_CREATED', JSON.stringify({ ws: provider.ws, url: provider.url }));
        console.log('WS_ONMESSAGE', provider.ws?.onmessage ? 'set' : 'unset');
        console.log('WS_ONOPEN', provider.ws?.onopen ? 'set' : 'unset');
        console.log('WS_ONERROR', provider.ws?.onerror ? 'set' : 'unset');
        console.log('WS_ONCLOSE', provider.ws?.onclose ? 'set' : 'unset');

        provider.on('status', (event) => console.log('STATUS', JSON.stringify(event)));
        provider.on('sync', (isSynced) => console.log('SYNC', JSON.stringify({ isSynced, text: text.toString() })));
        provider.on('connection-error', (event) => {
        const message =
          'message' in event && typeof event.message === 'string'
            ? event.message
            : String(event);
        console.log('CONNECTION_ERROR', JSON.stringify({ message }));
      });

        await waitForSync(provider, 8000);

        console.log('BEFORE_DESTROY', JSON.stringify({ ws: provider.ws }));
        provider.destroy();
        console.log('AFTER_DESTROY', JSON.stringify({ ws: provider.ws }));
        setTimeout(() => {
          console.log('FINAL_WS', JSON.stringify({ ws: provider.ws }));
          server.close();
          wss.close();
          resolve();
        }, 400);
      });
    });
  });
});

async function waitForSync(provider: WebsocketProvider, timeoutMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      resolve();
    }, timeoutMs);
    provider.on('sync', () => {
      clearTimeout(timeout);
      resolve();
    });
    provider.on('connection-error', () => {
      clearTimeout(timeout);
      resolve();
    });
    provider.on('connection-close', () => {
      clearTimeout(timeout);
      resolve();
    });
    provider.on('closed', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}
