import { isUuid } from '@/lib/supabase';

/**
 * Accept only internal paths as a post-sign-in destination.
 * Blocks external URLs, protocol-relative URLs and the auth pages themselves.
 */
export function safeNextPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const path = value.trim();
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return null;
  if (/^\/(signin|signup|forgot-password|reset-password)(\?|$)/.test(path)) return null;
  return path;
}

/** Build an invitation path from a raw token param. Returns null for a malformed token. */
export function invitePathFromToken(token: string | null | undefined): string | null {
  if (!token || !isUuid(token)) return null;
  return `/invite/${token}`;
}

const OAUTH_NEXT_KEY = 'tandem.oauth.next';

/** Remember the page to open after Google sign-in. The browser leaves the app during the redirect. */
export function rememberOAuthNext(path: string | null): void {
  try {
    if (path) window.sessionStorage.setItem(OAUTH_NEXT_KEY, path);
    else window.sessionStorage.removeItem(OAUTH_NEXT_KEY);
  } catch {
    // Session storage can be blocked. The user then lands on the default page.
  }
}

/** Read the remembered page without removing it (safe for repeated renders). */
export function readOAuthNext(): string | null {
  try {
    return safeNextPath(window.sessionStorage.getItem(OAUTH_NEXT_KEY));
  } catch {
    return null;
  }
}

export function clearOAuthNext(): void {
  try {
    window.sessionStorage.removeItem(OAUTH_NEXT_KEY);
  } catch {
    // Nothing to clear.
  }
}
