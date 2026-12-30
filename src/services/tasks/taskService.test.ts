import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseTaskService } from './taskService';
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
const TASK_ID = '44444444-4444-4444-4444-444444444444';

const rpc = (supabase as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc;

describe('taskService claim and release', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('claims a task through claim_task', async () => {
    rpc.mockResolvedValue({ data: { status: 'ok' }, error: null });
    const service = createSupabaseTaskService();
    const result = await service.claim(TASK_ID, PROJECT_ID);
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith('claim_task', { p_task_id: TASK_ID });
  });

  it('reports an already assigned task', async () => {
    rpc.mockResolvedValue({ data: { status: 'already_assigned' }, error: null });
    const service = createSupabaseTaskService();
    const result = await service.claim(TASK_ID, PROJECT_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('already_assigned');
  });

  it('releases a task through release_task', async () => {
    rpc.mockResolvedValue({ data: { status: 'ok' }, error: null });
    const service = createSupabaseTaskService();
    const result = await service.release(TASK_ID, PROJECT_ID);
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith('release_task', { p_task_id: TASK_ID });
  });

  it('reports a release that is not allowed', async () => {
    rpc.mockResolvedValue({ data: { status: 'not_allowed' }, error: null });
    const service = createSupabaseTaskService();
    const result = await service.release(TASK_ID, PROJECT_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_allowed');
  });

  it('does not call the database without a session', async () => {
    const auth = (supabase as unknown as { auth: { getSession: () => Promise<unknown> } }).auth;
    const original = auth.getSession;
    auth.getSession = async () => ({ data: { session: null }, error: null });
    try {
      const service = createSupabaseTaskService();
      const result = await service.claim(TASK_ID, PROJECT_ID);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('session_expired');
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      auth.getSession = original;
    }
  });
});