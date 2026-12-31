import { describe, it, expect } from 'vitest';
import { WebsocketProvider } from 'y-websocket';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import { startLocalServer } from '../src/server.js';
import { createAuth } from '../src/auth.js';
import { AuthorizationService } from '../src/authorization.js';
import { generateKeyPairSync, createSign, createPublicKey, KeyObject } from 'node:crypto';

function createSigner(): { sign: (payload: object) => string; publicKeyObject: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const publicKeyObject = createPublicKey(publicKey);
  return {
    sign: (payload: object) => {
      const header = { alg: 'RS256', kid: 'k1' };
      const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url');
      const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const s = createSign('RSA-SHA256');
      s.update(headerB64 + '.' + payloadB64);
      s.end();
      return headerB64 + '.' + payloadB64 + '.' + s.sign(privateKey).toString('base64url');
    },
    publicKeyObject,
  };
}

const issuer = 'https://example.supabase.co/auth/v1';

async function setupServer() {
  const signer = createSigner();
  const auth = await createAuth({
    jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
    jwtIssuer: issuer,
    jwtAudience: 'authenticated',
  });
  const authorization = new AuthorizationService({
    auth,
    getProjectRole: async (userId) => {
      if (userId === 'editor-1' || userId === 'editor-2') return 'member';
      if (userId === 'viewer-1') return 'viewer';
      return null;
    },
    verifyFile: async () => true,
  });
  const server = await startLocalServer({ host: 'localhost', port: 0, auth, authorization });
  const token = (sub: string) =>
    signer.sign({
      sub,
      iss: issuer,
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
  return { server, token };
}

function connectClient(
  baseUrl: string,
  room: string,
  token: string,
  options: { mode?: string; initialText?: string } = {},
) {
  const doc = new Y.Doc();
  const text = doc.getText('content');
  if (options.initialText) text.insert(0, options.initialText);
  const params: Record<string, string> = { token };
  if (options.mode) params.mode = options.mode;
  const provider = new WebsocketProvider(baseUrl, room, doc, {
    connect: true,
    WebSocketPolyfill: WebSocket as never,
    params,
    resyncInterval: -1,
    disableBc: true,
  });
  return { doc, text, provider, clientId: provider.awareness.clientID };
}

async function waitForSynced(provider: WebsocketProvider, timeoutMs = 10000): Promise<void> {
  await waitFor(() => provider.synced, timeoutMs, 'client did not sync');
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000, message = 'condition not met'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await sleep(15);
  }
  throw new Error(`${message} within ${timeoutMs}ms`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setCursor(client: ReturnType<typeof connectClient>, anchor: number, head: number): void {
  client.provider.awareness.setLocalStateField('cursor', {
    anchor: Y.createRelativePositionFromTypeIndex(client.text, anchor),
    head: Y.createRelativePositionFromTypeIndex(client.text, head),
  });
}

describe('editor awareness over the real collaboration protocol', () => {
  it('exchanges live user, cursor and selection awareness between two editors and cleans up on leave', async () => {
    const { server, token } = await setupServer();
    try {
      const room = 'tandem:project-1:file-1';
      const editorA = connectClient(server.baseUrl, room, token('editor-1'), { initialText: 'Hello world' });
      const editorB = connectClient(server.baseUrl, room, token('editor-2'));
      await Promise.all([waitForSynced(editorA.provider), waitForSynced(editorB.provider)]);
      await waitFor(() => editorB.text.toString() === 'Hello world', 5000, 'document did not sync');

      editorA.provider.awareness.setLocalStateField('user', {
        id: 'editor-1',
        name: 'Editor One',
        color: '#1f6b4f',
        colorLight: 'rgba(31, 107, 79, 0.16)',
      });
      setCursor(editorA, 0, 5);

      editorB.provider.awareness.setLocalStateField('user', {
        id: 'editor-2',
        name: 'Editor Two',
        color: '#b45309',
        colorLight: 'rgba(180, 83, 9, 0.16)',
      });
      setCursor(editorB, 6, 11);

      await waitFor(
        () => editorB.provider.awareness.getStates().get(editorA.clientId)?.user?.name === 'Editor One',
        5000,
        'editor B did not receive editor A awareness',
      );
      await waitFor(
        () => editorA.provider.awareness.getStates().get(editorB.clientId)?.user?.name === 'Editor Two',
        5000,
        'editor A did not receive editor B awareness',
      );

      const stateOnB = editorB.provider.awareness.getStates().get(editorA.clientId);
      expect(stateOnB?.user?.id).toBe('editor-1');
      expect(stateOnB?.user?.color).toBe('#1f6b4f');
      // Real Yjs relative cursor positions travel with the awareness state.
      expect(stateOnB?.cursor?.anchor?.assoc).toBeDefined();
      expect(stateOnB?.cursor?.head).toBeTruthy();
      expect(editorB.provider.awareness.getStates().has(editorB.clientId)).toBe(true);
      expect(editorA.clientId).not.toBe(editorB.clientId);

      // Document editing and awareness share the same session without regression.
      editorA.text.insert(11, ' team');
      await waitFor(() => editorB.text.toString() === 'Hello world team', 5000, 'document edit did not sync');

      // Leaving removes the awareness state from the other peer (no ghost cursor).
      editorA.provider.destroy();
      await waitFor(
        () => !editorB.provider.awareness.getStates().has(editorA.clientId),
        5000,
        'editor A awareness was not removed',
      );

      editorB.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('shares viewer awareness with editors while still rejecting viewer document updates', async () => {
    const { server, token } = await setupServer();
    try {
      const room = 'tandem:project-1:file-2';
      const editor = connectClient(server.baseUrl, room, token('editor-1'), { initialText: 'Shared' });
      const viewer = connectClient(server.baseUrl, room, token('viewer-1'), { mode: 'read-only' });
      await Promise.all([waitForSynced(editor.provider), waitForSynced(viewer.provider)]);
      await waitFor(() => viewer.text.toString() === 'Shared', 5000, 'viewer did not receive document');

      editor.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'Editor One' });
      viewer.provider.awareness.setLocalStateField('user', { id: 'viewer-1', name: 'Viewer One' });
      setCursor(viewer, 1, 4);

      await waitFor(
        () => editor.provider.awareness.getStates().get(viewer.clientId)?.user?.name === 'Viewer One',
        5000,
        'editor did not receive viewer awareness',
      );
      await waitFor(
        () => viewer.provider.awareness.getStates().get(editor.clientId)?.user?.name === 'Editor One',
        5000,
        'viewer did not receive editor awareness',
      );

      // Viewer attempts a document update. The server must drop it.
      viewer.text.insert(0, 'HACK');
      await sleep(250);
      expect(editor.text.toString()).toBe('Shared');

      // Editor edits still synchronize to the viewer.
      editor.text.insert(6, '!');
      await waitFor(() => viewer.text.toString().endsWith('Shared!'), 5000, 'viewer did not receive editor edit');
      expect(editor.text.toString()).toBe('Shared!');

      // Viewer leaves: editor removes the viewer's awareness state.
      viewer.provider.destroy();
      await waitFor(
        () => !editor.provider.awareness.getStates().has(viewer.clientId),
        5000,
        'viewer awareness was not removed',
      );

      editor.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('keeps awareness isolated between rooms and cleans up when switching files', async () => {
    const { server, token } = await setupServer();
    try {
      const roomA = 'tandem:project-1:file-a';
      const roomB = 'tandem:project-1:file-b';
      const observerA = connectClient(server.baseUrl, roomA, token('editor-1'));
      const observerB = connectClient(server.baseUrl, roomB, token('editor-2'));
      await Promise.all([waitForSynced(observerA.provider), waitForSynced(observerB.provider)]);

      observerA.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'One' });
      observerB.provider.awareness.setLocalStateField('user', { id: 'editor-2', name: 'Two' });
      await sleep(200);
      expect(observerA.provider.awareness.getStates().has(observerB.clientId)).toBe(false);
      expect(observerB.provider.awareness.getStates().has(observerA.clientId)).toBe(false);

      // A user opens file A.
      const switcherA = connectClient(server.baseUrl, roomA, token('editor-1'));
      await waitForSynced(switcherA.provider);
      switcherA.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'One' });
      await waitFor(
        () => observerA.provider.awareness.getStates().has(switcherA.clientId),
        5000,
        'switcher awareness did not reach room A',
      );

      // Closing the tab removes the awareness state.
      switcherA.provider.destroy();
      await waitFor(
        () => !observerA.provider.awareness.getStates().has(switcherA.clientId),
        5000,
        'stale awareness remained in room A',
      );

      // Opening file B connects to room B only; room A has no stale state.
      const switcherB = connectClient(server.baseUrl, roomB, token('editor-1'));
      await waitForSynced(switcherB.provider);
      switcherB.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'One' });
      await waitFor(
        () => observerB.provider.awareness.getStates().has(switcherB.clientId),
        5000,
        'switcher awareness did not reach room B',
      );
      expect(observerA.provider.awareness.getStates().has(switcherB.clientId)).toBe(false);

      switcherB.provider.destroy();
      observerA.provider.destroy();
      observerB.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('reconnects without duplicate cursors and removes the old state after a full restart', async () => {
    const { server, token } = await setupServer();
    try {
      const room = 'tandem:project-1:file-3';
      const observer = connectClient(server.baseUrl, room, token('editor-2'));
      const peer = connectClient(server.baseUrl, room, token('editor-1'));
      await Promise.all([waitForSynced(observer.provider), waitForSynced(peer.provider)]);

      observer.provider.awareness.setLocalStateField('user', { id: 'editor-2', name: 'Two' });
      peer.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'One' });
      await waitFor(
        () => observer.provider.awareness.getStates().has(peer.clientId),
        5000,
        'peer awareness did not arrive',
      );

      // Transient disconnect and reconnect with the same client id.
      peer.provider.disconnect();
      await waitFor(
        () => !observer.provider.awareness.getStates().has(peer.clientId),
        5000,
        'peer awareness was not cleared on disconnect',
      );
      peer.provider.connect();
      await waitForSynced(peer.provider);
      peer.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'One' });
      await waitFor(
        () => observer.provider.awareness.getStates().has(peer.clientId),
        5000,
        'peer awareness did not return after reconnect',
      );

      const peerStates = Array.from(observer.provider.awareness.getStates().entries()).filter(
        ([, state]) => state?.user?.id === 'editor-1',
      );
      expect(peerStates).toHaveLength(1);
      expect(observer.provider.awareness.getStates().has(observer.clientId)).toBe(true);

      // Full destroy and new session: old state is gone, only one state remains.
      const oldClientId = peer.clientId;
      peer.provider.destroy();
      await waitFor(
        () => !observer.provider.awareness.getStates().has(oldClientId),
        5000,
        'old awareness state was not removed',
      );
      const fresh = connectClient(server.baseUrl, room, token('editor-1'));
      await waitForSynced(fresh.provider);
      fresh.provider.awareness.setLocalStateField('user', { id: 'editor-1', name: 'One' });
      await waitFor(
        () => observer.provider.awareness.getStates().has(fresh.clientId),
        5000,
        'fresh awareness state did not arrive',
      );
      const statesForUser = Array.from(observer.provider.awareness.getStates().entries()).filter(
        ([, state]) => state?.user?.id === 'editor-1',
      );
      expect(statesForUser).toHaveLength(1);
      expect(fresh.clientId).not.toBe(oldClientId);

      fresh.provider.destroy();
      observer.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('merges edits made during a disconnect safely after reconnect', async () => {
    const { server, token } = await setupServer();
    try {
      const room = 'tandem:project-1:file-reconnect';
      const alice = connectClient(server.baseUrl, room, token('editor-1'), { initialText: 'base' });
      const bob = connectClient(server.baseUrl, room, token('editor-2'));
      await Promise.all([waitForSynced(alice.provider), waitForSynced(bob.provider)]);
      await waitFor(() => bob.text.toString() === 'base', 5000, 'document did not sync');

      // Alice drops offline and edits locally. Bob edits while Alice is gone.
      alice.provider.disconnect();
      await waitFor(
        () => !alice.provider.wsconnected && alice.provider.ws === null,
        5000,
        'alice did not disconnect',
      );
      alice.text.insert(4, ' local');
      bob.text.insert(0, 'remote ');
      await sleep(100);
      expect(alice.text.toString()).toBe('base local');
      expect(bob.text.toString()).toBe('remote base');

      // Reconnect: both clients must converge with both edits kept.
      alice.provider.connect();
      await waitForSynced(alice.provider);
      await waitFor(
        () => alice.text.toString() === bob.text.toString(),
        5000,
        'documents did not converge after reconnect',
      );
      expect(alice.text.toString()).toContain('local');
      expect(alice.text.toString()).toContain('remote');

      alice.provider.destroy();
      bob.provider.destroy();
    } finally {
      await server.close();
    }
  });

  it('ignores malformed and oversized awareness frames from a viewer without breaking the session', async () => {
    const { server, token } = await setupServer();
    try {
      const room = 'tandem:project-1:file-4';
      const editor = connectClient(server.baseUrl, room, token('editor-1'), { initialText: 'Stable' });
      const viewer = connectClient(server.baseUrl, room, token('viewer-1'), { mode: 'read-only' });
      await Promise.all([waitForSynced(editor.provider), waitForSynced(viewer.provider)]);
      await waitFor(() => viewer.text.toString() === 'Stable', 5000, 'document did not sync');

      const socket = viewer.provider.ws as unknown as WebSocket;
      // Malformed awareness payload (invalid inner encoding / JSON).
      const malformed = encoding.createEncoder();
      encoding.writeVarUint(malformed, 1);
      encoding.writeVarUint8Array(malformed, new Uint8Array([255, 255, 255, 255, 255]));
      socket.send(encoding.toUint8Array(malformed));

      // Oversized awareness frame (> 64 KiB).
      const oversized = encoding.createEncoder();
      encoding.writeVarUint(oversized, 1);
      encoding.writeVarUint8Array(oversized, new Uint8Array(70 * 1024).fill(65));
      socket.send(encoding.toUint8Array(oversized));

      await sleep(200);
      expect(viewer.provider.ws).not.toBeNull();
      expect(editor.provider.ws).not.toBeNull();

      // Session still works in both directions after bad frames.
      editor.text.insert(6, '!');
      await waitFor(() => viewer.text.toString() === 'Stable!', 5000, 'viewer did not receive edit after bad frames');
      viewer.text.insert(0, 'HACK');
      await sleep(200);
      expect(editor.text.toString()).toBe('Stable!');

      viewer.provider.destroy();
      editor.provider.destroy();
    } finally {
      await server.close();
    }
  });
});
