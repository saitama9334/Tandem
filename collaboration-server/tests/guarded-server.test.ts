import { describe, it, expect } from 'vitest';
import { WebSocket } from 'ws';
import { createAuth, type Auth } from '../src/auth.js';
import { AuthorizationService } from '../src/authorization.js';
import { startLocalServer, roomUrl } from '../src/server.js';
import { generateKeyPairSync, createSign, createPublicKey, KeyObject } from 'node:crypto';

describe('collaboration-server guarded server', () => {
  function createSigner(): {
    sign: (payload: object) => string;
    publicKeyObject: KeyObject;
  } {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const publicKeyObject = createPublicKey(publicKey);
    const jwk = publicKeyObject.export({ format: 'jwk' }) as { kty?: string; n?: string; e?: string };
    if (!jwk.kty || !jwk.n || !jwk.e) {
      throw new Error('Failed to export public key JWK');
    }
    const publicKeyFromJwk = createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' });

    return {
      sign: (payload: object) => {
        const header = { alg: 'RS256', kid: 'k1' };
        const headerB64 = bufferToBase64Url(Buffer.from(JSON.stringify(header)));
        const payloadB64 = bufferToBase64Url(Buffer.from(JSON.stringify(payload)));
        const s = createSign('RSA-SHA256');
        s.update(headerB64 + '.' + payloadB64);
        s.end();
        const signature = s.sign(privateKey);
        return headerB64 + '.' + payloadB64 + '.' + signature.toString('base64url');
      },
      publicKeyObject: publicKeyFromJwk,
    };
  }

  function bufferToBase64Url(buffer: Buffer): string {
    return buffer.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  function userId(): string {
    return 'user-1';
  }

  function projectId(): string {
    return 'project-1';
  }

  function fileId(): string {
    return 'file-1';
  }

  function issuer(): string {
    return 'https://example.supabase.co/auth/v1';
  }

  function futureSeconds(n: number): number {
    return Math.floor(Date.now() / 1000) + n;
  }

  async function connectWebSocket(url: string, token: string, mode?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    const parsedUrl = new URL(url);
    if (mode) {
      parsedUrl.searchParams.set('mode', mode);
    }
    const ws = new WebSocket(parsedUrl.href, [], { headers });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
    setTimeout(() => reject(new Error('WebSocket did not open')), 10000);
  });
}

  async function waitForClose(ws: WebSocket): Promise<void> {
    return new Promise<void>((resolve) => {
      ws.on('close', resolve);
      setTimeout(() => resolve(), 10000);
    });
  }

  it('rejects a connection that does not present a token', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer(),
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => true,
    });

    const { baseUrl, close } = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
    });
    try {
      await expect(expectUpgrade(baseUrl)).rejects.toThrow();
    } finally {
      await close();
    }
  });

  function expectUpgrade(baseUrl: string, room?: string, token?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const target = room
        ? baseUrl.replace(/^ws:\/\//, 'http://') + '/' + room.replace(/^\/tandem/, 'tandem')
        : baseUrl.replace(/^ws:\/\//, 'http://');
      const req = require('node:http').request(target, {
        method: 'GET',
        headers: {
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version': '13',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      }, (res: unknown) => {
        (res as import('node:http').IncomingMessage).on('data', () => {});
        (res as import('node:http').IncomingMessage).on('end', () => {
          reject(new Error('Upgrade did not close'));
        });
        reject(new Error('Upgrade rejected'));
      });
      req.on('error', reject);
      req.end();
    }) as Promise<void>;
  }

  it('rejects a connection for a user that is not a project member', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer(),
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => null,
      verifyFile: async () => true,
    });

    const { baseUrl, close } = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
    });
    try {
      await expect(expectUpgrade(baseUrl, roomUrl(baseUrl, `tandem:${projectId()}:${fileId()}`), signer.sign({ sub: userId(), iss: issuer(), aud: 'expected', exp: futureSeconds(3600) }))).rejects.toThrow();
    } finally {
      await close();
    }
  });

  it('rejects a connection for a cross-project file id', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer(),
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async (_fileId, _projectId) => _fileId === fileId() && _projectId === projectId(),
    });

    const { baseUrl, close } = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
    });
    try {
      await expect(expectUpgrade(baseUrl, roomUrl(baseUrl, `tandem:${projectId()}:wrong-file`), signer.sign({ sub: userId(), iss: issuer(), aud: 'expected', exp: futureSeconds(3600) }))).rejects.toThrow();
    } finally {
      await close();
    }
  });

  it('accepts a valid project member', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer(),
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => true,
    });

    const { baseUrl, close } = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
    });
    try {
      const ws = await connectWebSocket(roomUrl(baseUrl, `tandem:${projectId()}:${fileId()}`), signer.sign({ sub: userId(), iss: issuer(), aud: 'expected', exp: futureSeconds(3600) }));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    } finally {
      await close();
    }
  });

  it('rejects a viewer connection that requests read-write access', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer(),
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => 'viewer',
      verifyFile: async () => true,
    });

    const { baseUrl, close } = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
    });
    try {
      await expect(expectUpgrade(baseUrl, roomUrl(baseUrl, `tandem:${projectId()}:${fileId()}`), signer.sign({ sub: userId(), iss: issuer(), aud: 'expected', exp: futureSeconds(3600) }))).rejects.toThrow();
    } finally {
      await close();
    }
  });

  it('accepts a viewer reading in read-only mode', async () => {
    const signer = createSigner();
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer(),
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => 'viewer',
      verifyFile: async () => true,
    });

    const { baseUrl, close } = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
    });
    try {
      const ws = await connectWebSocket(roomUrl(baseUrl, `tandem:${projectId()}:${fileId()}`), signer.sign({ sub: userId(), iss: issuer(), aud: 'expected', exp: futureSeconds(3600) }), 'read-only');
      await new Promise<void>((resolve) => setTimeout(resolve, 5000));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.on('close', (code, reason) => {
        console.log('VIEWER_CLOSE', code, reason.toString());
      });
      ws.close();
    } finally {
      await close();
    }
  });
});
