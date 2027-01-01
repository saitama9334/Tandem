/**
 * Remote Git provider boundary.
 *
 * Core repository storage and Git operations do not import any provider SDK or
 * GitHub-specific code. Later phases will add provider adapters (GitHub first)
 * that implement this interface and own remote API calls and credentials.
 *
 * Credential storage is intentionally not implemented in this phase.
 */
export interface GitProvider {
  readonly id: string;
  readonly displayName: string;
  /** Whether talking to this provider's remotes needs stored credentials. */
  readonly requiresCredentials: boolean;
}

/**
 * Provider label used for repositories stored only on Tandem's server.
 * No remote API or credentials are involved.
 */
export const localGitProvider: GitProvider = {
  id: 'local',
  displayName: 'Local repository storage',
  requiresCredentials: false,
};
