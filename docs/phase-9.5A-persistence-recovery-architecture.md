# Tandem — Phase 9.5A: Collaborative Persistence & Recovery Architecture Investigation

This document is an investigation and architecture record only. It changes no application source code, dependencies, database state, or live infrastructure. Phase 9.3 and Phase 9.4 behavior remains frozen.

## 1. Current architecture and verified implementation details

### 1.1 Verified repository state

- Latest committed phase: Phase 9.4, commit `5e54f25ca0d482732ed68583c8c0462d542a40a5` on `main`.
- Root app uses CodeMirror 6, React 19, Vite, Supabase JS, and Yjs 13.6.33.
- Collaboration server uses `@y/websocket-server` 0.1.1, Yjs 13.6.33, `ws` 8.19.0, and Supabase JWT verification.
- `npm test` in the root and server currently pass according to the Phase 9.4 record. This investigation did not rerun them as code changes.

### 1.2 Client editor and collaboration lifecycle

The browser collaboration path is implemented in:

- `src/features/workspace/collaboration/useEditorCollaboration.ts`
- `src/features/workspace/collaboration/seed.ts`
- `src/features/workspace/collaboration/awareness.ts`
- `src/features/workspace/collaboration/config.ts`
- `src/features/workspace/files/CodeEditor.tsx`
- `src/features/workspace/FilesPanel.tsx`

Verified behavior:

- One `Y.Doc`, one `Awareness`, one `Y.UndoManager`, and one `WebsocketProvider` are created per active file.
- The room name is `tandem:<projectId>:<fileId>`.
- The provider connects only when `VITE_COLLABORATION_URL` is configured.
- The WebSocket receives the current Supabase access token and, for viewers, `mode=read-only`.
- Initial sync has a 3-second timeout. On timeout the provider, awareness, undo manager, and document are destroyed and the status becomes `unavailable`.
- A successful first sync seeds an empty Yjs document from the current Supabase file content, but only when the Yjs state vector is empty.
- After the first sync, `yCollab` binds CodeMirror 6 to `Y.Text("content")` and awareness.
- Transient disconnects keep the same `Y.Doc`; local edits made while offline remain in the document and merge on reconnect.
- Awareness carries only display identity and color. It is ephemeral and is not document content.

### 1.3 Collaboration server lifecycle

The server is implemented in `collaboration-server/src`. Verified behavior:

- HTTP upgrade requests are gated by Supabase JWT verification and project/file authorization.
- Authorization uses the signed-in user's access token and Supabase RLS. No service-role key is used in the server startup path.
- Editable roles are `owner`, `admin`, and `member`. Viewers connect read-only.
- The server uses `getYDoc(room, true)` from `@y/websocket-server`. Rooms are held in an in-memory `Map`.
- Editable connections use the standard Yjs sync protocol.
- Read-only connections may receive state and awareness, but document updates and sync step 2 messages from them are ignored.
- Read-only frames are limited to 64 KiB, and awareness updates to 32 KiB.
- Malformed read-only awareness updates are caught and ignored.
- Periodic revalidation runs every 15 seconds by default. It closes sessions whose token expired, whose editable status changed, or whose authorization lookup failed.
- `InMemoryConnectionRegistry.revoke(userId, closeConnection)` can close all connections for one user.
- On graceful close, `server.close()` closes the HTTP server and WebSocket server. It does not flush document state because no persistence is configured.
- `@y/websocket-server` can persist through `setPersistence`, but the current server never calls it. `YPERSISTENCE` is not part of Tandem's startup configuration.

### 1.4 Supabase data model

The current durable file model is in `supabase/schema.sql` and `src/services/files/fileService.ts`.

Verified tables and fields:

- `public.project_files`
  - `id uuid primary key`
  - `project_id uuid not null references projects(id) on delete cascade`
  - `path text not null`
  - `language text not null default 'Plain text'`
  - `content text not null default ''`
  - `revision integer not null default 1`
  - `created_at`, `updated_at`
  - unique `(project_id, path)`
- `public.project_folders` stores folder paths.
- `public.project_members` stores `(project_id, user_id, role)`.
- Roles are `owner`, `admin`, `member`, and `viewer`.
- Projects, folders, and files cascade on project deletion.
- `project_files` has RLS select for project members. Direct insert, update, and delete are revoked from clients.

Verified mutation functions:

- `create_file(p_project_id, p_path, p_content)`
- `create_folder(p_project_id, p_path)`
- `save_file(p_file_id, p_content, p_expected_revision)`
- `rename_file(p_file_id, p_new_path)`
- `rename_folder(p_folder_id, p_new_path)`
- `delete_file(p_file_id)`
- `delete_folder(p_folder_id)`

`save_file` is the current conflict boundary. It returns `conflict` with `current_revision`, `current_content`, and `current_updated_at` when `f.revision <> p_expected_revision`. It uses a conditional update `where id = p_file_id and revision = p_expected_revision` to close the race between read and write.

### 1.5 Client buffer and save lifecycle

The client save model is in `src/features/workspace/files/buffers.ts` and `useWorkspaceFiles.ts`.

Verified behavior:

- Each open file has a `FileBuffer` with `content`, `savedContent`, `revision`, `status`, `conflict`, `editSeq`, and `docEpoch`.
- Status values are `saved`, `dirty`, `saving`, `error`, and `conflict`.
- `editBuffer` marks a buffer dirty when edited text differs from `savedContent`.
- Autosave waits 1200 ms after the last edit.
- Failed saves retry with exponential backoff up to 5 times.
- Manual save uses `Ctrl/Cmd+S`.
- Conflict responses keep local text in the editor and expose server text in `buffer.conflict`.
- `reloadBuffer` replaces editor text with the server copy and increments `docEpoch`.
- `applyRemoteFile` marks a clean open buffer as reloaded and a dirty buffer as conflicted.
- `setReadOnlyContent` updates a viewer buffer without marking it dirty.
- Unsaved-work protection exists for tab close, link navigation, browser back, and `beforeunload`.

### 1.6 Lifecycle and authorization behavior

Verified behavior:

- File creation, rename, and deletion go through SECURITY DEFINER functions with role checks.
- Member removal and role changes go through `remove_project_member` and `update_project_member`.
- Removing a member deletes the membership row. RLS then blocks reads of project files and other project data.
- The collaboration server learns about revoked access through periodic revalidation, not through an immediate push from Supabase.
- Project deletion cascades to files, folders, members, tasks, activity, and presence.
- Team membership does not grant project access.
- Viewer collaboration is read-only at both the client editor and the server protocol.

### 1.7 What Phase 9.4 explicitly leaves open

Phase 9.4 documents these limits:

- The collaboration server keeps documents in memory.
- Collaborative state is lost on server restart.
- Seeding is a bootstrap from `project_files.content`, not durable persistence.
- No live end-to-end test with a real Supabase token has been run.

## 2. Existing persistence limitations

The current system has no durable collaborative state. The limitations are:

1. **In-memory authority only.** `getYDoc` creates a new in-memory `WSSharedDoc` on first connection. All clients in a room share that object. When the last connection closes, the object can be destroyed. A server restart loses every unsaved collaborative edit.
2. **Legacy file content is not the live collaborative state.** `project_files.content` is updated only through `save_file`. In collaborative mode, edits flow through Yjs and are not automatically written back to `project_files.content`.
3. **Client seeding is not persistence.** `applyDeterministicSeed` can bootstrap a new room from `project_files.content`, but it cannot recover edits made after the room started, and it cannot distinguish an intentionally cleared document from a never-used room except by the Yjs state vector.
4. **No recovery contract.** There is no snapshot, update log, checksum, compaction, or reconstruction process.
5. **No durable save acknowledgement.** The UI has `saved`, `dirty`, and `conflict` states for legacy saves, but no state for "collaborative edits flushed to durable storage."
6. **No lifecycle cleanup for durable state.** File or project deletion removes `project_files` rows, but there is no collaborative document table to cascade from.
7. **No server-side flush on shutdown.** `server.close()` stops listening but does not persist in-memory documents.
8. **No multi-instance support.** An in-memory `Map` cannot be shared across server instances.

## 3. Recommended authoritative document model

### 3.1 Core rule

Use one authoritative source for a file at a time. Do not let Yjs state and `project_files.content` compete without a defined owner.

Recommended ownership:

- **Legacy mode:** `project_files.content` is authoritative.
- **Collaborative mode:** durable collaborative document state is authoritative.
- **Transition into collaborative mode:** durable state is created once from the current `project_files.content`, then becomes authoritative.

`project_files.content` remains a compatibility projection in collaborative mode. It is useful for search, export, non-collaborative clients, backups, and migration. It is not the live editing authority while collaboration is active.

### 3.2 State classes

The architecture should distinguish these states explicitly:

| State | Location | Meaning |
| --- | --- | --- |
| Local editor text | Browser `FileBuffer.content` | What the user sees now. |
| In-memory shared text | Server `Y.Doc` and client `Y.Doc` | Live CRDT state for the active session. |
| Durable collaborative state | Supabase snapshot plus update log | Survives server restart and client reconnect. |
| Legacy file content | `project_files.content` | Stable file-of-record for non-collaborative flows and compatibility projection. |
| Dirty/saved/conflict status | Browser buffer | UI status for the active editing path. |

### 3.3 Mode selection

Recommended mode rule:

- If `VITE_COLLABORATION_URL` is unset, the editor stays in legacy mode.
- If collaboration is unavailable after the 3-second timeout, the editor stays in legacy mode for that session.
- If durable collaborative state exists for the file, or the server successfully initializes it, the editor is in collaborative mode.
- A file should not switch modes silently in the middle of an edit. Mode changes happen on file open, reconnect, or explicit user action.

### 3.4 Local edits while collaboration is unavailable

If the editor is in legacy mode because collaboration timed out, local edits continue through the existing save path. Those edits must not be silently discarded.

When collaboration later becomes available for the same file:

- Do not overwrite the durable document with the legacy buffer automatically.
- Prefer one of these two behaviors, chosen during implementation:
  1. Keep the file in legacy mode until the user closes and reopens it, then initialize durable state from the latest `project_files.content`.
  2. Show a clear handoff prompt that explains collaboration is available and that reopening the file will use the shared document.
- Automatic three-way merging of legacy local edits into a newly available collaborative document is possible but should not be attempted in the first persistence phase because it can hide data changes.

### 3.5 Same-file, multiple tabs

The room identity is based on project and file IDs, not browser tabs. Two tabs by the same user join the same room. Awareness deduplicates users in the chip list, but each tab has its own Yjs client ID. Durable state remains single and shared.

## 4. Recommended persistence architecture

### 4.1 Recommended approach

Use **snapshot plus update log in PostgreSQL through Supabase**, with periodic compaction. Do not use only `project_files.content`, and do not use an unbounded update log.

Reasons:

- Yjs updates are commutative, associative, and idempotent. Applying the needed updates in any order converges.
- A snapshot gives fast recovery and fast initial sync.
- An update log preserves recent edits and supports replay.
- Compaction bounds storage growth.
- PostgreSQL through Supabase matches the existing authorization, backup, and operational model.
- The current Phase 9.2 addendum already recommends this direction.

### 4.2 Do not use these as the primary design

- **Leveldb on the collaboration server** (`YPERSISTENCE`): local disk only, no Supabase authorization, no multi-instance support, no backup story, and not durable across deployments.
- **Browser-only IndexedDB**: useful as a client cache and offline aid, but not authoritative and not shared.
- **Only `project_files.content`**: cannot represent incremental collaborative state or recover offline edits safely.
- **Only an update log**: recovery becomes slow and storage grows without bound.
- **Redis or a second database**: not justified at this stage. PostgreSQL can hold snapshots and updates.

### 4.3 Server-side write identity

Recommended: the collaboration server performs durable writes using a server-side credential, while authorization remains enforced by the server before any write.

Reasons:

- A connection's user token can expire. Durable writes must continue for a room even if one participant's token expires.
- The server already verifies project membership and file access before a connection joins.
- Server-side writes avoid depending on a browser token for storage durability.

Requirement: this is a security decision that needs approval. The alternative is to write through Supabase RLS using each connection's token, but that makes persistence fragile during token expiry and complicates background flushes.

### 4.4 Durability boundary

Recommended durability boundary:

- An edit is **synced** when clients have exchanged the Yjs update.
- An edit is **saved** when the server has successfully written it to durable storage.
- The UI should not call an edit durable until the server has flushed it.

This keeps the Phase 9.2 distinction between "Synced" and "Saved."

## 5. Snapshot and update-log strategy

### 5.1 Proposed tables

These are recommendations for a future migration. They are not applied in this phase.

`public.collaborative_documents`

| Column | Type | Purpose |
| --- | --- | --- |
| `file_id` | `uuid primary key references project_files(id) on delete cascade` | One durable document per file. |
| `project_id` | `uuid not null references projects(id) on delete cascade` | Authorization and cascade support. |
| `schema_version` | `smallint not null default 1` | Future format changes. |
| `snapshot` | `bytea` | Encoded full Yjs state. Nullable until first snapshot. |
| `snapshot_state_vector` | `bytea` | State vector at snapshot time. |
| `snapshot_at` | `timestamptz` | Snapshot creation time. |
| `update_count` | `integer not null default 0` | Compaction trigger. |
| `byte_size` | `bigint not null default 0` | Storage monitoring. |
| `compacted_at` | `timestamptz` | Last successful compaction. |
| `created_at` | `timestamptz not null default now()` | Audit. |
| `updated_at` | `timestamptz not null default now()` | Audit. |

`public.collaborative_document_updates`

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `bigserial primary key` | Monotonic order. |
| `file_id` | `uuid not null references project_files(id) on delete cascade` | Document owner. |
| `project_id` | `uuid not null references projects(id) on delete cascade` | Authorization. |
| `update` | `bytea not null` | Encoded Yjs update. |
| `update_hash` | `bytea` | Optional deduplication key. |
| `byte_size` | `integer not null` | Monitoring. |
| `created_at` | `timestamptz not null default now()` | Audit and retention. |

Indexes:

- `collaborative_document_updates (file_id, id)`
- `collaborative_document_updates (project_id)`
- optional unique index on `(file_id, update_hash)` when deduplication is enabled.

### 5.2 Write path

Recommended write path:

1. A client sends a Yjs update to the server.
2. The server verifies the connection is still authorized.
3. The server applies the update to the in-memory `Y.Doc`.
4. The server writes the update to `collaborative_document_updates` in the same logical operation as applying it to memory, or immediately after.
5. If the write fails, the server keeps the update in memory, marks the room as not fully durable, retries with backoff, and exposes degraded status.
6. Awareness updates are never written to durable storage.

### 5.3 Snapshot and compaction

Compaction should run when one of these thresholds is exceeded:

- update count, for example 100 updates
- total update bytes, for example 256 KiB
- idle time since last compaction, for example 5 minutes

Compaction transaction:

1. Acquire a per-document lock.
2. Encode the full current `Y.Doc` state.
3. Insert or update `collaborative_documents.snapshot` and `snapshot_state_vector`.
4. Delete `collaborative_document_updates` rows that are included in the new snapshot.
5. Update `update_count`, `byte_size`, and `compacted_at`.
6. Commit.

Safety rules:

- Never delete updates before the new snapshot is committed.
- Keep the previous snapshot until the new one commits.
- If compaction fails, leave the old snapshot and updates unchanged.
- Run compaction in the background so editing latency stays low.
- Allow only one compactor per document.

### 5.4 Reconstruction

Reconstruction on server load:

1. Read `collaborative_documents` for the file.
2. If a snapshot exists, apply it to a new `Y.Doc`.
3. Apply all rows in `collaborative_document_updates` ordered by `id`.
4. Because Yjs updates are idempotent, duplicate rows do not corrupt state.
5. If no durable row exists, initialize from `project_files.content` once and store the result.

### 5.5 Deduplication

Yjs updates are idempotent, so duplicate application is safe. Duplicate storage is not desirable. Options:

- Store an `update_hash` and use a unique index per file.
- Or accept duplicates and clean them during compaction.
- Deduplication by hash is recommended for storage control, but it adds a small write cost.

### 5.6 Bootstrap from legacy content

When a file has no durable collaborative row:

1. The server reads the current `project_files.content` using the authorized user's access, or through a server-side read.
2. The server creates the durable row inside a transaction.
3. The server seeds the Yjs document from that content.
4. The server stores the seed as the first snapshot or as a single update.

This should be server-side so two clients cannot create competing durable rows. The unique primary key on `file_id` prevents duplicate documents.

### 5.7 Checksums and integrity

Recommended integrity measures:

- Store `snapshot_state_vector` with every snapshot.
- On reconstruction, verify that applying updates to the snapshot produces a consistent state vector.
- If reconstruction fails, retry from the previous snapshot if available.
- If all durable state is corrupt, log an incident, bootstrap from `project_files.content`, and mark the document as recovered from legacy content.
- Keep `schema_version` so future format changes can be migrated deliberately.

## 6. Document reconstruction and recovery flow

### 6.1 Normal open

1. Client opens a file and obtains the active buffer.
2. `useEditorCollaboration` creates a new session if collaboration is configured.
3. The client connects to `tandem:<projectId>:<fileId>`.
4. The server verifies the JWT and authorizes project/file access.
5. The server gets or creates the durable document row for that file.
6. The server reconstructs the `Y.Doc` from snapshot plus updates.
7. The server attaches the document to the room and allows sync.
8. The client receives the current document state.
9. The client binds CodeMirror to `Y.Text`.
10. New edits flow from CodeMirror to `Y.Doc`, then to the server, then to durable storage.

### 6.2 Server restart during active editing

1. All in-memory `Y.Doc` objects are lost.
2. Clients detect disconnect and show `reconnecting`.
3. Clients keep local `Y.Doc` instances and pending edits.
4. The server restarts with no in-memory rooms.
5. Clients reconnect.
6. The server reconstructs each requested document from durable state.
7. Clients sync their state vectors with the server.
8. Yjs merges client updates that were not yet persisted.
9. If a client had edits that were never persisted and the server has no durable record of them, those edits may be lost unless a client-side cache preserved them. This is a documented risk.

### 6.3 Persistence failure during editing

1. The server applies the update to memory and broadcasts it.
2. The durable write fails.
3. The server retries the write with backoff.
4. The room is marked as not fully durable.
5. The UI shows a degraded status such as "Changes are syncing but not yet saved."
6. Editing continues so users are not blocked.
7. When storage recovers, queued writes are flushed.
8. If storage remains unavailable, the server may eventually close connections with a retriable error so clients can fall back to legacy mode on reopen.

### 6.4 Interrupted snapshot creation

1. Compaction starts a transaction.
2. The process crashes or the transaction fails before commit.
3. PostgreSQL rolls back the transaction.
4. The old snapshot and all updates remain.
5. On next compaction attempt, the process repeats from the current full state.
6. No partial snapshot is ever read because uncommitted rows are not visible.

### 6.5 Client reconnect during document reconstruction

1. The server is rebuilding a document from durable state.
2. A client connects before reconstruction completes.
3. The server either queues the connection or completes reconstruction before allowing sync.
4. The client waits in `connecting` state.
5. Once reconstruction completes, normal sync proceeds.
6. The client does not receive an empty or partial document.

### 6.6 Multiple clients reconnecting simultaneously

1. Multiple clients reconnect to the same room.
2. The server reconstructs the document once.
3. All clients sync against the same in-memory document.
4. Yjs state vectors prevent duplicate application.
5. Awareness states are re-established by each client.

### 6.7 Stale clients carrying older local state

1. A client reconnects with an older local document.
2. The server has newer durable state.
3. Yjs sync compares state vectors.
4. The server sends missing updates to the client.
5. The client sends any updates the server lacks.
6. Both converge. Yjs does not require the client to be current before reconnecting.

### 6.8 Existing document state conflicting with legacy Supabase content

1. A durable collaborative row exists.
2. `project_files.content` may be older or different.
3. The durable row is authoritative.
4. The server does not seed from `project_files.content` because durable state exists.
5. A background or periodic process may update `project_files.content` from the durable document for compatibility.
6. If a legacy save arrives while collaboration is active, it should be rejected or converted, not allowed to overwrite durable state.

## 7. Client and server responsibilities

### 7.1 Client responsibilities

- Create and destroy `Y.Doc`, awareness, undo manager, and provider per active file.
- Publish only sanitized display identity in awareness.
- Send the Supabase access token and requested mode.
- Handle connection status, timeout, reconnect, and unauthorized states.
- Keep local edits in the Yjs document while offline.
- Render CodeMirror from `Y.Text`.
- Keep legacy buffer behavior for non-collaborative and unavailable modes.
- Avoid using awareness or Yjs state to make authorization decisions.

### 7.2 Server responsibilities

- Verify JWTs and authorize every connection.
- Revalidate active sessions periodically.
- Get or create durable document state per file.
- Reconstruct `Y.Doc` from durable state.
- Apply and broadcast Yjs updates.
- Persist updates and snapshots.
- Enforce viewer read-only behavior.
- Clean up awareness on disconnect.
- Flush durable state on graceful shutdown.
- Close connections when file or project access is removed.

### 7.3 Shared responsibilities

- Room identity must be derived from verified project and file IDs.
- State vectors and update application must use Yjs protocol correctly.
- Errors must be observable and must not be silent.

## 8. Legacy file-storage transition strategy

### 8.1 Phase 1: coexistence

- Keep `project_files.content` and `save_file` unchanged for legacy mode.
- Add durable collaborative tables without changing existing file behavior.
- Collaborative mode uses durable state as authority.
- Legacy mode continues to use `project_files.content`.

### 8.2 Phase 2: compatibility projection

- When collaborative state changes, update `project_files.content` to a derived copy.
- The update can happen on snapshot compaction or on a periodic background task.
- Use `save_file` semantics or a new server-side update path to keep revision tracking coherent.
- Do not let a stale legacy save overwrite newer collaborative state.

### 8.3 Phase 3: conflict handling

- In collaborative mode, disable or transform the legacy autosave path.
- Manual Save can mean "flush durable state and refresh the compatibility projection."
- If a legacy save arrives while collaboration is active, reject it with a clear conflict result or queue it for conversion.
- The UI should distinguish legacy conflicts from collaborative sync states.

### 8.4 Phase 4: migration and cleanup

- For files that have durable collaborative state, treat `project_files.content` as a cache.
- For files that never entered collaborative mode, keep legacy behavior.
- On file deletion, cascade removes durable state.
- On project deletion, cascade removes all durable state.

### 8.5 File rename

- Durable state is keyed by `file_id`, not path.
- Rename changes `project_files.path` but does not require moving durable state.
- Collaboration room identity uses `file_id`, so active sessions survive rename.
- The compatibility projection path updates with `project_files`.

### 8.6 File deletion during active editing

- `delete_file` removes the `project_files` row.
- Cascade removes durable state.
- The server closes active connections for that file.
- Clients show that the file no longer exists.
- Any unsaved local edits in a client are lost unless a client-side cache preserved them.

## 9. Lifecycle and authorization behavior

### 9.1 File creation

- `create_file` creates `project_files` with initial content.
- No durable collaborative row is created yet.
- The first collaborative open initializes durable state from that content.

### 9.2 File rename

- `rename_file` updates path, language, and revision.
- Durable state follows `file_id`.
- Active collaboration sessions remain valid because room identity uses `file_id`.

### 9.3 File deletion

- `delete_file` removes the file and cascades to durable state.
- Active connections must be closed.
- Clients must stop editing and remove the tab.

### 9.4 Project deletion

- Project cascade removes files and durable state.
- All project collaboration rooms become invalid.
- Connections close during revalidation or immediately if the server receives deletion notice.

### 9.5 Member loses access

- `remove_project_member` deletes membership.
- RLS blocks further reads.
- The server closes the user's connections on next revalidation, or sooner if revoke is invoked.
- Durable state remains, but the removed user can no longer read it.

### 9.6 Role changes

- `update_project_member` changes role.
- If edit rights are removed, the server closes the connection so the client reconnects as a viewer or fails authorization.
- If edit rights are granted, the client may reconnect to gain write access.
- Durable state is unaffected by role changes.

### 9.7 Ownership transfer

- The current schema does not allow transferring project ownership.
- If ownership transfer is added later, durable state should follow `project_id` and file IDs.
- Authorization checks must use the new owner and member set.

### 9.8 Idle room

- After the last connection closes, flush durable state.
- Destroy the in-memory `Y.Doc` after a short idle period or immediately.
- Keep durable state in Supabase.
- Awareness is cleared on disconnect.

### 9.9 Graceful shutdown

- On `SIGINT` or `SIGTERM`, flush all in-memory documents to durable storage.
- Close connections with a normal code.
- Stop accepting new connections.
- Exit only after flush completes or times out.

### 9.10 Unexpected crash

- In-memory state is lost.
- Durable state remains as of the last successful flush.
- Clients reconnect and recover from durable state.
- Edits that were synced but not yet flushed may be lost.

### 9.11 Server authorization and persistence separation

Recommended separation:

- Authorization remains in `authorization.ts` and Supabase RLS.
- Persistence should be a separate module with its own interface.
- The server should not let persistence code bypass authorization.
- Persistence writes should occur only for documents attached to authorized rooms.
- If a service-role credential is used, it must be confined to the server and must not be exposed to the browser.

## 10. Failure-mode analysis

### 10.1 Lost updates

- **How it occurs:** The server broadcasts an update but crashes before durable write completes.
- **Impact:** The update may be absent after recovery.
- **Prevention:** Write updates durably as soon as possible after application. Retry failed writes. Keep clients connected so they can resend if needed.
- **Recovery:** Clients with the update reconnect and send it again. Yjs idempotence prevents duplication.

### 10.2 Duplicate updates

- **How it occurs:** Client retries an update, or compaction leaves duplicate rows.
- **Impact:** Storage growth and slower recovery.
- **Prevention:** Deduplicate by `update_hash` or clean duplicates during compaction.
- **Recovery:** Yjs applies duplicates harmlessly.

### 10.3 Stale snapshots

- **How it occurs:** A snapshot is created from an incomplete or stale in-memory state.
- **Impact:** Recovery may omit recent edits.
- **Prevention:** Create snapshots only from the current authoritative `Y.Doc`. Store the state vector. Verify before commit.
- **Recovery:** Fall back to the previous snapshot plus updates. If that fails, bootstrap from legacy content and log an incident.

### 10.4 Partial persistence

- **How it occurs:** A process crashes during compaction or a multi-row write.
- **Impact:** Storage may contain incomplete data.
- **Prevention:** Use one database transaction for snapshot plus update deletion. Never delete updates before commit.
- **Recovery:** PostgreSQL rolls back uncommitted changes. Old data remains valid.

### 10.5 Conflicting document authorities

- **How it occurs:** Legacy `save_file` and collaborative durable state both update the same file.
- **Impact:** One change overwrites the other.
- **Prevention:** Define one authority per mode. Disable or transform legacy saves in collaborative mode. Reject stale authority writes.
- **Recovery:** Show a conflict or recovery notice and require user action.

### 10.6 Failed recovery

- **How it occurs:** Snapshot and updates are corrupt or incompatible.
- **Impact:** The file cannot be opened collaboratively.
- **Prevention:** Keep previous snapshots. Validate state vectors. Use schema versioning.
- **Recovery:** Bootstrap from `project_files.content`, log the incident, and inform users that collaborative history may be unavailable.

### 10.7 Concurrent snapshot operations

- **How it occurs:** Two server processes or timers compact the same document at once.
- **Impact:** Wasted work or conflicting writes.
- **Prevention:** Use a per-document lock or database advisory lock. Allow only one compactor.
- **Recovery:** The losing operation aborts and retries later.

### 10.8 Out-of-order updates

- **How it occurs:** Network or storage returns updates in a different order.
- **Impact:** Temporary differences, but no permanent divergence.
- **Prevention:** Store updates with monotonic IDs. Apply all available updates during reconstruction.
- **Recovery:** Yjs convergence handles order differences.

### 10.9 File deletion during active editing

- **How it occurs:** A user deletes a file while others are editing it.
- **Impact:** Active editors may continue editing a deleted file.
- **Prevention:** Cascade durable state and close server connections. Clients remove the tab.
- **Recovery:** Clients show that the file no longer exists. Unsaved edits are lost unless cached.

### 10.10 Reconnection to the wrong document

- **How it occurs:** A client constructs or manipulates a room name.
- **Impact:** Unauthorized access to another document.
- **Prevention:** Server parses room identity and verifies file ownership and project membership. Client room names are not trusted.
- **Recovery:** Reject the connection with `403` or `404`.

### 10.11 Database outages

- **How it occurs:** Supabase is unavailable.
- **Impact:** New persistence writes fail. Existing in-memory collaboration continues.
- **Prevention:** Queue writes and retry. Show degraded status. Keep in-memory state.
- **Recovery:** Flush queued writes when storage returns. If the outage is long, close connections so clients can fall back to legacy mode.

### 10.12 Collaboration server outages

- **How it occurs:** The collaboration server crashes or restarts.
- **Impact:** Live collaboration stops. Durable state remains.
- **Prevention:** Run the server as a managed process. Use health checks and restart policies.
- **Recovery:** Clients reconnect. The server reconstructs documents from durable state.

## 11. Testing strategy

### 11.1 Unit tests

Target pure logic:

- Yjs state-vector emptiness check.
- Deterministic seed encoding.
- Update hash and deduplication logic.
- Compaction eligibility thresholds.
- Buffer status transitions.
- Awareness sanitization and color assignment.
- Authorization identity validation.

### 11.2 Integration tests with real WebSocket and Yjs

Target the collaboration protocol:

- Two clients sync a document.
- A viewer receives state but cannot modify it.
- Awareness is isolated per room.
- Reconnect merges offline edits.
- Server restart recovers from durable state.
- Permission revocation closes connections.
- File deletion closes connections.
- Concurrent snapshot operations are serialized.

### 11.3 Real Supabase end-to-end tests

These require a real Supabase project, real authenticated users, and a running collaboration server. They are not yet implemented or verified.

Target scenarios:

- Authenticated user opens a collaborative file.
- Two users edit the same file and changes persist.
- Server restart preserves edits.
- Snapshot plus update log reconstructs state.
- Compaction reduces update rows.
- File rename preserves durable state.
- File deletion cascades durable state.
- Member removal removes access.
- Viewer cannot write.
- RLS blocks unauthorized durable reads.

### 11.4 Failure and recovery tests

Target degraded behavior:

- Database write failure retries and reports status.
- Interrupted compaction leaves old data intact.
- Corrupt snapshot falls back to legacy content.
- Stale client converges after reconnect.
- Client with offline edits merges with server state.
- Concurrent first-open creates one durable row.

### 11.5 What is already covered

Phase 9.4 already covers awareness, seeding, timeout, reconnect, and read-only enforcement. Phase 9.5A should add persistence-specific tests without weakening those.

## 12. Implementation phases and dependencies

### Phase 9.5B: Schema and authorization foundation

- Add durable document tables and RLS policies in a future migration.
- Add helper functions for get-or-create, append update, snapshot, and compaction.
- Decide the server write identity.
- **Dependency:** owner approval for schema changes.

### Phase 9.5C: Server persistence and recovery

- Implement a persistence module behind an interface.
- Load durable state on room creation.
- Persist updates.
- Flush on last disconnect and graceful shutdown.
- Add reconstruction and integrity checks.
- **Dependency:** Phase 9.5B.

### Phase 9.5D: Client integration

- Remove or gate client-side seeding once server bootstrap exists.
- Add durable save status to the UI.
- Transform legacy autosave in collaborative mode.
- Handle unavailable and degraded states.
- **Dependency:** Phase 9.5C.

### Phase 9.5E: Compaction and lifecycle

- Add threshold-based snapshot compaction.
- Add idle room cleanup.
- Add file and project deletion handling.
- Add member revocation handling improvements.
- **Dependency:** Phase 9.5C.

### Phase 9.5F: Migration and cutover

- Update `project_files.content` as a compatibility projection.
- Migrate existing files on first collaborative open.
- Deprecate client seeding.
- Keep legacy mode for non-collaborative files.
- **Dependency:** Phase 9.5D and 9.5E.

### Phase 9.5G: Testing and freeze

- Add unit, protocol, failure, and end-to-end tests.
- Run live Supabase verification when a token is available.
- Document remaining limits.
- **Dependency:** all previous phases.

## 13. Risks, unresolved decisions, and required approvals

### 13.1 Risks

- Adding durable state increases storage cost and operational complexity.
- Keeping two representations of file content can create authority conflicts if not handled carefully.
- Offline edits may be lost if the server crashes before flush.
- Compaction bugs can cause data loss if update deletion is not transactional.
- Mode switching can confuse users if status is not clear.
- Live Supabase verification is still unavailable in this environment.

### 13.2 Unresolved decisions

1. Whether the server should use a service-role credential for durable writes or write through user tokens and RLS.
2. Whether collaborative mode should disable legacy autosave immediately or keep it as a compatibility projection.
3. How the UI should represent durable save status.
4. Whether client-side IndexedDB should be added as an offline backup.
5. Whether server-side bootstrap should fully replace client-side seeding in the first implementation phase.
6. How long idle rooms should remain in memory.
7. Whether file deletion should immediately close collaboration connections or rely on revalidation.
8. Whether compaction should run in the collaboration server process or a separate worker.

### 13.3 Required approvals

Before implementation, the project owner should approve:

- Adding durable collaborative tables to Supabase.
- The server-side write identity and credential model.
- The compatibility projection strategy for `project_files.content`.
- The first implementation phase scope.
- Any hosting or operational changes needed for graceful shutdown and health checks.

### 13.4 Confirmation

This document is the only artifact produced by Phase 9.5A. No application source code, dependencies, database schema, Supabase state, or live infrastructure was changed. No commit or push was made.
