import { createAuth, type AuthOptions } from './auth.js';
import { AuthorizationService } from './authorization.js';
import { SupabaseAuthorizationDataSource } from './supabase-data.js';
import { startLocalServer, type StartedLocalServer } from './server.js';
import { configurePersistence } from './persistence.js';
import { CheckpointEngine, SupabaseCheckpointDataSource } from './checkpoints.js';
import { loadGitConfigFromEnv } from './git/config.js';
import { GitRepositoryStore } from './git/repositoryStore.js';
import { GitConnectionStore } from './git/connections.js';
import { GitImportEngine } from './git/importEngine.js';
import { SupabaseWorkspaceGateway } from './git/workspaceGateway.js';
import { RepositoryConnectionService } from './git/connectionService.js';
import { GitBranchService } from './git/branches.js';
import { RepositoryAuthorization } from './git/service.js';
import { GitStagingStore } from './git/stagingStore.js';
import { GitWorkflowService } from './git/workflow.js';
import { GitPushService } from './git/push.js';
import { GitHubAccountStore } from './git/githubAccountStore.js';
import { GitHubIntegrationService } from './git/githubService.js';
import { createSandboxProviderFromEnv } from './execution/sandbox.js';
import { ExecutionService } from './execution/executionService.js';
import { TerminalService } from './execution/terminalService.js';
import { PreviewService } from './execution/previewService.js';

/**
 * Production wiring for the collaboration server.
 *
 * Configuration comes from environment variables:
 * - SUPABASE_URL (or VITE_SUPABASE_URL): Supabase project URL.
 * - SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY): public anon key used as
 *   the PostgREST apikey header. Never use a service-role key here.
 * - SUPABASE_JWT_AUDIENCE: expected JWT audience. Defaults to "authenticated".
 * - SUPABASE_JWT_ISSUER: optional issuer override. Defaults to
 *   `${SUPABASE_URL}/auth/v1`.
 * - PORT: listen port. Defaults to 1234.
 * - HOST: listen host. Defaults to "127.0.0.1".
 * - COLLABORATION_REVALIDATION_INTERVAL_MS: periodic session revalidation
 *   interval in milliseconds. Defaults to 15000.
 * - COLLABORATION_SHUTDOWN_TIMEOUT_MS: maximum graceful flush time in
 *   milliseconds. Defaults to 5000.
 */

export interface CollaborationServerConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey?: string;
  jwtAudience: string | string[];
  jwtIssuer?: string;
  port: number;
  host: string;
  revalidationIntervalMs: number;
  shutdownTimeoutMs: number;
  checkpointMinIntervalMs: number;
  checkpointInactivityMs: number;
  checkpointSignificantChanges: number;
  checkpointSignificantBytes: number;
  checkpointDebounceMs: number;
  gitRepositoryRoot?: string;
  gitDefaultBranch?: string;
  gitCommandTimeoutMs?: number;
  gitImportTimeoutMs?: number;
  corsAllowedOrigins?: string[];
}

export interface CollaborationServerEnvOptions {
  /** Test hooks. */
  fetchImpl?: typeof fetch;
  jwksFetcher?: AuthOptions['jwksFetcher'];
  jwkFetcher?: AuthOptions['jwkFetcher'];
  jwksUrl?: string;
}

export function loadConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: CollaborationServerEnvOptions = {},
): CollaborationServerConfig {
  const supabaseUrl = firstNonEmpty(env.SUPABASE_URL, env.VITE_SUPABASE_URL);
  const supabaseAnonKey = firstNonEmpty(env.SUPABASE_ANON_KEY, env.VITE_SUPABASE_ANON_KEY);
  const supabaseServiceRoleKey = firstNonEmpty(env.SUPABASE_SERVICE_ROLE_KEY);
  const jwtAudience = firstNonEmpty(env.SUPABASE_JWT_AUDIENCE) ?? 'authenticated';
  const jwtIssuer = firstNonEmpty(env.SUPABASE_JWT_ISSUER);
  const port = parseInteger(env.PORT, 1234, 0, 65535, 'PORT');
  const host = firstNonEmpty(env.HOST) ?? '127.0.0.1';
  const revalidationIntervalMs = parseInteger(
    env.COLLABORATION_REVALIDATION_INTERVAL_MS,
    15000,
    0,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_REVALIDATION_INTERVAL_MS',
  );
  const shutdownTimeoutMs = parseInteger(
    env.COLLABORATION_SHUTDOWN_TIMEOUT_MS,
    5000,
    1,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_SHUTDOWN_TIMEOUT_MS',
  );
  const checkpointMinIntervalMs = parseInteger(
    env.COLLABORATION_CHECKPOINT_MIN_INTERVAL_MS,
    5 * 60 * 1000,
    0,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_CHECKPOINT_MIN_INTERVAL_MS',
  );
  const checkpointInactivityMs = parseInteger(
    env.COLLABORATION_CHECKPOINT_INACTIVITY_MS,
    2 * 60 * 1000,
    1,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_CHECKPOINT_INACTIVITY_MS',
  );
  const checkpointSignificantChanges = parseInteger(
    env.COLLABORATION_CHECKPOINT_SIGNIFICANT_CHANGES,
    20,
    1,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_CHECKPOINT_SIGNIFICANT_CHANGES',
  );
  const checkpointSignificantBytes = parseInteger(
    env.COLLABORATION_CHECKPOINT_SIGNIFICANT_BYTES,
    8 * 1024,
    1,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_CHECKPOINT_SIGNIFICANT_BYTES',
  );
  const checkpointDebounceMs = parseInteger(
    env.COLLABORATION_CHECKPOINT_DEBOUNCE_MS,
    1000,
    0,
    Number.MAX_SAFE_INTEGER,
    'COLLABORATION_CHECKPOINT_DEBOUNCE_MS',
  );

  const gitConfig = loadGitConfigFromEnv(env);
  const gitImportTimeoutMs = parseInteger(
    env.GIT_IMPORT_TIMEOUT_MS,
    Math.max(gitConfig.commandTimeoutMs, 60_000),
    1000,
    600_000,
    'GIT_IMPORT_TIMEOUT_MS',
  );

  const corsAllowedOriginsRaw = firstNonEmpty(env.COLLABORATION_CORS_ORIGINS, env.CORS_ALLOWED_ORIGINS);
  const corsAllowedOrigins = corsAllowedOriginsRaw
    ? corsAllowedOriginsRaw.split(',').map((value) => value.trim()).filter(Boolean)
    : ['http://127.0.0.1:5173', 'http://localhost:5173'];

  if (!supabaseUrl) {
    throw new Error('SUPABASE_URL is required for JWT verification');
  }
  if (!/^https?:\/\//i.test(supabaseUrl)) {
    throw new Error('SUPABASE_URL must be an http(s) URL');
  }
  if (!supabaseAnonKey) {
    throw new Error('SUPABASE_ANON_KEY is required for authorization lookups');
  }

  return {
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    jwtAudience,
    jwtIssuer,
    port,
    host,
    revalidationIntervalMs,
    shutdownTimeoutMs,
    checkpointMinIntervalMs,
    checkpointInactivityMs,
    checkpointSignificantChanges,
    checkpointSignificantBytes,
    checkpointDebounceMs,
    gitRepositoryRoot: gitConfig.repositoryRoot,
    gitDefaultBranch: gitConfig.defaultBranch,
    gitCommandTimeoutMs: gitConfig.commandTimeoutMs,
    gitImportTimeoutMs,
    corsAllowedOrigins,
  };
}

export async function createCollaborationServer(
  config: CollaborationServerConfig,
  options: CollaborationServerEnvOptions = {},
): Promise<StartedLocalServer> {
  const auth = await createAuth({
    supabaseUrl: config.supabaseUrl,
    jwtIssuer: config.jwtIssuer,
    jwtAudience: config.jwtAudience,
    jwkFetcher: options.jwkFetcher,
    jwksFetcher: options.jwksFetcher,
    jwksUrl: options.jwksUrl,
  });

  let persistence: ReturnType<typeof configurePersistence> | null = null;
  let checkpointEngine: CheckpointEngine | null = null;
  if (config.supabaseServiceRoleKey) {
    persistence = configurePersistence({
      supabaseUrl: config.supabaseUrl,
      serviceRoleKey: config.supabaseServiceRoleKey,
    }, {
      shutdownTimeoutMs: config.shutdownTimeoutMs,
      fetchImpl: options.fetchImpl,
    });
    checkpointEngine = new CheckpointEngine({
      dataSource: new SupabaseCheckpointDataSource(
        config.supabaseUrl,
        config.supabaseServiceRoleKey,
        options.fetchImpl ?? fetch,
        (projectId, fileId) => persistence?.getDocumentText(projectId, fileId) ?? null,
      ),
      minCheckpointIntervalMs: config.checkpointMinIntervalMs,
      inactivityMs: config.checkpointInactivityMs,
      significantChangeCount: config.checkpointSignificantChanges,
      significantChangeBytes: config.checkpointSignificantBytes,
      debounceMs: config.checkpointDebounceMs,
    });
  }

  const dataSource = new SupabaseAuthorizationDataSource({
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey,
    fetchImpl: options.fetchImpl,
  });

  const authorization = new AuthorizationService({
    auth,
    getProjectRole: dataSource.getProjectRole,
    verifyFile: dataSource.verifyFile,
  });

  const gitDefaults = loadGitConfigFromEnv();
  const gitCommandTimeoutMs = config.gitCommandTimeoutMs ?? gitDefaults.commandTimeoutMs;
  const gitStore = new GitRepositoryStore({
    repositoryRoot: config.gitRepositoryRoot ?? gitDefaults.repositoryRoot,
    defaultBranch: config.gitDefaultBranch ?? gitDefaults.defaultBranch,
    commandTimeoutMs: gitCommandTimeoutMs,
  });
  const gitConnections = new GitConnectionStore(gitStore.root);
  const gitImportEngine = new GitImportEngine({
    root: gitStore.root,
    timeoutMs: config.gitImportTimeoutMs ?? Math.max(gitCommandTimeoutMs, 60_000),
  });
  const gitWorkspace = new SupabaseWorkspaceGateway({
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey,
    supabaseServiceRoleKey: config.supabaseServiceRoleKey,
    fetchImpl: options.fetchImpl,
  });
  const gitAccess = new RepositoryAuthorization(authorization);
  const repoConnections = new RepositoryConnectionService({
    store: gitStore,
    connections: gitConnections,
    access: gitAccess,
    engine: gitImportEngine,
    workspace: gitWorkspace,
  });
  const gitStaging = new GitStagingStore(gitStore.root);
  const gitBranches = new GitBranchService({
    store: gitStore,
    connections: gitConnections,
    access: gitAccess,
    workspace: gitWorkspace,
    staging: gitStaging,
  });
  const gitWorkflow = new GitWorkflowService({
    store: gitStore,
    connections: gitConnections,
    access: gitAccess,
    workspace: gitWorkspace,
    staging: gitStaging,
  });
  const gitPush = new GitPushService({
    store: gitStore,
    connections: gitConnections,
    access: gitAccess,
  });

  const githubAccountStore = new GitHubAccountStore({
    storageRoot: config.gitRepositoryRoot ?? gitDefaults.repositoryRoot,
  });
  const github = new GitHubIntegrationService({
    accountStore: githubAccountStore,
    gitStore,
    connections: gitConnections,
    authorization,
    auth,
    config: GitHubIntegrationService.createOAuthConfigFromEnv(),
    fetchImpl: options.fetchImpl,
  });

  const sandbox = createSandboxProviderFromEnv();
  const execution = new ExecutionService(sandbox);
  const terminal = new TerminalService(sandbox);
  const preview = new PreviewService(sandbox);

  return startLocalServer({
    host: config.host,
    port: config.port,
    auth,
    authorization,
    revalidationIntervalMs: config.revalidationIntervalMs,
    persistence,
    checkpointEngine,
    repoConnections,
    gitBranches,
    gitWorkflow,
    gitPush,
    github,
    execution,
    corsAllowedOrigins: config.corsAllowedOrigins,
    terminal,
    preview,
  });
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return undefined;
}

function parseInteger(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name} value`);
  }
  return value;
}
