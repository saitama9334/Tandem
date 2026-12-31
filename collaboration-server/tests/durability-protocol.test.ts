import { describe, it, expect, vi } from 'vitest';
import { WebSocket } from 'ws';
import { generateKeyPairSync, createSign, createPublicKey } from 'node:crypto';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { createAuth } from '../src/auth.js';
import { AuthorizationService } from '../src/authorization.js';
import { startLocalServer, roomUrl } from '../src/server.js';
import type { DocumentPersistence } from '../src/persistence.js';

function makeSigner() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const publicKeyObject = createPublicKey(publicKey);
  const jwk = publicKeyObject.export({ format: 'jwk' }) as { kty: string; n: string; e: string };
  const key = createPublicKey({ key: jwk, format: 'jwk' });
  const sign = (payload: object): string => {
    const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url');
    const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signer = createSign('RSA-SHA256');
    signer.update(`${headerB64}.${payloadB64}`);
    signer.end();
    return `${headerB64}.${payloadB64}.${signer.sign(privateKey).toString('base64url')}`;
  };
  return { key, sign };
}

function probeFrame(probeId: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 4);
  encoding.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify({ probeId })));
  return encoding.toUint8Array(encoder);
}

describe('collaboration server durable acknowledgement protocol', () => {
  it('sends an ack frame only after persistence confirms and flushes on shutdown', async () => {
    const signer = makeSigner();
    const issuer = 'https://example.supabase.co/auth/v1';
    const auth = await createAuth({
      jwkFetcher: () => Promise.resolve(signer.key),
      jwtIssuer: issuer,
      jwtAudience: 'expected',
    });
    const authorization = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => true,
    });

    let releaseAck!: (value: { probeId: string; status: 'durable'; seq: number }) => void;
    const ackGate = new Promise<{ probeId: string; status: 'durable'; seq: number }>((resolve) => {
      releaseAck = resolve;
    });
    const requestDurableAck = vi.fn(() => ackGate);
    const flushAll = vi.fn(async () => ({ flushed: true, outstanding: 0, rooms: 1 }));
    const persistence = {
      setLifecycleHandler: vi.fn(),
      getRoomStatus: () => 'ok',
      requestDurableAck,
      evictRoom: async () => true,
      flushAll,
    } as unknown as DocumentPersistence;

    const server = await startLocalServer({
      host: '127.0.0.1',
      port: 0,
      auth,
      authorization,
      persistence,
    });

    try {
      const token = signer.sign({
        sub: 'user-1',
        iss: issuer,
        aud: 'expected',
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const url = roomUrl(server.baseUrl, 'tandem:project-1:file-1');
      const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
      const acks: Array<Record<string, unknown>> = [];
      const syncReady = new Promise<void>((resolve, reject) => {
        ws.on('message', (data: Buffer) => {
          const decoder = decoding.createDecoder(new Uint8Array(data));
          const type = decoding.readVarUint(decoder);
          if (type === 0) resolve();
          if (type === 5) {
            const payload = JSON.parse(
              new TextDecoder().decode(decoding.readVarUint8Array(decoder)),
            ) as Record<string, unknown>;
            acks.push(payload);
          }
        });
        ws.on('error', reject);
      });
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve());
        ws.on('error', reject);
      });
      await syncReady;

      ws.send(probeFrame('probe-1'));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(requestDurableAck).toHaveBeenCalledWith('project-1', 'file-1', 'probe-1');
      expect(acks).toHaveLength(0);

      releaseAck({ probeId: 'probe-1', status: 'durable', seq: 3 });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(acks).toEqual([{ probeId: 'probe-1', status: 'durable', seq: 3 }]);
      ws.close();
    } finally {
      const report = await server.close();
      expect(flushAll).toHaveBeenCalled();
      expect(report).toEqual({ flushed: true, outstanding: 0, rooms: 1 });
    }
  });
});
