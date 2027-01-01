import { createSupabaseProjectService } from './projects/projectService';
import { createSupabaseMembersService } from './projects/membersService';
import { createSupabasePresenceService } from './projects/presenceService';
import { createSupabaseActivityService } from './projects/activityService';
import { createSupabaseInvitationService } from './invitations/invitationService';
import { createSupabaseTeamService } from './teams/teamService';
import { createSupabaseTaskService } from './tasks/taskService';
import { createSupabaseVersionService } from './projects/versionService';
import { createSupabaseFileService } from './files/fileService';
import { createSupabaseContributionService } from './projects/contributionService';
import { createRepositoryService } from './git/repositoryService';
import { executionService as executionServiceImpl } from './execution/executionService';

/** Service registry. Swap adapters here when the backend changes. */
export const projectService = createSupabaseProjectService();
export const membersService = createSupabaseMembersService();
export const presenceService = createSupabasePresenceService();
export const activityService = createSupabaseActivityService();
export const invitationService = createSupabaseInvitationService();
export const teamService = createSupabaseTeamService();
export const taskService = createSupabaseTaskService();
export const versionService = createSupabaseVersionService();
export const fileService = createSupabaseFileService();
export const contributionService = createSupabaseContributionService();
export const repositoryService = createRepositoryService();
export const executionService = executionServiceImpl;

export type { ProjectService, CreateProjectInput } from './projects/projectService';
export type { ProjectMembersService } from './projects/membersService';
export type { ProjectPresenceService } from './projects/presenceService';
export type { ActivityService, ActivityPage } from './projects/activityService';
export type { InvitationService, InvitationCheck } from './invitations/invitationService';
export type { TeamService, TeamInput, CreatedInvitation } from './teams/teamService';
export type { TaskService, TaskInput } from './tasks/taskService';
export type { VersionService } from './projects/versionService';
export type { ContributionService } from './projects/contributionService';
export type { RepositoryService } from './git/repositoryService';
export type {
  FileService,
  FileChangeResult,
  FolderChangeResult,
  DeleteFolderResult,
  SaveOutcome,
} from './files/fileService';
