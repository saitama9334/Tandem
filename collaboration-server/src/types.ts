import * as Y from 'yjs';

/**
 * Shared types for the Tandem collaboration engine.
 *
 * These types are transport-independent. The WebSocket provider is one
 * implementation detail; the engine itself does not assume WebSocket as the
 * only transport.
 */

/** A stable identity for one collaborative document. */
export interface DocumentIdentity {
  /** Project that owns the file. */
  projectId: string;
  /** File being edited. */
  fileId: string;
}

/** The current lifecycle state of the collaboration provider. */
export type ProviderStatus =
  | { kind: 'disconnected' }
  | { kind: 'connecting' }
  | { kind: 'connected'; synced: boolean };

/** Result of building a document identity. */
export type IdentityResult =
  | { ok: true; identity: DocumentIdentity }
  | { ok: false; reason: string };

/** A provider that gives a stable Y.Doc to the engine. */
export interface CollaborationProvider {
  /** The shared document this provider owns. */
  doc: Y.Doc;
  /** Current provider status. */
  status: ProviderStatus;
  /** True after the provider has been disposed. */
  disposed: boolean;
  /** Connect the provider to its remote source. */
  connect(): void;
  /** Disconnect and release resources. */
  disconnect(): void;
  /** Force a full dispose of the provider and document. */
  destroy(): void;
}

/** Errors that can occur during document identity construction. */
export const IDENTITY_ERRORS = {
  missingProjectId: 'projectId is required',
  missingFileId: 'fileId is required',
  invalidProjectId: 'projectId must be a non-empty string',
  invalidFileId: 'fileId must be a non-empty string',
} as const;

/** Transport adapters must satisfy this contract. */
export interface TransportAdapter {
  attachToDoc(doc: Y.Doc): void;
  connect(identity: DocumentIdentity, handlers: TransportHandlers): void;
  disconnect(): void;
  destroy(): void;
}

/** Handlers supplied by the engine to the transport. */
export interface TransportHandlers {
  onConnected(): void;
  onSynced(): void;
  onDisconnected(): void;
}
