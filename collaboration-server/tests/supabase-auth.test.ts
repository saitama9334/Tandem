import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createSign, createPublicKey, sign as cryptoSign, KeyObject } from 'node:crypto';
import { createAuth } from '../src/auth.js';

describe('Supabase-shaped JWT verification (ES256)', () => {
  const supabaseUrl = 'https://example.supabase.co';
  const issuer = `${supabaseUrl}/auth/v1`;

  interface EcSigner {
    sign: (payload: object, kid?: string, alg?: string) => string;
    jwk: (kid: string, alg?: string) => Record<string, unknown>;
    publicKey: KeyObject;
  }

  function createEcSigner(): EcSigner {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const publicKeyObject = createPublicKey(privateKey);
    const exported = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;

    return {
      sign: (payload: object, kid = 'k1', alg = 'ES256') => {
        const header = { alg, kid };
        const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url');
        const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
        const signature = cryptoSign('sha256', Buffer.from(headerB64 + '.' + payloadB64), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        });
        return headerB64 + '.' + payloadB64 + '.' + signature.toString('base64url');
      },
      jwk: (kid: string, alg = 'ES256') => ({ ...exported, kid, alg, use: 'sig' }),
      publicKey: publicKeyObject,
    };
  }

  function futureSeconds(n: number): number {
    return Math.floor(Date.now() / 1000) + n;
  }

  it('verifies an ES256 Supabase-shaped token using the .well-known JWKS endpoint', async () => {
    const signer = createEcSigner();
    let requestedUrl = '';
    const auth = await createAuth({
      supabaseUrl,
      jwtAudience: 'authenticated',
      jwksFetcher: async (url) => {
        requestedUrl = url;
        return [signer.jwk('k1')] as never;
      },
    });

    const token = signer.sign(
      { sub: 'user-1', iss: issuer, aud: 'authenticated', exp: futureSeconds(3600), role: 'authenticated' },
      'k1',
    );
    const verified = await auth.verify(token);
    expect(requestedUrl).toBe(`${supabaseUrl}/auth/v1/.well-known/jwks.json`);
    expect(verified.userId).toBe('user-1');
    expect(verified.issuer).toBe(issuer);
    expect(verified.audience).toBe('authenticated');
  });

  it('handles key rotation by refetching JWKS for an unknown key id', async () => {
    const oldSigner = createEcSigner();
    const newSigner = createEcSigner();
    let currentKeys = [oldSigner.jwk('old-key')] as never[];
    let fetchCount = 0;

    const auth = await createAuth({
      supabaseUrl,
      jwtAudience: 'authenticated',
      jwksFetcher: async () => {
        fetchCount++;
        return currentKeys;
      },
    });

    const oldToken = oldSigner.sign(
      { sub: 'user-1', iss: issuer, aud: 'authenticated', exp: futureSeconds(3600) },
      'old-key',
    );
    await expect(auth.verify(oldToken)).resolves.toMatchObject({ userId: 'user-1' });
    expect(fetchCount).toBe(1);

    // Rotate: the old key is gone and the new key is published.
    currentKeys = [newSigner.jwk('new-key')] as never[];
    const newToken = newSigner.sign(
      { sub: 'user-2', iss: issuer, aud: 'authenticated', exp: futureSeconds(3600) },
      'new-key',
    );
    await expect(auth.verify(newToken)).resolves.toMatchObject({ userId: 'user-2' });
    expect(fetchCount).toBe(2);

    // The removed key is no longer accepted.
    await expect(auth.verify(oldToken)).rejects.toThrow('public key not found');
  });

  it('rejects a token whose algorithm does not match the JWK', async () => {
    const ecSigner = createEcSigner();
    const auth = await createAuth({
      supabaseUrl,
      jwtAudience: 'authenticated',
      jwksFetcher: async () => [ecSigner.jwk('k1')] as never,
    });

    const rsHeader = { alg: 'RS256', kid: 'k1' };
    const headerB64 = Buffer.from(JSON.stringify(rsHeader)).toString('base64url');
    const payloadB64 = Buffer.from(
      JSON.stringify({ sub: 'user-1', iss: issuer, aud: 'authenticated', exp: futureSeconds(3600) }),
    ).toString('base64url');
    const bogusSignature = Buffer.alloc(256, 1).toString('base64url');
    const token = `${headerB64}.${payloadB64}.${bogusSignature}`;

    await expect(auth.verify(token)).rejects.toThrow('does not match key');
  });

  it('rejects a token with no audience when an audience is required', async () => {
    const signer = createEcSigner();
    const auth = await createAuth({
      supabaseUrl,
      jwtAudience: 'authenticated',
      jwksFetcher: async () => [signer.jwk('k1')] as never,
    });
    const token = signer.sign(
      { sub: 'user-1', iss: issuer, exp: futureSeconds(3600) },
      'k1',
    );
    await expect(auth.verify(token)).rejects.toThrow('no audience claim');
  });

  it('fails closed when JWKS cannot be fetched', async () => {
    const signer = createEcSigner();
    const auth = await createAuth({
      supabaseUrl,
      jwtAudience: 'authenticated',
      jwksFetcher: async () => {
        throw new Error('network down');
      },
    });
    const token = signer.sign(
      { sub: 'user-1', iss: issuer, aud: 'authenticated', exp: futureSeconds(3600) },
      'k1',
    );
    await expect(auth.verify(token)).rejects.toThrow('network down');
  });
});
