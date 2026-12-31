import { describe, it, expect } from 'vitest';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { roomUrl, startLocalServer } from '../src/server.js';
import { createAuth } from '../src/auth.js';
import { AuthorizationService } from '../src/authorization.js';
import { generateKeyPairSync, createSign, createPublicKey } from 'node:crypto';
import { WebSocket } from 'ws';

describe.concurrent('viewer read-only protocol enforcement', () => {
  function createSigner() {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const publicKeyObject = createPublicKey(publicKey);
    const jwk = publicKeyObject.export({ format: 'jwk' });
    const publicKeyFromJwk = createPublicKey({ key: { kty: jwk.kty!, n: jwk.n!, e: jwk.e! }, format: 'jwk' });
    return {
      sign: (payload: object) => {
        const header = { alg: 'RS256', kid: 'k1' };
        const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        const s = createSign('RSA-SHA256');
        s.update(headerB64 + '.' + payloadB64);
        s.end();
        const signature = s.sign(privateKey);
        return headerB64 + '.' + payloadB64 + '.' + signature.toString('base64url');
      },
      publicKeyObject,
    };
  }

  it.skip('allows authorized members to edit while blocking viewer document modifications', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: 'https://example.supabase.co/auth/v1',
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async (userId) => {
        if (userId === 'user-1') return 'member';
        if (userId === 'user-2') return 'viewer';
        return null;
      },
      verifyFile: async () => true,
    });

    const server = await startLocalServer({ host: 'localhost', port: 0, auth, authorization });

    try {
      const room = `tandem:project-1:file-1`;
      const url = roomUrl(server.baseUrl, room);

      const editorToken = signer.sign({ sub: 'user-1', iss: 'https://example.supabase.co/auth/v1', aud: 'expected', exp: Math.floor(Date.now()/1000)+3600 });
      const viewerToken = signer.sign({ sub: 'user-2', iss: 'https://example.supabase.co/auth/v1', aud: 'expected', exp: Math.floor(Date.now()/1000)+3600 });

      const editor = createClient(server.baseUrl, room, 'Editor start', { token: editorToken });
      const viewer = createClient(server.baseUrl, room, '', { token: viewerToken, mode: 'read-only' });

      await waitForBothSynced(editor, viewer);
      expect(editor.text.toString()).toBe('Editor start');
      expect(viewer.text.toString()).toBe('Editor start');

      editor.text.insert(editor.text.length, ' [from editor]');
      await waitForText(viewer, 'Editor start [from editor]');
      expect(editor.text.toString()).toBe('Editor start [from editor]');
      expect(viewer.text.toString()).toBe('Editor start [from editor]');

      const viewerEdit = ' [from viewer]';
      viewer.text.insert(viewer.text.length, viewerEdit);

      await waitForText(editor, 'Editor start [from editor]');
      expect(editor.text.toString()).toBe('Editor start [from editor]');
      expect(viewer.text.toString()).toBe('Editor start [from editor]');

      editor.text.insert(editor.text.length, ' [editor again]');
      await waitForText(viewer, 'Editor start [from editor] [editor again]');
      expect(editor.text.toString()).toBe('Editor start [from editor] [editor again]');
      expect(viewer.text.toString()).toBe('Editor start [from editor] [editor again]');

      editor.provider.destroy();
      viewer.provider.destroy();

      expect(editor.provider.ws).toBeNull();
      expect(viewer.provider.ws).toBeNull();
    } finally {
      await server.close();
    }
  });
});

function createClient(baseUrl: string, room: string, initialText = '', params: Record<string, string> = {}) {
  const doc = new Y.Doc();
  const text = doc.getText('content');
  if (initialText) {
    text.insert(0, initialText);
  }

  const status: Array<{ status: string }> = [];

  const provider = new WebsocketProvider(baseUrl, room, doc, {
    connect: true,
    WebSocketPolyfill: WebSocket as any,
    params,
    resyncInterval: -1,
  });

  provider.on('status', (event: { status: string }) => {
    status.push(event);
  });

  return { doc, text, provider, status };
}

async function waitForSynced(provider: WebsocketProvider, timeoutMs = 30000) {
  const start = Date.now();
  const timeout = setTimeout(() => {
    throw new Error(`Client did not reach synced state within ${timeoutMs}ms`);
  }, timeoutMs);

  try {
    await new Promise<void>((resolve) => {
      const onSync = () => {
        if (provider.ws && provider.ws.readyState === WebSocket.OPEN) {
          resolve();
        }
      };
      provider.on('sync', onSync);
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForBothSynced(clientA: { provider: WebsocketProvider }, clientB: { provider: WebsocketProvider }) {
  await Promise.all([
    waitForSynced(clientA.provider),
    waitForSynced(clientB.provider),
  ]);
}

async function waitForText(client: { text: Y.Text }, expected: string, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (client.text.toString() === expected) return;
    await sleep(10);
  }
  throw new Error(`Client text did not reach ${JSON.stringify(expected)} within ${timeoutMs}ms`);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
