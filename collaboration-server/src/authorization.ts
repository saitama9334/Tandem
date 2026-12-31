import { Auth, VerifiedJwt, AuthAuthorizationError, AuthVerificationError } from './auth.js';

/**
 * Authorization foundation for the Tandem collaboration server.
 *
 * This module reuses Tandem's existing Supabase authorization model:
 * - Project membership is the source of truth for project access.
 * - Project role determines read/edit permissions for collaboration.
 * - File ownership is verified by checking that the file belongs to the
 *   claimed project.
 *
 * Permission model:
 * - owner / admin / member: read and edit.
 * - viewer: read only.
 *
 * The collaboration server must never trust projectId, fileId, userId, or
 * role supplied by the client without server-side verification.
 */

export type CollaborationRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface AuthorizationResult {
  readonly userId: string;
  readonly projectId: string;
  readonly fileId: string;
  readonly role: CollaborationRole;
  readonly fileExists: boolean;
  readonly editable: boolean;
}

export interface AuthorizationOptions {
  auth: Auth;
  /**
   * Async callback used to verify project membership and role with Supabase.
   * This keeps authorization inside Supabase rather than reimplementing it.
   *
   * The callback is called with the verified userId and projectId and must
   * return the role if the user is a member, or null if not.
   */
  getProjectRole: (
    userId: string,
    projectId: string,
    accessToken?: string,
  ) => Promise<CollaborationRole | null>;

  /**
   * Async callback used to verify file ownership.
   *
   * Returns true when the file exists and belongs to the claimed project.
   */
  verifyFile: (fileId: string, projectId: string, accessToken?: string) => Promise<boolean>;
}

export { AuthAuthorizationError } from './auth.js';

export class AuthorizationService {
  constructor(private readonly options: AuthorizationOptions) {}

  /**
   * Authorize a collaboration connection for one document.
   *
   * This must be called after JWT verification and before the WebSocket is
   * allowed to participate in Yjs synchronization.
   */
  async authorize(
    jwt: VerifiedJwt,
    projectId: string,
    fileId: string,
    requestedMode: 'read-write' | 'read-only' = 'read-write',
    accessToken?: string,
  ): Promise<AuthorizationResult> {
    const userId = jwt.userId;

    if (!projectId || typeof projectId !== 'string') {
      throw new AuthAuthorizationError('Invalid project id');
    }
    if (!fileId || typeof fileId !== 'string') {
      throw new AuthAuthorizationError('Invalid file id');
    }

    // Validate the role through the existing Tandem authorization model.
    const role = await verifyProjectRole(
      userId,
      projectId,
      (uid, pid) => this.options.getProjectRole(uid, pid, accessToken),
    );

    const fileExists = await this.options.verifyFile(fileId, projectId, accessToken);
    if (!fileExists) {
      throw new AuthAuthorizationError('File not accessible');
    }

    const editable = requestedMode === 'read-write' && AuthorizationService.isEditableRole(role);

    return {
      userId,
      projectId,
      fileId,
      role,
      fileExists: true,
      editable,
    };
  }

  /**
   * Determine whether a role is allowed to edit the shared document.
   */
  static isEditableRole(role: CollaborationRole): boolean {
    return role === 'owner' || role === 'admin' || role === 'member';
  }

  /**
   * Verify project membership and return the user's role without requiring a
   * file id. Used by trusted server-side workflows such as named versions.
   */
  async verifyProjectRole(jwt: VerifiedJwt, projectId: string, accessToken?: string): Promise<CollaborationRole> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
      throw new AuthAuthorizationError('Invalid project id');
    }
    const role = await this.options.getProjectRole(jwt.userId, projectId, accessToken);
    if (!role || !isValidRole(role)) {
      throw new AuthAuthorizationError('User is not a project member');
    }
    return role;
  }

  /**
   * Verify that a file belongs to a project using the existing data source.
   */
  async verifyFileAccess(fileId: string, projectId: string, accessToken?: string): Promise<boolean> {
    return this.options.verifyFile(fileId, projectId, accessToken);
  }

  /**
   * Determine whether a role is allowed to connect at all.
   *
   * For now, all project members can connect, but edit rights are separate.
   * If a later requirement wants to exclude viewers entirely from collaboration,
   * change this method.
   */
  static canConnect(role: CollaborationRole): boolean {
    return true;
  }
}

/**
 * Verify project role using the existing Tandem authorization model.
 *
 * This is the server-side equivalent of checking project_members and using
 * project_role() in Supabase. The actual check is performed by a callback so
 * the collaboration server does not reimplement membership logic and does not
 * use the Supabase service-role key.
 */
export async function verifyProjectRole(
  userId: string,
  projectId: string,
  getProjectRole: (userId: string, projectId: string) => Promise<CollaborationRole | null>,
): Promise<CollaborationRole> {
  const role = await getProjectRole(userId, projectId);
  if (!role) {
    throw new AuthAuthorizationError('User is not a project member');
  }
  if (!isValidRole(role)) {
    throw new AuthAuthorizationError('Invalid project role');
  }
  return role;
}

export function isValidRole(role: unknown): role is CollaborationRole {
  return role === 'owner' || role === 'admin' || role === 'member' || role === 'viewer';
}

/**
 * Normalize collaboration role values safely.
 */
export function normalizeRole(role: string): CollaborationRole | null {
  if (role === 'owner' || role === 'admin' || role === 'member' || role === 'viewer') {
    return role;
  }
  return null;
}

/**
 * Build a stable authorization identity for a connection.
 */
export function authorizationIdentity(result: AuthorizationResult): AuthorizationIdentity {
  return {
    userId: result.userId,
    projectId: result.projectId,
    fileId: result.fileId,
    role: result.role,
    editable: result.editable,
  };
}

export interface AuthorizationIdentity {
  userId: string;
  projectId: string;
  fileId: string;
  role: CollaborationRole;
  editable: boolean;
}

/**
 * Key used to tag a WebSocket connection with its verified authorization state.
 */
export const AUTHORIZATION_STATE_KEY = Symbol('authorizationState');

export type AuthorizedConnection = {
  identity: AuthorizationIdentity;
  lastVerifiedAt: number;
};
