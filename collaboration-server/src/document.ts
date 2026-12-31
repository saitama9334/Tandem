import * as Y from 'yjs';
import type { DocumentIdentity, ProviderStatus, TransportAdapter, TransportHandlers, CollaborationProvider } from './types.js';
import { documentIdentityToRoom } from './identity.js';

/**
 * A minimal collaboration provider built around a Yjs document and a transport.
 *
 * The engine does not own the transport. It owns the document lifecycle, the
 * connection status, and the cleanup behavior. The transport is injected by
 * the concrete provider implementation.
 */
export class YjsCollaborationProvider implements CollaborationProvider {
  public readonly doc = new Y.Doc();
  public status: ProviderStatus = { kind: 'disconnected' };
  public disposed = false;

  private transportAttached = false;
  private onStatusChange: ((status: ProviderStatus) => void) | null = null;

  constructor(
    public readonly identity: DocumentIdentity,
    private readonly transport: TransportAdapter,
  ) {
    this.transport.attachToDoc(this.doc);
  }

  /** Listen for status changes from the provider. */
  public onStatus(callback: (status: ProviderStatus) => void): void {
    this.onStatusChange = callback;
    callback(this.status);
  }

  private setStatus(status: ProviderStatus): void {
    this.status = status;
    this.onStatusChange?.(status);
  }

  public connect(): void {
    if (this.disposed) return;
    if (this.transportAttached) return;

    this.transportAttached = true;
    this.setStatus({ kind: 'connecting' });

    this.transport.connect(
      this.identity,
      {
        onConnected: () => {
          this.setStatus({ kind: 'connected', synced: false });
        },
        onSynced: () => {
          if (this.status.kind === 'connected') {
            this.setStatus({ kind: 'connected', synced: true });
          }
        },
        onDisconnected: () => {
          this.setStatus({ kind: 'disconnected' });
        },
      },
    );
  }

  public disconnect(): void {
    if (this.disposed) return;
    this.transportAttached = false;
    this.transport.disconnect();
    this.setStatus({ kind: 'disconnected' });
  }

  public destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transportAttached = false;
    this.transport.destroy();
    this.doc.destroy();
  }
}
