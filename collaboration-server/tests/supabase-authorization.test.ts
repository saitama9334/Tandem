import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { createAuth, type VerifiedJwt } from '../src/auth.js';
import { AuthorizationService } from '../src/authorization.js';
import { SupabaseAuthorizationDataSource } from '../src/supabase-data.js';

/**
 * These tests use a local HTTP server that imitates the small part of the
 * Supabase PostgREST API the data source uses. They verify request shape,
 * header propagation, RLS-style filtering behavior and fail-closed handling.
 * They are not live Supabase integration tests.
 */
describe('Supabase-backed authorization data source (mock PostgREST)', () => {
  const supabaseUrl = 'https://example.supabase.co';
  const anonKey = 'public-anon-key';
  const accessToken = 'user-access-token';

  const userId = '11111111-1111-4111-8111-111111111111';
  const otherUserId = '22222222-2222-4222-8222-222222222222';
  const projectId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const otherProjectId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const fileId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const otherFileId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  let server: http.Server;
  let baseUrl: string;
  let profiles: Set<string>;
  let members: Map<string, string>;
  let files: Map<string, string>;
  let failRequests: boolean;
  let lastApikey: string | undefined;
  let lastAuthorization: string | undefined;

  beforeEach(async () => {
    profiles = new Set([userId]);
    members = new Map([[`${projectId}:${userId}`, 'member']]);
    files = new Map([[fileId, projectId]]);
    failRequests = false;

    server = http.createServer((req, res) => {
      lastApikey = req.headers.apikey as string | undefined;
      lastAuthorization = req.headers.authorization as string | undefined;
      const url = new URL(req.url ?? '/', 'http://localhost');

      if (failRequests) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'unavailable' }));
        return;
      }

      if (lastApikey !== anonKey || lastAuthorization !== `Bearer ${accessToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'unauthorized' }));
        return;
      }

      const table = url.pathname.replace('/rest/v1/', '');
      const eq = (name: string) => url.searchParams.get(name)?.replace(/^eq\./, '');
      let rows: unknown[] = [];

      if (table === 'profiles') {
        const id = eq('id');
        if (id && profiles.has(id)) rows = [{ id }];
      } else if (table === 'project_members') {
        const pid = eq('project_id');
        const uid = eq('user_id');
        const role = pid && uid ? members.get(`${pid}:${uid}`) : undefined;
        if (role) rows = [{ role }];
      } else if (table === 'project_files') {
        const id = eq('id');
        const pid = eq('project_id');
        if (id && pid && files.get(id) === pid) rows = [{ id }];
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function service(): Promise<AuthorizationService> {
    const auth = await createAuth({ supabaseUrl });
    const dataSource = new SupabaseAuthorizationDataSource({
      // The mock server stands in for "${supabaseUrl}/rest/v1".
      supabaseUrl: baseUrl,
      supabaseAnonKey: anonKey,
    });
    return new AuthorizationService({
      auth,
      getProjectRole: dataSource.getProjectRole,
      verifyFile: dataSource.verifyFile,
    });
  }

  function jwt(sub: string): VerifiedJwt {
    return {
      userId: sub,
      issuer: `${supabaseUrl}/auth/v1`,
      audience: 'authenticated',
      subject: sub,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };
  }

  it('allows owner, admin and member to edit', async () => {
    const authorization = await service();
    for (const role of ['owner', 'admin', 'member']) {
      members.set(`${projectId}:${userId}`, role);
      const result = await authorization.authorize(jwt(userId), projectId, fileId, 'read-write', accessToken);
      expect(result.role).toBe(role);
      expect(result.editable).toBe(true);
    }
    expect(lastApikey).toBe(anonKey);
    expect(lastAuthorization).toBe(`Bearer ${accessToken}`);
  });

  it('treats a viewer as read-only', async () => {
    members.set(`${projectId}:${userId}`, 'viewer');
    const authorization = await service();
    const readOnly = await authorization.authorize(jwt(userId), projectId, fileId, 'read-only', accessToken);
    expect(readOnly.role).toBe('viewer');
    expect(readOnly.editable).toBe(false);

    const requestedEdit = await authorization.authorize(jwt(userId), projectId, fileId, 'read-write', accessToken);
    expect(requestedEdit.editable).toBe(false);
  });

  it('rejects a non-member', async () => {
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(otherUserId), projectId, fileId, 'read-write', accessToken),
    ).rejects.toThrow('User is not a project member');
  });

  it('rejects a user with no profile row', async () => {
    profiles.delete(userId);
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(userId), projectId, fileId, 'read-write', accessToken),
    ).rejects.toThrow('User is not a project member');
  });

  it('rejects a file that belongs to another project', async () => {
    members.set(`${projectId}:${userId}`, 'member');
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(userId), projectId, otherFileId, 'read-write', accessToken),
    ).rejects.toThrow('File not accessible');
  });

  it('rejects when the file exists only in a different project than the requested one', async () => {
    files.set(fileId, otherProjectId);
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(userId), projectId, fileId, 'read-write', accessToken),
    ).rejects.toThrow('File not accessible');
  });

  it('fails closed when the lookup request fails', async () => {
    failRequests = true;
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(userId), projectId, fileId, 'read-write', accessToken),
    ).rejects.toThrow('Authorization lookup failed');
  });

  it('fails closed when no access token is passed', async () => {
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(userId), projectId, fileId, 'read-write'),
    ).rejects.toThrow('no access token');
  });

  it('rejects malformed ids without making a request', async () => {
    const authorization = await service();
    await expect(
      authorization.authorize(jwt(userId), 'not-a-uuid', fileId, 'read-write', accessToken),
    ).rejects.toThrow('User is not a project member');
    await expect(
      authorization.authorize(jwt(userId), projectId, "x' or 1=1--", 'read-write', accessToken),
    ).rejects.toThrow('File not accessible');
  });
});
