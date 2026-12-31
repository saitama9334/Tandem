# Tandem — Phase 9.5B: Persistence & Recovery Implementation Blueprint

This is a planning and documentation record. It changes no application source code, dependencies, database schema, policies, or live infrastructure. It does not start implementation or Phase 9.6.

---

## 1. Verified current architecture

### 1.1 Repository and runtime

Verified from source:

- Latest committed phase: Phase 9.4, commit `5e54f25ca0d482732ed68583c8c0462d542a40a5`.
- App stack: Vite, React 19, TypeScript, CodeMirror 6, Supabase JS, Yjs `13.6.33`, `y-websocket` `3.1.0`, `y-protocols` `1.0.7`, `y-codemirror.next` `0.3.6`.
- Server stack: `collaboration-server`, `@y/websocket-server` `0.1.1`, `ws` `8.19.0`, Yjs `13.6.33`.
- Root and server tests exist and cover Phase 9.3/9.4 behavior. They do not cover durable persistence or recovery.

### 1.2 Collaboration client

Verified in `useEditorCollaboration.ts`, `seed.ts`, `CodeEditor.tsx`, and `FilesPanel.tsx`:

- One `Y.Doc`, `Awareness`, `UndoManager`, and `WebsocketProvider` per active file.
- Room name: `tandem:<projectId>:<fileId>`.
- Connection is optional and only starts when `VITE_COLLABORATION_URL` is set.
- The Supabase access token is sent in the WebSocket query string. Viewers add `mode=read-only`.
- Initial sync timeout is 3 seconds. On timeout, the session is destroyed and the editor continues on the legacy save path.
- First sync seeds an empty Yjs document from current `project_files.content` using a deterministic seed client id.
- Offline edits stay in the local `Y.Doc` and merge on reconnect.
- Awareness is ephemeral and separate from document content.

### 1.3 Collaboration server

Verified in `collaboration-server/src`:

- JWT verification uses Supabase JWKS. Authorization uses Supabase RLS with the user's access token and the public anon key.
- Editable roles: owner, admin, member. Viewer: read-only.
- Read-only connections cannot apply document updates. Frame limits are 64 KiB for messages and 32 KiB for awareness.
- Documents live only in memory through `@y/websocket-server`'s `getYDoc(room, true)` and a module-level `Map`.
- `setPersistence` exists in the dependency but is not called. `YPERSISTENCE` is not configured.
- Periodic revalidation closes sessions when a token expires, edit rights change, or membership disappears. Default interval is 15 seconds.
- `InMemoryConnectionRegistry.revoke` exists but is not called from Supabase lifecycle events.
- Graceful shutdown closes the HTTP/WebSocket server and does not flush documents.

### 1.4 Supabase file and lifecycle model

Verified in `supabase/schema.sql`:

- `project_files` stores `content`, `revision`, `path`, `language`, `project_id`, and timestamps.
- `save_file` enforces optimistic concurrency with `p_expected_revision` and returns `conflict` with current server content.
- `create_file`, `rename_file`, `rename_folder`, `delete_file`, and `delete_folder` are SECURITY DEFINER functions with project-role checks.
- `project_files` has RLS select for members. Direct client writes are revoked.
- `remove_project_member` and `update_project_member` change membership and role.
- Project deletion cascades to files, folders, members, tasks, activity, and presence.
- No collaborative document tables exist.

### 1.5 Accuracy review of Phase 9.5A

Phase 9.5A correctly describes the in-memory server, optional client seeding, legacy authority, and the lack of durable state.

Items that needed correction or were proposals rather than current behavior:

- 9.5A said the server should close connections on file deletion and use `revoke`. That is not implemented today.
- 9.5A did not define how a client knows an edit is durable. Its "saved" wording was not backed by an acknowledgement protocol.
- 9.5A did not address PostgreSQL sequence ordering during compaction.
- 9.5A's corruption fallback to `project_files.content` could discard newer collaborative edits. This blueprint rejects that fallback as an automatic action.
- 9.5A did not specify how previous snapshots remain recoverable after compaction deletes updates.
- 9.5A left the authority model open in several places. This blueprint makes it explicit.

---

## 2. Pressure-test and final persistence architecture

### 2.1 Decision

Use Supabase/PostgreSQL as durable storage with:

- append-only batched Yjs update rows;
- append-only validated snapshots;
- a small document metadata row that points to the current snapshot;
- periodic compaction with two-generation retention;
- server-side batching and asynchronous durable flush;
- a durable acknowledgement message to clients.

This is the simplest design that supports crash recovery, compaction, and future scaling without new infrastructure.

### 2.2 Challenges to the original proposal and resolutions

| Question | Finding | Decision |
| --- | --- | --- |
| Persist every update? | Every keystroke would create a database write and latency risk. | Batch updates per room and merge them with `Y.mergeUpdates` before one insert. |
| Transactional persistence? | Each batch insert must be atomic with its checksum and metadata update. | One transaction per batch. Snapshot swap and old-update deletion in one transaction. |
| Snapshot frequency | Too frequent wastes CPU; too rare slows recovery. | Compact by update count, byte size, or idle time. Suggested initial values: 200 updates or 512 KiB or 5 minutes idle. |
| Concurrent persistence | Multiple flushes or compaction runs can race. | Serialize per document in the server with an in-memory queue; use PostgreSQL advisory lock for database-level serialization. |
| Idempotency | A retry after an unknown result can insert a duplicate batch. | Give each batch a UUID. Unique `(file_id, batch_id)` prevents duplicates. Yjs also tolerates duplicate application. |
| Ordering | A sequence number allocated before commit can be lower than an already committed higher sequence. | Every append takes the per-file advisory lock inside its transaction. Compaction also uses that lock when reading the maximum sequence and when swapping snapshots. |
| Storage growth | An unbounded update log is unacceptable. | Compact regularly and delete only updates covered by the previous validated snapshot. |
| Database latency/outage | Blocking broadcast on DB writes harms editing. | Apply and broadcast in memory immediately; persist asynchronously. Show an honest "not yet saved" state while writes are pending. |
| Server restart | In-memory state is lost. | Rebuild from current snapshot plus tail updates. Clients resend missing state on reconnect. |
| Graceful shutdown | Pending batches can be lost. | Flush all rooms with a timeout before exit. |
| Multiple server instances | Two servers could own one room and race. | Do not support multi-instance ownership yet. Schema locks make data safe, but room ownership needs a future lease. Document this as a scale-out boundary. |

### 2.3 Rejected alternatives

- **LevelDB/YPERSISTENCE on the server:** local disk, no Supabase backup or RLS story, lost on redeploy.
- **Browser IndexedDB as authority:** not shared, not durable across devices, can be cleared.
- **Only `project_files.content`:** cannot recover incremental offline edits or distinguish authoritative collaborative state from legacy saves.
- **Only an update log:** unbounded growth and slow recovery.
- **Synchronous durable write before broadcast:** simple guarantee but adds database latency to every edit. Rejected for now; the acknowledgement model keeps the guarantee honest without blocking editing.
- **Redis or a second database:** not justified at this stage.

### 2.4 Data-flow overview

```
Client A (CodeMirror + Y.Doc)        Client B (CodeMirror + Y.Doc)
        |  Yjs sync updates                  |  Yjs sync updates
        +------------------+-----------------+
                           v
             Collaboration server (room owner)
             1. authorize connection
             2. apply update to in-memory Y.Doc
             3. broadcast update to room clients
             4. append to room write queue
             5. flush batch (Y.mergeUpdates)
                           |
                           v
             Supabase PostgreSQL (transaction)
             - insert collaborative_document_updates
             - unique (file_id, batch_id)
             - checksum + byte size
                           |
             6. send durable ack to clients
             7. compact when threshold reached
                           |
                           v
             Current snapshot + tail updates
             (project_files.content updated as a projection later)
```

---

## 3. Document authority and lifecycle model

### 3.1 One authority per mode

A file is in exactly one of these states:

| State | Authoritative source | Legacy save | Collaborative edits |
| --- | --- | --- | --- |
| `legacy` | `project_files.content` | Allowed | Not active |
| `collaborative` | Durable Yjs snapshot plus updates | Rejected | Allowed |
| `needs_recovery` | Durable state preserved, not trusted | Rejected | Blocked |
| `deleting` | No editing allowed | Rejected | Blocked |

`project_files.content` is never authoritative while a file is `collaborative`. It becomes a derived projection.

### 3.2 Legacy mode

- `save_file` keeps its current behavior for `legacy` files.
- Autosave, manual save, conflicts, reload, overwrite, and dirty prompts work as today.
- A file stays `legacy` when collaboration is not configured or when no durable document exists.
- If the collaboration server is unavailable and no durable document exists, the file remains `legacy` and the existing fallback behavior applies.

### 3.3 First entry into collaborative mode

Recommended transition rule: entering collaborative mode is a one-way, per-file transition.

1. The file is open in legacy mode with a clean buffer, or the user saves first.
2. The server successfully authorizes the connection.
3. The server atomically creates the document row and the initial snapshot from current `project_files.content`.
4. Only after that commit does the server attach the room and allow editing.
5. The client drops client-side seeding and binds to the server-provided state.
6. The file is now permanently `collaborative`.

If the file has unsaved local changes, the client must save them through the legacy path before joining, or the join is refused with a clear message. The server bootstrap reads `project_files.content`, so unsaved local text must not be silently lost.

### 3.4 Collaborative mode

- Durable Yjs state is authoritative.
- `save_file` checks whether a collaborative document exists for the file. If it does, it returns `status: 'collaborative'` and changes nothing.
- Autosave does not run through `save_file` for collaborative files.
- Manual Save means "flush pending durable updates and refresh the projection." It does not rewrite Yjs state from the editor buffer.
- `project_files.content` is updated from a validated snapshot as a compatibility projection. The projection update increments `revision` and does not go through user revision checks.
- Viewers remain read-only.

### 3.5 When collaboration becomes unavailable

For a `collaborative` file:

- If the connection drops after initial sync, the client keeps its local `Y.Doc` and edits locally while reconnecting, as today.
- If the initial connection or recovery fails, the editor must not fall back to legacy saving. It becomes read-only with a clear "collaboration unavailable" message, or it allows local-only edits that are clearly marked "not saved" and kept in memory until reconnect. Local-only edits must not be written through `save_file`.
- The file cannot safely return to legacy mode while a durable document exists.

For a `legacy` file:

- Existing 3-second fallback behavior remains. The user can keep editing through the legacy save path because no collaborative authority exists.

### 3.6 State transition diagram

```
legacy
  |  first successful collaborative open
  |  (server commits document + initial snapshot)
  v
collaborative <-------------------+
  |  recovery failure              | recovery succeeds
  v                               |
needs_recovery -------------------+
  |  file/project deleted
  v
deleted (cascade)
```

A `collaborative` file does not return to `legacy`. A `needs_recovery` file does not accept edits until an explicit recovery succeeds.

### 3.7 Local buffers during transitions

- Before transition: dirty legacy buffer must be saved first.
- During transition: editor is read-only while the server loads or creates durable state.
- After transition: CodeMirror binds to `Y.Text`; the legacy buffer is no longer the save source. Buffer `content` mirrors editor text for UI display only.
- On disconnect: local `Y.Doc` remains; `FileBuffer.content` continues to mirror the editor.
- On recovery failure: editor becomes read-only and the buffer is preserved for inspection.

---

## 4. Server credential and authorization model

### 4.1 Options compared

| Option | Security boundary | Authorization | Write complexity | Credential risk | Fit |
| --- | --- | --- | --- | --- | --- |
| User JWT + anon key through PostgREST/RLS | Same as current server | RLS using user token | Needs a user token for every write; token expiry blocks flush; background compaction has no user | Low exposure | Poor for durable batching and compaction |
| Narrowly scoped server credential (service role) calling dedicated RPCs | Server-only secret; RLS bypassed by credential | Server checks session before every write; RPC checks IDs and relationships | Medium; one credential in server env | High if leaked; must be isolated | Recommended for this stage |
| Dedicated PostgreSQL role with direct connection | Strongest database boundary | Role can only execute persistence functions and read/write collab tables | Adds `pg` driver and connection management | Lower blast radius than service role | Strong future hardening option |
| Custom signed server tokens with RLS | Complex | Requires token issuance and verification | High | Medium | Not justified now |

### 4.2 Recommendation

Use a server-only Supabase service-role credential, isolated to the collaboration server, to call a small set of SECURITY DEFINER persistence RPCs.

Why:

- Batching, flush after token expiry, shutdown flush, and compaction are server operations without one user context.
- The existing server already performs independent authorization at connection time and revalidation.
- It avoids adding a new database driver and connection pool at this stage.

Trade-off: the service-role key bypasses RLS. It must be treated as a high-value secret.

### 4.3 Required controls

- The key exists only in the collaboration server environment as `SUPABASE_SERVICE_ROLE_KEY`. Never use a `VITE_` prefix. Never send it to the browser.
- Startup fails closed if persistence is enabled and the key is missing.
- Only a dedicated persistence module reads the key. Logs never include it.
- Persistence RPCs are revoked from `public`, `anon`, and `authenticated`. They are callable only by the service role. Browser users cannot call them.
- The server performs independent authorization before every accepted write:
  1. connection is registered and still open;
  2. session has not been revoked;
  3. room identity equals the session's verified `projectId` and `fileId`;
  4. requested file still belongs to that project;
  5. writer is editable, or the write is server-internal compaction/projection.
- Persistence functions re-check in SQL that `file_id` belongs to `project_id` and that the file exists.
- The persistence module accepts only IDs derived from an authorized session or a server-owned room, never arbitrary client IDs.
- Role changes and removals close sessions. Already accepted updates may still be flushed to keep document integrity, but no new update is accepted from a revoked session.
- Secret rotation must be possible by restarting the server with a new env value.

### 4.4 Future hardening

Move to a dedicated database role with EXECUTE only on the persistence RPCs and no broad table privileges. This removes RLS bypass from the credential and is recommended before multi-tenant scale or external deployment.

---

## 5. Database schema proposal

Not applied. This is a design for a future migration.

### 5.1 Tables

Recommend three tables rather than one wide table.

**`public.collaborative_documents`** — one row per collaborative file.

```sql
create table public.collaborative_documents (
  file_id uuid primary key references public.project_files(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  state text not null default 'collaborative'
    check (state in ('collaborative', 'needs_recovery', 'deleting')),
  schema_version smallint not null default 1,
  current_snapshot_id uuid,
  bootstrap_revision integer,
  last_error text,
  recovery_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
```

**`public.collaborative_document_snapshots`** — append-only full states.

```sql
create table public.collaborative_document_snapshots (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.collaborative_documents(file_id) on delete cascade,
  version integer not null,
  through_seq bigint not null default 0,
  data bytea not null,
  state_vector bytea not null,
  sha256 bytea not null,
  byte_size integer not null,
  created_at timestamptz not null default now(),
  unique (file_id, version)
);
```

**`public.collaborative_document_updates`** — batched append-only updates.

```sql
create table public.collaborative_document_updates (
  id bigserial primary key,
  file_id uuid not null references public.collaborative_documents(file_id) on delete cascade,
  batch_id uuid not null,
  seq bigint not null,
  data bytea not null,
  sha256 bytea not null,
  byte_size integer not null,
  created_at timestamptz not null default now(),
  unique (file_id, batch_id),
  unique (file_id, seq)
);
```

Indexes:

- `collaborative_document_updates (file_id, seq)`
- `collaborative_document_snapshots (file_id, version desc)`
- `collaborative_documents (project_id)`

### 5.2 Metadata and lifecycle fields

- `state`: controls editing and recovery.
- `current_snapshot_id`: points to the latest validated snapshot.
- `bootstrap_revision`: records the `project_files.revision` used for first initialization. Useful for audits.
- `recovery_reason`: explains quarantine.
- `last_error`: last persistence error, sanitized.
- `schema_version`: supports future migration.

### 5.3 Transactional guarantees

- **Batch insert:** one transaction inserts the update row and validates file/project ownership. Unique constraints reject duplicates.
- **Sequence assignment:** each append transaction takes `pg_advisory_xact_lock(hashtext(file_id::text))`, reads the next sequence, inserts, and commits. This prevents a lower sequence from committing after compaction has read a higher maximum.
- **Snapshot swap:** one transaction locks the document row, verifies `through_seq`, inserts the new snapshot, updates `current_snapshot_id`, and deletes only updates covered by the previous snapshot. A failed transaction rolls back all of it.
- **Compaction lock:** the same advisory lock serializes snapshot swaps with batch inserts.
- **Cascade:** file or project deletion removes documents, snapshots, and updates through foreign keys.

### 5.4 Snapshot retention and deletion

Do not delete updates immediately when a new snapshot is created.

- Keep the last two validated snapshots per file.
- On creating snapshot version N, delete updates with `seq <= through_seq` of snapshot N-1 (not N).
- Keep updates newer than the previous snapshot until the next snapshot is validated.
- This allows fallback to snapshot N-1 plus its tail if snapshot N is corrupt.

### 5.5 RLS and privileges

- Enable RLS on all three tables.
- No `anon` or `authenticated` policies. Clients never read or write Yjs durable rows directly.
- Revoke all table privileges from `anon` and `authenticated`.
- Persistence RPCs are SECURITY DEFINER with `search_path = public, pg_temp`, revoked from `public`, `anon`, and `authenticated`.
- The browser reads file text only through `project_files.content` and project queries, as today.
- Project members do not get direct read access to raw Yjs bytes.

### 5.6 RPC surface

Suggested functions:

- `collab_get_or_create_document(p_file_id uuid, p_project_id uuid, p_initial_snapshot bytea, p_state_vector bytea, p_sha256 bytea)` — creates metadata plus initial snapshot once; returns state and snapshot.
- `collab_load_document(p_file_id uuid)` — returns document state, current snapshot, and tail updates ordered by seq.
- `collab_append_update(p_file_id uuid, p_batch_id uuid, p_data bytea, p_sha256 bytea)` — returns assigned seq.
- `collab_create_snapshot(p_file_id uuid, p_through_seq bigint, p_data bytea, p_state_vector bytea, p_sha256 bytea)` — validates and swaps snapshot, deletes covered updates by retention rule.
- `collab_mark_recovery(p_file_id uuid, p_reason text)` — quarantines a document.
- `collab_clear_recovery(p_file_id uuid, p_snapshot_id uuid)` — resumes from a validated snapshot after explicit recovery.

Each function re-checks that the file belongs to the project and that the file still exists.

---

## 6. RLS and persistence write security

- RLS stays authoritative for user-facing project and file access.
- The browser never gets direct access to durable collaborative tables.
- `save_file` is modified in a future migration to reject collaborative files with a distinct status. This preserves legacy conflict behavior for legacy files and blocks stale legacy overwrites.
- The collaboration server verifies connection authorization before accepting updates. Persistence RPCs verify document/file/project relationships inside the transaction.
- File and project IDs cannot be used to cross boundaries because every RPC checks the pair and the foreign keys enforce ownership.
- A viewer connection can never reach the persistence write path because its updates are dropped by the read-only handler.
- Service-role use is limited to the server persistence module and the listed RPCs. It is not used for browser requests or user reads.

---

## 7. Update persistence protocol

### 7.1 Receive path

1. Client sends a Yjs update.
2. Server checks connection state, session revocation, room identity, and edit permission.
3. Server applies the update to the in-memory `Y.Doc`.
4. Server broadcasts it to other clients in the room.
5. Server appends it to the room's pending batch with a per-connection receive count.

### 7.2 Batching

- Batch window: 500 ms, or 256 updates, or 1 MiB, whichever comes first.
- On flush, merge pending updates with `Y.mergeUpdates` into one payload.
- Generate a batch UUID once. Retry uses the same UUID.
- Insert with `collab_append_update`.
- On success, clear the batch and record the durable sequence.
- On failure, keep the batch, retry with backoff, and mark the room degraded.

### 7.3 Ordering and idempotency

- Unique `(file_id, batch_id)` prevents duplicate inserts after retries.
- Unique `(file_id, seq)` and advisory-locked sequence assignment give a total order.
- If a retry returns "already exists", the server treats it as success if the stored checksum matches. A checksum mismatch is a corruption alert.

### 7.4 What is not persisted

- Awareness states.
- Cursor and selection data.
- Connection metadata.
- Ephemeral undo history.

---

## 8. Durable acknowledgement model

Yjs sync only proves that clients exchanged an update. It does not prove durable storage. Add a small control message.

### 8.1 Protocol extension

Use Yjs outer message type `2` as a Tandem control message. Existing types `0` (sync) and `1` (awareness) are unchanged.

Client tracks:

- `sentUpdateCount`: number of document update messages sent on this connection.
- `ackedUpdateCount`: highest count acknowledged by the server.
- `lastDurableSeq`: highest durable sequence acknowledged.

Server tracks per connection:

- `receivedUpdateCount`.
- The highest durable sequence included in the last committed batch.

Server sends after a successful batch commit:

```json
{
  "type": 2,
  "kind": "durable-ack",
  "fileId": "...",
  "acknowledgedUpdateCount": 12,
  "durableSeq": 84
}
```

If a connection reconnects, counts reset. The client resends missing updates through normal Yjs sync; the server persists them as a new batch and acknowledges again.

### 8.2 User-visible states

| UI label | Meaning |
| --- | --- |
| Live | Connected and synced in memory. |
| Saving… | Updates are in a pending batch or in flight. |
| Saved | Server acknowledged that all local updates up to now are durably committed. |
| Not saved — retrying | Database write failed; updates are still in memory. |
| Recovery required | Durable state failed validation; editing is blocked. |
| Offline — changes not yet saved | Disconnected; local edits are kept in the local Y.Doc only. |

Do not show "Saved" based only on `provider.on('sync')`.

### 8.3 Durability boundary

- An edit is **received** when the server applies it in memory.
- It is **persisted** when the batch transaction commits.
- It is **acknowledged** when the server sends the durable-ack covering that update.
- It is **recovered** when a restarted server reconstructs and validates it.
- It is **projected** when `project_files.content` reflects a snapshot.

Guarantee: an acknowledged edit survives a server restart and a database failover that preserves committed transactions. Edits received but not yet committed may be lost if both the server crashes and no client retains them. This is not a zero-loss guarantee.

---

## 9. Snapshot and compaction protocol

### 9.1 Triggers

Compact a document when any threshold is reached:

- 200 update batches since last snapshot;
- 512 KiB of tail updates;
- 5 minutes idle with a non-empty tail;
- explicit manual maintenance.

### 9.2 Protocol

1. Acquire a per-file in-process compaction flag and a PostgreSQL advisory lock for the read.
2. Read `current_snapshot_id` and all updates with `seq > snapshot.through_seq`, ordered by `seq`. Let `S` be the highest read sequence.
3. Release the lock.
4. Reconstruct the full `Y.Doc` in the server from the snapshot plus those updates.
5. Encode the full state, state vector, and SHA-256.
6. Acquire the advisory lock again.
7. In one transaction:
   - verify `current_snapshot_id` is unchanged and `state = 'collaborative'`;
   - verify no uncommitted update with `seq <= S` can still appear (guaranteed by append lock);
   - insert the new snapshot version with `through_seq = S`;
   - update `current_snapshot_id`;
   - delete updates with `seq <= previous_snapshot.through_seq`;
   - keep the new snapshot and the previous snapshot.
8. Release the lock.

Updates with `seq > S` remain in the tail and are replayed after the new snapshot on recovery.

### 9.3 Safety properties

- No update is deleted before a newer snapshot is committed.
- Snapshot creation is atomic with pointer update.
- A crash during computation changes nothing.
- A crash during commit rolls back.
- Concurrent appends never lose updates; they land in the tail.
- At most one compaction runs per file in one server.

### 9.4 Legacy projection

After a successful snapshot commit, a background step may update `project_files.content` to the snapshot text and increment `revision`. This projection is best-effort and retried. It is never used to reconstruct collaborative state.

---

## 10. Restart and recovery sequence

### 10.1 Server restart while users edit

1. Server crashes or restarts.
2. Clients show `reconnecting` and keep their local `Y.Doc`.
3. Server starts with no rooms.
4. Client reconnects. Server authorizes the connection.
5. Server loads `collaborative_documents` for the file.
6. If no durable row exists, server creates it from current `project_files.content` and commits before allowing sync.
7. If a durable row exists, server loads the current snapshot and tail updates ordered by `seq`.
8. Server verifies checksums and applies updates to a new `Y.Doc`.
9. Server verifies the resulting state vector matches expectations.
10. Server attaches the room and allows sync.
11. Client and server exchange state vectors. Unpersisted client updates are sent and persisted.
12. Client receives durable acknowledgements.

### 10.2 Multiple simultaneous reconnects

- The server coalesces concurrent room loads for the same file into one promise.
- Only one reconstruction runs per file.
- Other connections wait in `connecting`.
- No client receives a partial document.

### 10.3 Stale or offline client

- A client with offline edits reconnects.
- Yjs sync sends the missing updates to the server.
- Server persists them as a new batch.
- Both sides converge.
- The client shows "Saving…" until acknowledged.

### 10.4 Recovery diagram

```
connect -> authorize -> load document row
                           |
                 no row ---+---> bootstrap from project_files.content
                           |     commit row + initial snapshot
                 row -----> load current snapshot
                           |  load tail updates (seq > through_seq)
                           |  verify sha256 + apply
                           |  verify state vector
                           |
                    valid -+-> attach room -> sync -> persist
                           |
                 invalid --+-> quarantine (needs_recovery)
                               preserve rows, block edits, alert
```

---

## 11. Corruption handling

### 11.1 Why legacy fallback is unsafe

`project_files.content` can be older than collaborative state. Automatically replacing corrupt Yjs state with it can silently discard newer collaborative edits. This blueprint rejects automatic legacy fallback.

### 11.2 Detection

Detect corruption when:

- snapshot or batch SHA-256 does not match stored data;
- Yjs throws while applying a snapshot or update;
- state vector after reconstruction does not match the snapshot state vector after applying its tail;
- snapshot is missing but metadata points to it;
- sequence gap exists in tail updates;
- snapshot version or schema version is unsupported.

### 11.3 Quarantine procedure

1. Mark `collaborative_documents.state = 'needs_recovery'`.
2. Record `recovery_reason` and timestamp.
3. Preserve all snapshots and updates. Do not delete or overwrite them.
4. Close or refuse editing connections for the file with a distinct recovery error code.
5. Show "Recovery required" in the editor. Do not show legacy content as if it were current.
6. Log an incident without file content or secrets.

### 11.4 Recovery attempts

- Automatic first attempt: load the previous snapshot version plus all remaining updates after its `through_seq`. Validate checksums and state vector.
- If that succeeds, point `current_snapshot_id` to the validated snapshot, clear `needs_recovery`, and resume.
- If automatic recovery fails, keep the document quarantined.

### 11.5 Deliberate recovery decision

Only a project owner or admin may choose recovery from legacy content. The action must:

- be explicit in the UI;
- explain that collaborative edits after the legacy snapshot may be lost;
- create an audit activity event;
- archive the quarantined snapshot and update rows under a recovery identifier before creating a new document state;
- require a final confirmation.

Editing resumes only after the replacement state is committed and validated. No silent replacement.

---

## 12. Legacy storage compatibility

- Legacy files keep `project_files.content` as authority and keep `save_file` behavior.
- Collaborative files reject `save_file` with a distinct status.
- `project_files.content` is updated from snapshots as a projection. The projection is best-effort and never authoritative.
- Client-side deterministic seeding is removed for files with durable documents. The server bootstrap replaces it.
- A collaborative file with stale `project_files.content` must not seed from it. The durable row wins.
- When a legacy client (older frontend) calls `save_file` on a collaborative file, the function rejects the write so it cannot overwrite collaborative state.
- Rollback can stop new conversions, but existing collaborative files must not be silently reverted to legacy authority.

---

## 13. File and project lifecycle behavior

| Event | Immediate action | Durable action | Cleanup / audit |
| --- | --- | --- | --- |
| File created | None for collaboration | None until first collaborative open | Existing `file_created` activity |
| File renamed | Room identity unchanged because it uses `file_id` | No document move | Existing `file_renamed` activity |
| File deleted | Close active connections for file; reject new connections | Cascade deletes document, snapshots, updates | Existing `file_deleted` activity; log if flush failed |
| Folder deleted | Same as file deletion for every affected file | Cascade for each file | Existing `folder_deleted` activity |
| Project deleted | Close all project rooms | Cascade deletes all collaborative rows | Existing project deletion behavior |
| Ownership change | Not supported today. If added, revalidate sessions | Document follows `project_id` and `file_id` | Audit event required |
| Member removed | Close that user's connections on revalidation or revoke | Document remains | Existing `member_removed` activity |
| Role downgraded | Close connection so client reconnects as viewer | Document remains | Existing member update behavior |
| Viewer access | Read-only sync; writes dropped | None | None |
| Idle room eviction | Flush pending batch; destroy in-memory `Y.Doc` | Never delete durable state | Log room eviction |
| Graceful shutdown | Flush all rooms with timeout; close sockets | Commit pending batches | Log flush failures |
| Unexpected crash | Clients reconnect | Recover from last committed batch | Log recovery result |
| Database unavailable | Keep editing in memory; show "not saved" | Retry batches | Do not acknowledge durability |

Deletion race rule: persistence RPCs verify the file exists inside the transaction. If the file was deleted, the insert fails and the server drops the room without creating orphan rows.

---

## 14. Failure-mode analysis

| Failure | Occurrence | Impact | Prevention | Recovery |
| --- | --- | --- | --- | --- |
| Lost update before flush | Server crashes with pending batch | Uncommitted edits may be lost if no client retains them | Short flush window; clients keep Y.Doc; reconnect resends | Client reconnect sync; honest "not saved" UI |
| Duplicate batch | Retry after unknown commit result | Extra storage only | Unique `(file_id, batch_id)`; same UUID on retry | Treat duplicate as success if checksum matches |
| Stale snapshot | Snapshot computed from old state | Older content in snapshot | Snapshot includes only updates up to `S`; newer updates stay in tail | Tail replay restores newer edits |
| Partial snapshot | Crash during commit | None visible | One transaction; rollback | Retry compaction |
| Update deleted too early | Deletion of updates not covered by committed snapshot | Recovery gap | Delete only up to previous snapshot's `through_seq`; two snapshot retention | Previous snapshot plus tail |
| Concurrent compaction | Two compactors for same file | Race or duplicate snapshot | In-process lock plus PostgreSQL advisory lock | Losing run aborts |
| Sequence inversion | Lower seq commits after higher seq read | Missed update | Append and compaction use advisory lock | Prevented by protocol |
| Database outage | Supabase unavailable | Durability delayed, collaboration continues in memory | Retry with backoff; degraded state | Flush when DB returns; close connections if queue exceeds limit |
| Server restart | Process dies | In-memory state lost | Durable batches | Reconstruct and resync |
| Corrupt durable state | Bad bytes or missing row | Document unusable | Checksums, validation, two snapshots | Quarantine and explicit recovery |
| Legacy save race | Old client calls `save_file` on collaborative file | Overwrite of collaborative content | `save_file` rejects collaborative files | User sees conflict/unsupported |
| File deleted during edit | Delete while room active | Orphan writes or stale editor | Close connections; FK checks; cascade | Client shows file gone; no orphan rows |
| Permission revoked | Member removed or downgraded | Continued unauthorized access | Revalidation, close connections, reject writes | Reconnect fails authorization |
| Cross-file access | Manipulated room or IDs | Data leak | Server verifies room pair; RPC verifies pair | Reject connection or write |
| Wrong recovery fallback | Auto bootstrap from legacy content | Loss of newer edits | Quarantine only; explicit owner/admin action | Audit and archive |

---

## 15. Testing strategy and acceptance criteria

### 15.1 Test layers

- **Unit tests:** pure logic in server and client.
- **Database integration tests:** run against a disposable PostgreSQL/Supabase test project. Not run in this phase.
- **Real WebSocket/Yjs protocol tests:** server tests with real Yjs and WebSocket.
- **Live Supabase integration tests:** real auth, RLS, and RPCs. Not yet available or verified.
- **Browser end-to-end tests:** real UI and network. Not yet implemented.

### 15.2 Milestone acceptance checklist

Every milestone must pass its tests plus existing Phase 9.3/9.4 tests.

#### Milestone 1: Schema and persistence functions

- [ ] Migration creates three tables and RPCs without changing legacy `save_file` behavior for legacy files.
- [ ] `anon` and `authenticated` cannot select or write collaborative tables directly.
- [ ] Persistence RPCs reject wrong project/file pairs and missing files.
- [ ] Duplicate `batch_id` insert is rejected or idempotent.
- [ ] Snapshot creation is atomic with pointer update and update deletion.
- [ ] Cascade delete removes documents, snapshots, and updates.
- [ ] Rollback migration removes new objects without touching legacy data.

#### Milestone 2: Server bootstrap and load

- [ ] First collaborative open creates one document and initial snapshot from `project_files.content`.
- [ ] Two simultaneous opens create exactly one document row.
- [ ] Existing document loads snapshot plus tail in order.
- [ ] Corrupt checksum moves document to `needs_recovery` and preserves all rows.
- [ ] No client receives an empty document during load.

#### Milestone 3: Update batching and durable ack

- [ ] Normal edits persist in batches and reconstruct correctly after room eviction.
- [ ] Duplicate retry does not create duplicate rows.
- [ ] Server restart after acknowledged edit preserves the edit.
- [ ] Client shows "Saved" only after durable-ack.
- [ ] Database write failure shows "not saved" and retries; no silent drop.
- [ ] Concurrent editors converge and all batches persist.

#### Milestone 4: Snapshot and compaction

- [ ] Compaction reconstructs identical state.
- [ ] Compaction deletes only updates covered by the previous snapshot.
- [ ] Crash before commit leaves old snapshot and updates intact.
- [ ] Concurrent append during compaction remains in tail.
- [ ] Concurrent compaction attempts are serialized.
- [ ] Corrupt current snapshot falls back to previous snapshot plus tail.

#### Milestone 5: Restart and recovery

- [ ] Server restart during editing recovers from durable state.
- [ ] Multiple clients reconnecting together receive one reconstructed document.
- [ ] Older client with offline edits merges and persists them.
- [ ] Legacy content differing from durable state does not overwrite durable state.
- [ ] Corrupt state is quarantined, not silently replaced.
- [ ] Explicit recovery archives old rows and requires confirmation.

#### Milestone 6: Lifecycle and authorization

- [ ] File rename keeps the same durable document.
- [ ] File and folder deletion closes connections and cascades state.
- [ ] Project deletion cascades all collaborative state.
- [ ] Member removal and role downgrade close sessions.
- [ ] Viewer updates are rejected and never persisted.
- [ ] Legacy `save_file` is rejected for collaborative files.
- [ ] Cross-project and cross-file access attempts fail.
- [ ] Idle room eviction flushes and never deletes durable state.
- [ ] Graceful shutdown flushes pending batches.

#### Milestone 7: Projection and client integration

- [ ] `project_files.content` updates from snapshots without breaking legacy files.
- [ ] Collaborative UI shows live, saving, saved, not saved, offline, and recovery states.
- [ ] Client-side seeding is disabled for durable documents.
- [ ] Dirty legacy buffer is saved or the user is warned before first collaborative open.
- [ ] Collaborative file never falls back to legacy save while unavailable.

#### Milestone 8: Live verification and freeze

- [ ] Live Supabase tests pass with real tokens and RLS.
- [ ] Browser end-to-end test covers two users, restart, and recovery.
- [ ] Documented limitations are updated.
- [ ] No unresolved critical defect remains.

### 15.3 Explicit non-claims

This phase has not run any persistence or recovery test. The database design and protocol are proposals only.

---

## 16. Implementation phases and dependencies

| Phase | Scope | Depends on |
| --- | --- | --- |
| 9.5C | Additive schema, RLS, RPCs, SQL tests | Owner approval |
| 9.5D | Server persistence module, bootstrap, load, batching, ack | 9.5C |
| 9.5E | Snapshots, compaction, retention, recovery | 9.5D |
| 9.5F | Lifecycle closure, `save_file` guard, projection | 9.5D and 9.5E |
| 9.5G | Client durable status, seeding removal, transition handling | 9.5F |
| 9.5H | Live Supabase, browser end-to-end, rollout and rollback drill | All above |

Keep each phase small and verifiable. Do not combine schema, server persistence, and client UI in one change.

---

## 17. Migration and rollback plan

### 17.1 Migration

1. Apply additive schema and RPCs. No existing table changes except a future guarded change to `save_file`.
2. Deploy server persistence behind a server flag.
3. Enable bootstrap and persistence for a test project.
4. Enable client durable status and disable seeding for durable documents.
5. Enable projection updates.
6. Enable legacy save rejection for collaborative files only after the server path is proven.

### 17.2 Rollback

- Stop new collaborative conversions by disabling the server flag and client collaboration URL.
- Do not drop collaborative tables.
- Do not automatically return existing collaborative files to legacy authority.
- If needed, set existing collaborative files to read-only until a forward fix is deployed.
- If the projection is wrong, it can be regenerated from validated snapshots.
- Schema rollback is safe only before any collaborative document exists. After that, preserve data.

---

## 18. Security and operational risks

- Service-role key exposure is the highest risk. Limit it to server env and one module. Rotate on suspicion.
- Client-supplied room IDs are untrusted. Every connection and write checks project/file pairs.
- Awareness stays display-only and unpersisted.
- Raw Yjs bytes are not exposed to browsers.
- Database outage can delay durability. Show honest status.
- Long outages can grow the in-memory queue. Set a queue limit and close connections with a retriable code if exceeded.
- Compaction CPU can spike on large documents. Run it off the edit path.
- Two-generation snapshot retention increases storage. Monitor growth and tune thresholds.
- Multi-instance deployment is not supported until a room ownership lease exists.
- Projection can be stale. Treat it as a cache, not authority.
- Recovery requires an owner/admin decision and audit trail.

---

## 19. Explicit decisions and trade-offs

1. **Permanent collaborative lifecycle per file.** Simpler authority, no mode flapping. Cost: files that enter collaboration no longer use legacy save.
2. **Batched asynchronous persistence.** Low editing latency. Cost: acknowledged durability is delayed by the batch window, and unacknowledged edits can be lost on crash.
3. **Three tables with append-only snapshots and updates.** Clear recovery and retention. Cost: more rows and storage than one table.
4. **Two-generation snapshot retention.** Stronger corruption recovery. Cost: extra storage.
5. **Server-only service-role credential for persistence RPCs.** Simple fit for batching and compaction. Cost: high-value secret and RLS bypass risk.
6. **Custom durable-ack control message.** Honest "Saved" status. Cost: small protocol extension outside standard Yjs sync.
7. **No automatic fallback to legacy content.** Prevents silent data loss. Cost: recovery can require an explicit human decision.
8. **No multi-instance room ownership yet.** Keeps current stage simple. Cost: scale-out needs a future lease design.

---

## 20. Final acceptance checklist for the blueprint

- [ ] Document authority is one mode at a time and never silently mixed.
- [ ] Collaborative files cannot be overwritten by legacy saves.
- [ ] All persistence writes are authorized and cross-file access is blocked.
- [ ] Service credential is server-only, isolated, and not exposed to the browser.
- [ ] Updates are batched, idempotent, ordered, and checksummed.
- [ ] Snapshot swaps are transactional and preserve previous recovery data.
- [ ] Durable acknowledgement is defined and reflected in UI status.
- [ ] Crash, outage, corrupt state, deletion, and revocation behaviors are defined.
- [ ] Corruption never triggers silent replacement with legacy content.
- [ ] Idle eviction and restart never delete durable state.
- [ ] File rename preserves document identity.
- [ ] Deletion and permission revocation close access without orphan writes.
- [ ] Legacy files keep current behavior.
- [ ] Tests cover unit, database, protocol, live Supabase, and browser layers.
- [ ] Migration and rollback are additive and data-preserving.
- [ ] Multi-instance scale-out boundary is documented.
- [ ] No claim of live persistence or recovery testing is made in this phase.

---

## Confirmation

This phase produced only this blueprint document. No source code, dependency, database schema, policy, live database state, or deployment was changed. No commit or push was made. Live persistence and recovery have not been tested.
