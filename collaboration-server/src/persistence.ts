import * as Y from 'yjs';
import * as crypto from 'node:crypto';
import { setContentInitializor } from '@y/websocket-server/utils';

export interface PersistenceConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
}

export interface PersistenceOptions {
  fetchImpl?: typeof fetch;
  /** Delay before a small batch is persisted. */
  flushIntervalMs?: number;
  /** Maximum queued updates before a session is treated as overloaded. */
  maxPendingUpdates?: number;
  /** Maximum queued bytes before a session is treated as overloaded. */
  maxPendingBytes?: number;
  /** Number of committed update batches between snapshots. */
  snapshotEvery?: number;
  /** Attempts for one persistence RPC batch. */
  maxRetries?: number;
  /** Base delay for retry backoff. */
  retryDelayMs?: number;
  /** Default maximum time for shutdown and eviction flushes. */
  shutdownTimeoutMs?: number;
}

export type PersistenceRoomStatus =
  | 'loading'
  | 'ok'
  | 'overloaded'
  | 'recovery'
  | 'unavailable'
  | 'deleted'
  | 'detached';

export type DurabilityAck =
  | { probeId: string; status: 'durable'; seq: number }
  | {
      probeId: string;
      status: 'failed' | 'unavailable' | 'recovery_required' | 'deleted';
      message?: string;
    };

export interface PersistenceLifecycleHandler {
  onRoomBlocked(
    room: string,
    reason: 'overloaded' | 'deleted' | 'recovery' | 'unavailable',
  ): void;
}

export interface ShutdownReport {
  flushed: boolean;
  outstanding: number;
  rooms: number;
}

interface PendingUpdate {
  update: Uint8Array;
  localSeq: number;
}

interface PendingProbe {
  probeId: string;
  requiredLocalSeq: number;
  resolve: (ack: DurabilityAck) => void;
}

interface RoomState {
  room: string;
  projectId: string;
  fileId: string;
  doc: Y.Doc;
  status: PersistenceRoomStatus;
  pending: PendingUpdate[];
  pendingBytes: number;
  ingestedSeq: number;
  committedLocalSeq: number;
  lastPersistedSeq: number;
  inflightUpdates: number;
  snapshotCounter: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  flushing: Promise<void> | null;
  probes: PendingProbe[];
  updateHandler: ((update: Uint8Array, origin: unknown) => void) | null;
  overloadNotified: boolean;
}

interface RpcResult {
  [key: string]: unknown;
}

class IntegrityError extends Error {}
class NotFoundError extends Error {}
class TransientError extends Error {}

const DEFAULT_FLUSH_INTERVAL_MS = 1000;
const DEFAULT_MAX_PENDING_UPDATES = 500;
const DEFAULT_MAX_PENDING_BYTES = 4 * 1024 * 1024;
const DEFAULT_SNAPSHOT_EVERY = 25;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 250;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;

export class DocumentPersistence {
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly flushIntervalMs: number;
  private readonly maxPendingUpdates: number;
  private readonly maxPendingBytes: number;
  private readonly snapshotEvery: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly rooms = new Map<string, RoomState>();
  private lifecycleHandler: PersistenceLifecycleHandler | null = null;

  constructor(config: PersistenceConfig, options: PersistenceOptions = {}) {
    this.baseUrl = config.supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = config.serviceRoleKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.maxPendingUpdates = options.maxPendingUpdates ?? DEFAULT_MAX_PENDING_UPDATES;
    this.maxPendingBytes = options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES;
    this.snapshotEvery = options.snapshotEvery ?? DEFAULT_SNAPSHOT_EVERY;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  }

  setLifecycleHandler(handler: PersistenceLifecycleHandler | null): void {
    this.lifecycleHandler = handler;
  }

  /**
   * Load durable state into a Yjs document. This is called once per room by
   * the y-websocket content initializor.
   */
  async loadIntoDocument(projectId: string, fileId: string, doc: Y.Doc): Promise<void> {
    const room = roomName(projectId, fileId);
    let recoveryReason: string | null = null;

    this.releaseRoom(room);
    const state = this.makeRoom(room, projectId, fileId, doc);
    this.rooms.set(room, state);

    try {
      const fileContent = await this.fetchFileContent(projectId, fileId);
      const seedDoc = new Y.Doc();
      const seedText = seedDoc.getText('content');
      if (fileContent) {
        seedText.insert(0, fileContent);
      }
      const initialUpdate = Y.encodeStateAsUpdate(seedDoc);
      const initialStateVector = Y.encodeStateVector(seedDoc);
      const initialSha = sha256(initialUpdate);
      seedDoc.destroy();

      const created = await this.rpc('collab_get_or_create_document', {
        p_file_id: fileId,
        p_project_id: projectId,
        p_initial_snapshot: toHex(initialUpdate),
        p_state_vector: toHex(initialStateVector),
        p_sha256: toHex(initialSha),
        p_bootstrap_revision: null,
      });

      if (created.status === 'not_found') {
        throw new NotFoundError('collaborative file no longer exists');
      }
      if (created.status === 'inconsistent') {
        throw new IntegrityError('collaborative document metadata is inconsistent');
      }
      if (created.status !== 'ok') {
        throw new IntegrityError(`collaborative document initialization failed: ${String(created.status)}`);
      }
      if (created.state === 'needs_recovery') {
        throw new IntegrityError('collaborative document is marked needs_recovery');
      }
      if (created.state === 'deleting') {
        throw new NotFoundError('collaborative document is deleting');
      }

      const loaded = await this.rpc('collab_load_document', {
        p_file_id: fileId,
      });

      if (loaded.status === 'not_found') {
        throw new NotFoundError('collaborative document no longer exists');
      }
      if (loaded.status !== 'ok') {
        throw new IntegrityError(`collaborative document load failed: ${String(loaded.status)}`);
      }

      const documentRow = asRecord(loaded.document);
      if (documentRow?.state === 'needs_recovery') {
        throw new IntegrityError('collaborative document is marked needs_recovery');
      }
      if (documentRow?.state === 'deleting') {
        throw new NotFoundError('collaborative document is deleting');
      }
      if (documentRow?.state !== 'collaborative') {
        throw new IntegrityError(`unexpected collaborative document state: ${String(documentRow?.state)}`);
      }

      const snapshot = asRecord(loaded.snapshot);
      const snapshotSeq = toSequence(snapshot?.through_seq);
      if (!snapshot || typeof snapshot.data !== 'string' || snapshot.data.length === 0) {
        throw new IntegrityError('collaborative snapshot is missing');
      }
      const snapshotBytes = fromBase64(snapshot.data);
      if (typeof snapshot.sha256 === 'string' && !sameHash(snapshotBytes, snapshot.sha256)) {
        throw new IntegrityError('collaborative snapshot checksum mismatch');
      }
      Y.applyUpdate(doc, snapshotBytes, 'persistence-load');

      let lastPersistedSeq = snapshotSeq;
      const updates = Array.isArray(loaded.updates) ? loaded.updates : [];
      for (const entry of updates) {
        const row = asRecord(entry);
        const seq = toSequence(row?.seq);
        if (!row || typeof row.data !== 'string') {
          throw new IntegrityError('collaborative update row is invalid');
        }
        const bytes = fromBase64(row.data);
        if (typeof row.sha256 === 'string' && !sameHash(bytes, row.sha256)) {
          throw new IntegrityError(`collaborative update checksum mismatch at sequence ${String(row.seq)}`);
        }
        if (seq <= snapshotSeq) {
          throw new IntegrityError('collaborative update sequence is behind the snapshot');
        }
        Y.applyUpdate(doc, bytes, 'persistence-load');
        lastPersistedSeq = Math.max(lastPersistedSeq, seq);
      }

      state.lastPersistedSeq = lastPersistedSeq;
      state.status = 'ok';
      this.attachUpdatePersistence(state);
    } catch (error) {
      if (error instanceof NotFoundError) {
        state.status = 'deleted';
        this.notifyBlocked(state, 'deleted');
        console.error(JSON.stringify({
          event: 'collaboration_persistence_document_deleted',
          room,
          reason: error.message,
        }));
        return;
      }

      if (error instanceof TransientError) {
        state.status = 'unavailable';
        this.notifyBlocked(state, 'unavailable');
        console.error(JSON.stringify({
          event: 'collaboration_persistence_unavailable',
          room,
          reason: error.message,
        }));
        return;
      }

      recoveryReason = error instanceof Error ? error.message : 'unknown persistence error';
      state.status = 'recovery';
      try {
        await this.rpc('collab_mark_recovery', {
          p_file_id: fileId,
          p_reason: recoveryReason,
        });
      } catch {
        // The room is still blocked in memory. Recovery metadata stays best effort.
      }
      this.notifyBlocked(state, 'recovery');
      console.error(JSON.stringify({
        event: 'collaboration_persistence_load_failed',
        room,
        reason: recoveryReason,
      }));
    }
  }

  getRoomStatus(projectId: string, fileId: string): PersistenceRoomStatus | 'unknown' {
    return this.rooms.get(roomName(projectId, fileId))?.status ?? 'unknown';
  }

  /**
   * Invalidate a single collaborative document room after a restore. Pending
   * (pre-restore) updates are discarded and connected clients are notified so
   * they must reconnect and re-bootstrap from the restored database state.
   */
  invalidateRoom(projectId: string, fileId: string): void {
    const room = roomName(projectId, fileId);
    const state = this.rooms.get(room);
    if (!state) return;
    this.terminateRoom(state, 'deleted', 'document invalidated by restore');
    this.rooms.delete(room);
  }

  /** Invalidate every collaborative document room for a project. */
  invalidateProject(projectId: string): void {
    for (const state of Array.from(this.rooms.values())) {
      if (state.projectId === projectId) {
        this.invalidateRoom(state.projectId, state.fileId);
      }
    }
  }

  /**
   * Return the current authoritative text for a collaborative document when its
   * room is loaded. Used by the checkpoint engine to avoid stale legacy content.
   */
  getDocumentText(projectId: string, fileId: string): string | null {
    const state = this.rooms.get(roomName(projectId, fileId));
    if (!state || state.status !== 'ok') return null;
    try {
      return state.doc.getText('content').toString();
    } catch {
      return null;
    }
  }

  /**
   * Resolve only after the server has durable evidence for all local updates
   * accepted before this probe. A WebSocket sync alone never resolves this.
   */
  requestDurableAck(projectId: string, fileId: string, probeId: string): Promise<DurabilityAck> {
    const state = this.rooms.get(roomName(projectId, fileId));
    if (!state) {
      return Promise.resolve({ probeId, status: 'unavailable', message: 'document is not loaded' });
    }
    if (state.status === 'recovery') {
      return Promise.resolve({ probeId, status: 'recovery_required' });
    }
    if (state.status === 'deleted' || state.status === 'detached') {
      return Promise.resolve({ probeId, status: 'deleted' });
    }
    if (state.status === 'unavailable' || state.status === 'loading') {
      return Promise.resolve({ probeId, status: 'unavailable' });
    }

    if (state.committedLocalSeq >= state.ingestedSeq) {
      return Promise.resolve({ probeId, status: 'durable', seq: state.lastPersistedSeq });
    }

    return new Promise<DurabilityAck>((resolve) => {
      state.probes.push({
        probeId,
        requiredLocalSeq: state.ingestedSeq,
        resolve,
      });
      this.scheduleFlush(state);
    });
  }

  /** Force one room to flush its current queue. Used by eviction and tests. */
  async flushRoom(projectId: string, fileId: string): Promise<boolean> {
    const state = this.rooms.get(roomName(projectId, fileId));
    if (!state) return true;
    await this.flushInternal(state);
    return state.pending.length === 0 && state.inflightUpdates === 0 && state.probes.length === 0;
  }

  /** Flush every active room within a bounded time. */
  async flushAll(timeoutMs = this.shutdownTimeoutMs): Promise<ShutdownReport> {
    const states = Array.from(this.rooms.values()).filter(
      (state) => state.status !== 'detached' && state.status !== 'deleted' && state.status !== 'recovery',
    );
    const work = Promise.all(states.map((state) => this.flushInternal(state))).then(() => undefined);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });
    const result = await Promise.race([work.then(() => 'done' as const), timeout]);
    if (timer) clearTimeout(timer);
    const outstanding = this.outstandingCount();
    const flushed = result === 'done' && outstanding === 0;
    if (!flushed) {
      console.error(JSON.stringify({
        event: 'collaboration_persistence_flush_incomplete',
        outstanding,
        rooms: states.length,
        timedOut: result === 'timeout',
      }));
    }
    return { flushed, outstanding, rooms: states.length };
  }

  /**
   * Detach a room after it has no connections. Pending updates are flushed
   * first. The room is kept in memory when the flush fails or times out.
   */
  async evictRoom(projectId: string, fileId: string, timeoutMs = this.shutdownTimeoutMs): Promise<boolean> {
    const room = roomName(projectId, fileId);
    const state = this.rooms.get(room);
    if (!state) return true;

    const needsFlush = state.pending.length > 0 || state.inflightUpdates > 0 || state.flushing !== null;
    if (needsFlush) {
      await Promise.race([
        this.flushInternal(state),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    }

    if (state.pending.length > 0 || state.inflightUpdates > 0 || state.probes.length > 0) {
      console.error(JSON.stringify({
        event: 'collaboration_persistence_eviction_deferred',
        room,
        pendingUpdates: state.pending.length,
        inflightUpdates: state.inflightUpdates,
        pendingProbes: state.probes.length,
      }));
      return false;
    }

    this.releaseRoom(room);
    state.status = 'detached';
    this.rooms.delete(room);
    return true;
  }

  private makeRoom(room: string, projectId: string, fileId: string, doc: Y.Doc): RoomState {
    return {
      room,
      projectId,
      fileId,
      doc,
      status: 'loading',
      pending: [],
      pendingBytes: 0,
      ingestedSeq: 0,
      committedLocalSeq: 0,
      lastPersistedSeq: 0,
      inflightUpdates: 0,
      snapshotCounter: 0,
      flushTimer: null,
      retryTimer: null,
      flushing: null,
      probes: [],
      updateHandler: null,
      overloadNotified: false,
    };
  }

  private releaseRoom(room: string): void {
    const old = this.rooms.get(room);
    if (!old) return;
    this.clearTimers(old);
    if (old.updateHandler) {
      old.doc.off('update', old.updateHandler);
      old.updateHandler = null;
    }
    this.resolveProbes(old, { status: 'unavailable', message: 'room was replaced' });
    this.rooms.delete(room);
  }

  private attachUpdatePersistence(state: RoomState): void {
    const handler = (update: Uint8Array, origin: unknown): void => {
      if (origin === 'persistence-load') return;
      if (state.status === 'deleted' || state.status === 'recovery' || state.status === 'detached') {
        return;
      }

      const copy = Uint8Array.from(update);
      state.ingestedSeq += 1;
      state.pending.push({ update: copy, localSeq: state.ingestedSeq });
      state.pendingBytes += copy.byteLength;

      if (
        state.pending.length > this.maxPendingUpdates ||
        state.pendingBytes > this.maxPendingBytes
      ) {
        if (state.status !== 'overloaded') {
          state.status = 'overloaded';
        }
        if (!state.overloadNotified) {
          state.overloadNotified = true;
          this.notifyBlocked(state, 'overloaded');
        }
        this.scheduleFlush(state, 0);
        return;
      }

      this.scheduleFlush(state);
    };

    state.updateHandler = handler;
    state.doc.on('update', handler);
  }

  private scheduleFlush(state: RoomState, delay = this.flushIntervalMs): void {
    if (state.status === 'detached' || state.flushing !== null) return;
    if (state.flushTimer !== null || state.retryTimer !== null) return;
    state.flushTimer = setTimeout(() => {
      state.flushTimer = null;
      void this.flushInternal(state);
    }, delay);
    state.flushTimer.unref?.();
  }

  private scheduleRetry(state: RoomState): void {
    if (state.retryTimer !== null || state.status === 'detached') return;
    const delay = Math.max(this.flushIntervalMs, this.retryDelayMs * 4);
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      void this.flushInternal(state);
    }, delay);
    state.retryTimer.unref?.();
  }

  private async flushInternal(state: RoomState): Promise<void> {
    if (state.flushing) {
      await state.flushing;
      return;
    }
    if (state.pending.length === 0) {
      this.resolveProbes(state, {
        status: 'durable',
        seq: state.lastPersistedSeq,
      }, state.committedLocalSeq);
      return;
    }
    if (state.status === 'deleted' || state.status === 'recovery' || state.status === 'detached') {
      return;
    }

    const task = this.runFlush(state);
    state.flushing = task;
    try {
      await task;
    } finally {
      if (state.flushing === task) state.flushing = null;
      const statusAfterFlush = state.status as PersistenceRoomStatus;
      if (
        statusAfterFlush !== 'detached' &&
        statusAfterFlush !== 'deleted' &&
        statusAfterFlush !== 'recovery' &&
        state.pending.length > 0 &&
        state.flushTimer === null &&
        state.retryTimer === null
      ) {
        this.scheduleFlush(state);
      }
    }
  }

  private async runFlush(state: RoomState): Promise<void> {
    if (state.flushTimer) {
      clearTimeout(state.flushTimer);
      state.flushTimer = null;
    }
    if (state.retryTimer) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }

    const batch = state.pending.slice();
    state.pending = [];
    state.pendingBytes = Math.max(0, state.pendingBytes - batch.reduce((sum, item) => sum + item.update.byteLength, 0));
    state.inflightUpdates = batch.length;
    const batchMaxLocalSeq = batch[batch.length - 1]?.localSeq ?? state.committedLocalSeq;
    const merged = Y.mergeUpdates(batch.map((item) => item.update));
    const batchId = crypto.randomUUID();
    const checksum = sha256(merged);

    let attempt = 0;
    while (attempt < this.maxRetries) {
      attempt += 1;
      try {
        const result = await this.rpc('collab_append_update', {
          p_file_id: state.fileId,
          p_batch_id: batchId,
          p_data: toHex(merged),
          p_sha256: toHex(checksum),
        });

        if (result.status === 'not_found') {
          return this.terminateRoom(state, 'deleted', 'collaborative document was deleted');
        }
        if (result.status === 'not_allowed') {
          const documentState = String(result.state ?? '');
          if (documentState === 'needs_recovery') {
            return this.terminateRoom(state, 'recovery', 'document requires recovery');
          }
          return this.terminateRoom(state, 'deleted', 'document does not accept collaborative writes');
        }
        if (result.status === 'inconsistent') {
          return this.terminateRoom(state, 'recovery', 'collaborative document metadata is inconsistent');
        }

        if (result.status === 'ok' || result.status === 'duplicate') {
          const confirmedSeq = toSequence(result.seq);
          if (confirmedSeq < state.lastPersistedSeq) {
            throw new IntegrityError('database sequence regressed');
          }
          state.committedLocalSeq = Math.max(state.committedLocalSeq, batchMaxLocalSeq);
          state.lastPersistedSeq = confirmedSeq;
          state.inflightUpdates = 0;
          state.snapshotCounter += 1;

          if (state.status === 'overloaded') {
            state.status = 'ok';
            state.overloadNotified = false;
          }

          this.resolveProbes(state, { status: 'durable', seq: confirmedSeq }, state.committedLocalSeq);

          if (state.snapshotCounter >= this.snapshotEvery) {
            state.snapshotCounter = 0;
            await this.createSnapshot(state, state.lastPersistedSeq);
          }
          return;
        }

        throw new IntegrityError(`append update returned ${String(result.status)}`);
      } catch (error) {
        if (attempt >= this.maxRetries) {
          // Keep the uncommitted batch. Never acknowledge it as durable.
          state.pending = batch.concat(state.pending);
          state.pendingBytes += batch.reduce((sum, item) => sum + item.update.byteLength, 0);
          state.inflightUpdates = 0;
          this.resolveProbes(state, {
            status: 'failed',
            message: error instanceof Error ? error.message : 'persistence failed',
          });
          if (state.pending.length > this.maxPendingUpdates || state.pendingBytes > this.maxPendingBytes) {
            state.status = 'overloaded';
            if (!state.overloadNotified) {
              state.overloadNotified = true;
              this.notifyBlocked(state, 'overloaded');
            }
          }
          console.error(JSON.stringify({
            event: 'collaboration_persistence_append_failed',
            room: state.room,
            pendingUpdates: state.pending.length,
            reason: error instanceof Error ? error.message : 'unknown',
          }));
          this.scheduleRetry(state);
          return;
        }
        await sleep(this.retryDelayMs * attempt);
      }
    }
  }

  private terminateRoom(
    state: RoomState,
    status: 'deleted' | 'recovery',
    message: string,
  ): void {
    state.status = status;
    state.pending = [];
    state.pendingBytes = 0;
    state.inflightUpdates = 0;
    this.clearTimers(state);
    this.resolveProbes(state, status === 'recovery'
      ? { status: 'recovery_required', message }
      : { status: 'deleted', message });
    console.error(JSON.stringify({
      event: status === 'deleted'
        ? 'collaboration_persistence_document_deleted'
        : 'collaboration_persistence_recovery_required',
      room: state.room,
      reason: message,
    }));
    this.notifyBlocked(state, status === 'recovery' ? 'recovery' : 'deleted');
  }

  private resolveProbes(
    state: RoomState,
    outcome: { status: 'durable'; seq: number } | { status: 'failed' | 'unavailable' | 'recovery_required' | 'deleted'; message?: string; probeId?: never },
    throughLocalSeq = Number.MAX_SAFE_INTEGER,
  ): void {
    const remaining: PendingProbe[] = [];
    for (const probe of state.probes) {
      if (probe.requiredLocalSeq <= throughLocalSeq) {
        probe.resolve({
          probeId: probe.probeId,
          ...outcome,
        } as DurabilityAck);
      } else {
        remaining.push(probe);
      }
    }
    state.probes = remaining;
  }

  private async createSnapshot(state: RoomState, throughSeq: number): Promise<void> {
    const data = Y.encodeStateAsUpdate(state.doc);
    const vector = Y.encodeStateVector(state.doc);
    const checksum = sha256(data);

    try {
      const result = await this.rpc('collab_create_snapshot', {
        p_file_id: state.fileId,
        p_through_seq: throughSeq,
        p_data: toHex(data),
        p_sha256: toHex(checksum),
        p_state_vector: toHex(vector),
      });
      if (result.status !== 'ok' && result.status !== 'duplicate') {
        throw new IntegrityError(`snapshot returned ${String(result.status)}`);
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'collaboration_persistence_snapshot_failed',
        room: state.room,
        reason: error instanceof Error ? error.message : 'unknown',
      }));
    }
  }

  private notifyBlocked(
    state: RoomState,
    reason: 'overloaded' | 'deleted' | 'recovery' | 'unavailable',
  ): void {
    try {
      this.lifecycleHandler?.onRoomBlocked(state.room, reason);
    } catch {
      // The handler must not break persistence or recovery.
    }
  }

  private outstandingCount(): number {
    let total = 0;
    for (const state of this.rooms.values()) {
      total += state.pending.length + state.inflightUpdates + state.probes.length;
    }
    return total;
  }

  private clearTimers(state: RoomState): void {
    if (state.flushTimer) {
      clearTimeout(state.flushTimer);
      state.flushTimer = null;
    }
    if (state.retryTimer) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
  }

  private async fetchFileContent(projectId: string, fileId: string): Promise<string> {
    const url = `${this.baseUrl}/rest/v1/project_files?id=eq.${encodeURIComponent(fileId)}&project_id=eq.${encodeURIComponent(projectId)}&select=content&limit=1`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          apikey: this.serviceRoleKey,
          Authorization: `Bearer ${this.serviceRoleKey}`,
          Accept: 'application/json',
        },
      });
    } catch (error) {
      throw new TransientError(`file content lookup failed: ${errorMessage(error)}`);
    }

    if (!response.ok) {
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        throw new TransientError(`file content lookup unavailable: ${response.status}`);
      }
      throw new IntegrityError(`file content lookup failed: ${response.status}`);
    }

    let rows: Array<{ content?: unknown }>;
    try {
      rows = (await response.json()) as Array<{ content?: unknown }>;
    } catch (error) {
      throw new TransientError(`file content lookup returned invalid JSON: ${errorMessage(error)}`);
    }
    const content = rows[0]?.content;
    return typeof content === 'string' ? content : '';
  }

  private async rpc(name: string, params: Record<string, unknown>): Promise<RpcResult> {
    const url = `${this.baseUrl}/rest/v1/rpc/${name}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          apikey: this.serviceRoleKey,
          Authorization: `Bearer ${this.serviceRoleKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(params),
      });
    } catch (error) {
      throw new TransientError(`rpc ${name} unavailable: ${errorMessage(error)}`);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        throw new TransientError(`rpc ${name} unavailable: ${response.status}`);
      }
      throw new TransientError(`rpc ${name} failed: ${response.status} ${text}`.trim());
    }

    try {
      return (await response.json()) as RpcResult;
    } catch (error) {
      throw new TransientError(`rpc ${name} returned invalid JSON: ${errorMessage(error)}`);
    }
  }
}

export function configurePersistence(
  config: PersistenceConfig,
  options: PersistenceOptions = {},
): DocumentPersistence {
  const persistence = new DocumentPersistence(config, options);
  setContentInitializor((doc: Y.Doc) => {
    const name = (doc as { name?: string }).name ?? '';
    const parsed = parseRoomName(name);
    if (parsed) {
      return persistence.loadIntoDocument(parsed.projectId, parsed.fileId, doc);
    }
    return Promise.resolve();
  });
  return persistence;
}

export function roomName(projectId: string, fileId: string): string {
  return `tandem:${projectId}:${fileId}`;
}

export function parseRoomName(name: string): { projectId: string; fileId: string } | null {
  const parts = name.split(':');
  if (parts.length >= 3 && parts[0] === 'tandem') {
    return { projectId: parts[1], fileId: parts[2] };
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function toSequence(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
    throw new IntegrityError('invalid persistence sequence');
  }
  return parsed;
}

function sameHash(bytes: Uint8Array, base64Hash: string): boolean {
  try {
    const expected = Buffer.from(base64Hash, 'base64');
    const actual = Buffer.from(sha256(bytes));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function toHex(bytes: Uint8Array): string {
  return `\\x${Buffer.from(bytes).toString('hex')}`;
}

function fromBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}

function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(crypto.createHash('sha256').update(bytes).digest());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
