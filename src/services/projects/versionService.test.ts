import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseVersionService } from './versionService';
import { supabase } from '@/lib/supabase';

vi.mock('@/lib/supabase', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase')>('@/lib/supabase');
  return {
    ...actual,
    supabase: {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null }),
      },
      rpc: vi.fn(),
      from: vi.fn(),
    },
  };
});

const PROJECT_ID = '22222222-2222-2222-2222-222222222222';
const VERSION_ID = '44444444-4444-4444-4444-444444444444';

const rpc = (supabase as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc;
const from = (supabase as unknown as { from: ReturnType<typeof vi.fn> }).from;

function chain(result: { data: unknown; error: unknown }) {
  const obj: Record<string, unknown> = {};
  const methods = ['select', 'eq', 'in', 'order', 'range', 'limit'];
  for (const method of methods) {
    obj[method] = vi.fn(() => obj);
  }
  obj.then = (resolve: (value: unknown) => void) => resolve(result);
  return obj;
}

beforeEach(() => {
  rpc.mockReset();
  from.mockReset();
});

describe('versionService list', () => {
  it('loads a page of versions and counts files', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'project_versions') {
        return chain({
          data: [
            {
              id: VERSION_ID,
              project_id: PROJECT_ID,
              version_type: 'named',
              title: 'Release',
              description: 'Notes',
              created_by: 'user-1',
              scope: 'project',
              target_file_id: null,
              parent_version_id: null,
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          error: null,
        });
      }
      if (table === 'profiles') {
        return chain({ data: [{ id: 'user-1', display_name: 'Ada' }], error: null });
      }
      if (table === 'project_version_files') {
        return chain({ data: [{ version_id: VERSION_ID }], error: null });
      }
      return chain({ data: [], error: null });
    });

    const service = createSupabaseVersionService();
    const result = await service.list(PROJECT_ID, { filter: 'all', limit: 1, offset: 0 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.versions).toHaveLength(1);
    expect(result.data.versions[0]?.title).toBe('Release');
    expect(result.data.versions[0]?.createdByName).toBe('Ada');
    expect(result.data.versions[0]?.fileCount).toBe(1);
    expect(result.data.hasMore).toBe(false);
  });

  it('reports an error when versions cannot be loaded', async () => {
    from.mockImplementation(() => chain({ data: null, error: { message: 'boom', code: 'PGRST301' } }));
    const service = createSupabaseVersionService();
    const result = await service.list(PROJECT_ID);
    expect(result.ok).toBe(false);
  });

  it('returns an empty page for a non-uuid project', async () => {
    const service = createSupabaseVersionService();
    const result = await service.list('not-a-uuid');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.versions).toHaveLength(0);
    expect(result.data.hasMore).toBe(false);
  });
});

describe('versionService get', () => {
  it('loads version details and file metadata', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'project_versions') {
        return chain({
          data: [
            {
              id: VERSION_ID,
              project_id: PROJECT_ID,
              version_type: 'named',
              title: 'Release',
              description: 'Notes',
              created_by: 'user-1',
              scope: 'file',
              target_file_id: '55555555-5555-5555-5555-555555555555',
              parent_version_id: null,
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          error: null,
        });
      }
      if (table === 'profiles') {
        return chain({ data: [{ id: 'user-1', display_name: 'Ada' }], error: null });
      }
      if (table === 'project_version_files') {
        return chain({
          data: [
            {
              id: 'file-row-1',
              version_id: VERSION_ID,
              file_id: '55555555-5555-5555-5555-555555555555',
              path: 'src/app.ts',
              language: 'TypeScript',
              content_sha256: 'abc123',
              byte_size: 42,
              is_collaborative: true,
              collaborative_snapshot_id: null,
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          error: null,
        });
      }
      return chain({ data: [], error: null });
    });

    const service = createSupabaseVersionService();
    const result = await service.get(VERSION_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.title).toBe('Release');
    expect(result.data.scope).toBe('file');
    expect(result.data.fileCount).toBe(1);
    expect(result.data.files[0]?.path).toBe('src/app.ts');
    expect(result.data.files[0]?.contentSha256).toBe('abc123');
  });
});

describe('versionService getFileContent', () => {
  it('loads file content from a version', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'project_version_files') {
        return chain({
          data: [
            {
              version_id: VERSION_ID,
              path: 'src/app.ts',
              language: 'TypeScript',
              content: 'export const x = 1;',
              byte_size: 20,
              content_sha256: 'abc123',
              is_collaborative: false,
            },
          ],
          error: null,
        });
      }
      return chain({ data: [], error: null });
    });
    const service = createSupabaseVersionService();
    const result = await service.getFileContent(VERSION_ID, 'src/app.ts');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data?.content).toBe('export const x = 1;');
    expect(result.data?.contentSha256).toBe('abc123');
  });

  it('returns null when the file is missing', async () => {
    from.mockImplementation(() => chain({ data: [], error: null }));
    const service = createSupabaseVersionService();
    const result = await service.getFileContent(VERSION_ID, 'missing.ts');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toBeNull();
  });
});

describe('versionService restoreFile', () => {
  it('calls restore_project_file RPC', async () => {
    rpc.mockResolvedValue({ data: { status: 'ok', revision: 3, safety_version_id: 'sv-1' }, error: null });
    const service = createSupabaseVersionService();
    const result = await service.restoreFile(VERSION_ID, 'src/app.ts', 2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.revision).toBe(3);
    expect(rpc).toHaveBeenCalledWith('restore_project_file', {
      p_version_id: VERSION_ID,
      p_file_path: 'src/app.ts',
      p_expected_revision: 2,
    });
  });

  it('reports permission errors', async () => {
    rpc.mockResolvedValue({ data: { status: 'not_allowed' }, error: null });
    const service = createSupabaseVersionService();
    const result = await service.restoreFile(VERSION_ID, 'src/app.ts', null);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_allowed');
  });
});

describe('versionService restoreProject', () => {
  it('calls restore_project RPC', async () => {
    rpc.mockResolvedValue({ data: { status: 'ok', restored: 2, added: 1, deleted: 0, safety_version_id: 'sv-2' }, error: null });
    const service = createSupabaseVersionService();
    const result = await service.restoreProject(VERSION_ID, null);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.restored).toBe(2);
    expect(rpc).toHaveBeenCalledWith('restore_project', {
      p_version_id: VERSION_ID,
      p_expected_updated_at: null,
    });
  });
});

describe('versionService updateMetadata', () => {
  it('renames a named version', async () => {
    rpc.mockResolvedValue({ data: { status: 'ok' }, error: null });
    const service = createSupabaseVersionService();
    const result = await service.updateMetadata(VERSION_ID, 'New title', 'New description');
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith('update_project_named_version', {
      p_version_id: VERSION_ID,
      p_title: 'New title',
      p_description: 'New description',
    });
  });

  it('reports permission errors', async () => {
    rpc.mockResolvedValue({ data: { status: 'not_allowed' }, error: null });
    const service = createSupabaseVersionService();
    const result = await service.updateMetadata(VERSION_ID, 'New title', '');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_allowed');
  });

  it('does not call the database without a session', async () => {
    const auth = (supabase as unknown as { auth: { getSession: () => Promise<unknown> } }).auth;
    const original = auth.getSession;
    auth.getSession = async () => ({ data: { session: null }, error: null });
    try {
      const service = createSupabaseVersionService();
      const result = await service.updateMetadata(VERSION_ID, 'New title', '');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('session_expired');
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      auth.getSession = original;
    }
  });
});
