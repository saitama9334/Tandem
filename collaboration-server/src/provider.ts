import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import WebSocket from 'ws';
import type {
  DocumentIdentity,
  TransportAdapter,
  TransportHandlers,
} from './types.js';
import { documentIdentityToRoom } from './identity.js';
import { YjsCollaborationProvider as YjsCollaborationProviderImpl } from './document.js';

function makeProviderOptions(
  params: Record<string, string>,
  resyncInterval: number,
): ConstructorParameters<typeof WebsocketProvider>[3] {
  const base: ConstructorParameters<typeof WebsocketProvider>[3] = {
    connect: true,
    params,
    resyncInterval,
  };
  // Force the WebSocket polyfill through even though the current
  // @types/y-websocket declaration does not yet expose WebSocketPolyfill.
  return Object.assign(base, {
    WebSocketPolyfill: WebSocket as unknown as NonNullable<
      ConstructorParameters<typeof WebsocketProvider>[3]
    >['WebSocketPolyfill'],
  });
}

/**
 * Transport adapter that uses the real y-websocket provider.
 *
 * This adapter keeps the engine transport-independent while still proving that
 * the engine works with the actual WebSocket provider we plan to use.
 */
export class WebsocketTransportAdapter implements TransportAdapter {
  private provider: WebsocketProvider | null = null;
  private doc: Y.Doc | null = null;

  attachToDoc(doc: Y.Doc): void {
    this.doc = doc;
  }

  connect(identity: DocumentIdentity, handlers: TransportHandlers): void {
    if (this.provider) {
      throw new Error('WebsocketTransportAdapter already connected');
    }

    const room = documentIdentityToRoom(identity);
    if (!this.doc) {
      throw new Error('WebsocketTransportAdapter not attached to a document');
    }

    this.provider = new WebsocketProvider(
      this.serverUrl,
      room,
      this.doc,
      makeProviderOptions(this.params, this.resyncInterval),
    );

    this.provider.on('status', (event: { status: string }) => {
      if (event.status === 'connected') {
        handlers.onConnected();
      } else if (event.status === 'disconnected') {
        handlers.onDisconnected();
      }
    });

    this.provider.on('sync', (isSynced: boolean) => {
      if (isSynced) {
        handlers.onSynced();
      }
    });
  }

  disconnect(): void {
    this.provider?.destroy();
    this.provider = null;
  }

  destroy(): void {
    this.provider?.destroy();
    this.provider = null;
  }

  constructor(
    serverUrl: string,
    params?: Record<string, string>,
    resyncInterval?: number,
  ) {
    this.serverUrl = serverUrl;
    this.params = params ?? {};
    this.resyncInterval = resyncInterval ?? -1;
  }

  private readonly serverUrl: string;
  private readonly params: Record<string, string>;
  private readonly resyncInterval: number;
}

/**
 * Factory for a YjsCollaborationProvider backed by the real y-websocket provider.
 */
export function createWebsocketProvider(
  serverUrl: string,
  identity: DocumentIdentity,
  params?: Record<string, string>,
  resyncInterval?: number,
): YjsCollaborationProviderImpl {
  const transport = new WebsocketTransportAdapter(serverUrl, params, resyncInterval);
  return new YjsCollaborationProviderImpl(identity, transport);
}

export type { YjsCollaborationProviderImpl as YjsCollaborationProvider };
export { YjsCollaborationProviderImpl };
