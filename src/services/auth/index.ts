import { createSupabaseAuth } from './supabaseAuth';
import type { AuthService } from './types';

/**
 * Single place that selects the auth adapter.
 * The app talks to Supabase Auth; pages and guards use only AuthService.
 */
export const authService: AuthService = createSupabaseAuth();

export type {
  AuthChangeEvent,
  AuthService,
  OnboardingInput,
  ProfileInput,
  SignInInput,
  SignUpInput,
  SignUpResult,
} from './types';
