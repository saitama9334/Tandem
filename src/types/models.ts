/**
 * Core product types.
 *
 * Hierarchy: Account -> Team -> Project -> Workspace.
 * Team types are declared here so the data model is ready, but teams are
 * not implemented in this phase. Project access comes from project_members.
 */

export type ExperienceLevel = 'beginner' | 'learning' | 'experienced';
export type WorkMode = 'solo' | 'team';

/** Project-level roles. Enforced by PostgreSQL Row Level Security. */
export type MembershipRole = 'owner' | 'admin' | 'member' | 'viewer';

export type InvitationStatus =
  | 'valid'
  | 'accepted'
  | 'already_member'
  | 'member'
  | 'expired'
  | 'revoked'
  | 'used'
  | 'email_mismatch'
  | 'declined'
  | 'not_found'
  | 'unauthenticated';

export interface OnboardingState {
  completed: boolean;
  completedAt?: string;
  experience?: ExperienceLevel;
  workMode?: WorkMode;
  workspaceName?: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  handle: string;
  bio: string;
  createdAt: string;
  updatedAt: string;
  onboarding: OnboardingState;
}

export interface ProjectFile {
  id: string;
  path: string;
  language: string;
  content: string;
  /** Increases on every save, rename or move. Used to reject stale saves. */
  revision: number;
  updatedAt: string;
}

export interface ProjectFolder {
  id: string;
  path: string;
  createdAt: string;
}

export interface ProjectMemberInfo {
  userId: string;
  name: string;
  role: MembershipRole;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  ownerName: string;
  /** Present when the project belongs to a team. The project can still be personal (undefined). */
  teamId?: string;
  teamName?: string;
  /** The signed-in user's role on this project. */
  role: MembershipRole;
  members: ProjectMemberInfo[];
  createdAt: string;
  updatedAt: string;
  files: ProjectFile[];
  folders: ProjectFolder[];
}

export type TaskStatus = 'todo' | 'in_progress' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high';

export interface ProjectTask {
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId?: string;
  assigneeName?: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export type TeamRole = 'owner' | 'member';

export interface TeamMemberInfo {
  userId: string;
  name: string;
  role: TeamRole;
}

export interface TeamInvitationInfo {
  id: string;
  email: string | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  declinedAt: string | null;
  revokedAt: string | null;
  token: string;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  ownerName: string;
  /** The signed-in user's role in this team. */
  role: TeamRole;
  members: TeamMemberInfo[];
  /** Open invitations. Only present for the team owner. */
  invitations: TeamInvitationInfo[];
  /** Projects in this team that the signed-in user can access. */
  projects: Array<{ id: string; name: string; description: string; role: MembershipRole }>;
  createdAt: string;
  updatedAt: string;
}

export interface TeamInvitationCheck {
  status: InvitationStatus;
  teamId?: string;
  teamName?: string;
  email?: string;
}

/** Reserved for the teams phase. Project access is explicit per project. */
export interface ProjectMember {
  projectId: string;
  userId: string;
  role: MembershipRole;
  addedAt: string;
}

export interface ProjectMemberInfo {
  userId: string;
  name: string;
  role: MembershipRole;
  /** Set when the member list comes from the member-management view. */
  addedAt?: string;
}

export interface ProjectMemberList {
  projectId: string;
  members: ProjectMemberInfo[];
  /** Open invitations. Only present for the project owner or an admin. */
  openInvitations: ProjectInvitationInfo[];
}

export interface ProjectInvitationInfo {
  id: string;
  email: string | null;
  role: MembershipRole;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  /** Only the creator can see the token. It builds the invite link. */
  token?: string;
}

export type PresenceStatus = 'online' | 'idle' | 'offline';

export interface ProjectPresenceUser {
  userId: string;
  name: string;
  status: PresenceStatus;
  lastSeenAt: string;
}

export interface ProjectPresenceState {
  projectId: string;
  users: ProjectPresenceUser[];
}

export interface ProjectMemberAction {
  projectId: string;
  userId: string;
  role: MembershipRole;
  status: 'ok' | 'not_allowed' | 'not_found' | 'invalid_input' | 'unauthenticated';
  message?: string;
}

export type AsyncResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ServiceError };

export interface ServiceError {
  code: string;
  message: string;
  /** Set when a repository import or branch switch conflicts with workspace files. */
  conflicts?: string[];
  /** Extra detail for branch switch conflicts. */
  conflictDetails?: Array<{ path: string; reason: string }>;
}

export type ProjectActivityEventType =
  | 'project_created'
  | 'member_joined'
  | 'member_removed'
  | 'file_created'
  | 'file_renamed'
  | 'file_deleted'
  | 'file_saved'
  | 'folder_created'
  | 'folder_renamed'
  | 'folder_deleted'
  | 'task_created'
  | 'task_updated'
  | 'task_completed'
  | 'task_deleted';

export interface ProjectActivityEvent {
  id: string;
  projectId: string;
  actorId: string | null;
  actorName: string;
  eventType: ProjectActivityEventType;
  entityType?: string | null;
  entityId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export type VersionType = 'checkpoint' | 'named';
export type VersionFilter = 'all' | 'named' | 'checkpoint';
export type VersionScope = 'project' | 'file';

export interface ProjectVersionSummary {
  id: string;
  projectId: string;
  versionType: VersionType;
  title: string | null;
  description: string;
  createdById: string | null;
  createdByName: string;
  scope: VersionScope;
  targetFileId: string | null;
  parentVersionId: string | null;
  createdAt: string;
  fileCount: number;
}

export interface ProjectVersionFile {
  id: string;
  versionId: string;
  fileId: string | null;
  path: string;
  language: string;
  contentSha256: string;
  byteSize: number;
  isCollaborative: boolean;
  collaborativeSnapshotId: string | null;
  createdAt: string;
}

export interface ProjectVersionFileContent {
  versionId: string;
  path: string;
  language: string;
  content: string;
  byteSize: number;
  contentSha256: string;
  isCollaborative: boolean;
}

export interface ProjectVersionDetail extends ProjectVersionSummary {
  files: ProjectVersionFile[];
}


export interface VersionPage {
  versions: ProjectVersionSummary[];
  hasMore: boolean;
}

export type ContributionStatus =
  | 'draft'
  | 'open'
  | 'changes_requested'
  | 'approved'
  | 'accepted'
  | 'closed';

export interface ContributionFile {
  id: string;
  contributionId: string;
  path: string;
  language: string;
  content: string;
  contentSha256: string;
  baseFileId: string | null;
  baseRevision: number | null;
  isCollaborative: boolean;
  createdAt: string;
}

export interface ContributionSummary {
  id: string;
  projectId: string;
  authorId: string | null;
  authorName: string;
  title: string;
  description: string;
  status: ContributionStatus;
  baseVersionId: string | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  acceptedAt: string | null;
  acceptedById: string | null;
  fileCount: number;
}

export interface ContributionDetail extends ContributionSummary {
  files: ContributionFile[];
}

export interface ContributionReview {
  id: string;
  contributionId: string;
  reviewerId: string | null;
  reviewerName: string;
  decision: 'approved' | 'changes_requested';
  body: string;
  createdAt: string;
}

export interface ContributionComment {
  id: string;
  contributionId: string;
  authorId: string | null;
  authorName: string;
  parentCommentId: string | null;
  filePath: string | null;
  lineNumber: number | null;
  body: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedById: string | null;
}

export interface RemoteRepositoryFileEntry {
  path: string;
  size: number;
}

export interface RemoteRepositoryPreview {
  remoteUrl: string;
  owner: string | null;
  name: string;
  defaultBranch: string;
  isEmpty: boolean;
  branches: string[];
  commitCount: number;
  latestCommit: {
    sha: string;
    subject: string;
    authorName: string;
    authorEmail: string;
    committedAt: string;
  } | null;
  fileCount: number;
  totalBytes: number;
  files: RemoteRepositoryFileEntry[];
}

export interface InspectRepositoryPreview extends RemoteRepositoryPreview {
  conflicts: string[];
  starterReadmeWillBeReplaced: boolean;
}

export type RepositoryConnectionStatus = 'connected' | 'syncing' | 'error' | 'disconnected';

export interface RepositoryConnection {
  repositoryId: string;
  projectId: string;
  provider: string;
  remoteUrl: string;
  owner: string | null;
  name: string;
  defaultBranch: string;
  currentBranch: string;
  status: RepositoryConnectionStatus;
  lastSyncedAt: string | null;
  lastSyncCommit: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  providerMetadata: Record<string, unknown>;
}

export interface BranchSummary {
  name: string;
  commitSha: string;
  isDefault: boolean;
  isCurrent: boolean;
}

export interface BranchListResult {
  defaultBranch: string;
  currentBranch: string | null;
  branches: BranchSummary[];
}

export interface BranchSwitchResult extends BranchListResult {
  previousBranch: string;
  switched: boolean;
  workspaceChanges: {
    added: number;
    updated: number;
    deleted: number;
    foldersDeleted: number;
  };
  preservedChanges: number;
}

export type GitChangeType = 'added' | 'modified' | 'deleted' | 'renamed';

export interface GitWorkspaceChange {
  path: string;
  type: GitChangeType;
  fromPath?: string;
}

export interface GitChangesResult {
  branch: string;
  currentBranch: string | null;
  defaultBranch: string;
  headSha: string | null;
  clean: boolean;
  unchangedCount: number;
  staged: GitWorkspaceChange[];
  unstaged: GitWorkspaceChange[];
}

export interface GitCommitRef {
  sha: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
}

export interface GitCommitResult {
  sha: string;
  branch: string;
  message: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
  parentSha: string | null;
  treeSha: string;
  filesChanged: number;
}

export interface GitCommitHistoryResult {
  branch: string | null;
  currentBranch: string | null;
  defaultBranch: string;
  headSha: string | null;
  commits: GitCommitRef[];
  hasMore: boolean;
  limit: number;
  offset: number;
}

export interface GitPushResult {
  branch: string;
  commitSha: string;
  remoteUrl: string;
  remoteBranchExisted: boolean;
  upToDate: boolean;
  pushed: boolean;
}

export interface RepositoryImportResult {
  connection: RepositoryConnection;
  repository: {
    identity: { projectId: string; repositoryId: string };
    name: string;
    provider: string;
    defaultBranch: string;
    createdAt: string;
  };
  importedFiles: number;
  branches: string[];
  defaultBranch: string;
  isEmpty: boolean;
  commitCount: number;
  initialVersionId: string | null;
  warnings: string[];
  replacedStarterReadme: boolean;
}

export interface GitHubAccountStatus {
  connected: boolean;
  githubUserId?: string;
  login?: string;
  scopes?: string[];
  connectedAt?: string;
  updatedAt?: string;
}

export interface GitHubRepositorySummary {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
  cloneUrl: string;
}

export interface GitHubPullRequestSummary {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  draft: boolean;
  head: string;
  base: string;
  user: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubPullRequestDetail extends GitHubPullRequestSummary {
  mergeable: boolean | null;
  changedFiles: number;
  additions: number;
  deletions: number;
  commits: number;
  reviewState: string | null;
  htmlUrl: string;
}

export interface GitHubPullRequestFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface GitHubReviewSummary {
  id: number;
  user: string | null;
  state: string;
  body: string | null;
  submittedAt: string | null;
}

export interface GitHubCommentSummary {
  id: number;
  user: string | null;
  body: string;
  path: string | null;
  line: number | null;
  createdAt: string;
}

export interface GitHubBranchSummary {
  name: string;
  commitSha: string;
  protected: boolean;
}

