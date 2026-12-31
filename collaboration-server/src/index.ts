export { startLocalServer, type StartedLocalServer, type LocalServerOptions } from './server.js';
export {
  buildDocumentIdentity,
  documentIdentityToRoom,
  type DocumentIdentity,
  type IdentityResult,
  IDENTITY_ERRORS,
} from './identity.js';
export { createWebsocketProvider, YjsCollaborationProvider } from './provider.js';
export type { ProviderStatus, CollaborationProvider } from './types.js';
export type { TransportAdapter, TransportHandlers } from './types.js';
export { createAuth, Auth, type AuthOptions, type VerifiedJwt } from './auth.js';
export {
  AuthorizationService,
  type AuthorizationOptions,
  type AuthorizationResult,
  type CollaborationRole,
} from './authorization.js';
export {
  SupabaseAuthorizationDataSource,
  type SupabaseAuthorizationDataSourceOptions,
} from './supabase-data.js';
export {
  loadConfigFromEnv,
  createCollaborationServer,
  type CollaborationServerConfig,
} from './startup.js';
export {
  configurePersistence,
  DocumentPersistence,
  parseRoomName,
  roomName,
  type PersistenceConfig,
  type PersistenceOptions,
  type PersistenceRoomStatus,
  type DurabilityAck,
  type PersistenceLifecycleHandler,
  type ShutdownReport,
} from './persistence.js';
export {
  CheckpointEngine,
  SupabaseCheckpointDataSource,
  type CheckpointDataSource,
  type CheckpointEngineOptions,
  type CheckpointFile,
  type CheckpointResult,
  type CheckpointVersion,
} from './checkpoints.js';
