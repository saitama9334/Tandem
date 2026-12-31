# Phase 9.6 — Real-Time Collaborative Editor Integration & Conflict Resolution

## Actual editor data flow

Local CodeMirror edit -> Yjs document -> collaboration server -> remote Yjs document -> remote CodeMirror binding.

Separately:

Yjs update -> persistence queue -> committed database update -> durable acknowledgement -> client durability status.

For a collaborative file, the Yjs document is authoritative. `project_files.content` is a legacy compatibility projection and is not updated by normal collaborative typing.

## Collaborative document authority

- A file becomes collaborative when its first collaborative session bootstraps durable state.
- After that, `save_file` returns `collaborative` and does not change legacy content.
- Collaborative buffers are marked `collaborative: true`.
- Collaborative buffers never use legacy autosave or `save_file`.
- Yjs manages concurrent shared document changes.
- Legacy revision checks remain active for non-collaborative files.

## Legacy versus collaborative conflict behavior

- Legacy files keep the existing revision-based conflict model.
- Collaborative files do not receive a legacy conflict merely because another user changed the file.
- Collaborative buffers ignore stale legacy server content in `applyRemoteFile`, `applyFileMoved`, and `reloadBuffer`.
- A reload from the server preserves collaborative text and updates only metadata.
- Integrity and persistence failures are still surfaced through the collaborative durability status.

## Remote update propagation

- Remote Yjs updates reach the active CodeMirror editor through the attached `yCollab` binding.
- The editor is not dependent on legacy file refresh for live synchronization.
- Buffer state is mirrored from the shared Yjs text for status display.
- File switches detach the old binding and attach the new one.
- Reconnecting clients recover the shared document from the server.

## Concurrent editing semantics

- Multiple authorized members can edit one collaborative file at the same time.
- Yjs merges concurrent edits, including edits in the same region.
- Viewers receive updates but cannot write.
- Unauthorized users are denied by the collaboration server.
- Durable acknowledgement is separate from live synchronization.

## Persistence and durable acknowledgement relationship

- Live synchronization proves only that peers share the same Yjs state.
- Durability is proven only after `collab_append_update` commits and the server answers a probe.
- A remote edit does not make a local pending edit durably saved.

## Changes made in Phase 9.6

- `src/features/workspace/files/buffers.ts`: `reloadBuffer` preserves collaborative text and marks the buffer collaborative. Added `markCollaborativeBuffer`.
- `src/features/workspace/files/useWorkspaceFiles.ts`: added `markCollaborative`.
- `src/features/workspace/FilesPanel.tsx`: marks the active buffer collaborative when collaboration is active.
- `src/features/workspace/files/buffers.test.ts`: added collaborative reload and mark coverage.

## Test coverage

- Typecheck: passed.
- Build: passed.
- Focused client tests passed:
  - `src/features/workspace/files/buffers.test.ts`
  - `src/features/workspace/collaboration/useEditorCollaboration.test.ts`
- Server tests were not rerun because server code was unchanged.

## Browser verification

Live two-session browser verification was not performed. The environment did not provide two authenticated sessions for the same project.

## Remaining limitations

- Collaborative durability still depends on the collaboration server and PostgreSQL.
- No live Supabase validation was run.
- Conflict recovery remains manual for persistence integrity failures.

## Freeze recommendation

Phase 9.6 code is ready to freeze after the reported checks. Live two-client browser verification remains the main unverified item.
