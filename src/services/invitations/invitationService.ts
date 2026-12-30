import type { AsyncResult, InvitationStatus } from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceOk, supabase } from '@/lib/supabase';

export interface InvitationCheck {
  status: InvitationStatus;
  projectId?: string;
  projectName?: string;
  /** Present when the invitation is limited to one email address. */
  email?: string;
}

interface InvitationRpcResult {
  status?: string;
  project_id?: string;
  project_name?: string;
  email?: string;
}

const STATUSES: InvitationStatus[] = [
  'valid',
  'accepted',
  'already_member',
  'member',
  'expired',
  'revoked',
  'used',
  'email_mismatch',
  'not_found',
  'unauthenticated',
];

function mapRpc(data: InvitationRpcResult | null): InvitationCheck {
  const raw = data?.status ?? 'not_found';
  const status: InvitationStatus = (STATUSES as string[]).includes(raw) ? (raw as InvitationStatus) : 'not_found';
  return {
    status,
    projectId: data?.project_id,
    projectName: data?.project_name,
    email: data?.email,
  };
}

/**
 * Invitation boundary.
 *
 * The client sends only the token. Expiry, revocation, reuse and email
 * checks run inside PostgreSQL functions; the response is the server's
 * verdict, not a frontend decision.
 */
export interface InvitationService {
  preview(token: string): Promise<AsyncResult<InvitationCheck>>;
  accept(token: string): Promise<AsyncResult<InvitationCheck>>;
}

export function createSupabaseInvitationService(): InvitationService {
  return {
    async preview(token) {
      if (!supabase) return notConfigured();
      if (!isUuid(token)) return serviceOk({ status: 'not_found' });
      const { data, error } = await supabase.rpc('get_project_invitation', { p_token: token });
      if (error) {
        return { ok: false, error: mapDataError(error, 'The invitation could not be checked. Try again.') };
      }
      return serviceOk(mapRpc(data as InvitationRpcResult | null));
    },

    async accept(token) {
      if (!supabase) return notConfigured();
      if (!isUuid(token)) return serviceOk({ status: 'not_found' });
      const { data, error } = await supabase.rpc('accept_project_invitation', { p_token: token });
      if (error) {
        return { ok: false, error: mapDataError(error, 'The invitation could not be accepted. Try again.') };
      }
      return serviceOk(mapRpc(data as InvitationRpcResult | null));
    },
  };
}
