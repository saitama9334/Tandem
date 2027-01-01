import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AsyncResult, ServiceError } from '@/types/models';

/**
 * Single Supabase client for the app.
 *
 * Only the public project URL and the anon key are read here. They come from
 * VITE_ variables, which are visible in the browser by design. All access
 * control lives in PostgreSQL Row Level Security and database functions, not
 * in these values.
 */

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

export const isBackendConfigured = Boolean(url && anonKey);

export const supabase: SupabaseClient | null = isBackendConfigured
  ? createClient(url as string, anonKey as string, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    })
  : null;

export const NOT_CONFIGURED: ServiceError = {
  code: 'not_configured',
  message:
    'The backend is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.local and restart the dev server.',
};

export function notConfigured<T>(): AsyncResult<T> {
  return { ok: false, error: NOT_CONFIGURED };
}

export function serviceFail<T>(code: string, message: string): AsyncResult<T> {
  return { ok: false, error: { code, message } };
}

export function serviceOk<T>(data: T): AsyncResult<T> {
  return { ok: true, data };
}

/** Turn a Supabase/PostgREST error into a user-facing service error. */
export function mapDataError(error: { code?: string; message?: string } | null, fallback: string): ServiceError {
  const code = error?.code ?? '';
  const message = (error?.message ?? '').toLowerCase();

  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('load failed') ||
    code === 'PGRST000' ||
    code === 'PGRST001'
  ) {
    return { code: 'network', message: 'Could not reach the server. Check your connection and try again.' };
  }
  if (code === 'PGRST301' || code === 'PGRST303' || message.includes('jwt expired')) {
    return { code: 'session_expired', message: 'Your session has ended. Sign in again.' };
  }
  if (code === '42501' || message.includes('row-level security')) {
    return { code: 'not_allowed', message: 'You do not have access to this. Ask the project owner for access.' };
  }
  if (
    code === '42P01' ||
    code === 'PGRST205' ||
    message.includes('does not exist') ||
    message.includes('relation') ||
    message.includes('schema cache') ||
    message.includes('could not find the table')
  ) {
    return {
      code: 'not_configured',
      message: 'The database is missing required tables. Apply supabase/schema.sql to your Supabase project and try again.',
    };
  }
  if (code === '23505') {
    return { code: 'conflict', message: 'That value is already in use.' };
  }
  if (code === '22P02') {
    return { code: 'not_found', message: 'This item could not be found.' };
  }
  return { code: code || 'request_failed', message: fallback };
}

/**
 * Ask Supabase Auth which external providers are turned on. The settings
 * endpoint is public, so this works before any sign-in. Returns null when
 * the check itself fails (for example, offline).
 */
export async function isOAuthProviderEnabled(provider: 'google'): Promise<boolean | null> {
  if (!url || !anonKey) return null;
  try {
    const response = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: anonKey } });
    if (!response.ok) return null;
    const data = (await response.json()) as { external?: Record<string, boolean> };
    return Boolean(data.external?.[provider]);
  } catch {
    return null;
  }
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
