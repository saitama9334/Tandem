import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AsyncResult, User } from '@/types/models';
import { authService } from '@/services/auth';
import type {
  OnboardingInput,
  ProfileInput,
  SignInInput,
  SignUpInput,
  SignUpResult,
} from '@/services/auth/types';

type SessionStatus = 'loading' | 'ready';

interface AuthContextValue {
  status: SessionStatus;
  user: User | null;
  accountsEnabled: boolean;
  /** True when the session ended outside a normal sign-out (expiry or revocation). */
  sessionExpired: boolean;
  signIn: (input: SignInInput) => Promise<AsyncResult<User>>;
  signUp: (input: SignUpInput) => Promise<AsyncResult<SignUpResult>>;
  signInWithGoogle: (nextPath?: string | null) => Promise<AsyncResult<null>>;
  signOut: () => Promise<AsyncResult<null>>;
  requestPasswordReset: (email: string) => Promise<AsyncResult<null>>;
  updatePassword: (password: string) => Promise<AsyncResult<null>>;
  updateProfile: (input: ProfileInput) => Promise<AsyncResult<User>>;
  completeOnboarding: (input: OnboardingInput) => Promise<AsyncResult<User>>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const manualSignOut = useRef(false);

  const refresh = useCallback(async () => {
    const result = await authService.getSession();
    if (result.ok) {
      setUser(result.data);
      if (result.data) setSessionExpired(false);
    } else if (result.error.code === 'session_expired') {
      setUser(null);
      setSessionExpired(true);
    }
  }, []);

  useEffect(() => {
    let active = true;

    authService
      .getSession()
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          setUser(result.data);
        } else {
          setUser(null);
          if (result.error.code === 'session_expired') setSessionExpired(true);
        }
        setStatus('ready');
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setStatus('ready');
      });

    const unsubscribe = authService.onAuthChange((event) => {
      if (!active) return;
      if (event === 'signed_out') {
        setUser(null);
        if (!manualSignOut.current) setSessionExpired(true);
        return;
      }
      // signed_in, token_refreshed, password_recovery: reload the profile.
      void refresh();
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [refresh]);

  const signIn = useCallback(async (input: SignInInput) => {
    const result = await authService.signIn(input);
    if (result.ok) {
      manualSignOut.current = false;
      setSessionExpired(false);
      setUser(result.data);
    }
    return result;
  }, []);

  const signUp = useCallback(async (input: SignUpInput) => {
    const result = await authService.signUp(input);
    if (result.ok && result.data.user) {
      manualSignOut.current = false;
      setSessionExpired(false);
      setUser(result.data.user);
    }
    return result;
  }, []);

  const signInWithGoogle = useCallback(async (nextPath?: string | null) => {
    const result = await authService.signInWithGoogle(nextPath);
    if (!result.ok) return result;
    return result;
  }, []);

  const signOut = useCallback(async () => {
    manualSignOut.current = true;
    const result = await authService.signOut();
    setUser(null);
    setSessionExpired(false);
    // Let the provider's SIGNED_OUT event pass before clearing the flag.
    window.setTimeout(() => {
      manualSignOut.current = false;
    }, 1500);
    return result;
  }, []);

  const requestPasswordReset = useCallback((email: string) => authService.requestPasswordReset(email), []);

  const updatePassword = useCallback((password: string) => authService.updatePassword(password), []);

  const updateProfile = useCallback(
    async (input: ProfileInput) => {
      if (!user) return { ok: false, error: { code: 'session_expired', message: 'Your session has ended. Sign in again.' } } as const;
      const result = await authService.updateProfile(user.id, input);
      if (result.ok) setUser(result.data);
      return result;
    },
    [user],
  );

  const completeOnboarding = useCallback(
    async (input: OnboardingInput) => {
      if (!user) return { ok: false, error: { code: 'session_expired', message: 'Your session has ended. Sign in again.' } } as const;
      const result = await authService.completeOnboarding(user.id, input);
      if (result.ok) setUser(result.data);
      return result;
    },
    [user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      accountsEnabled: authService.accountsEnabled,
      sessionExpired,
      signIn,
      signUp,
      signInWithGoogle,
      signOut,
      requestPasswordReset,
      updatePassword,
      updateProfile,
      completeOnboarding,
    }),
    [
      status,
      user,
      sessionExpired,
      signIn,
      signUp,
      signInWithGoogle,
      signOut,
      requestPasswordReset,
      updatePassword,
      updateProfile,
      completeOnboarding,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}
