import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseMembersService } from './membersService';
import { supabase } from '@/lib/supabase';

vi.mock('@/lib/supabase', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase')>('@/lib/supabase');
  return {
    ...actual,
    supabase: {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'owner-1' } } }, error: null }),
      },
      rpc: vi.fn(),
      from: vi.fn(),
    },
  };
});

const PROJECT_ID = '22222222-2222-2222-2222-222222222222';
const USER_ID = '33333333-3333-3333-3333-333333333333';

const rpc = (supabase as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc;
const from = (supabase as unknown as { from: ReturnType<typeof vi.fn> }).from;

function mockProjectRow(row: unknown) {
  const query = {
    select: () => query,
    eq: () => query,
    limit: () => Promise.resolve({ data: [row], error: null }),
  };
  from.mockImplementation(() => query);
}

function mockEmptyProject() {
  const query = {
    select: () => query,
    eq: () => query,
    limit: () => Promise.resolve({ data: [], error: null }),
  };
  from.mockImplementation(() => query);
}

const MEMBER_ROWS = [
  {
    user_id: 'owner-1',
    role: 'owner',
    added_at: '2026-01-01T00:00:00Z',
    profiles: { display_name: 'Owner One' },
  },
  {
    user_id: USER_ID,
    role: 'member',
    added_at: '2026-01-02T00:00:00Z',
    profiles: { display_name: 'Member Two' },
  },
];

const OPEN_INVITATIONS = [
  {
    id: '66666666-6666-6666-6666-666666666666',
    email: 'reader@example.com',
    role: 'viewer',
    created_at: '2026-02-01T00:00:00Z',
    expires_at: '2026-03-01T00:00:00Z',
    accepted_at: null,
    revoked_at: null,
    token: '55555555-5555-5555-5555-555555555555',
  },
];

describe('membersService', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('maps an owner invitation to a token and keeps the role', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'ok',
        invitation_id: '44444444-4444-4444-4444-444444444444',
        token: '55555555-5555-5555-5555-555555555555',
        role: 'viewer',
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.invite(PROJECT_ID, 'viewer', 'reader@example.com');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.token).toBe('55555555-5555-5555-5555-555555555555');
    expect(rpc).toHaveBeenCalledWith('create_project_invitation', {
      p_project_id: PROJECT_ID,
      p_role: 'viewer',
      p_email: 'reader@example.com',
    });
  });

  it('returns the stored role and reused flag for an existing invitation', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'ok',
        invitation_id: '44444444-4444-4444-4444-444444444444',
        token: '55555555-5555-5555-5555-555555555555',
        role: 'viewer',
        reused: true,
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    // The form asked for admin, but the database stored viewer.
    const result = await service.invite(PROJECT_ID, 'admin', 'reader@example.com');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.role).toBe('viewer');
    expect(result.data.reused).toBe(true);
  });

  it('passes through the server admin-invitation message when an admin tries to invite an admin', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'not_allowed',
        message: 'Only the project owner can invite someone as an admin.',
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.invite(PROJECT_ID, 'admin');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_allowed');
    expect(result.error.message).toContain('invite someone as an admin');
  });

  it('fails when the stored role is missing from the response', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'ok',
        invitation_id: '44444444-4444-4444-4444-444444444444',
        token: '55555555-5555-5555-5555-555555555555',
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.invite(PROJECT_ID, 'member');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('request_failed');
  });

  it('maps a server-side not_allowed response to a not_allowed error', async () => {
    rpc.mockResolvedValue({ data: { status: 'not_allowed' }, error: null });

    const service = createSupabaseMembersService();
    const result = await service.invite(PROJECT_ID, 'member');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_allowed');
  });

  it('maps an invalid email to an invalid_input error with the server message', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'invalid_input',
        message: 'Enter a valid email address, or leave it empty for a link anyone can use.',
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.invite(PROJECT_ID, 'member', 'not-an-email');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('invalid_input');
    expect(result.error.message).toContain('valid email address');
  });

  it('maps a missing database function to a not_configured error', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.create_project_invitation(uuid,text,text)' },
    });

    const service = createSupabaseMembersService();
    const result = await service.invite(PROJECT_ID, 'member');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_configured');
  });

  it('maps a successful role change', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'ok',
        project_id: PROJECT_ID,
        user_id: USER_ID,
        role: 'viewer',
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.changeRole(PROJECT_ID, USER_ID, 'viewer');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.status).toBe('ok');
    expect(result.data.role).toBe('viewer');
    expect(rpc).toHaveBeenCalledWith('update_project_member', {
      p_project_id: PROJECT_ID,
      p_user_id: USER_ID,
      p_role: 'viewer',
    });
  });

  it('maps a failed role change to a not_allowed error', async () => {
    rpc.mockResolvedValue({
      data: {
        status: 'not_allowed',
        message: 'Only the project owner can grant the admin role.',
      },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.changeRole(PROJECT_ID, USER_ID, 'admin');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_allowed');
    expect(result.error.message).toContain('Only the project owner');
  });

  it('maps a successful removal', async () => {
    rpc.mockResolvedValue({
      data: { status: 'ok', project_id: PROJECT_ID, user_id: USER_ID },
      error: null,
    });

    const service = createSupabaseMembersService();
    const result = await service.removeMember(PROJECT_ID, USER_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(rpc).toHaveBeenCalledWith('remove_project_member', {
      p_project_id: PROJECT_ID,
      p_user_id: USER_ID,
    });
  });

  it('returns not_found for an invalid project id before calling the database', async () => {
    const service = createSupabaseMembersService();
    const result = await service.removeMember('not-a-uuid', USER_ID);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('returns a session_expired error when there is no signed-in user', async () => {
    const auth = (supabase as unknown as { auth: { getSession: () => Promise<unknown> } }).auth;
    const original = auth.getSession;
    auth.getSession = async () => ({ data: { session: null }, error: null });
    try {
      const service = createSupabaseMembersService();
      const result = await service.invite(PROJECT_ID, 'member');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('session_expired');
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      auth.getSession = original;
    }
  });

  it('loads members and open invitations from the project row', async () => {
    mockProjectRow({ id: PROJECT_ID, project_members: MEMBER_ROWS, project_invitations: OPEN_INVITATIONS });

    const service = createSupabaseMembersService();
    const result = await service.list(PROJECT_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.members.map((member) => member.name)).toEqual(['Owner One', 'Member Two']);
    expect(result.data.members[1].role).toBe('member');
    expect(result.data.members[1].addedAt).toBe('2026-01-02T00:00:00Z');
    expect(result.data.openInvitations).toHaveLength(1);
    expect(result.data.openInvitations[0].token).toBe('55555555-5555-5555-5555-555555555555');
    expect(result.data.openInvitations[0].role).toBe('viewer');
  });

  it('drops accepted and revoked invitations from the open list', async () => {
    mockProjectRow({
      id: PROJECT_ID,
      project_members: MEMBER_ROWS,
      project_invitations: [
        OPEN_INVITATIONS[0],
        {
          id: '77777777-7777-7777-7777-777777777777',
          email: 'done@example.com',
          role: 'member',
          created_at: '2026-02-01T00:00:00Z',
          expires_at: '2026-03-01T00:00:00Z',
          accepted_at: '2026-02-02T00:00:00Z',
          revoked_at: null,
          token: '88888888-8888-8888-8888-888888888888',
        },
        {
          id: '99999999-9999-9999-9999-999999999999',
          email: null,
          role: 'admin',
          created_at: '2026-02-01T00:00:00Z',
          expires_at: '2026-03-01T00:00:00Z',
          accepted_at: null,
          revoked_at: '2026-02-03T00:00:00Z',
          token: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        },
      ],
    });

    const service = createSupabaseMembersService();
    const result = await service.list(PROJECT_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.openInvitations).toHaveLength(1);
    expect(result.data.openInvitations[0].email).toBe('reader@example.com');
  });

  it('returns not_found when RLS hides the project', async () => {
    mockEmptyProject();

    const service = createSupabaseMembersService();
    const result = await service.list(PROJECT_ID);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
  });
});