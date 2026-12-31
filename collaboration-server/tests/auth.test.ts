import { describe, it, expect } from 'vitest';
import { createAuth, type AuthOptions } from '../src/auth.js';
import { generateKeyPairSync, createSign, createPublicKey, KeyObject } from 'node:crypto';

describe('collaboration-server auth', () => {
  const issuer = 'https://example.supabase.co/auth/v1';
  const allowedAudience = 'expected';

  function createSignerVerifier(): {
    sign: (payload: object) => string;
    publicJwk: () => Promise<KeyObject>;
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
    const publicKeyFromJwk = createPublicKey({
      key: { kty: jwk.kty, n: jwk.n, e: jwk.e },
      format: 'jwk',
    });

    return {
      sign: (payload: object) => {
        const header = { alg: 'RS256', kid: 'k1' };
        const headerB64 = bufferToBase64Url(Buffer.from(JSON.stringify(header)));
        const payloadB64 = bufferToBase64Url(Buffer.from(JSON.stringify(payload)));
        const signer = createSign('RSA-SHA256');
        signer.update(headerB64 + '.' + payloadB64);
        signer.end();
        const signature = signer.sign(privateKey);
        return headerB64 + '.' + payloadB64 + '.' + signature.toString('base64url');
      },
      publicJwk: () => Promise.resolve(publicKeyFromJwk),
    };
  }

  function bufferToBase64Url(buffer: Buffer): string {
    return buffer.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  function futureSeconds(n: number): number {
    return Math.floor(Date.now() / 1000) + n;
  }

  function pastSeconds(n: number): number {
    return Math.floor(Date.now() / 1000) - n;
  }

  it('rejects empty tokens', async () => {
    const auth = await createAuth();
    await expect(auth.verify('')).rejects.toThrow('Auth token is empty');
    await expect(auth.verify('   ')).rejects.toThrow('Auth token is empty');
  });

  it('rejects non-JWT strings', async () => {
    const auth = await createAuth();
    await expect(auth.verify('not.a.jwt')).rejects.toThrow('Auth token has missing header or payload');
  });

  it('rejects tokens with no public key', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => Promise.resolve(null),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: issuer, aud: allowedAudience, exp: futureSeconds(3600) });
    await expect(auth.verify(token)).rejects.toThrow('Auth token public key not found');
  });

  it('rejects tokens with an unsupported algorithm', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const header = { alg: 'HS256', kid: 'k1' };
    const payload = { sub: 'user-1', iss: issuer, aud: allowedAudience, exp: futureSeconds(3600) };
    const headerB64 = bufferToBase64Url(Buffer.from(JSON.stringify(header)));
    const payloadB64 = bufferToBase64Url(Buffer.from(JSON.stringify(payload)));
    const badToken = headerB64 + '.' + payloadB64 + '.' + signer.sign(payload).split('.')[2];
    await expect(auth.verify(badToken)).rejects.toThrow('not supported');
  });

  it('rejects tokens with an invalid signature', async () => {
    const goodSigner = createSignerVerifier();
    const badSigner = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => goodSigner.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const payload = { sub: 'user-1', iss: issuer, aud: allowedAudience, exp: futureSeconds(3600) };
    const badToken = badSigner.sign(payload);
    await expect(auth.verify(badToken)).rejects.toThrow('signature is invalid');
  });

  it('rejects expired tokens', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: issuer, aud: allowedAudience, exp: pastSeconds(120) });
    await expect(auth.verify(token)).rejects.toThrow('expired');
  });

  it('rejects tokens with a future issue time', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: issuer, aud: allowedAudience, exp: futureSeconds(3600), iat: futureSeconds(120) });
    await expect(auth.verify(token)).rejects.toThrow('issued in the future');
  });

  it('rejects tokens with a missing user id', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const token = signer.sign({ iss: issuer, aud: allowedAudience, exp: futureSeconds(3600) });
    await expect(auth.verify(token)).rejects.toThrow('no valid user id');
  });

  it('rejects tokens with a mismatched issuer', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: 'https://other.example/auth/v1', aud: allowedAudience, exp: futureSeconds(3600) });
    await expect(auth.verify(token)).rejects.toThrow('issuer is invalid');
  });

  it('rejects tokens with a disallowed audience', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: 'allowed-audience',
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: issuer, aud: 'wrong-audience', exp: futureSeconds(3600) });
    await expect(auth.verify(token)).rejects.toThrow('audience is not allowed');
  });

  it('accepts a valid Supabase-shaped token', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: issuer,
      jwtAudience: allowedAudience,
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: issuer, aud: allowedAudience, exp: futureSeconds(3600) });
    const verified = await auth.verify(token);
    expect(verified.userId).toBe('user-1');
    expect(verified.issuer).toBe(issuer);
    expect(verified.subject).toBe('user-1');
    expect(verified.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('uses a configurable issuer override', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      jwkFetcher: () => signer.publicJwk(),
      jwtIssuer: 'https://custom.example/auth/v1',
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: 'https://custom.example/auth/v1', aud: allowedAudience, exp: futureSeconds(3600) });
    const verified = await auth.verify(token);
    expect(verified.issuer).toBe('https://custom.example/auth/v1');
  });

  it('default issuer uses SUPABASE_URL when configured', async () => {
    const signer = createSignerVerifier();
    const options: AuthOptions = {
      supabaseUrl: 'https://example.supabase.co',
      jwkFetcher: () => signer.publicJwk(),
    };
    const auth = await createAuth(options);
    const token = signer.sign({ sub: 'user-1', iss: 'https://example.supabase.co/auth/v1', aud: allowedAudience, exp: futureSeconds(3600) });
    const verified = await auth.verify(token);
    expect(verified.issuer).toBe('https://example.supabase.co/auth/v1');
  });
});
