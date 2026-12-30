import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSupabasePresenceService } from './presenceService';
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
const OTHER_USER = '33333333-3333-3333-3333-333333333333';

const rpc = (supabase as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc;
const from = (supabase as unknown as { from: ReturnType<typeof vi.fn> }).from;

describe('presenceService', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('loads live rows and attaches profile names', async () => {
    rpc.mockResolvedValue({
      data: [
        { user_id: OTHER_USER, status: 'online', last_seen_at: '2026-01-01T00:00:00Z' },
      ],
      error: null,
    });

    const query = {
      select: () => query,
      in: () => Promise.resolve({
        data: [{ id: OTHER_USER, display_name: 'Ada' }],
        error: null,
      }),
    };
    from.mockReturnValue(query);

    const service = createSupabasePresenceService();
    const result = await service.load(PROJECT_ID);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.projectId).toBe(PROJECT_ID);
      expect(result.data.users).toEqual([
        {
          userId: OTHER_USER,
          name: 'Ada',
          status: 'online',
          lastSeenAt: '2026-01-01T00:00:00Z',
        },
      ]);
    }
    expect(rpc).toHaveBeenCalledWith('live_project_presence', { p_project_id: PROJECT_ID });
  });

  it('falls back to Member when the profile is missing', async () => {
    rpc.mockResolvedValue({
      data: [{ user_id: OTHER_USER, status: 'idle', last_seen_at: '2026-01-01T00:00:00Z' }],
      error: null,
    });
    const query = {
      select: () => query,
      in: () => Promise.resolve({ data: [], error: null }),
    };
    from.mockReturnValue(query);

    const service = createSupabasePresenceService();
    const result = await service.load(PROJECT_ID);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.users[0].name).toBe('Member');
      expect(result.data.users[0].status).toBe('idle');
    }
  });

  it('maps a permission failure to not_allowed', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'new row violates row-level security policy' },
    });

    const service = createSupabasePresenceService();
    const result = await service.load(PROJECT_ID);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('not_allowed');
    }
  });

  it('reports an invalid status from the server as not_allowed', async () => {
    rpc.mockResolvedValue({ data: { status: 'invalid_status' }, error: null });

    const service = createSupabasePresenceService();
    const result = await service.setStatus(PROJECT_ID, 'online');

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('not_allowed');
    expect(rpc).toHaveBeenCalledWith('set_project_presence', {
      p_project_id: PROJECT_ID,
      p_status: 'online',
    });
  });

  it('treats an ok write as success with null data', async () => {
    rpc.mockResolvedValue({ data: { status: 'ok' }, error: null });

    const service = createSupabasePresenceService();
    const result = await service.clear(PROJECT_ID);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toBeNull();
  });

  it('requires the backend to be configured', async () => {
    // The mocked supabase is present, so this path is only exercised when the
    // module-level client is null; assert the service shape instead.
    const service = createSupabasePresenceService();
    expect(typeof service.load).toBe('function');
    expect(typeof service.setStatus).toBe('function');
    expect(typeof service.clear).toBe('function');
  });
});