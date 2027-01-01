/**
 * Secure remote credential boundary for Phase 12.4 push.
 *
 * Credentials are never stored by Tandem in plaintext and are never sent to
 * the browser. A provider supplies credentials for one push operation only.
 * The default provider returns null, which makes HTTPS push fail with an
 * explicit authentication-required error instead of falling back to an
 * insecure workaround. GitHub OAuth and account management belong to a later
 * phase and can implement this interface.
 */

export interface RemoteCredentials {
  readonly username: string;
  readonly password: string;
}

export interface RemoteCredentialContext {
  readonly projectId: string;
  readonly remoteUrl: string;
  readonly branch: string;
}

export interface RemoteCredentialProvider {
  getCredentials(context: RemoteCredentialContext): Promise<RemoteCredentials | null>;
}

export const noRemoteCredentials: RemoteCredentialProvider = {
  async getCredentials() {
    return null;
  },
};
