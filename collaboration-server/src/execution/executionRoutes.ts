import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import type { Auth } from '../auth.js';
import { AuthorizationService } from '../authorization.js';
import type { ExecutionService } from './executionService.js';
import type { TerminalService } from './terminalService.js';
import type { PreviewService } from './previewService.js';
import { GitInputError } from '../git/errors.js';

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

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

function extractToken(request: IncomingMessage): string {
  const header = request.headers.authorization;
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
    return header.slice('bearer '.length);
  }
  if (request.url) {
    const parsed = new URL(request.url, 'http://localhost');
    const t = parsed.searchParams.get('token');
    if (t) return t;
  }
  throw new Error('unauthorized');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ExecutionServices {
  execution: ExecutionService;
  terminal: TerminalService;
  preview: PreviewService;
  authorization: AuthorizationService;
  auth: Auth;
}

export async function handleExecutionRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  services: ExecutionServices,
): Promise<void> {
  const { auth, authorization, execution, terminal, preview } = services;
  try {
    const token = extractToken(request);
    const jwt = await auth.verify(token);

    // Execution sessions
    if (request.method === 'POST' && url.pathname === '/execution/detect') {
      const body = await readJsonBody(request);
      const projectId = String(body.projectId ?? '');
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      await authorization.verifyProjectRole(jwt, projectId, token);
      const files = Array.isArray(body.files) ? (body.files as Array<{ path: string; content: string }>) : [];
      const detection = execution.detect(files);
      sendJson(response, 200, { detection });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/execution/sessions') {
      const body = await readJsonBody(request);
      const projectId = String(body.projectId ?? '');
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const runtime = (typeof body.runtime === 'string' ? body.runtime : 'node') as string;
      const session = execution.createSession(
        { projectId, userId: jwt.userId, accessToken: token, kind: 'run' },
        runtime as never,
      );
      sendJson(response, 200, { session });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/execution/sessions') {
      const projectId = url.searchParams.get('projectId') ?? '';
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      await authorization.verifyProjectRole(jwt, projectId, token);
      const sessions = execution.listSessions(projectId);
      sendJson(response, 200, { sessions });
      return;
    }

    const sessionMatch = /^\/execution\/sessions\/([^/]+)$/.exec(url.pathname);
    if (request.method === 'GET' && sessionMatch) {
      const session = execution.getSession(sessionMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      await authorization.verifyProjectRole(jwt, session.projectId, token);
      sendJson(response, 200, { session });
      return;
    }

    const runMatch = /^\/execution\/sessions\/([^/]+)\/run$/.exec(url.pathname);
    if (request.method === 'POST' && runMatch) {
      const session = execution.getSession(runMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const body = await readJsonBody(request);
      const command = Array.isArray(body.command) ? (body.command as string[]) : [];
      const cwd = typeof body.cwd === 'string' ? body.cwd : '.';
      const result = await execution.run(session, command, { cwd, env: (body.env as Record<string, string>) ?? {} });
      sendJson(response, 200, { session: result });
      return;
    }

    const stopMatch = /^\/execution\/sessions\/([^/]+)\/stop$/.exec(url.pathname);
    if (request.method === 'POST' && stopMatch) {
      const session = execution.getSession(stopMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      await execution.stop(session.id);
      sendJson(response, 200, { stopped: true });
      return;
    }

    // Terminal sessions
    if (request.method === 'POST' && url.pathname === '/terminal/sessions') {
      const body = await readJsonBody(request);
      const projectId = String(body.projectId ?? '');
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const session = terminal.create(projectId, jwt.userId);
      sendJson(response, 200, { session });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/terminal/sessions') {
      const projectId = url.searchParams.get('projectId') ?? '';
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      await authorization.verifyProjectRole(jwt, projectId, token);
      sendJson(response, 200, { sessions: terminal.list(projectId) });
      return;
    }

    const termStartMatch = /^\/terminal\/sessions\/([^/]+)\/start$/.exec(url.pathname);
    if (request.method === 'POST' && termStartMatch) {
      const session = terminal.get(termStartMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const body = await readJsonBody(request);
      const command = Array.isArray(body.command) ? (body.command as string[]) : [];
      const cwd = typeof body.cwd === 'string' ? body.cwd : '.';
      const result = await terminal.start(session.id, command, { cwd });
      sendJson(response, 200, { session: result });
      return;
    }

    const termWriteMatch = /^\/terminal\/sessions\/([^/]+)\/write$/.exec(url.pathname);
    if (request.method === 'POST' && termWriteMatch) {
      const session = terminal.get(termWriteMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const body = await readJsonBody(request);
      const data = typeof body.data === 'string' ? body.data : '';
      const ok = terminal.write(session.id, data);
      sendJson(response, 200, { ok });
      return;
    }

    const termStopMatch = /^\/terminal\/sessions\/([^/]+)\/stop$/.exec(url.pathname);
    if (request.method === 'POST' && termStopMatch) {
      const session = terminal.get(termStopMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      await terminal.stop(session.id);
      sendJson(response, 200, { stopped: true });
      return;
    }

    // Preview sessions
    if (request.method === 'POST' && url.pathname === '/preview/sessions') {
      const body = await readJsonBody(request);
      const projectId = String(body.projectId ?? '');
      const executionSessionId = String(body.executionSessionId ?? '');
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const session = preview.create(executionSessionId, projectId);
      sendJson(response, 200, { session });
      return;
    }

    const previewStartMatch = /^\/preview\/sessions\/([^/]+)\/start$/.exec(url.pathname);
    if (request.method === 'POST' && previewStartMatch) {
      const session = preview.get(previewStartMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      const body = await readJsonBody(request);
      const command = Array.isArray(body.command) ? (body.command as string[]) : [];
      const cwd = typeof body.cwd === 'string' ? body.cwd : '.';
      const result = await preview.start(session, command, { cwd });
      sendJson(response, 200, { session: result });
      return;
    }

    const previewStopMatch = /^\/preview\/sessions\/([^/]+)\/stop$/.exec(url.pathname);
    if (request.method === 'POST' && previewStopMatch) {
      const session = preview.get(previewStopMatch[1]);
      if (!session) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      const role = await authorization.verifyProjectRole(jwt, session.projectId, token);
      if (!AuthorizationService.isEditableRole(role)) {
        sendJson(response, 403, { error: 'forbidden' });
        return;
      }
      await preview.stop(session.id);
      sendJson(response, 200, { stopped: true });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/preview/sessions') {
      const projectId = url.searchParams.get('projectId') ?? '';
      if (!UUID_RE.test(projectId)) {
        sendJson(response, 400, { error: 'invalid_project' });
        return;
      }
      await authorization.verifyProjectRole(jwt, projectId, token);
      sendJson(response, 200, { sessions: preview.list(projectId) });
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'execution_request_failed';
    const status = message === 'unauthorized' ? 401 : message.toLowerCase().includes('forbidden') ? 403 : 500;
    sendJson(response, status, { error: message });
  }
}