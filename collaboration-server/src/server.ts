import { createServer as createHttpServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { setupWSConnection, getYDoc } from '@y/websocket-server/utils';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import * as number from 'lib0/number';
import type { Server } from 'node:http';
import { Auth, AuthVerificationError, AuthAuthorizationError } from './auth.js';
import {
  AuthorizationService,
  type AuthorizationResult,
  type CollaborationRole,
} from './authorization.js';
import type net from 'node:net';
import type { IncomingMessage } from 'node:http';
import { URL } from 'node:url';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { WebSocket as WS } from 'ws';

const messageSync = 0;
const messageAwareness = 1;

/**\n * Connection registry for active collaboration connections.\n *\n * This enables server-side enforcement of viewer read-only restrictions at\n * the Yjs protocol level, not just at connection time.\n */
export interface ConnectionRegistry {
  get(conn: unknown): AuthorizationIdentity | undefined;
  set(conn: unknown, identity: AuthorizationIdentity): void;
  delete(conn: unknown): void;
}

/**\n * Mutable registry used by the local collaboration server.\n */
export class InMemoryConnectionRegistry {
  private readonly entries = new Map<unknown, AuthorizationIdentity>();

  get(conn: unknown): AuthorizationIdentity | undefined {
    return this.entries.get(conn);
  }

  set(conn: unknown, identity: AuthorizationIdentity): void {
    this.entries.set(conn, identity);
  }

  delete(conn: unknown): void {
    this.entries.delete(conn);
  }

  /**
   * Close all connections for a given user and return the count of closed connections.
   *
   * This enables active-session revocation when project membership changes or a
   * role is downgraded. The caller supplies a function that performs the actual
   * connection teardown (for example, calling `conn.close(...)`).
   */
  revoke(userId: string, closeConnection: (conn: unknown, identity: AuthorizationIdentity) => void): number {
    let revoked = 0;
    for (const [conn, identity] of this.entries.entries()) {
      if (identity.userId === userId) {
        closeConnection(conn, identity);
        this.entries.delete(conn);
        revoked++;
      }
    }
    return revoked;
  }
}

/**\n * Shared authorization identity for one WebSocket connection.\n */
export interface AuthorizationIdentity {
  userId: string;
  projectId: string;
  fileId: string;
  role: CollaborationRole;
  editable: boolean;
}

// At runtime, the socket passed by http.Server during upgrade is a net.Socket.
// TypeScript's typed event handlers may widen it to Duplex; we assert it here.
function upgradeSocket(socket: Duplex): Socket {
  return socket as unknown as Socket;
}

/**\n * Start a secure local collaboration server for development and tests.\n *\n * This uses the Yjs 13-compatible server implementation from\n * @y/websocket-server@0.1.1 and adds an authentication and authorization\n * gate. Yjs synchronization cannot begin before authorization succeeds.\n *\n * Viewer connections are joined to the shared document for state sync and\n * awareness, but they are prevented from originating document updates.\n *\n * The server uses the proven manual HTTP upgrade pattern:\n * 1. Create a `WebSocketServer` with `noServer: true`.\n * 2. Handle HTTP upgrades manually on the Node HTTP server.\n * 3. Verify Supabase JWT and authorize the connection before accepting it.\n * 4. Attach the standard server handler for editable connections.\n * 5. Attach a read-only handler that refuses viewer-originated document updates.\n *\n * This matches the `y-websocket` client's expected URL/room/path behavior:\n * the client constructs the WebSocket URL as `baseUrl + '/' + roomName`,\n * so the server must not add a fixed path like `/ws` in front of the room.\n */
export interface LocalServerOptions {
  host?: string;
  port?: number;
  auth?: Auth;
  authorization?: AuthorizationService;
  /**\n   * Optional existing HTTP server and WebSocketServer to use.\n   * When provided, the server does not create its own.\n   */
  server?: { httpServer: Server; wss: WebSocketServer };
}

export interface StartedLocalServer {
  /** Base URL used by `y-websocket` clients. The room is appended as `/<room>`. */
  baseUrl: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

/**\n * Build the full WebSocket URL for a given room.\n *\n * The `y-websocket` client appends the room name to the base URL as a path.\n */
export function roomUrl(baseUrl: string, room: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${trimmed}/${room}`;
}

/**\n * Close code used for unauthorized or rejected collaboration connections.\n *\n * This sits in the RFC 6455 private-use range so clients can distinguish\n * deliberate permission failures from transient network errors.\n */
export const CLOSE_CODE_UNAUTHORIZED = 4401;
export const CLOSE_CODE_FORBIDDEN = 4403;
export const CLOSE_CODE_NOT_FOUND = 4404;
export const CLOSE_CODE_CONFLICT = 4409;

/**\n * Reason sent on rejected collaboration connections.\n *\n * These are intentionally generic in production to avoid leaking project or\n * file existence. They are more specific in tests.\n */
export const CLOSE_REASON_UNAUTHORIZED = 'unauthorized';
export const CLOSE_REASON_FORBIDDEN = 'forbidden';
export const CLOSE_REASON_NOT_FOUND = 'not_found';
export const CLOSE_REASON_CONFLICT = 'conflict';

export async function startLocalServer(
  options: LocalServerOptions = {},
): Promise<StartedLocalServer> {
  const host = options.host ?? 'localhost';
  const port = options.port ?? 0;
  const auth = options.auth;
  const authorization = options.authorization;
  const injected = options.server;

  const registry = new InMemoryConnectionRegistry();

  const server = injected?.httpServer ?? createHttpServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.end('okay');
  });

  const wss = injected?.wss ?? new WebSocketServer({ noServer: true });

  wss.on('connection', (conn, request) => {
    const identity = registry.get(conn);
    if (!identity) {
      conn.close(CLOSE_CODE_UNAUTHORIZED, CLOSE_REASON_UNAUTHORIZED);
      return;
    }

    if (identity.editable) {
      setupEditableWSConnection(registry, conn, request);
      return;
    }

    setupReadOnlyWSConnection(registry, conn, request);
  });

  server.on('upgrade', (request, socket, head) => {
    // Reject non-WebSocket upgrades early and safely.
    if (!request.headers.upgrade || !request.url) {
      socket.destroy();
      return;
    }

    // Authentication and authorization gate.
    // Yjs synchronization must not begin until this succeeds.
    const gate = (async () => {
      if (auth && authorization) {
        const identity = await authorizeAndCreateIdentity(request, auth, authorization);

        const conn = await new Promise<WS>((resolve, reject) => {
          wss.handleUpgrade(request, upgradeSocket(socket), head, (ws, req) => {
            resolve(ws);
          });
        });

        registry.set(conn, identity);
        wss.emit('connection', conn, request);
      } else {
        // Unauthenticated development mode: allow the standard y-websocket flow.
        const conn = await new Promise<WS>((resolve) => {
          wss.handleUpgrade(request, upgradeSocket(socket), head, (ws) => {
            resolve(ws);
          });
        });

        registry.set(conn, {
          userId: 'dev',
          projectId: 'dev',
          fileId: 'dev',
          role: 'member',
          editable: true,
        });
        wss.emit('connection', conn, request);
      }
    })();

    gate.catch((error) => {
      if (socket.destroyed) {
        return;
      }
      const reason = closeReasonFor(error);
      const code = closeCodeFor(error);
      const status = error instanceof AuthAuthorizationError ? '403 Forbidden' : '401 Unauthorized';
      socket.write(`HTTP/1.1 ${status}\r\n` +
        `Connection: Close\r\n` +
        `X-Close-Code: ${code}\r\n` +
        `X-Close-Reason: ${reason}\r\n` +
        `\r\n`);
      socket.end();
    });
  });

  const listening = new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => resolve());
  });

  await listening;

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Local collaboration server did not bind to a local address');
  }

  const actualPort =
    typeof address === 'object' && 'port' in address ? address.port : port;

  return {
    baseUrl: `ws://${host}:${actualPort}`,
    host,
    port: actualPort,
    async close() {
      wss.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

async function authorizeAndCreateIdentity(
  request: IncomingMessage,
  auth: Auth,
  authorization: AuthorizationService,
): Promise<AuthorizationIdentity> {
  const token = extractAuthToken(request);
  const jwt = await auth.verify(token);
  const { projectId, fileId, mode } = parseRequestIdentity(request);

  const result = await authorization.authorize(jwt, projectId, fileId, mode);

  if (mode === 'read-write' && !result.editable) {
    throw new AuthAuthorizationError(CLOSE_REASON_FORBIDDEN);
  }

  return {
    userId: result.userId,
    projectId: result.projectId,
    fileId: result.fileId,
    role: result.role,
    editable: result.editable,
  };
}

function extractAuthToken(request: IncomingMessage): string {
  const header = request.headers.authorization;
  if (typeof header === 'string') {
    const lowered = header.toLowerCase();
    if (lowered.startsWith('bearer ')) {
      return header.slice('bearer '.length);
    }
  }

  // Fallback: query parameter for tests that cannot set headers.
  if (request.url) {
    const parsed = new URL(request.url, 'http://localhost');
    const token = parsed.searchParams.get('token');
    if (typeof token === 'string' && token.length > 0) {
      return token;
    }
  }

  throw new AuthVerificationError('Missing auth token');
}

function parseRequestIdentity(
  request: IncomingMessage,
): { projectId: string; fileId: string; mode: 'read-write' | 'read-only' } {
  const room = ((request.url ?? '').split('?')[0] || '').slice(1);
  const parts = room.split(':');

  if (parts.length >= 3 && parts[0] === 'tandem') {
    const parsed = request.url ? new URL(request.url, 'http://localhost') : new URL('http://localhost');
    const mode = parsed.searchParams.get('mode') === 'read-only' ? 'read-only' : 'read-write';
    return {
      projectId: parts[1],
      fileId: parts[2],
      mode,
    };
  }

  const parsed = request.url ? new URL(request.url, 'http://localhost') : new URL('http://localhost');
  const projectId = parsed.searchParams.get('projectId');
  const fileId = parsed.searchParams.get('fileId');
  const mode = parsed.searchParams.get('mode') === 'read-only' ? 'read-only' : 'read-write';

  if (!projectId || !fileId) {
    throw new AuthVerificationError('Missing project or file identity');
  }

  return { projectId, fileId, mode };
}

function closeReasonFor(error: unknown): string {
  if (error instanceof AuthVerificationError) {
    return CLOSE_REASON_UNAUTHORIZED;
  }
  if (error instanceof AuthAuthorizationError) {
    return CLOSE_REASON_FORBIDDEN;
  }
  return CLOSE_REASON_UNAUTHORIZED;
}

function closeCodeFor(error: unknown): number {
  if (error instanceof AuthAuthorizationError) {
    return CLOSE_CODE_FORBIDDEN;
  }
  return CLOSE_CODE_UNAUTHORIZED;
}

function setupEditableWSConnection(registry: ConnectionRegistry, conn: WS, request: IncomingMessage): void {
  setupWSConnection(conn, request);
}

function setupReadOnlyWSConnection(registry: ConnectionRegistry, conn: WS, request: IncomingMessage): void {
  const room = ((request.url ?? '').split('?')[0] || '').slice(1);
  const doc = getYDoc(room, true);

  doc.conns.set(conn, new Set());

  conn.binaryType = 'arraybuffer';

  console.log('SETUP_READONLY', { room });

  conn.on('message', (data: unknown) => {
    handleReadOnlyWSMessage(doc, conn, data);
  });

  conn.on('close', () => {
    doc.conns.delete(conn);
    console.log('READONLY_CLOSE');
  });

  conn.on('error', (err) => {
    console.log('READONLY_ERROR', err.message);
  });

  // Send current state to the read-only client on connect.
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeSyncStep1(encoder, doc as unknown as Y.Doc);
  const buf = encoding.toUint8Array(encoder);
  console.log('SENDING_INIT_STATE', { length: buf.length });
  send(conn, buf);
}

function handleReadOnlyWSMessage(doc: unknown, conn: WS, data: unknown): void {
  const messageType = tryReadMessageType(data);
  if (messageType === messageSync) {
    handleReadOnlySyncMessage(doc, conn, data as ArrayBuffer);
    return;
  }
}

function tryReadMessageType(data: unknown): number | null {
  try {
    return decoding.readVarUint(decoding.createDecoder(new Uint8Array(data as ArrayBuffer)));
  } catch {
    return null;
  }
}

function handleReadOnlySyncMessage(doc: unknown, conn: WS, data: ArrayBuffer): void {
  console.log('HANDLE_READONLY_SYNC', { length: data.byteLength });
  // Do not process updates from the read-only client.
  // Drop the message to prevent the read-only client from modifying the document.
  console.log('HANDLE_READONLY_SYNC_DROPPED');
}

function send(conn: WS, m: Uint8Array): void {
  console.log('SEND', { readyState: conn.readyState });
  if (conn.readyState !== 0 && conn.readyState !== 1) {
    console.log('SEND_CLOSE_NOT_OPEN');
    conn.close();
    return;
  }
  try {
    conn.send(m, {}, (err) => {
      console.log('SEND_CALLBACK', { err: err ? err.message : null });
      if (err != null) conn.close();
    });
  } catch (e) {
    console.log('SEND_THROW', e.message);
    conn.close();
  }
}

/** Name of the environment variable used by the official y-websocket server binary. */
export const PORT_ENV = 'PORT';
export const HOST_ENV = 'HOST';
export const DEFAULT_PORT = number.parseInt('1234', 10);
