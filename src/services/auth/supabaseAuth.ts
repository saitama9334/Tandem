import type { AuthError, User as AuthUser } from '@supabase/supabase-js';
import type { AsyncResult, ExperienceLevel, ServiceError, User, WorkMode } from '@/types/models';
import { isOAuthProviderEnabled, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';
import { normalizeHandle } from '@/lib/validation';
import { rememberOAuthNext, safeNextPath } from '@/lib/next';
import type {
  AuthChangeEvent,
  AuthService,
  OnboardingInput,
  ProfileInput,
  SignInInput,
  SignUpInput,
  SignUpResult,
} from './types';

/**
 * Supabase Auth adapter.
 *
 * Real accounts live in Supabase Auth (auth.users). Profile data lives in
 * public.profiles and is protected by Row Level Security: a user can read
 * their own row (and rows of people who share a project) and update only
 * their own row. Passwords never reach this code as stored data; they are
 * sent once to Supabase Auth over HTTPS.
 */

interface ProfileRow {
  id: string;
  display_name: string;
  username: string | null;
  bio: string;
  workspace_name: string | null;
  experience: ExperienceLevel | null;
  work_mode: WorkMode | null;
  onboarding_completed: boolean;
  onboarding_completed_at: string | null;
  created_at: string;
  updated_at: string;
}

const PROFILE_COLUMNS =
  'id, display_name, username, bio, workspace_name, experience, work_mode, onboarding_completed, onboarding_completed_at, created_at, updated_at';

function mapAuthError(error: AuthError | null): ServiceError {
  const code = error?.code ?? '';
  const status = error?.status ?? 0;
  const message = (error?.message ?? '').toLowerCase();

  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('load failed') ||
    status === 0
  ) {
    return { code: 'network', message: 'Could not reach the server. Check your connection and try again.' };
  }
  if (code === 'invalid_credentials') {
    return { code, message: 'Email or password is not correct.' };
  }
  if (code === 'email_not_confirmed') {
    return { code, message: 'Confirm your email address before you sign in. Check your inbox.' };
  }
  if (code === 'user_already_exists' || code === 'email_exists') {
    return { code, message: 'An account with this email already exists. Sign in instead.' };
  }
  if (code === 'email_address_invalid' || message.includes('is invalid')) {
    return { code, message: 'Enter a valid email address.' };
  }
  if (code === 'signup_disabled' || message.includes('signups not allowed')) {
    return { code, message: 'New sign-ups are turned off right now.' };
  }
  if (code === 'email_provider_disabled' || message.includes('email logins are disabled')) {
    return { code, message: 'Email sign-in is turned off right now. Use Google or try again later.' };
  }
  if (code === 'weak_password' || message.includes('password should be')) {
    return { code: 'weak_password', message: 'Use a strong password with at least 8 characters.' };
  }
  if (code === 'same_password') {
    return { code, message: 'Choose a password that is different from your current one.' };
  }
  if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' || status === 429) {
    return { code: 'rate_limited', message: 'Too many attempts. Wait a few minutes and try again.' };
  }
  if (code === 'session_expired' || code === 'refresh_token_not_found' || message.includes('jwt expired')) {
    return { code: 'session_expired', message: 'Your session has ended. Sign in again.' };
  }
  if (
    code === 'provider_is_not_enabled' ||
    message.includes('provider is not enabled') ||
    message.includes('unsupported provider')
  ) {
    return {
      code: 'provider_disabled',
      message: 'Google sign-in is not enabled yet. Turn on the Google provider in Supabase Authentication settings.',
    };
  }
  if (code === 'access_denied' || message.includes('access_denied')) {
    return { code: 'access_denied', message: 'Google sign-in was cancelled. No account was changed.' };
  }
  return { code: code || 'auth_error', message: 'Authentication failed. Try again in a moment.' };
}

function rowToUser(authUser: AuthUser, row: ProfileRow): User {
  return {
    id: row.id,
    name: row.display_name,
    email: authUser.email ?? '',
    handle: row.username ?? '',
    bio: row.bio ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    onboarding: {
      completed: row.onboarding_completed,
      completedAt: row.onboarding_completed_at ?? undefined,
      experience: row.experience ?? undefined,
      workMode: row.work_mode ?? undefined,
      workspaceName: row.workspace_name ?? undefined,
    },
  };
}

async function loadUser(authUser: AuthUser): Promise<AsyncResult<User>> {
  if (!supabase) return notConfigured();
  const { data, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', authUser.id)
    .maybeSingle();

  if (error) {
    return { ok: false, error: mapDataError(error, 'Your profile could not be loaded. Try again.') };
  }
  if (!data) {
    return serviceFail('profile_missing', 'Your profile could not be loaded. Sign out and sign in again.');
  }
  return serviceOk(rowToUser(authUser, data as ProfileRow));
}

async function writeProfile(userId: string, patch: Record<string, unknown>): Promise<AsyncResult<User>> {
  if (!supabase) return notConfigured();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) return { ok: false, error: mapAuthError(sessionError) };
  const authUser = sessionData.session?.user;
  if (!authUser) {
    return serviceFail('session_expired', 'Your session has ended. Sign in again.');
  }
  if (authUser.id !== userId) {
    return serviceFail('not_allowed', 'You can only change your own profile.');
  }
  if (Object.keys(patch).length === 0) return loadUser(authUser);

  const { data, error } = await supabase
    .from('profiles')
    .update(patch)
    .eq('id', userId)
    .select(PROFILE_COLUMNS)
    .single();

  if (error) {
    if (error.code === '23505') {
      return serviceFail('username_taken', 'That username is already taken. Choose another one.');
    }
    return { ok: false, error: mapDataError(error, 'Your changes could not be saved. Try again.') };
  }
  return serviceOk(rowToUser(authUser, data as ProfileRow));
}

export function createSupabaseAuth(): AuthService {
  return {
    adapterName: 'Supabase Auth',
    accountsEnabled: true,

    async getSession() {
      if (!supabase) return notConfigured();
      const { data, error } = await supabase.auth.getSession();
      if (error) return { ok: false, error: mapAuthError(error) };
      const authUser = data.session?.user;
      if (!authUser) return serviceOk(null);
      return loadUser(authUser);
    },

    async signUp(input: SignUpInput) {
      if (!supabase) return notConfigured();
      const { data, error } = await supabase.auth.signUp({
        email: input.email.trim().toLowerCase(),
        password: input.password,
        options: {
          data: { display_name: input.name.trim() },
          emailRedirectTo: `${window.location.origin}/signin`,
        },
      });
      if (error) return { ok: false, error: mapAuthError(error) };
      if (!data.user) {
        return serviceFail('signup_failed', 'The account could not be created. Try again.');
      }
      if (!data.session) {
        // Email confirmation is enabled on the project: no session yet.
        return serviceOk<SignUpResult>({ needsEmailConfirmation: true, user: null });
      }
      const user = await loadUser(data.user);
      if (!user.ok) return user;
      return serviceOk<SignUpResult>({ needsEmailConfirmation: false, user: user.data });
    },

    async signIn(input: SignInInput) {
      if (!supabase) return notConfigured();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: input.email.trim().toLowerCase(),
        password: input.password,
      });
      if (error) return { ok: false, error: mapAuthError(error) };
      if (!data.user) return serviceFail('signin_failed', 'Sign-in failed. Try again.');
      return loadUser(data.user);
    },

    async signInWithGoogle(nextPath?: string | null) {
      if (!supabase) return notConfigured();
      // Check the public auth settings first. When the Google provider is off,
      // the user stays on this page and sees a clear message instead of landing
      // on a raw provider error page.
      const providerEnabled = await isOAuthProviderEnabled('google');
      if (providerEnabled === false) {
        return serviceFail(
          'provider_disabled',
          'Google sign-in is not enabled yet. Turn on the Google provider in Supabase Authentication settings.',
        );
      }
      rememberOAuthNext(safeNextPath(nextPath));
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: { prompt: 'select_account' },
        },
      });
      if (error) return { ok: false, error: mapAuthError(error) };
      // The browser is leaving for Google. The result arrives at /auth/callback.
      return serviceOk(null);
    },

    async signOut() {
      if (!supabase) return notConfigured();
      const { error } = await supabase.auth.signOut();
      if (error && error.status !== 401 && error.status !== 404) {
        return { ok: false, error: mapAuthError(error) };
      }
      return serviceOk(null);
    },

    async requestPasswordReset(email: string) {
      if (!supabase) return notConfigured();
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) return { ok: false, error: mapAuthError(error) };
      return serviceOk(null);
    },

    async updatePassword(password: string) {
      if (!supabase) return notConfigured();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return { ok: false, error: mapAuthError(error) };
      return serviceOk(null);
    },

    async updateProfile(userId: string, input: ProfileInput) {
      const patch: Record<string, unknown> = {};
      if (input.name !== undefined) patch.display_name = input.name.trim();
      if (input.handle !== undefined) patch.username = normalizeHandle(input.handle);
      if (input.bio !== undefined) patch.bio = input.bio.trim();
      if (input.workspaceName !== undefined) patch.workspace_name = input.workspaceName.trim();
      if (input.experience !== undefined) patch.experience = input.experience;
      return writeProfile(userId, patch);
    },

    async completeOnboarding(userId: string, input: OnboardingInput) {
      const patch: Record<string, unknown> = {
        onboarding_completed: true,
        onboarding_completed_at: new Date().toISOString(),
      };
      if (input.experience !== undefined) patch.experience = input.experience;
      if (input.workMode !== undefined) patch.work_mode = input.workMode;
      if (input.workspaceName !== undefined) patch.workspace_name = input.workspaceName.trim();
      return writeProfile(userId, patch);
    },

    onAuthChange(listener: (event: AuthChangeEvent) => void) {
      if (!supabase) return () => undefined;
      const client = supabase;
      const { data } = client.auth.onAuthStateChange((event) => {
        const map: Record<string, AuthChangeEvent | undefined> = {
          SIGNED_IN: 'signed_in',
          SIGNED_OUT: 'signed_out',
          PASSWORD_RECOVERY: 'password_recovery',
          TOKEN_REFRESHED: 'token_refreshed',
        };
        const mapped = map[event];
        if (!mapped) return;
        // Run outside the auth callback so Supabase calls inside listeners
        // do not wait on the auth lock.
        setTimeout(() => listener(mapped), 0);
      });
      return () => data.subscription.unsubscribe();
    },
  };
}
