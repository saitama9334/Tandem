# Phase 9.5C.2 — Collaborative Persistence and Recovery

## 1. Final architecture

Tandem now has one durable document model for collaborative files:

- Phase 9.5C.1 tables: `collaborative_documents`, `collaborative_document_snapshots`, `collaborative_document_updates`.
- Six service-role RPCs: `collab_get_or_create_document`, `collab_load_document`, `collab_append_update`, `collab_create_snapshot`, `collab_mark_recovery`, `collab_clear_recovery`.
- Server persistence adapter: `collaboration-server/src/persistence.ts`.
- Server wiring: `collaboration-server/src/startup.ts`, `collaboration-server/src/server.ts`.
- Client durability protocol and status: `src/features/workspace/collaboration/durability.ts`, `useEditorCollaboration.ts`.
- Editor integration: `FilesPanel.tsx`, `files/buffers.ts`, `files/useWorkspaceFiles.ts`.
- Legacy save guard in `supabase/schema.sql`: `save_file` rejects a file once a collaborative document exists.

The collaboration server loads durable state before a room starts. The client does not seed a room that already has durable Yjs state.

Persistence stays optional. Without `SUPABASE_SERVICE_ROLE_KEY`, collaboration runs in memory only and the client reports that durable save is unavailable.

## 2. Durable acknowledgement protocol

The protocol uses custom frames on the existing WebSocket connection:

- Client to server, outer type `4`: a durability probe with a unique `probeId`.
- Server to client, outer type `5`: an acknowledgement with `probeId`, `status`, and for success `seq`.

Flow for one client edit:

1. CodeMirror changes `Y.Text`.
2. Yjs sends the update over the WebSocket.
3. The client marks the editor as pending or awaiting durable save and sends a probe after the update.
4. The server applies the update to the room document and assigns it a local ingestion sequence.
5. A probe records the ingestion sequence that must be durable.
6. The persistence queue merges pending updates into one batch with a stable batch ID and checksum.
7. The server calls `collab_append_update`.
8. Only after the RPC returns `ok` or `duplicate` with a valid, non-regressing database `seq` does the server resolve probes that were captured at or before that batch.
9. The client shows durably saved only when the matching probe receives the durable acknowledgement.

A WebSocket sync event, an awareness update, or another collaborator receiving an edit is never treated as proof of durable storage. Old or duplicate acknowledgements cannot clear a newer pending edit because the client matches `probeId` exactly.

Batching still occurs (default 1000 ms, or earlier when the queue reaches the normal batch threshold). Probes wait for the committed batch, so batching never acknowledges uncommitted updates.

## 3. Durability guarantee and boundary

A durable acknowledgement means the server's append RPC committed the Yjs update batch through the stated database sequence.

It does not promise zero data loss:

- Updates still waiting in the in-memory queue are lost on an abrupt crash, forced kill, or infrastructure failure before RPC commit.
- A graceful shutdown flushes with a bounded timeout. If flushing fails or times out, the server logs the outstanding count and exits with a non-zero code. It does not claim a clean shutdown.
- The default queue limits are 500 updates and 4 MiB per room. When exceeded, the room enters `overloaded` state, editable connections close with code `4429`, and queued data is still flushed in memory. New connections are rejected while the room is blocked.
- Snapshots run after committed batches. A snapshot failure is logged and does not roll back an update commit or hide it from the acknowledgement.
- A snapshot captures the live document at commit time. Replaying it after a crash is safe because Yjs updates are idempotent.

## 4. Document authority and bootstrap

- Legacy files remain on `project_files.content` and `save_file`.
- A collaborative file is one-way. Once `collaborative_documents` has a row, `save_file` returns `collaborative` and does not update legacy content.
- The first collaborative room bootstraps its snapshot from `project_files.content` once.
- Existing collaborative state is never replaced by stale legacy content.
- The client never calls legacy autosave for a collaborative buffer. It mirrors Yjs text into the open buffer without treating it as a legacy save.
- If durable state cannot be loaded, the server does not silently seed from legacy text.

## 5. Snapshot and compaction

- `collab_create_snapshot` stores snapshot data, state vector, checksum, byte size, snapshot version, and the committed `through_seq`.
- A snapshot is rejected if `through_seq` is behind the current snapshot or ahead of the max stored update sequence.
- After a successful new snapshot the RPC deletes updates at or before the previous snapshot and keeps two snapshot generations.
- The server asks for a snapshot after a configured number of committed batches (default 25).
- Snapshot failures are logged; they do not destroy the live session.

## 6. Recovery and quarantine

Load order on restart:

1. Fetch the legacy file row to build a possible bootstrap only for a brand-new document.
2. Call `collab_get_or_create_document`.
3. Call `collab_load_document`.
4. Validate document state, snapshot presence, snapshot checksum, update checksums, and monotonic sequences.
5. Apply the snapshot and later updates.
6. Attach update persistence only after the load succeeds.

Failure classification:

- **Integrity failure** (inconsistent metadata, `needs_recovery`, invalid state, checksum mismatch, replay/sequence error): the room is marked `recovery`; `collab_mark_recovery` is attempted; editing connections close with code `4412`; clients show recovery required. Legacy text is not substituted. Recovery markers are not cleared automatically.
- **Missing file/document**: room state becomes `deleted`; connections close with `4404`; stale reconnect is denied by authorization; durable state is not recreated.
- **Database/network outage**: room state becomes `unavailable`; the server does not mark the document as corrupt; connections close with `4503`; clients show persistence temporarily unavailable. A later connection retries loading.

`collab_clear_recovery` remains a service-role procedure and requires a validated snapshot ID. No code calls it automatically.

## 7. Client persistence status

The collaboration hook keeps transport status separate from durability status.

Transport status values: `idle`, `connecting`, `live`, `reconnecting`, `unavailable`, `unauthorized`, `persistence_unavailable`, `recovery_required`.

Durability status values: `idle`, `read_only`, `pending_sync`, `awaiting_durable`, `durably_saved`, `unavailable`, `recovery_required`, `unauthorized`.

UI behavior:

- Viewer sessions show read-only.
- Local edits show pending sync while the socket is unavailable.
- Connected edits show awaiting durable save until the matching acknowledgement arrives.
- Only a confirmed acknowledgement shows durably saved (with database sequence when available).
- Persistence RPC failure shows durable save unavailable with a warning; the server keeps retrying the queue.
- Recovery-required and persistence-unavailable close codes put the editor into a protected read-only state with an explicit banner.
- File switch, provider teardown, reconnect, and provider recreation reset probes and keep stale bindings from replacing the new file.
- Read-only viewers never send durability probes for edits.

## 8. Shutdown, eviction and queue safety

- Server shutdown stops revalidation, closes WebSocket clients, stops accepting connections, then calls `flushAll()` with a bounded timeout (`COLLABORATION_SHUTDOWN_TIMEOUT_MS`, default 5000 ms).
- Shutdown waits for in-flight flushes and pending queues. The server logs whether flush completed and how many updates remain outstanding.
- The main process exits non-zero when durable flushing fails or times out.
- One flush runs at a time per room. Concurrent flush requests await the same promise, so they cannot create duplicate or out-of-order batches.
- A failed batch is restored to the front of the queue. A retry uses the same `batch_id` and checksum, so duplicate delivery is idempotent.
- Document eviction after the last connection closes waits for pending and in-flight updates. If flushing fails or times out, the room stays in memory and eviction is deferred.
- If a room is overloaded, the document stays in memory until its queue drains; it is not replaced by a fresh load.

Limits of crash safety: a power loss, `SIGKILL`, container kill, or database outage longer than the in-memory queue capacity can lose uncommitted edits. Acknowledged edits are committed before acknowledgement.

## 9. File and project lifecycle

- **Create file**: no collaborative row exists until the first collaborative session bootstraps it.
- **Rename/move file**: room identity uses stable `fileId`, not path. Collaborative state survives rename. The client updates path/language/revision without replacing collaborative text with stale legacy content.
- **Rename folder**: same stable file IDs; open collaborative buffers keep their text.
- **Delete file/folder**: `project_files` delete cascades to collaborative documents, snapshots, and updates. The next append receives `not_found`; the server blocks the room, closes clients with `4404`, and stale reconnect is rejected. The FK relationship prevents resurrection.
- **Project delete**: cascades through files to all collaborative state. Active sessions fail authorization revalidation and persistence writes fail closed.
- **Close/evict**: last connection close triggers a deferred flush; only clean rooms are removed from memory.
- **Stale sessions**: path changes do not create a new room; deleted file IDs cannot recreate documents.

## 10. Authorization and membership lifecycle

- Existing JWT verification and project/file authorization remain the gate for every WebSocket.
- Owner/admin/member may edit; viewer is read-only at the protocol level.
- Periodic revalidation still closes connections after token expiry, membership removal, or editor-to-viewer downgrade.
- Persistence RPCs remain restricted to `service_role`; browser roles have no table or RPC access.
- The service-role key is server-only. It is never sent to the client or logged.
- Loading, recovery, and append errors fail closed: blocked rooms reject new connections and stop accepting writes.
- Persistence is called only by the server after authorized protocol handling. A removed member's connection is closed at revalidation; already-applied updates may still be flushed if they were accepted before revocation.

## 11. Configuration

- `SUPABASE_URL` or `VITE_SUPABASE_URL`: server Supabase URL.
- `SUPABASE_ANON_KEY` or `VITE_SUPABASE_ANON_KEY`: authorization lookups.
- `SUPABASE_SERVICE_ROLE_KEY`: optional server-only durable persistence key. Without it, no durable persistence is configured.
- `COLLABORATION_REVALIDATION_INTERVAL_MS`: default 15000.
- `COLLABORATION_SHUTDOWN_TIMEOUT_MS`: default 5000.
- `VITE_COLLABORATION_URL`: client WebSocket URL.

`.env.example` documents these values and marks the service-role key as server-only.

## 12. Test coverage and validation levels

### Collaboration server unit and mocked tests

`collaboration-server/tests/persistence.test.ts` (10 tests) covers:

- Snapshot plus update replay and bootstrap authority.
- Durable ack timing after RPC commit.
- Retry with the same batch ID and duplicate response handling.
- Snapshot creation, snapshot failure, and ack retention.
- Queue overload notification.
- Bounded flush timeout reporting.
- `needs_recovery` blocking without clearing the marker.
- Integrity checksum quarantine and recovery marking.
- Database outage classified as unavailable, not corruption.
- Deleted document termination and stale probe rejection.

`collaboration-server/tests/durability-protocol.test.ts` (1 test) uses a real WebSocket connection and auth gate to verify probe frames wait for persistence confirmation before an ack frame is sent, and that shutdown calls the flush path.

### Client tests

`useEditorCollaboration.test.ts` (6 tests) includes existing session lifecycle tests plus:

- Pending durability cleared only by the matching durable ack.
- Old/duplicate ack rejection.
- Failure status and recovery on a later edit.
- Recovery and persistence close codes mapped to blocked states.

Existing CodeMirror/Yjs, file switching, reconnect, viewer read-only, authorization, revocation, and server sync tests continue to pass.

### Result of last full run

- Collaboration server: 87 tests passed (13 files).
- Schema tests: 52 tests passed.
- Root build: passed (`tsc --noEmit` and Vite build).
- Collaboration server typecheck and build: passed.

### Actual database validation

No live Supabase/PostgreSQL validation was run. This environment has no safe development database credentials. Mocked persistence tests and static schema tests are not proof of live database behavior.

### Reproducible live validation procedure (requires a safe dev/test Supabase project)

1. Apply `supabase/schema.sql` to a non-production test project.
2. As a signed-in editor, create a file and open it with durable collaboration enabled.
3. Confirm `collaborative_documents` has one row and `collaborative_document_snapshots` has version 1 with the bootstrapped content.
4. Edit, wait for the client to show durably saved, and verify one new `collaborative_document_updates` row with the acknowledged `seq`.
5. Force the server to restart and reopen the file. Confirm the text matches the last acknowledged edit.
6. Call `collab_append_update` twice with the same `batch_id` and checksum. Confirm one row and status `duplicate` on the second call.
7. Verify snapshot creation advances `current_snapshot_id`, deletes old updates through the old snapshot, and retains the two newest snapshots.
8. Tamper with stored snapshot bytes, reload, and confirm the document becomes `needs_recovery`, clients close with `4412`, and legacy content is not substituted.
9. Delete the file while editing and confirm appends stop, clients close with `4404`, and reconnect is rejected.
10. Try all RPCs as `anon` and `authenticated`; confirm permission denied.
11. Exercise transaction rollback by forcing an append failure; confirm sequence numbers and snapshot checkpoints do not advance.
12. Run graceful shutdown with pending edits; confirm the flush log and exit code reflect whether all updates committed.

## 13. Remaining known risks

- Live PostgreSQL transaction, locking, RLS, and restart behavior remain unverified in this environment.
- Abrupt process or infrastructure failure can lose queued edits that were not yet committed.
- Recovery clearing is manual by design; there is no recovery UI yet.
- The durability protocol adds custom frames to the existing WebSocket; clients that do not implement probe handlers still sync, but do not show durable state.
- Revalidation is periodic (default 15 seconds); a removed editor could have updates accepted within that interval before the session closes. Those updates are still handled by the server's authorized session boundary before revocation.
- Snapshot captures the live document at commit time and may include newer in-memory edits beyond the checkpoint; Yjs replay remains idempotent, but snapshot data is not a strict point-in-time cut at `through_seq`.

## 14. Freeze recommendation

Phase 9.5C.2 is complete for the requested client durability status, graceful shutdown flush, queue safety, lifecycle handling, authorization integration, and recovery behavior. Freeze is reasonable for this phase with the documented limitation that live database validation has not been run. Run the procedure above against a safe test Supabase project before production use.
