import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createSupabaseFileService } from './fileService';
import { supabase } from '@/lib/supabase';

vi.mock('@/lib/supabase', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase')>('@/lib/supabase');
  return {
    ...actual,
    supabase: {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'test-user' } } }, error: null }),
      },
      rpc: vi.fn(),
    },
  };
});

const FILE_ID = '11111111-1111-1111-1111-111111111111';
const PROJECT_ID = '22222222-2222-2222-2222-222222222222';

describe('fileService', () => {
  const rpc = (supabase as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc;

  beforeEach(() => {
    rpc.mockReset();
  });

  it('maps a genuine server revision conflict to a conflict outcome', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'conflict',
        current_revision: 7,
        current_content: 'server text',
        current_updated_at: '2026-01-02T00:00:00Z',
      },
      error: null,
    });

    const service = createSupabaseFileService();
    const result = await service.saveFile(FILE_ID, 'my text', 3);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({
        kind: 'conflict',
        currentRevision: 7,
        currentContent: 'server text',
        currentUpdatedAt: '2026-01-02T00:00:00Z',
      });
    }
    expect(rpc).toHaveBeenCalledWith('save_file', {
      p_file_id: FILE_ID,
      p_content: 'my text',
      p_expected_revision: 3,
    });
  });

  it('keeps an ordinary name/path conflict as an error', async () => {
    rpc.mockResolvedValue({
      data: { status: 'exists' },
      error: null,
    });

    const service = createSupabaseFileService();
    const result = await service.createFile(PROJECT_ID, 'dup.ts', '');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('conflict');
      expect(result.error.message).toContain('already exists');
    }
  });

  it('reports a successful save with the new revision', async () => {
    rpc.mockResolvedValue({
      data: { status: 'ok', revision: 4, updated_at: '2026-01-02T00:00:00Z' },
      error: null,
    });

    const service = createSupabaseFileService();
    const result = await service.saveFile(FILE_ID, 'saved text', 3);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({ kind: 'saved', revision: 4, updatedAt: '2026-01-02T00:00:00Z' });
    }
  });
});