import { describe, it, expect } from 'vitest';
import { createAuth } from '../src/auth.js';
import { AuthorizationService, verifyProjectRole, normalizeRole } from '../src/authorization.js';
import { generateKeyPairSync, createSign, createPublicKey, KeyObject } from 'node:crypto';

describe('collaboration-server authorization', () => {
  const userId = 'user-1';
  const projectId = 'project-1';
  const fileId = 'file-1';
  const issuer = 'https://example.supabase.co/auth/v1';
  const aud = 'expected';

  function createSigner() {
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

  function futureSeconds(n: number): number {
    return Math.floor(Date.now() / 1000) + n;
  }

  async function makeAuth(signer: ReturnType<typeof createSigner>) {
    return await createAuth({
      jwkFetcher: () => Promise.resolve(signer.publicKeyObject),
      jwtIssuer: issuer,
      jwtAudience: aud,
    });
  }

  function makeToken(signer: ReturnType<typeof createSigner>) {
    return signer.sign({
      sub: userId,
      iss: issuer,
      aud,
      exp: futureSeconds(3600),
    });
  }

  it('rejects when the user is not a project member', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => null,
      verifyFile: async () => true,
    });
    await expect(
      service.authorize(jwt, projectId, fileId),
    ).rejects.toThrow('User is not a project member');
  });

  it('rejects when the role is not a valid collaboration role', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'editor' as any,
      verifyFile: async () => true,
    });
    await expect(
      service.authorize(jwt, projectId, fileId),
    ).rejects.toThrow('Invalid project role');
  });

  it('accepts owner and allows edits', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'owner',
      verifyFile: async () => true,
    });
    const result = await service.authorize(jwt, projectId, fileId, 'read-write');
    expect(result.role).toBe('owner');
    expect(result.editable).toBe(true);
    expect(result.fileExists).toBe(true);
  });

  it('accepts admin and allows edits', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'admin',
      verifyFile: async () => true,
    });
    const result = await service.authorize(jwt, projectId, fileId, 'read-write');
    expect(result.role).toBe('admin');
    expect(result.editable).toBe(true);
  });

  it('accepts member and allows edits', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => true,
    });
    const result = await service.authorize(jwt, projectId, fileId, 'read-write');
    expect(result.role).toBe('member');
    expect(result.editable).toBe(true);
  });

  it('accepts viewer but does not allow edits', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'viewer',
      verifyFile: async () => true,
    });
    const result = await service.authorize(jwt, projectId, fileId, 'read-write');
    expect(result.role).toBe('viewer');
    expect(result.editable).toBe(false);
  });

  it('allows viewer read-only mode connection', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'viewer',
      verifyFile: async () => true,
    });
    const result = await service.authorize(jwt, projectId, fileId, 'read-only');
    expect(result.editable).toBe(false);
  });

  it('rejects when the file does not exist or does not belong to the project', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => false,
    });
    await expect(
      service.authorize(jwt, projectId, fileId),
    ).rejects.toThrow('File not accessible');
  });

  it('rejects invalid project ids', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => true,
    });
    await expect(
      service.authorize(jwt, '', fileId),
    ).rejects.toThrow('Invalid project id');
  });

  it('rejects invalid file ids', async () => {
    const signer = createSigner();
    const auth = await makeAuth(signer);
    const token = makeToken(signer);
    const jwt = await auth.verify(token);
    const service = new AuthorizationService({
      auth,
      getProjectRole: async () => 'member',
      verifyFile: async () => true,
    });
    await expect(
      service.authorize(jwt, projectId, ''),
    ).rejects.toThrow('Invalid file id');
  });

  it('normalizeRole accepts valid roles', () => {
    expect(normalizeRole('owner')).toBe('owner');
    expect(normalizeRole('admin')).toBe('admin');
    expect(normalizeRole('member')).toBe('member');
    expect(normalizeRole('viewer')).toBe('viewer');
  });

  it('normalizeRole rejects invalid roles', () => {
    expect(normalizeRole('editor')).toBeNull();
    expect(normalizeRole('')).toBeNull();
    expect(normalizeRole('unknown')).toBeNull();
  });

  it('verifyProjectRole accepts a valid role', async () => {
    const role = await verifyProjectRole(userId, projectId, async () => 'member');
    expect(role).toBe('member');
  });

  it('verifyProjectRole rejects a non-member', async () => {
    await expect(
      verifyProjectRole(userId, projectId, async () => null),
    ).rejects.toThrow('User is not a project member');
  });

  it('AuthorizationService.isEditableRole is true for owner/admin/member', () => {
    expect(AuthorizationService.isEditableRole('owner')).toBe(true);
    expect(AuthorizationService.isEditableRole('admin')).toBe(true);
    expect(AuthorizationService.isEditableRole('member')).toBe(true);
  });

  it('AuthorizationService.isEditableRole is false for viewer', () => {
    expect(AuthorizationService.isEditableRole('viewer')).toBe(false);
  });
});
