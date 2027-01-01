import { createServer as createHttpServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { docs, getYDoc } from '@y/websocket-server/utils';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as number from 'lib0/number';
import type { Server } from 'node:http';
import { Auth, AuthVerificationError, AuthAuthorizationError, type VerifiedJwt } from './auth.js';
import {
  roomName,
  parseRoomName,
  type DocumentPersistence,
  type DurabilityAck,
  type ShutdownReport,
} from './persistence.js';
import type { CheckpointEngine } from './checkpoints.js';
import {
  RepositoryConnectionService,
  GitBranchService,
  GitWorkflowService,
  GitPushService,
  BranchExistsError,
  BranchNotFoundError,
  BranchOperationError,
  BranchProtectedError,
  BranchRefConflictError,
  BranchSwitchConflictError,
  CommitFailedError,
  GitAuthorizationError,
  GitError,
  GitInputError,
  InvalidRepositoryError,
  NoStagedChangesError,
  PushAuthenticationError,
  PushAuthenticationRequiredError,
  PushError,
  PushNetworkError,
  PushRejectedError,
  RepositoryConflictError,
  RepositoryEmptyError,
  RepositoryExistsError,
  RepositoryImportError,
  RepositoryNotFoundError,
  StagingError,
  WorkspaceSyncError,
} from './git/index.js';
import {
  AuthorizationService,
  type AuthorizationResult,
  type CollaborationRole,
} from './authorization.js';
import type net from 'node:net';
import type { GitHubIntegrationService } from './git/githubService.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { WebSocket as WS } from 'ws';

const messageSync = 0;
const messageAwareness = 1;
const messageDurabilityProbe = 4;
const messageDurabilityAck = 5;

const SHUTDOWN_DEFAULT_REPORT: ShutdownReport = { flushed: true, outstanding: 0, rooms: 0 };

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

interface AuthorizedSession {
  identity: AuthorizationIdentity;
  jwt: VerifiedJwt;
  accessToken: string;
  requestedMode: 'read-write' | 'read-only';
}

interface ConnectionSession extends AuthorizedSession {
  conn: WS;
}

type SharedDocument = ReturnType<typeof getYDoc> & {
  whenInitialized?: Promise<void>;
  conns: Map<unknown, Set<number>>;
};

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
  /**
   * Interval in milliseconds for re-checking active connections against the
   * authorization service. 0 or undefined disables periodic revalidation.
   */
  revalidationIntervalMs?: number;
  /** Optional durable persistence adapter. */
  persistence?: DocumentPersistence | null;
  /** Optional automatic checkpoint engine. */
  checkpointEngine?: CheckpointEngine | null;
  /** Optional repository connection service for Git import endpoints. */
  repoConnections?: RepositoryConnectionService | null;
  /** Optional Git branch service for branch management endpoints. */
  gitBranches?: GitBranchService | null;
  /** Optional Git workflow service for changes, staging, commit and history endpoints. */
  gitWorkflow?: GitWorkflowService | null;
  /** Optional Git push service for remote push endpoints. */
  gitPush?: GitPushService | null;
  /** Optional GitHub integration service. */
  github?: GitHubIntegrationService | null;
  /** Optional execution service. */
  execution?: import('./execution/executionService.js').ExecutionService | null;
  /** Optional terminal service. */
  terminal?: import('./execution/terminalService.js').TerminalService | null;
  /** Optional preview service. */
  preview?: import('./execution/previewService.js').PreviewService | null;
  /** Browser origins allowed to call the collaboration HTTP endpoints. */
  corsAllowedOrigins?: string[];
}

export interface StartedLocalServer {
  /** Base URL used by `y-websocket` clients. The room is appended as `/<room>`. */
  baseUrl: string;
  host: string;
  port: number;
  close(): Promise<ShutdownReport>;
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
export const CLOSE_CODE_RECOVERY_REQUIRED = 4412;
export const CLOSE_CODE_OVERLOAD = 4429;
export const CLOSE_CODE_PERSISTENCE_UNAVAILABLE = 4503;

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
  const revalidationIntervalMs = options.revalidationIntervalMs ?? 0;
  const persistence = options.persistence ?? null;
  const checkpointEngine = options.checkpointEngine ?? null;
  const repoConnections = options.repoConnections ?? null;
  const gitBranches = options.gitBranches ?? null;
  const gitWorkflow = options.gitWorkflow ?? null;
  const gitPush = options.gitPush ?? null;
  const github = options.github ?? null;
  const execution = options.execution ?? null;
  const terminal = options.terminal ?? null;
  const preview = options.preview ?? null;
  const allowedOrigins = new Set(
    (options.corsAllowedOrigins ?? []).map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean),
  );

  // Fail closed: never run collaboration without authentication and
  // authorization configured.
  if (!auth || !authorization) {
    throw new Error('Authentication and authorization must be configured');
  }

  const registry = new InMemoryConnectionRegistry();
  const sessions = new Map<WS, ConnectionSession>();
  const evictionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let shuttingDown = false;

  const handleHttpRequest = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://localhost');

    // Allow only explicitly trusted browser origins to call the collaboration
    // HTTP endpoints. Reflecting an arbitrary Origin would let any website
    // make authenticated cross-origin requests with a user's bearer token.
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin.trim().replace(/\/+$/, '') : '';
    const originAllowed = origin.length > 0 && allowedOrigins.has(origin);

    if (originAllowed) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      response.setHeader('Access-Control-Max-Age', '86400');
    }

    if (request.method === 'OPTIONS') {
      if (!originAllowed) {
        response.writeHead(403, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'origin_not_allowed' }));
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.end('okay');
      return;
    }

    if (request.method === 'POST' && url.pathname === '/invalidate-document') {
      await handleInvalidateDocument(request, response);
      return;
    }

    if (url.pathname.startsWith('/git/')) {
      await handleGitRequest(
        request,
        response,
        url,
        auth,
        repoConnections,
        gitBranches,
        gitWorkflow,
        gitPush,
      );
      return;
    }

    if (url.pathname.startsWith('/github/')) {
      await handleGitHubRequest(request, response, url, auth, authorization, github, repoConnections);
      return;
    }

    if (
      url.pathname.startsWith('/execution/') ||
      url.pathname.startsWith('/terminal/') ||
      url.pathname.startsWith('/preview/')
    ) {
      if (!execution || !terminal || !preview) {
        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'execution_unavailable' }));
        return;
      }
      const { handleExecutionRequest } = await import('./execution/executionRoutes.js');
      await handleExecutionRequest(request, response, url, {
        execution,
        terminal,
        preview,
        authorization,
        auth,
      });
      return;
    }

    if (request.method !== 'POST' || url.pathname !== '/named-versions') {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

      const header = request.headers.authorization;
      let token: string | null = null;
      if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
        token = header.slice('bearer '.length);
      }
      if (!token) {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const jwt = await auth.verify(token);
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const title = typeof body.title === 'string' ? body.title : '';
      const description = typeof body.description === 'string' ? body.description : '';
      const scope = body.scope === 'file' ? 'file' : 'project';
      const fileId = typeof body.fileId === 'string' ? body.fileId : null;

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'invalid_project' }));
        return;
      }
      if (!title.trim()) {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'title_required' }));
        return;
      }

      const role = await authorization.verifyProjectRole(jwt, projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        response.writeHead(403, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }

      if (scope === 'file') {
        if (!fileId || !(await authorization.verifyFileAccess(fileId, projectId, token))) {
          response.writeHead(404, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ error: 'file_not_found' }));
          return;
        }
      }

      if (!checkpointEngine) {
        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'checkpoint_engine_unavailable' }));
        return;
      }

      if (persistence) {
        await persistence.flushAll();
      }

      const result = await checkpointEngine.createNamedVersion(
        projectId,
        jwt.userId,
        title,
        description,
        scope,
        fileId,
      );

      if (result.status === 'failed') {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: result.reason ?? 'named_version_failed' }));
        return;
      }

      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        status: result.status,
        versionId: result.versionId,
        createdAt: result.createdAt,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'named_version_failed';
      const status = message.toLowerCase().includes('unauthorized') || message.toLowerCase().includes('not a project member')
        ? 401
        : message.toLowerCase().includes('forbidden')
          ? 403
          : 500;
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: message }));
    }
  };

  const handleInvalidateDocument = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

      const header = request.headers.authorization;
      let token: string | null = null;
      if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
        token = header.slice('bearer '.length);
      }
      if (!token) {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const jwt = await auth.verify(token);
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const fileId = typeof body.fileId === 'string' ? body.fileId : null;

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'invalid_project' }));
        return;
      }

      const role = await authorization.verifyProjectRole(jwt, projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        response.writeHead(403, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }

      if (fileId) {
        if (!(await authorization.verifyFileAccess(fileId, projectId, token))) {
          response.writeHead(404, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ error: 'file_not_found' }));
          return;
        }
      }

      const roomsToInvalidate: string[] = [];
      if (fileId) {
        roomsToInvalidate.push(roomName(projectId, fileId));
      } else {
        for (const session of sessions.values()) {
          if (session.identity.projectId === projectId) {
            roomsToInvalidate.push(roomName(session.identity.projectId, session.identity.fileId));
          }
        }
        for (const room of docs.keys()) {
          const parsed = parseRoomName(room);
          if (parsed && parsed.projectId === projectId) roomsToInvalidate.push(room);
        }
      }

      const uniqueRooms = Array.from(new Set(roomsToInvalidate));

      if (persistence) {
        if (fileId) {
          persistence.invalidateRoom(projectId, fileId);
        } else {
          persistence.invalidateProject(projectId);
        }
      }

      for (const room of uniqueRooms) {
        closeRoomConnections(room, CLOSE_CODE_CONFLICT, CLOSE_REASON_CONFLICT);
        docs.delete(room);
        const doc = docs.get(room);
        if (doc) {
          try { doc.destroy(); } catch { /* already destroyed */ }
        }
      }

      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok', invalidated: uniqueRooms.length }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'invalidation_failed';
      const status = message.toLowerCase().includes('unauthorized') || message.toLowerCase().includes('not a project member')
        ? 401
        : message.toLowerCase().includes('forbidden')
          ? 403
          : 500;
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: message }));
    }
  };

  const server = injected?.httpServer ?? createHttpServer((request, response) => {
    void handleHttpRequest(request, response);
  });

  const wss = injected?.wss ?? new WebSocketServer({ noServer: true });

  const scheduleEviction = (projectId: string, fileId: string, doc: SharedDocument): void => {
    if (!persistence || shuttingDown) return;
    const room = roomName(projectId, fileId);
    if (evictionTimers.has(room)) return;
    const timer = setTimeout(() => {
      evictionTimers.delete(room);
      if (shuttingDown || doc.conns.size > 0) return;
      void persistence.evictRoom(projectId, fileId).then((evicted) => {
        if (!evicted || shuttingDown || doc.conns.size > 0) return;
        docs.delete(room);
        try {
          doc.destroy();
        } catch {
          // Already destroyed.
        }
      });
    }, 200);
    timer.unref?.();
    evictionTimers.set(room, timer);
  };

  const closeRoomConnections = (
    room: string,
    code: number,
    reason: string,
  ): void => {
    for (const session of Array.from(sessions.values())) {
      if (roomName(session.identity.projectId, session.identity.fileId) !== room) continue;
      sessions.delete(session.conn);
      registry.delete(session.conn);
      try {
        session.conn.close(code, reason);
      } catch {
        // Socket already closed.
      }
    }
  };

  if (persistence) {
    persistence.setLifecycleHandler({
      onRoomBlocked(room, reason) {
        if (reason === 'overloaded') {
          closeRoomConnections(room, CLOSE_CODE_OVERLOAD, 'persistence_overloaded');
        } else if (reason === 'deleted') {
          closeRoomConnections(room, CLOSE_CODE_NOT_FOUND, CLOSE_REASON_NOT_FOUND);
        } else if (reason === 'recovery') {
          closeRoomConnections(room, CLOSE_CODE_RECOVERY_REQUIRED, 'recovery_required');
        } else {
          closeRoomConnections(room, CLOSE_CODE_PERSISTENCE_UNAVAILABLE, 'persistence_unavailable');
        }
      },
    });
  }

  wss.on('connection', (conn, request) => {
    const identity = registry.get(conn);
    if (!identity) {
      conn.close(CLOSE_CODE_UNAUTHORIZED, CLOSE_REASON_UNAUTHORIZED);
      return;
    }

    conn.on('close', () => {
      sessions.delete(conn);
      registry.delete(conn);
    });

    const onClosed = (doc: SharedDocument): void => {
      if (doc.conns.size === 0) {
        scheduleEviction(identity.projectId, identity.fileId, doc);
      }
    };

    const setup = identity.editable
      ? setupEditableWSConnection(persistence, identity, conn, request, onClosed, checkpointEngine)
      : setupReadOnlyWSConnection(persistence, identity, conn, request, onClosed);

    void setup.catch((error: unknown) => {
      console.error(JSON.stringify({
        event: 'collaboration_connection_setup_failed',
        reason: error instanceof Error ? error.message : 'unknown',
      }));
      try {
        conn.close(CLOSE_CODE_PERSISTENCE_UNAVAILABLE, 'persistence_unavailable');
      } catch {
        // Socket already closed.
      }
    });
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
      const session = await authorizeAndCreateSession(request, auth, authorization);

      const conn = await new Promise<WS>((resolve) => {
        wss.handleUpgrade(request, upgradeSocket(socket), head, (ws) => {
          resolve(ws);
        });
      });

      registry.set(conn, session.identity);
      sessions.set(conn, { ...session, conn });
      wss.emit('connection', conn, request);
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

  let revalidating = false;
  const closeSession = (session: ConnectionSession, code: number, reason: string): void => {
    if (sessions.get(session.conn) === session) {
      sessions.delete(session.conn);
      registry.delete(session.conn);
    }
    try {
      session.conn.close(code, reason);
    } catch {
      // Socket already closed.
    }
  };

  const revalidateSessions = async (): Promise<void> => {
    if (revalidating) {
      return;
    }
    revalidating = true;
    try {
      for (const session of Array.from(sessions.values())) {
        if (session.conn.readyState !== 0 && session.conn.readyState !== 1) {
          sessions.delete(session.conn);
          registry.delete(session.conn);
          continue;
        }

        const nowSeconds = Math.floor(Date.now() / 1000);
        if (session.jwt.expiresAt <= nowSeconds) {
          closeSession(session, CLOSE_CODE_UNAUTHORIZED, CLOSE_REASON_UNAUTHORIZED);
          continue;
        }

        let result: AuthorizationResult;
        try {
          result = await authorization.authorize(
            session.jwt,
            session.identity.projectId,
            session.identity.fileId,
            session.requestedMode,
            session.accessToken,
          );
        } catch {
          // Membership removed, file removed, or lookup failed: fail closed.
          closeSession(session, CLOSE_CODE_FORBIDDEN, CLOSE_REASON_FORBIDDEN);
          continue;
        }

        if (result.editable !== session.identity.editable) {
          // Edit rights changed (for example editor downgraded to viewer).
          // Close so the client must reconnect and be authorized again.
          closeSession(session, CLOSE_CODE_FORBIDDEN, CLOSE_REASON_FORBIDDEN);
          continue;
        }

        if (result.role !== session.identity.role) {
          session.identity = { ...session.identity, role: result.role };
          registry.set(session.conn, session.identity);
        }
      }
    } finally {
      revalidating = false;
    }
  };

  let revalidationTimer: ReturnType<typeof setInterval> | null = null;
  if (revalidationIntervalMs > 0) {
    revalidationTimer = setInterval(() => {
      void revalidateSessions();
    }, revalidationIntervalMs);
    revalidationTimer.unref?.();
  }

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
    async close(): Promise<ShutdownReport> {
      shuttingDown = true;
      if (revalidationTimer) {
        clearInterval(revalidationTimer);
      }
      if (persistence) persistence.setLifecycleHandler(null);
      for (const timer of evictionTimers.values()) clearTimeout(timer);
      evictionTimers.clear();

      for (const client of wss.clients) {
        try {
          client.close(1001, 'server_shutdown');
        } catch {
          // Socket already closed.
        }
      }
      const forceCloseTimer = setTimeout(() => {
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {
            // Socket already closed.
          }
        }
      }, 1000);
      forceCloseTimer.unref?.();
      wss.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
          else resolve();
        });
      });
      clearTimeout(forceCloseTimer);

      if (!persistence) return SHUTDOWN_DEFAULT_REPORT;
      return persistence.flushAll();
    },
  };
}

async function authorizeAndCreateSession(
  request: IncomingMessage,
  auth: Auth,
  authorization: AuthorizationService,
): Promise<AuthorizedSession> {
  const token = extractAuthToken(request);
  const jwt = await auth.verify(token);
  const { projectId, fileId, mode } = parseRequestIdentity(request);

  const result = await authorization.authorize(jwt, projectId, fileId, mode, token);

  if (mode === 'read-write' && !result.editable) {
    throw new AuthAuthorizationError(CLOSE_REASON_FORBIDDEN);
  }

  return {
    identity: {
      userId: result.userId,
      projectId: result.projectId,
      fileId: result.fileId,
      role: result.role,
      editable: result.editable,
    },
    jwt,
    accessToken: token,
    requestedMode: mode,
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

async function setupEditableWSConnection(
  persistence: DocumentPersistence | null,
  identity: AuthorizationIdentity,
  conn: WS,
  request: IncomingMessage,
  onClosed: (doc: SharedDocument) => void,
  checkpointEngine: CheckpointEngine | null = null,
): Promise<void> {
  const room = roomName(identity.projectId, identity.fileId);
  const doc = getYDoc(room, true) as SharedDocument;
  await doc.whenInitialized;

  if (isRoomBlocked(persistence, identity, conn, room, doc)) return;

  conn.binaryType = 'arraybuffer';
  doc.conns.set(conn, new Set());

  conn.on('message', (message: unknown) => {
    handleEditableWSMessage(doc, conn, message);
  });
  conn.on('message', (message: unknown) => {
    handleDurabilityProbeFrame(persistence, identity, conn, message);
  });

  let pongReceived = true;
  const pingInterval = setInterval(() => {
    if (!pongReceived) {
      closeDocumentConnection(doc, conn, room);
      clearInterval(pingInterval);
    } else if (doc.conns.has(conn)) {
      pongReceived = false;
      try {
        conn.ping();
      } catch {
        closeDocumentConnection(doc, conn, room);
        clearInterval(pingInterval);
      }
    }
  }, 30000);
  pingInterval.unref?.();

  if (checkpointEngine) {
    const docUpdateHandler = (update: Uint8Array, origin: unknown): void => {
      if (origin !== conn) return;
      checkpointEngine.recordEdit(identity.projectId, identity.userId, {
        count: 1,
        bytes: update.byteLength,
      });
    };
    doc.on('update', docUpdateHandler);
    conn.on('close', () => {
      doc.off('update', docUpdateHandler);
      void checkpointEngine.completeSession(identity.projectId, identity.userId).catch(() => {
        // Checkpoint failures must not break connection handling.
      });
    });
  }

  conn.on('close', () => {
    removeDocumentConnection(doc, conn);
    clearInterval(pingInterval);
    onClosed(doc);
  });
  conn.on('pong', () => {
    pongReceived = true;
  });

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeSyncStep1(encoder, doc);
  send(conn, encoding.toUint8Array(encoder));

  const awarenessStates = doc.awareness.getStates();
  if (awarenessStates.size > 0) {
    const awarenessEncoder = encoding.createEncoder();
    encoding.writeVarUint(awarenessEncoder, messageAwareness);
    encoding.writeVarUint8Array(
      awarenessEncoder,
      awarenessProtocol.encodeAwarenessUpdate(doc.awareness, Array.from(awarenessStates.keys())),
    );
    send(conn, encoding.toUint8Array(awarenessEncoder));
  }
}

function isRoomBlocked(
  persistence: DocumentPersistence | null,
  identity: AuthorizationIdentity,
  conn: WS,
  room: string,
  doc: SharedDocument,
): boolean {
  if (!persistence) return false;
  const status = persistence.getRoomStatus(identity.projectId, identity.fileId);
  if (status === 'ok') return false;

  const code = status === 'recovery' ? CLOSE_CODE_RECOVERY_REQUIRED : CLOSE_CODE_PERSISTENCE_UNAVAILABLE;
  const reason = status === 'recovery' ? 'recovery_required' : 'persistence_unavailable';
  try {
    conn.close(code, reason);
  } catch {
    // Socket already closed.
  }
  // Keep an overloaded document in memory: its queued updates may still flush
  // and must not be replaced by a fresh load while the queue is recovering.
  if (status !== 'overloaded' && doc.conns.size === 0) {
    docs.delete(room);
    try {
      doc.destroy();
    } catch {
      // Already destroyed.
    }
  }
  return true;
}

function handleEditableWSMessage(doc: SharedDocument, conn: WS, data: unknown): void {
  try {
    const bytes = toBytes(data);
    const encoder = encoding.createEncoder();
    const decoder = decoding.createDecoder(bytes);
    const messageType = decoding.readVarUint(decoder);
    switch (messageType) {
      case messageSync:
        encoding.writeVarUint(encoder, messageSync);
        syncProtocol.readSyncMessage(decoder, encoder, doc, conn);
        if (encoding.length(encoder) > 1) {
          send(conn, encoding.toUint8Array(encoder));
        }
        break;
      case messageAwareness:
        awarenessProtocol.applyAwarenessUpdate(
          doc.awareness,
          decoding.readVarUint8Array(decoder),
          conn,
        );
        break;
      default:
        // Custom durability frames are handled by a separate listener.
        break;
    }
  } catch {
    // Ignore malformed frames. The connection stays isolated to this message.
  }
}

function handleDurabilityProbeFrame(
  persistence: DocumentPersistence | null,
  identity: AuthorizationIdentity,
  conn: WS,
  data: unknown,
): void {
  let probeId: string | null = null;
  try {
    const bytes = toBytes(data);
    const decoder = decoding.createDecoder(bytes);
    const messageType = decoding.readVarUint(decoder);
    if (messageType !== messageDurabilityProbe) return;
    const payloadBytes = decoding.readVarUint8Array(decoder);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as { probeId?: unknown; id?: unknown };
    if (typeof payload.probeId === 'string' && payload.probeId.length > 0) probeId = payload.probeId;
    else if (typeof payload.id === 'string' && payload.id.length > 0) probeId = payload.id;
  } catch {
    return;
  }
  if (!probeId) return;
  const id = probeId;
  const respond = (ack: DurabilityAck): void => {
    sendDurabilityAck(conn, ack);
  };
  if (!persistence) {
    respond({ probeId: id, status: 'unavailable', message: 'durable persistence is not configured' });
    return;
  }
  void persistence
    .requestDurableAck(identity.projectId, identity.fileId, id)
    .then(respond)
    .catch(() => respond({ probeId: id, status: 'failed', message: 'durability probe failed' }));
}

function sendDurabilityAck(conn: WS, ack: DurabilityAck): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageDurabilityAck);
  encoding.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify(ack)));
  send(conn, encoding.toUint8Array(encoder));
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data as ArrayBuffer);
}

function removeDocumentConnection(doc: SharedDocument, conn: WS): void {
  const controlledIds = doc.conns.get(conn);
  doc.conns.delete(conn);
  if (controlledIds) {
    awarenessProtocol.removeAwarenessStates(doc.awareness, Array.from(controlledIds), null);
  }
}

function closeDocumentConnection(doc: SharedDocument, conn: WS, room: string): void {
  if (doc.conns.has(conn)) {
    removeDocumentConnection(doc, conn);
  }
  try {
    conn.close();
  } catch {
    // Socket already closed.
  }
  void room;
}

/**
 * Attach a read-only Yjs connection to the shared document.
 *
 * Wire format (matches @y/websocket-server):
 *   [outerMessageType: varUint, ...payload]
 *   outerMessageType 0 = messageSync, 1 = messageAwareness.
 *
 * For messageSync the payload starts with the y-protocols sync message type:
 *   0 = sync step 1, 1 = sync step 2, 2 = document update.
 *
 * A read-only connection may:
 *   - send sync step 1 (its state vector) so the server replies with the
 *     current document state (sync step 2),
 *   - send awareness updates.
 * It must NOT apply sync step 2 or document updates that originate from it.
 */
async function setupReadOnlyWSConnection(
  persistence: DocumentPersistence | null,
  identity: AuthorizationIdentity,
  conn: WS,
  request: IncomingMessage,
  onClosed: (doc: SharedDocument) => void,
): Promise<void> {
  const room = ((request.url ?? '').split('?')[0] || '').slice(1);
  const doc = getYDoc(room, true) as SharedDocument;
  await doc.whenInitialized;

  if (isRoomBlocked(persistence, identity, conn, room, doc)) return;

  doc.conns.set(conn, new Set());

  conn.binaryType = 'arraybuffer';

  conn.on('message', (data: unknown) => {
    handleReadOnlyWSMessage(doc, conn, data);
  });

  conn.on('close', () => {
    removeDocumentConnection(doc, conn);
    onClosed(doc);
  });

  // Send current state to the read-only client on connect (sync step 1).
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeSyncStep1(encoder, doc);
  send(conn, encoding.toUint8Array(encoder));
}

const MAX_READ_ONLY_MESSAGE_BYTES = 64 * 1024;
const MAX_AWARENESS_UPDATE_BYTES = 32 * 1024;

function handleReadOnlyWSMessage(doc: ReturnType<typeof getYDoc>, conn: WS, data: unknown): void {
  const bytes = new Uint8Array(data as ArrayBuffer);
  // Drop oversized frames before decoding. A viewer never needs large frames
  // for sync or awareness.
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_READ_ONLY_MESSAGE_BYTES) {
    return;
  }
  const decoder = decoding.createDecoder(bytes);
  try {
    const messageType = decoding.readVarUint(decoder);

    if (messageType === messageSync) {
      const syncMessageType = decoding.readVarUint(decoder);

      if (syncMessageType === 0) {
        // Sync step 1: reply with sync step 2 containing current state relative
        // to the viewer's state vector. This lets the viewer sync read-only.
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageSync);
        syncProtocol.writeSyncStep2(encoder, doc, decoding.readVarUint8Array(decoder));
        send(conn, encoding.toUint8Array(encoder));
      }
      // Sync step 2 (1) and document updates (2) from a viewer are ignored.
      // They never reach doc, so the authoritative document is unchanged.
      return;
    }

    if (messageType === messageAwareness) {
      const update = decoding.readVarUint8Array(decoder);
      if (update.byteLength === 0 || update.byteLength > MAX_AWARENESS_UPDATE_BYTES) {
        return;
      }
      // Malformed awareness JSON throws and is caught by the outer handler.
      awarenessProtocol.applyAwarenessUpdate(doc.awareness, update, conn);
      return;
    }
  } catch {
    // Ignore malformed messages from a read-only connection.
  }
}

function send(conn: WS, m: Uint8Array): void {
  if (conn.readyState !== 0 && conn.readyState !== 1) {
    conn.close();
    return;
  }
  try {
    conn.send(m, {}, (err) => {
      if (err != null) conn.close();
    });
  } catch {
    conn.close();
  }
}

/** Name of the environment variable used by the official y-websocket server binary. */
export const PORT_ENV = 'PORT';
export const HOST_ENV = 'HOST';
export const DEFAULT_PORT = number.parseInt('1234', 10);

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GitInputError('Invalid request body');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new GitInputError('Invalid request body');
  }
  return parsed as Record<string, unknown>;
}

// GitHub OAuth and provider errors need a wired GitHub provider module.
// This phase adds the endpoint scaffolding and provider interface only.
// The handler currently fails closed until that provider is wired.
function mapGitHubError(error: unknown): { status: number; body: Record<string, unknown> } {
  if (error instanceof AuthVerificationError) {
    return { status: 401, body: { error: 'unauthorized' } };
  }
  if (error instanceof AuthAuthorizationError) {
    return { status: 403, body: { error: 'forbidden' } };
  }
  if (error instanceof GitInputError) {
    return { status: 400, body: { error: error.message, code: error.code } };
  }
  return { status: 500, body: { error: 'github_request_failed' } };
}

async function handleGitHubRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  auth: Auth,
  authorization: AuthorizationService,
  github: GitHubIntegrationService | null,
  repoConnections: RepositoryConnectionService | null,
): Promise<void> {
  const sendJson = (status: number, body: unknown): void => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };

  const mapError = (error: unknown): { status: number; body: Record<string, unknown> } => {
    if (error instanceof AuthVerificationError) return { status: 401, body: { error: 'unauthorized' } };
    if (error instanceof AuthAuthorizationError) return { status: 403, body: { error: 'forbidden' } };
    if (error instanceof GitInputError) return { status: 400, body: { error: error.message, code: error.code } };
    if (error instanceof GitAuthorizationError) return { status: 403, body: { error: error.message } };
    if (error && typeof error === 'object' && 'status' in error) {
      const status = Number((error as { status: unknown }).status);
      const message = error instanceof Error ? error.message : 'github_request_failed';
      if (status === 401) return { status: 401, body: { error: 'github_auth_invalid' } };
      if (status === 404) return { status: 404, body: { error: 'github_not_found' } };
      if (status === 429) return { status: 429, body: { error: 'github_rate_limited' } };
      return { status: 502, body: { error: message } };
    }
    return { status: 500, body: { error: 'github_request_failed' } };
  };

  if (!github) {
    sendJson(503, { error: 'github_unavailable' });
    return;
  }

  try {
    // Account status
    if (request.method === 'GET' && url.pathname === '/github/account/status') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const status = await github.getAccountStatus(jwt.userId);
      sendJson(200, status);
      return;
    }

    // OAuth start
    if (request.method === 'POST' && url.pathname === '/github/oauth/start') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const body = await readJsonBody(request);
      const result = github.startOAuth(jwt.userId);
      sendJson(200, result);
      return;
    }

    // OAuth callback
    if (request.method === 'POST' && url.pathname === '/github/oauth/callback') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const body = await readJsonBody(request);
      const code = typeof body.code === 'string' ? body.code : '';
      const state = typeof body.state === 'string' ? body.state : '';
      const status = await github.completeOAuth(jwt.userId, code, state);
      sendJson(200, status);
      return;
    }

    // Disconnect
    if (request.method === 'POST' && url.pathname === '/github/disconnect') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      await github.disconnect(jwt.userId);
      sendJson(200, { disconnected: true });
      return;
    }

    // List repositories
    if (request.method === 'GET' && url.pathname === '/github/repositories') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const repos = await github.listRepositories(jwt.userId);
      sendJson(200, { repositories: repos });
      return;
    }

    // Branches for a repo
    if (request.method === 'GET' && url.pathname === '/github/branches') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const branches = await github.listBranches(jwt.userId, owner, repo);
      sendJson(200, { branches });
      return;
    }

    // Sync status
    if (request.method === 'GET' && url.pathname === '/github/sync-status') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const projectId = url.searchParams.get('projectId') ?? '';
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const branch = url.searchParams.get('branch') ?? '';
      try {
        await authorization.verifyProjectRole(jwt, projectId, token);
      } catch {
        throw new GitAuthorizationError('Not a project member');
      }
      // local sha from connection/store not available here; read from query if provided
      const localSha = url.searchParams.get('localSha');
      const status = await github.getSyncStatus(jwt.userId, owner, repo, branch, localSha);
      sendJson(200, status);
      return;
    }

    // Pull requests list
    if (request.method === 'GET' && url.pathname === '/github/pull-requests') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const state = (url.searchParams.get('state') as 'open' | 'closed' | 'all') ?? 'open';
      const prs = await github.listPullRequests(jwt.userId, owner, repo, state);
      sendJson(200, { pullRequests: prs });
      return;
    }

    // Pull request detail
    const prDetailMatch = /^\/github\/pull-requests\/(\d+)$/.exec(url.pathname);
    if (request.method === 'GET' && prDetailMatch) {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const number = Number(prDetailMatch[1]);
      const detail = await github.getPullRequest(jwt.userId, owner, repo, number);
      const files = await github.listPullRequestFiles(jwt.userId, owner, repo, number);
      sendJson(200, { pullRequest: detail, files });
      return;
    }

    // Create pull request
    if (request.method === 'POST' && url.pathname === '/github/pull-requests') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const body = await readJsonBody(request);
      const owner = typeof body.owner === 'string' ? body.owner : '';
      const repo = typeof body.repo === 'string' ? body.repo : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      if (projectId) {
        try {
          await authorization.verifyProjectRole(jwt, projectId, token);
        } catch {
          throw new GitAuthorizationError('Not a project member');
        }
      }
      const pr = await github.createPullRequest(jwt.userId, owner, repo, {
        title: typeof body.title === 'string' ? body.title : '',
        body: typeof body.body === 'string' ? body.body : undefined,
        head: typeof body.head === 'string' ? body.head : '',
        base: typeof body.base === 'string' ? body.base : '',
      });
      sendJson(200, { pullRequest: pr });
      return;
    }

    // Reviews list
    const reviewsMatch = /^\/github\/pull-requests\/(\d+)\/reviews$/.exec(url.pathname);
    if (request.method === 'GET' && reviewsMatch) {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const number = Number(reviewsMatch[1]);
      const reviews = await github.listReviews(jwt.userId, owner, repo, number);
      sendJson(200, { reviews });
      return;
    }
    if (request.method === 'POST' && reviewsMatch) {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const number = Number(reviewsMatch[1]);
      const body = await readJsonBody(request);
      const event = (typeof body.event === 'string' ? body.event : 'COMMENT') as 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
      const review = await github.submitReview(jwt.userId, owner, repo, number, {
        body: typeof body.body === 'string' ? body.body : undefined,
        event,
      });
      sendJson(200, { review });
      return;
    }

    // Comments list/add
    const commentsMatch = /^\/github\/pull-requests\/(\d+)\/comments$/.exec(url.pathname);
    if (request.method === 'GET' && commentsMatch) {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const number = Number(commentsMatch[1]);
      const comments = await github.listComments(jwt.userId, owner, repo, number);
      sendJson(200, { comments });
      return;
    }
    if (request.method === 'POST' && commentsMatch) {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const owner = url.searchParams.get('owner') ?? '';
      const repo = url.searchParams.get('repo') ?? '';
      const number = Number(commentsMatch[1]);
      const body = await readJsonBody(request);
      const comment = await github.addComment(
        jwt.userId,
        owner,
        repo,
        number,
        typeof body.body === 'string' ? body.body : '',
      );
      sendJson(200, { comment });
      return;
    }

    // Connect repository to project (import)
    if (request.method === 'POST' && url.pathname === '/github/connect-repository') {
      const token = extractAuthToken(request);
      const jwt = await auth.verify(token);
      const body = await readJsonBody(request);
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const owner = typeof body.owner === 'string' ? body.owner : '';
      const repo = typeof body.repo === 'string' ? body.repo : '';
      await authorization.verifyProjectRole(jwt, projectId, token).catch(() => {
        throw new GitAuthorizationError('Not a project member');
      });
      // manage check
      const role = await authorization.verifyProjectRole(jwt, projectId, token);
      if (role !== 'owner' && role !== 'admin') {
        throw new GitAuthorizationError('Only the project owner or an admin can manage this repository');
      }
      const { repository, cloneUrl } = await github.connectRepositoryToProject(jwt, token, projectId, jwt.userId, { owner, repo });
      if (!repoConnections) throw new Error('repository service unavailable');
      const result = await repoConnections.importRepository(
        { jwt, projectId, accessToken: token },
        {
          remoteUrl: cloneUrl,
          provider: 'github',
          providerMetadata: {
            githubRepoId: repository.id,
            fullName: repository.fullName,
            owner: repository.owner,
            name: repository.name,
            defaultBranch: repository.defaultBranch,
            private: repository.private,
            htmlUrl: repository.htmlUrl,
          },
          authToken: await github.getAccessToken(jwt.userId),
        },
      );
      // need token; fetch via account store indirectly not exposed. Instead store token in metadata? no.
      sendJson(200, result);
      return;
    }

    sendJson(404, { error: 'not_found' });
  } catch (error) {
    const mapped = mapError(error);
    sendJson(mapped.status, mapped.body);
  }
}

async function handleGitRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  auth: Auth,
  service: RepositoryConnectionService | null,
  branches: GitBranchService | null,
  workflow: GitWorkflowService | null,
  push: GitPushService | null,
): Promise<void> {
  const sendJson = (status: number, body: Record<string, unknown>): void => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };

  const isBranchPath =
    url.pathname === '/git/branches' ||
    url.pathname === '/git/current-branch' ||
    url.pathname.startsWith('/git/branches/');
  const isWorkflowPath =
    url.pathname === '/git/changes' ||
    url.pathname === '/git/stage' ||
    url.pathname === '/git/unstage' ||
    url.pathname === '/git/commit' ||
    url.pathname === '/git/commits';
  const isPushPath = url.pathname === '/git/push';

  if (isBranchPath && !branches) {
    sendJson(503, { error: 'git_unavailable' });
    return;
  }
  if (isWorkflowPath && !workflow) {
    sendJson(503, { error: 'git_unavailable' });
    return;
  }
  if (isPushPath && !push) {
    sendJson(503, { error: 'git_unavailable' });
    return;
  }
  if (!isBranchPath && !isWorkflowPath && !isPushPath && !service) {
    sendJson(503, { error: 'git_unavailable' });
    return;
  }

  try {
    const token = extractAuthToken(request);
    const jwt = await auth.verify(token);

    if (isWorkflowPath && workflow) {
      const actor = (projectId: string) => ({ jwt, projectId, accessToken: token });
      if (request.method === 'GET' && url.pathname === '/git/changes') {
        const projectId = url.searchParams.get('projectId') ?? '';
        const result = await workflow.getChanges(actor(projectId));
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/stage') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await workflow.stage(actor(projectId), {
          path: body.path,
          paths: body.paths,
          all: body.all,
        });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/unstage') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await workflow.unstage(actor(projectId), {
          path: body.path,
          paths: body.paths,
          all: body.all,
        });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/commit') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await workflow.commit(actor(projectId), {
          message: body.message,
          expectedHeadSha: body.expectedHeadSha,
        });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/git/commits') {
        const projectId = url.searchParams.get('projectId') ?? '';
        const branch = url.searchParams.get('branch');
        const limit = url.searchParams.get('limit');
        const offset = url.searchParams.get('offset');
        const result = await workflow.listHistory(actor(projectId), {
          branch: branch ?? undefined,
          limit: limit ?? undefined,
          offset: offset ?? undefined,
        });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      sendJson(404, { error: 'not_found' });
      return;
    }

    if (isPushPath && push) {
      if (request.method === 'POST' && url.pathname === '/git/push') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await push.push(
          { jwt, projectId, accessToken: token },
          { branch: body.branch },
        );
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      sendJson(404, { error: 'not_found' });
      return;
    }

    if (isBranchPath && branches) {
      const actor = (projectId: string) => ({ jwt, projectId, accessToken: token });
      if (request.method === 'GET' && url.pathname === '/git/branches') {
        const projectId = url.searchParams.get('projectId') ?? '';
        const result = await branches.listBranches(actor(projectId));
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/git/current-branch') {
        const projectId = url.searchParams.get('projectId') ?? '';
        const result = await branches.getCurrentBranch(actor(projectId));
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/branches/create') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await branches.createBranch(actor(projectId), { name: body.name });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/branches/switch') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await branches.switchBranch(actor(projectId), { name: body.name });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/branches/rename') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await branches.renameBranch(actor(projectId), {
          name: body.name,
          newName: body.newName,
        });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/git/branches/delete') {
        const body = await readJsonBody(request);
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const result = await branches.deleteBranch(actor(projectId), { name: body.name });
        sendJson(200, result as unknown as Record<string, unknown>);
        return;
      }
      sendJson(404, { error: 'not_found' });
      return;
    }

    if (!service) {
      sendJson(503, { error: 'git_unavailable' });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/git/connection') {
      const projectId = url.searchParams.get('projectId') ?? '';
      const connection = await service.getConnection({ jwt, projectId, accessToken: token });
      sendJson(200, { connection });
      return;
    }

    if (
      request.method === 'POST' &&
      (url.pathname === '/git/inspect-repository' ||
        url.pathname === '/git/import-repository')
    ) {
      const body = await readJsonBody(request);
      const remoteUrl = typeof body.remoteUrl === 'string' ? body.remoteUrl : '';

      if (url.pathname === '/git/inspect-repository') {
        const projectId =
          typeof body.projectId === 'string' && body.projectId.length > 0
            ? body.projectId
            : undefined;
        const preview = await service.inspectRemote(jwt, token, remoteUrl, projectId);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(preview as unknown as Record<string, unknown>));
        return;
      }

      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const result = await service.importRepository(
        { jwt, projectId, accessToken: token },
        {
          remoteUrl,
          replaceStarterReadme: body.replaceStarterReadme === true,
        },
      );
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(result as unknown as Record<string, unknown>));
      return;
    }

    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'not_found' }));
  } catch (error) {
    const mapped = mapGitError(error);
    response.writeHead(mapped.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(mapped.body));
  }
}

function mapGitError(error: unknown): { status: number; body: Record<string, unknown> } {
  if (error instanceof AuthVerificationError) {
    return { status: 401, body: { error: 'unauthorized' } };
  }
  if (error instanceof AuthAuthorizationError) {
    return { status: 403, body: { error: 'forbidden' } };
  }
  if (error instanceof BranchSwitchConflictError) {
    return {
      status: 409,
      body: {
        error: error.message,
        code: error.code,
        conflicts: error.conflicts.map((conflict) => conflict.path),
        conflictDetails: error.conflicts,
      },
    };
  }
  if (error instanceof PushRejectedError) {
    return {
      status: error.code === 'non_fast_forward' ? 409 : 422,
      body: { error: error.message, code: error.code },
    };
  }
  if (error instanceof PushAuthenticationRequiredError) {
    return { status: 401, body: { error: error.message, code: error.code } };
  }
  if (error instanceof PushAuthenticationError) {
    return { status: 403, body: { error: error.message, code: error.code } };
  }
  if (error instanceof PushNetworkError) {
    return { status: 502, body: { error: error.message, code: error.code } };
  }
  if (
    error instanceof BranchRefConflictError ||
    error instanceof NoStagedChangesError ||
    error instanceof RepositoryExistsError ||
    error instanceof BranchExistsError ||
    error instanceof BranchProtectedError ||
    error instanceof RepositoryEmptyError ||
    error instanceof WorkspaceSyncError
  ) {
    return { status: 409, body: { error: error.message, code: error.code } };
  }
  if (
    error instanceof CommitFailedError ||
    error instanceof StagingError ||
    error instanceof PushError
  ) {
    return { status: 422, body: { error: error.message, code: error.code } };
  }
  if (error instanceof RepositoryConflictError) {
    return {
      status: 409,
      body: { error: error.message, code: error.code, conflicts: error.conflicts },
    };
  }
  if (error instanceof BranchNotFoundError) {
    return { status: 404, body: { error: error.message, code: error.code } };
  }
  if (error instanceof BranchOperationError) {
    return { status: 422, body: { error: error.message, code: error.code } };
  }
  if (error instanceof GitAuthorizationError) {
    return { status: 403, body: { error: error.message, code: error.code } };
  }
  if (error instanceof RepositoryNotFoundError) {
    return { status: 404, body: { error: error.message, code: error.code } };
  }
  if (error instanceof InvalidRepositoryError) {
    return { status: 422, body: { error: error.message, code: error.code } };
  }
  if (error instanceof RepositoryImportError) {
    return { status: 422, body: { error: error.message, code: error.code } };
  }
  if (error instanceof GitInputError) {
    return { status: 400, body: { error: error.message, code: error.code } };
  }
  if (error instanceof GitError) {
    return { status: 400, body: { error: error.message, code: error.code } };
  }
  return { status: 500, body: { error: 'git_request_failed' } };
}
