import type { AsyncResult, ExperienceLevel, OnboardingState, User } from '@/types/models';

export interface SignUpInput {
  name: string;
  email: string;
  password: string;
}

export interface SignInInput {
  email: string;
  password: string;
}

/**
 * Profile update. Only the fields that are present are written.
 * The database enforces which columns the signed-in user may change.
 */
export interface ProfileInput {
  name?: string;
  handle?: string;
  bio?: string;
  workspaceName?: string;
  /** null clears the stored value. */
  experience?: ExperienceLevel | null;
}

export interface OnboardingInput {
  experience?: ExperienceLevel;
  workMode?: OnboardingState['workMode'];
  workspaceName?: string;
}

export interface SignUpResult {
  /** True when the provider requires email confirmation before sign-in. */
  needsEmailConfirmation: boolean;
  user: User | null;
}

export type AuthChangeEvent = 'signed_in' | 'signed_out' | 'password_recovery' | 'token_refreshed';

/**
 * Auth boundary. Pages and guards use this interface through AuthProvider.
 * The active implementation talks to Supabase Auth; the frontend never
 * treats a local value as proof of identity.
 */
export interface AuthService {
  readonly adapterName: string;
  /** True when real accounts can be created and signed in. */
  readonly accountsEnabled: boolean;

  getSession(): Promise<AsyncResult<User | null>>;
  signUp(input: SignUpInput): Promise<AsyncResult<SignUpResult>>;
  signIn(input: SignInInput): Promise<AsyncResult<User>>;
  /** Start Google sign-in. On success the browser redirects to Google, then back to /auth/callback. */
  signInWithGoogle(nextPath?: string | null): Promise<AsyncResult<null>>;
  signOut(): Promise<AsyncResult<null>>;

  /** Ask the provider to email a password reset link. */
  requestPasswordReset(email: string): Promise<AsyncResult<null>>;
  /** Set a new password for the current (recovery) session. */
  updatePassword(password: string): Promise<AsyncResult<null>>;

  updateProfile(userId: string, input: ProfileInput): Promise<AsyncResult<User>>;
  completeOnboarding(userId: string, input: OnboardingInput): Promise<AsyncResult<User>>;

  /** Subscribe to session changes (sign-in, sign-out, token refresh, recovery). */
  onAuthChange(listener: (event: AuthChangeEvent) => void): () => void;
}
