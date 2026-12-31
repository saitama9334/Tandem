import { describe, it, expect } from 'vitest';
import { WebsocketProvider } from 'y-websocket';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { startLocalServer } from '../src/server.js';
import { createAuth } from '../src/auth.js';
import { AuthorizationService } from '../src/authorization.js';
import { generateKeyPairSync, createSign, createPublicKey } from 'node:crypto';

function createSigner() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const publicKeyObject = createPublicKey(publicKey);
  return {
    sign: (payload: object) => {
      const header = { alg: 'RS256', kid: 'k1' };
      const headerB64 = Buffer.from(JSON.stringify(header))
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
      const payloadB64 = Buffer.from(JSON.stringify(payload))
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
      const s = createSign('RSA-SHA256');
      s.update(headerB64 + '.' + payloadB64);
      s.end();
      const signature = s.sign(privateKey);
      return headerB64 + '.' + payloadB64 + '.' + signature.toString('base64url');
    },
    publicKeyObject,
  };
}

async function setupServer(roles: Record<string, 'owner' | 'admin' | 'member' | 'viewer'>) {
  const signer = createSigner();
  const auth = await createAuth({
    jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
    jwtIssuer: 'https://example.supabase.co/auth/v1',
    jwtAudience: 'expected',
  });
  const authorization = new AuthorizationService({
    auth,
    getProjectRole: async (userId) => roles[userId] ?? null,
    verifyFile: async () => true,
  });
  const server = await startLocalServer({ host: 'localhost', port: 0, auth, authorization });

  const tokenFor = (sub: string) =>
    signer.sign({
      sub,
      iss: 'https://example.supabase.co/auth/v1',
      aud: 'expected',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });

  return { server, tokenFor };
}

function createClient(baseUrl: string, room: string, initialText = '', params: Record<string, string> = {}) {
  const doc = new Y.Doc();
  const text = doc.getText('content');
  if (initialText) {
    text.insert(0, initialText);
  }
  const provider = new WebsocketProvider(baseUrl, room, doc, {
    connect: true,
    WebSocketPolyfill: WebSocket as any,
    params,
    resyncInterval: -1,
  });
  return { doc, text, provider };
}

async function waitForSynced(provider: WebsocketProvider, timeoutMs = 15000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Client did not sync')), timeoutMs);
    const onSync = () => {
      if (provider.ws && provider.ws.readyState === WebSocket.OPEN) {
        clearTimeout(timer);
        provider.off('sync', onSync);
        resolve();
      }
    };
    if (provider.synced) {
      clearTimeout(timer);
      resolve();
      return;
    }
    provider.on('sync', onSync);
  });
}

async function waitForText(text: Y.Text, expected: string, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (text.toString() === expected) return;
    await sleep(10);
  }
  throw new Error(`text did not reach ${JSON.stringify(expected)}; got ${JSON.stringify(text.toString())}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Send a genuine Yjs document update straight over the viewer's WebSocket. */
function sendForgedDocumentUpdate(provider: WebsocketProvider, inserted: string): void {
  const forged = new Y.Doc();
  forged.getText('content').insert(0, inserted);
  const update = Y.encodeStateAsUpdate(forged);

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0); // outer: messageSync
  syncProtocol.writeUpdate(encoder, update); // inner: document update
  provider.ws!.send(encoding.toUint8Array(encoder));
}

describe('viewer read-only protocol enforcement', () => {
  it('lets viewers receive updates but blocks viewer document updates at the protocol level', async () => {
    const { server, tokenFor } = await setupServer({ 'user-editor': 'member', 'user-viewer': 'viewer' });
    try {
      const room = 'tandem:project-1:file-1';
      const editor = createClient(server.baseUrl, room, 'Initial', { token: tokenFor('user-editor') });
      const viewer = createClient(server.baseUrl, room, '', { token: tokenFor('user-viewer'), mode: 'read-only' });

      await Promise.all([waitForSynced(editor.provider), waitForSynced(viewer.provider)]);

      // 2. Viewer receives current document.
      expect(viewer.text.toString()).toBe('Initial');

      // 3. Editor modifies; 4. viewer receives.
      editor.text.insert(editor.text.length, ' [A]');
      await waitForText(viewer.text, 'Initial [A]');

      // 5-7. Viewer sends a real Yjs update; authoritative document must not change.
      sendForgedDocumentUpdate(viewer.provider, ' [FORGED]');
      await sleep(300);
      expect(editor.text.toString()).toBe('Initial [A]');
      expect(viewer.text.toString()).toBe('Initial [A]');

      // 8. Other editors still synchronize.
      editor.text.insert(editor.text.length, ' [B]');
      await waitForText(viewer.text, 'Initial [A] [B]');

      editor.provider.destroy();
      viewer.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('does not grant extra privileges when a viewer requests read-write mode', async () => {
    const { server, tokenFor } = await setupServer({ 'user-editor': 'member', 'user-viewer': 'viewer' });
    try {
      const room = 'tandem:project-1:file-1';
      const editor = createClient(server.baseUrl, room, 'Base', { token: tokenFor('user-editor') });
      await waitForSynced(editor.provider);

      const viewerWs = await new Promise<WebSocket>((resolve, reject) => {
        const url = new URL(server.baseUrl);
        url.pathname = `/${room}`;
        url.searchParams.set('token', tokenFor('user-viewer'));
        url.searchParams.set('mode', 'read-write');
        const ws = new WebSocket(url.href);
        ws.on('open', () => resolve(ws));
        ws.on('error', () => reject(new Error('viewer should not open')));
        ws.on('unexpected-response', (_req, res: any) => {
          res.on('data', () => {});
          res.on('end', () => reject(new Error(`rejected with ${res.statusCode}`)));
        });
      }).catch((e) => e);

      expect(viewerWs).toBeInstanceOf(Error);
      expect((viewerWs as Error).message).toContain('403');

      editor.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('denies access to non-members', async () => {
    const { server, tokenFor } = await setupServer({ 'user-editor': 'member' });
    try {
      const room = 'tandem:project-1:file-1';
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const url = new URL(server.baseUrl);
        url.pathname = `/${room}`;
        url.searchParams.set('token', tokenFor('user-stranger'));
        const socket = new WebSocket(url.href);
        socket.on('open', () => resolve(socket));
        socket.on('error', () => reject(new Error('should not open')));
        socket.on('unexpected-response', (_req, res: any) => {
          res.on('data', () => {});
          res.on('end', () => reject(new Error(`rejected with ${res.statusCode}`)));
        });
      }).catch((e) => e);

      expect(ws).toBeInstanceOf(Error);
      expect((ws as Error).message).toContain('403');
    } finally {
      await server.close();
    }
  });

  it('keeps separate rooms isolated', async () => {
    const { server, tokenFor } = await setupServer({ 'user-editor': 'member' });
    try {
      const a = createClient(server.baseUrl, 'tandem:project-1:file-a', 'RoomA', { token: tokenFor('user-editor') });
      const b = createClient(server.baseUrl, 'tandem:project-1:file-b', 'RoomB', { token: tokenFor('user-editor') });
      await Promise.all([waitForSynced(a.provider), waitForSynced(b.provider)]);

      a.text.insert(a.text.length, ' [edit]');
      await waitForText(a.text, 'RoomA [edit]');
      await sleep(300);
      expect(b.text.toString()).toBe('RoomB');

      a.provider.destroy();
      b.provider.destroy();
    } finally {
      await server.close();
    }
  });
});
