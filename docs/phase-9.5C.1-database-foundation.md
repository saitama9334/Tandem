# Phase 9.5C.1 — Additive Database Foundation

## 1. Summary

Phase 9.5C.1 adds the durable storage foundation for Yjs collaboration. It does not change the current in-memory collaboration runtime, frontend behavior, Yjs protocol, legacy file saves, authentication, or authorization.

The implementation is additive. It adds three tables, one file/project uniqueness constraint, indexes, RLS, triggers, and six persistence RPCs to `supabase/schema.sql`.

## 2. Schema

### Tables

`public.collaborative_documents`

- `file_id uuid primary key`
- `project_id uuid not null`
- `state text not null default 'collaborative'`
- `schema_version smallint not null default 1`
- `current_snapshot_id uuid`
- `bootstrap_revision integer`
- `last_error text`
- `recovery_reason text`
- `created_at timestamptz`
- `updated_at timestamptz`

State values:

- `collaborative`
- `needs_recovery`
- `deleting`

`public.collaborative_document_snapshots`

- `id uuid primary key default gen_random_uuid()`
- `file_id uuid not null`
- `version integer not null`
- `through_seq bigint not null default 0`
- `data bytea not null`
- `state_vector bytea not null`
- `sha256 bytea not null`
- `byte_size integer not null`
- `created_at timestamptz`

`public.collaborative_document_updates`

- `id bigserial primary key`
- `file_id uuid not null`
- `project_id uuid not null`
- `batch_id uuid not null`
- `seq bigint not null`
- `data bytea not null`
- `sha256 bytea not null`
- `byte_size integer not null`
- `created_at timestamptz`

Constraints:

- `collaborative_documents.file_id` is the primary key.
- `collaborative_documents(file_id, project_id)` references `project_files(id, project_id)`.
- `collaborative_documents.project_id` references `projects(id)`.
- `collaborative_document_snapshots(file_id, version)` is unique.
- `collaborative_document_updates(file_id, batch_id)` is unique.
- `collaborative_document_updates(file_id, seq)` is unique.

To make the composite file/project foreign key possible, the migration adds:

```sql
alter table public.project_files
  add constraint project_files_id_project_id_unique unique (id, project_id);
```

This constraint is additive and does not change existing rows.

### Indexes

- `collaborative_documents(project_id)`
- `collaborative_document_snapshots(file_id, version desc)`
- `collaborative_document_updates(file_id, seq)`

Large binary payloads are not indexed directly.

### RLS and privileges

RLS is enabled on all three tables. No RLS policies are created. Direct access is revoked from `anon` and `authenticated`.

When present, `service_role` receives table select, insert, update, and delete privileges. Browser clients cannot read or write these tables directly.

## 3. RPC contracts

All RPCs are `SECURITY DEFINER`, use `set search_path = public, pg_temp`, and are revoked from `public`, `anon`, and `authenticated`. Execution is granted only to `service_role` when that role exists.

### `collab_get_or_create_document`

Inputs:

- `p_file_id uuid`
- `p_project_id uuid`
- `p_initial_snapshot bytea`
- `p_state_vector bytea`
- `p_sha256 bytea`
- `p_bootstrap_revision integer default null`

Output JSONB.

Behavior:

- Validates required inputs.
- Checks that `project_files` contains the file/project pair.
- Locks the file with a transaction advisory lock.
- Returns an existing document without changing it.
- Creates a document and initial snapshot version 1 when it does not exist.
- Returns `not_found`, `invalid_input`, or `inconsistent` on failure.

Idempotency:

- Repeated calls with the same file return the existing document and snapshot.

### `collab_load_document`

Inputs:

- `p_file_id uuid`

Output JSONB with document metadata, current snapshot, and updates after the snapshot checkpoint.

Behavior:

- Returns `not_found` when no document exists.
- Returns `inconsistent` when the current snapshot pointer is missing or invalid.
- Returns base64-encoded snapshot and update payloads.

### `collab_append_update`

Inputs:

- `p_file_id uuid`
- `p_batch_id uuid`
- `p_data bytea`
- `p_sha256 bytea`

Output JSONB.

Behavior:

- Rejects writes when the document state is not `collaborative`.
- Locks the file.
- Returns `duplicate` when the same batch ID and checksum were already stored.
- Returns `conflict` when the same batch ID has a different checksum.
- Assigns the next sequence number.
- Stores the update and updates document `updated_at`.

### `collab_create_snapshot`

Inputs:

- `p_file_id uuid`
- `p_through_seq bigint`
- `p_data bytea`
- `p_state_vector bytea`
- `p_sha256 bytea`

Output JSONB.

Behavior:

- Rejects writes when the document state is not `collaborative`.
- Rejects a checkpoint older than the current snapshot.
- Returns `duplicate` when the checkpoint and checksum match the current snapshot.
- Creates a new snapshot version.
- Moves `current_snapshot_id` to the new snapshot.
- Deletes updates older than or equal to the previous snapshot checkpoint.
- Retains the two newest snapshots.
- Locks the file.

### `collab_mark_recovery`

Inputs:

- `p_file_id uuid`
- `p_reason text`

Output JSONB.

Behavior:

- Sets document state to `needs_recovery`.
- Stores or preserves a recovery reason.
- Returns `not_found` when no document exists.

### `collab_clear_recovery`

Inputs:

- `p_file_id uuid`
- `p_snapshot_id uuid`

Output JSONB.

Behavior:

- Requires a snapshot that belongs to the same file.
- Sets document state back to `collaborative`.
- Sets `current_snapshot_id` to the supplied snapshot.
- Clears recovery reason and last error.

## 4. Security model

- The database is the trust boundary.
- Client-supplied project IDs and file IDs are verified against `project_files`.
- Direct table access is not available to browser roles.
- RPCs are not callable by `anon` or `authenticated`.
- RPCs are granted only to `service_role` when that role exists.
- `SECURITY DEFINER` functions set a fixed search path and schema-qualify internal calls where needed.
- Service-role credentials must remain server-only and must not be placed in frontend environment variables.
- Viewer restrictions are preserved because persistence tables have no browser access and no RPC grants for browser roles.

## 5. Migration and rollback

Migration behavior:

- Adds new tables and functions.
- Adds one unique constraint to `project_files`.
- Does not modify existing file rows.
- Does not modify authentication or file save behavior.
- Does not migrate existing file contents into collaborative state.
- Does not change the Yjs protocol.

Rollback:

- Drop the six RPCs.
- Drop the three tables.
- Drop the added unique constraint if no dependent objects remain.
- Rollback removes durable collaboration data. It does not touch `project_files.content` or legacy saves.

Rollback limitation:

- Once durable collaboration data exists, dropping tables deletes it. Rollback is therefore not data-preserving for collaboration state.

## 6. Tests

Added static tests in `supabase/schema.test.ts`:

- Table creation assertions.
- File/project relationship assertions.
- Unique update constraints.
- RLS enabled assertions.
- Direct browser write revocation.
- RPC creation, security definer, and fixed search path.
- Invalid relationship and state checks.
- Idempotent duplicate handling.
- Advisory lock usage.
- RPC revocation and service-role grant text.
- Legacy table and save function preservation.

Validation run:

```text
npx vitest run supabase/schema.test.ts
50 tests passed
```

Live Supabase execution was not run. No database mutation occurred.

## 7. Known limitations

- No live PostgreSQL or Supabase execution validation was performed.
- Service-role grants are conditional on the role existing.
- The schema does not yet integrate with the collaboration server.
- No automatic legacy-to-collaborative migration exists.
- Corrupt-state quarantine behavior is represented by state and reason fields but not yet exercised by server code.
- Two-generation snapshot retention is implemented in the snapshot RPC but has not been exercised against a live database.

## 8. Dependencies for Phase 9.5C.2

Phase 9.5C.2 can now build server persistence integration using:

- `collab_get_or_create_document`
- `collab_load_document`
- `collab_append_update`
- `collab_create_snapshot`
- `collab_mark_recovery`
- `collab_clear_recovery`

It should add server-side batching, durable acknowledgement, bootstrap from legacy content, recovery, and client status without changing the Yjs protocol.
## 9. Phase 9.5C.1R audit

### Files inspected

- `supabase/schema.sql`
- `supabase/schema.test.ts`
- `docs/phase-9.5C.1-database-foundation.md`
- `docs/phase-9.5B-persistence-recovery-implementation-blueprint.md`
- Existing `project_files`, project, and member schema sections in `supabase/schema.sql`

### Security findings

- RPCs are `SECURITY DEFINER` with `set search_path = public, pg_temp`.
- RPCs are revoked from `public`, `anon`, and `authenticated`.
- RPC execution is granted only to `service_role` when that role exists.
- Persistence tables have RLS enabled and no browser policies.
- Direct table access is revoked from `public`, `anon`, and `authenticated`.
- RPCs verify file/project relationships before writes.
- No dynamic SQL is used.
- The service role is trusted only as a server-side caller. Browser roles cannot call the RPCs directly.

### RPC privilege review

| RPC | Browser callable | Service role callable | Direct table access needed |
|---|---:|---:|---:|
| `collab_get_or_create_document` | No | Yes | Yes, through RPC |
| `collab_load_document` | No | Yes | Yes, through RPC |
| `collab_append_update` | No | Yes | Yes, through RPC |
| `collab_create_snapshot` | No | Yes | Yes, through RPC |
| `collab_mark_recovery` | No | Yes | Yes, through RPC |
| `collab_clear_recovery` | No | Yes | Yes, through RPC |

### Transaction findings

- Each RPC runs as one database transaction.
- A successful JSON response is returned only after the write statements complete.
- Failed statements roll back the transaction.
- Snapshot creation updates the snapshot pointer and deletes old data in the same transaction.
- Update appends assign sequence numbers under a transaction-scoped advisory lock.

### Concurrency findings

- Advisory locks are transaction-scoped.
- Locks are now acquired before state checks for append, snapshot, recovery marking, and recovery clearing.
- This prevents a state transition from being committed between a read and a write.
- Duplicate batch IDs are checked under the append lock.
- Duplicate snapshots are checked under the snapshot lock.
- Snapshot checkpoint validation now checks the committed update range before creating a snapshot.

### Defects found and repaired

1. State checks in append and snapshot paths occurred before locking. Repaired by moving advisory locks before document reads.
2. Recovery marking and recovery clearing were not serialized with document writes. Repaired by adding advisory locks.
3. Clearing recovery did not verify that the document was in `needs_recovery`. Repaired by rejecting other states.
4. Snapshot creation could use a checkpoint beyond the committed update range. Repaired by adding `max_through_seq` validation.
5. Persistence tables were not explicitly revoked from `public`. Repaired by revoking from `public`, `anon`, and `authenticated`.

### Actual PostgreSQL validation

Actual PostgreSQL or Supabase execution was not available in this environment. No `psql`, Supabase CLI, or local PostgreSQL server was found. No Docker or Podman runtime was found.

Validation performed:

- Static SQL inspection.
- Static privilege and RLS assertions in `supabase/schema.test.ts`.
- Vitest execution of `supabase/schema.test.ts`.

No claim is made that transaction or concurrency behavior was verified against a live database.

### Remaining risks

- Idempotency for a batch is guaranteed while its update row remains in the un-compacted tail. A retry after compaction may not be recognized because batch IDs are not retained in snapshots.
- No live database test verified grant behavior, RPC execution, transaction rollback, or concurrency.
- Service-role grants are conditional on the role existing.
- `collab_clear_recovery` trusts the supplied snapshot ID and checksum existence; deeper snapshot validation is deferred to server integration.
- The `deleting` state has no dedicated transition RPC yet.

### Freeze recommendation

Phase 9.5C.1 is ready to freeze for its documented scope. The schema, RPC contracts, privilege boundaries, and audit repairs are complete. Static validation passes.

Phase 9.5C.2 can begin only if the team accepts the remaining risks above. Server integration must perform independent authorization before calling any privileged persistence RPC.
