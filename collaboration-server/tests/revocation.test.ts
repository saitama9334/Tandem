import { describe, it, expect } from 'vitest';
import { WebSocket } from 'ws';
import { generateKeyPairSync, createSign, createPublicKey, KeyObject } from 'node:crypto';
import { createAuth } from '../src/auth.js';
import { AuthorizationService, type CollaborationRole } from '../src/authorization.js';
import { startLocalServer, roomUrl } from '../src/server.js';

describe('active-session revalidation', () => {
  const issuer = 'https://example.supabase.co/auth/v1';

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

  function futureSeconds(n: number): number {
    return Math.floor(Date.now() / 1000) + n;
  }

  function connect(url: string, token: string, mode?: string): Promise<WebSocket> {
    const parsed = new URL(url);
    if (mode) parsed.searchParams.set('mode', mode);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(parsed.href, [], { headers: { Authorization: `Bearer ${token}` } });
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });
  }

  function waitForClose(ws: WebSocket, timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('connection did not close')), timeoutMs);
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        resolve({ code, reason: reason.toString() });
      });
    });
  }

  async function setup(options: { clockSkewSeconds?: number } = {}) {
    const signer = createSigner();
    let role: CollaborationRole | null = 'member';
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer,
      jwtAudience: 'authenticated',
      clockSkewSeconds: options.clockSkewSeconds ?? 60,
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => role,
      verifyFile: async () => true,
    });
    const server = await startLocalServer({
      host: 'localhost',
      port: 0,
      auth,
      authorization,
      revalidationIntervalMs: 50,
    });
    return {
      server,
      signer,
      room: roomUrl(server.baseUrl, 'tandem:project-1:file-1'),
      setRole(next: CollaborationRole | null) {
        role = next;
      },
      token(expSeconds = 3600) {
        return signer.sign({ sub: 'user-1', iss: issuer, aud: 'authenticated', exp: futureSeconds(expSeconds) });
      },
    };
  }

  it('closes an editor connection when the role changes from editor to viewer', async () => {
    const ctx = await setup();
    try {
      const ws = await connect(ctx.room, ctx.token());
      ctx.setRole('viewer');
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(4403);
    } finally {
      await ctx.server.close();
    }
  });

  it('closes an editor connection when the member is removed', async () => {
    const ctx = await setup();
    try {
      const ws = await connect(ctx.room, ctx.token());
      ctx.setRole(null);
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(4403);
    } finally {
      await ctx.server.close();
    }
  });

  it('closes a read-only viewer connection when the member is removed', async () => {
    const ctx = await setup();
    try {
      const ws = await connect(ctx.room, ctx.token(), 'read-only');
      ctx.setRole(null);
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(4403);
    } finally {
      await ctx.server.close();
    }
  });

  it('keeps an authorized connection open while the role stays valid', async () => {
    const ctx = await setup();
    try {
      const ws = await connect(ctx.room, ctx.token());
      let closed = false;
      ws.on('close', () => {
        closed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(closed).toBe(false);
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    } finally {
      await ctx.server.close();
    }
  });

  it('closes a connection after its access token expires', async () => {
    const ctx = await setup({ clockSkewSeconds: 0 });
    try {
      const ws = await connect(ctx.room, ctx.token(1));
      const closed = await waitForClose(ws, 5000);
      expect(closed.code).toBe(4401);
    } finally {
      await ctx.server.close();
    }
  });
});
