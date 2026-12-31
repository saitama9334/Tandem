# Tandem — Phase 9.1 Architecture Decision

## Status

This is a research and recommendation document, not an implemented change.

Verification status in this repository:
- `npm test -- --run`: 133 passed, 0 failed, 9 test files.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- Live Supabase verification: not done in this session. I have the project URL and anon key in `.env.local`, but no live schema application, no second signed-in account, and no confirmed email-confirmation setting was checked here.

## 1. Current editor architecture

### Existing pieces

The current editor stack is a plain CodeMirror 6 setup layered on a custom buffer/persistence model:

- `src/features/workspace/files/CodeEditor.tsx` — a thin React wrapper around `codemirror`. It creates one `EditorView` per open file, wires language extensions, the `Mod-s` save key, and an `updateListener` that calls `onChange` on every doc change.
- `src/features/workspace/files/buffers.ts` — the pure save-state machine. Each open file has a `FileBuffer` with `savedContent`, `content`, `revision`, `status`, `conflict`, `editSeq`, and `docEpoch`. Dirty/saved/conflict/saving/error rules are explicit and testable.
- `src/features/workspace/files/useWorkspaceFiles.ts` — the workspace controller. It owns tabs, tree, buffers, autosave timers, manual save, conflict handling, reload, overwrite, create/rename/delete, leave prompts, and `syncFromServer`.
- `src/services/files/fileService.ts` — a small Supabase adapter that calls `create_file`, `save_file`, `rename_file`, `rename_folder`, `delete_file`, `delete_folder`. Save uses optimistic revision checks: a conflict response returns the server text and revision.
- `src/lib/files.ts` — client-side path rules and language detection that are intended to match the database functions.
- `supabase/schema.sql` — the `project_files` table has a `revision` column, and `save_file` rejects stale saves based on `p_expected_revision`.
- `src/types/models.ts` — `ProjectFile.revision` and `ProjectFolder` concepts.

### What the editor can do today

- Syntax highlighting for TSX, JSX, TypeScript, JavaScript, HTML, CSS, JSON, Markdown, Python, SQL, XML.
- One editor instance per tab, remounted by React key when file or language changes.
- Autosave after typing stops.
- Manual save with `Ctrl/Cmd+S`.
- Dirty/saved indicator and conflict handling for last-write-wins saves.
- Viewer read-only mode for viewers.
- Large-file read-only mode.

### Current strengths

- Small, understandable save model.
- Server is the authority. Edits go through `SECURITY DEFINER` functions with project membership checks.
- Conflict detection is already part of the save path via `save_file`.
- No editor state is hidden behind a large framework; the buffer model is pure and easy to test.
- Existing architecture already separates document state, persistence, and workspace UI.

### Current limitations for collaborative editing

- The document model is file-centric, not change-centric. There is no log of edits.
- There is no awareness of remote cursors, selections, or remote presence in the editor.
- Autosave and manual save are best-effort persistence, not a synchronization protocol.
- Two people editing the same file simultaneously is not supported. The README even says to test conflicts outside the normal workflow.
- There is no Yjs or other CRDT integration.
- There is no browser-side terminal, execution sandbox, or version history.
- Real-time is used for presence and activity, but not for document changes.
- Bundle size is already large: `index-*.js` about 728 kB and `codemirror-*.js` about 694 kB.

So the existing editor is good for single-user authoring, but not for simultaneous editing, live cursors, or merge-aware collaboration.

## 2. CodeMirror 6 versus Monaco Editor

### CodeMirror 6

Strengths for Tandem today:
- Already integrated and small enough to reason about.
- Modular. You import only what you need.
- Good extension model for custom behaviors.
- Easier to keep bundle size and startup cost under control than Monaco.
- Strong fit for a code editor that is owned by React components and a custom buffer model.

Weaknesses for the larger goal:
- Language intelligence is mostly syntax and basic completion. Advanced LSP-style intelligence is not a built-in IDE feature in the same way Monaco presents it.
- Collaborative editing requires an additional synchronization layer; CM6 does not give you a turnkey multi-user editor.

### Monaco Editor

Strengths:
- Broad language support and a familiar IDE-like experience, including richer built-in hints in many cases.
- Frequent default for web IDE features that people expect from desktop tools.

Weaknesses for Tandem's current constraints:
- Larger dependency and larger runtime cost in many real usages. This matters because Tandem's bundle is already large.
- Deeper React integration is more awkward than CM6's extension model in many setups.
- A browser IDE monorepo editor also needs workspace management, terminals, and execution, and Monaco does not solve those by itself.
- Moving to Monaco would be a high-cost migration with no proven immediate benefit for Tandem's first collaboration milestone.

### Recommendation on the editor engine

Keep CodeMirror 6 for now.

The better question for Phase 9 is not "CM6 or Monaco?" as a brand decision, but "how do we get collaborative editing, awareness, and eventually language intelligence on top of the editor we already have?"

If a future product requirement genuinely needs Monaco-level IDE features, that is a later, evidence-driven decision. For Phase 9.1, the architectural risk is not editor branding; it is collaboration, persistence, and extensibility.

## 3. Recommended editor engine

Short answer: CodeMirror 6, extended carefully.

Reasoning:
- It preserves the existing working editor.
- It keeps the architecture focused on the real missing piece: collaboration.
- It avoids a large migration before the collaboration model is proven.
- It leaves room to add a Monaco experiment later only if product needs justify it.

This is not a statement that Monaco is bad. It is a statement that the current goal is collaborative editing, and that goal is orthogonal to the editor's UI features.

## 4. Recommended real-time collaboration architecture

### Core idea

Separate three systems clearly:
1. Document synchronization — shared editing state.
2. Awareness — cursors, selections, who is present in a file.
3. Presence and activity — project-level signals that already exist.

Do not merge document sync into the existing presence or activity channels.

### Document synchronization

Recommended baseline: use a CRDT library, with Yjs as the primary candidate, layered under CodeMirror.

Why a CRDT matters:
- Multiple users can edit the same file at the same time.
- Concurrent edits can be merged without manual conflict resolution for the common case.
- You get a shared document state that is easier to reason about than last-write-wins.

Why not rely only on Supabase Realtime for the edit stream:
- Realtime is a push channel. A raw change-stream or text-patch stream still needs conflict rules, ordering, awareness, and reconnection handling.
- For high-frequency small edits, a WebSocket-based collaboration provider is usually a better fit than a REST/PostgREST-style channel.
- Supabase Realtime may still be useful as a fallback or for metadata, but it is not automatically the best primary channel for live document sync.

Recommended shape:
- Each open file gets its own collaborative document.
- A WebSocket collaboration provider syncs the document and awareness between users in the same project.
- The editor is bound to the local Yjs document through a CM6 binding.
- The local provider handles connection state, reconnection, and awareness.
- Project membership still controls access; the sync layer does not replace the database security model.

This is a proposed direction, not an installed feature.

### Awareness

Awareness should track:
- Cursor position
- Selection range
- Which file is being edited
- Maybe editor tab identity

Awareness should be separate from document changes, but connected to the same collaboration session.

### Presence and activity remain separate

Existing presence (`project_presence`, `useProjectPresence`) is project-level "who is here."
Existing activity (`project_activity`, `useProjectActivity`) is an event log.

Neither is a substitute for file-level editor collaboration.

## 5. Recommended language intelligence architecture

### Near term

The realistic first step is better editor intelligence, not a full language server host:
- Improve completions, diagnostics, and navigation inside CodeMirror where feasible.
- Add richer language pack usage and editor extensions.
- Keep syntax highlighting and language selection aligned with `src/lib/files.ts` and the database.

### Later

A stronger architecture invests in LSP-style capabilities:
- A language server protocol layer for editor intelligence.
- Possibly a worker-based or server-side language analysis path.
- Diagnostics that can be authored, cached, and refreshed.

Important: language intelligence should not be coupled too tightly to one editor implementation. If the editor changes later, the intelligence layer should still be replaceable.

For Phase 9.1, I would not build a custom LSP host. I would design for it by keeping language intelligence behind an interface that the editor consumes.

## 6. How persistence, version history, and collaboration should interact

### Current persistence

Edit -> buffer -> autosave/manual save -> `save_file` -> revision bump on success.
Conflict handling is client-visible and server-assisted.

This is good for single-user persistence. It is not a collaboration model.

### Proposed interaction

1. Authoring state lives in a collaborative document, not only in the buffer.
2. The buffer layer should become a projection of shared state, or it should be refactored so that save semantics and collaborative state are not fighting each other.
3. Persistence should act on committed collaborative state, not on transient local-only patches.
4. Version history should be built from a durable change/event log, not from ad hoc save snapshots alone.
5. Future code review needs a diffable history and stable change identifiers.

This means the next architecture should have:
- A shared edit log or CRDT document as the source of truth for active editing.
- A separate persistence path for durable storage.
- A separate history path for version snapshots and diffs.

One key conflict to resolve early: autosave is useful, but in a collaborative world, autosave cannot simply mean "send my current text to the server as the latest version." It has to mean "flush my local contributions into the shared document safely."

Another conflict: revision checks today are file-level. They work for saving, but not for merge-aware collaboration. If you mix collaborative editing with the current save model unchanged, you will likely get semantic conflicts between local save assumptions and shared editing.

## 7. Future terminal and execution compatibility considerations

Phase 9.1 should not implement a terminal or runner, but the architecture should not make those impossible.

Good architectural commitments:
- The workspace should be able to own multiple panels beyond files/tasks/activity.
- File identity and project identity should remain stable so a future terminal can attach to a project.
- Execution and preview should be treated as separate concerns from the editor, not embedded into editor internals.
- If execution moves to sandboxed containers or server-side runtimes, the browser layer should not assume the editor is the only trust boundary.
- Path rules and file modeling in `src/lib/files.ts` and `supabase/schema.sql` should remain consistent if code execution or previews inspect files.

This means the editor should be one panel in a growing workspace, not the conceptual center of the whole system.

## 8. Security and scalability concerns

### Security

- The browser remains untrusted. Collaboration changes how edits flow, not who is allowed.
- Project membership and role checks must still gate document access.
- Awareness and presence should not leak project membership or file content beyond authorized users.
- If a WebSocket collaboration provider is added, authentication and authorization for that channel must be explicit.
- If file content grows or execution arrives, file size limits and storage limits matter. Today's limit is 512 KB per file and a read-only threshold for very large files.
- Do not expose a privileged service key to the browser for collaboration.

### Scalability

- High-frequency editor events can be much larger than presence events.
- Bundle size is already a concern. Adding Monaco or a large collaboration stack would increase that.
- Activity and presence currently use Supabase Realtime. That is reasonable for low-volume signals. Document sync may need a different scale profile.
- Reconnection behavior matters for usability. Collaboration must recover without losing edits or creating confusing conflicts.

### Operational

- A collaboration provider introduces a new runtime dependency and new failure modes.
- Reconnection, partial failures, and offline edits need deliberate design.
- Future version history and code review will add storage and query costs.

## 9. Proposed implementation sequence for the remaining Phase 9 milestones

### Phase 9.1 — done here
- Decide editor direction, collaboration direction, persistence interaction, and future compatibility.
- This document.

### Phase 9.2 — collaboration foundation
- Pick a primary collaboration mechanism for document sync and awareness.
- Define the boundaries: document state, awareness, presence, activity.
- Prototype the shared document model without breaking existing file persistence.
- Decide whether Supabase Realtime is used only for side channels or also for document sync.

### Phase 9.3 — editor collaboration UX
- Multiple users in the same file.
- Remote cursors/selections.
- Reconnection behavior and offline handling.
- Clear UX for "who is editing what."

### Phase 9.4 — persistence and history alignment
- Make persistence compatible with collaborative state.
- Start version history design so future review and diff work can build on it.
- Keep current single-user save semantics working until collaboration is proven.

### Phase 9.5 and later
- Language intelligence enhancements behind an editor interface.
- Terminal/preview/execution scaffolding only after the editor and collaboration model are stable.
- Code review and change proposals after version history exists.

This sequence keeps Phase 9.2 focused on the collaboration model, which is the architectural crux.

## 10. Risks, dependencies, and decisions requiring approval

### Risks

- Mixing the current last-write-wins save model with collaborative editing without refactoring could create confusion between "save" and "sync."
- Adding a heavy collaboration dependency too early could increase bundle size and operational complexity.
- Supabase Realtime may be good for presence/activity but not ideal as the primary high-frequency document sync channel; choosing the wrong channel now could cause rework.
- Language intelligence work can easily grow beyond Phase 9.1 scope if not bounded.

### Dependencies

- A decision on the collaboration transport and library, probably Yjs or a similar CRDT approach.
- A decision on where awareness lives and how it is scoped to a file.
- A decision on when to introduce version history, because persistence and collaboration both depend on it.

### Decisions needing approval before Phase 9.2

1. Confirm this repository should keep CodeMirror 6 as the editor for Phase 9.1 and the immediate collaboration work.
2. Approve evaluating a CRDT-based collaboration approach as the recommended direction, with Supabase Realtime kept for presence/activity and possibly side channels, but not assumed to be the primary document sync transport.
3. Approve separating document sync, awareness, and project presence/activity as three different systems.
4. Approve not implementing terminal, execution, preview, or full LSP hosting in Phase 9.1.
5. Confirm whether you want a small prototype of collaborative document state in Phase 9.2, or a written transport/library comparison first.

If any of those decisions should go another way, I can adjust the recommendation before Phase 9.2 work starts.
