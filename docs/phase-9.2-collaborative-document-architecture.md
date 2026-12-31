# Tandem — Phase 9.2 Transport and Persistence Decision Addendum

> This addendum is the decision record that resolves the transport, library, persistence,
> and session choices left open in the Phase 9.2 document.
> It does this by comparing options and recommending a direction.
> It is not implemented code.

## 22. Scope and status of this addendum

This addendum resolves the Phase 9.2 unresolved decisions about:

- the collaborative editing transport
- the collaboration libraries
- durable persistence for collaborative state
- document initialization and ownership
- session behavior
- awareness and presence boundaries
- save and sync semantics

It does this from evidence in this repository and from current Yjs and Supabase documentation.
It does not apply the recommended architecture.

This repository is on `main`, up to date with `origin/main`.
The current stack is confirmed from `package.json`:

- Vite 6
- React 19
- React Router 7
- TypeScript 5.7
- CodeMirror 6 (`codemirror` and `@codemirror/*`)
- Supabase JS 2.121
- Vite + Vitest
- no Yjs dependency installed
- no `y-codemirror.next` dependency installed
- no `y-websocket` dependency installed

The installed stack matches the Phase 9.2 document: Tandem has CodeMirror 6, but it does not have
any Yjs package yet.

Verification for this addendum:

- `npm test -- --run`: 133 passed, 0 failed, 9 test files
- `npm run typecheck`: passed
- `npm run build`: passed
- live Supabase verification: not done in this session; `.env.local` exists and is git-ignored,
  but no schema was applied here, no second signed-in account was used, and the email-confirmation
  setting was not confirmed here

Evidence reviewed for this addendum:

- `docs/phase-9.1-editor-architecture.md`
- `docs/phase-9.2-collaborative-document-architecture.md`
- `package.json`
- `supabase/schema.sql`, including the Phase 9.4 placeholder comment for collaborative document
  storage
- `src/features/workspace/files/CodeEditor.tsx`
- `src/features/workspace/files/buffers.ts`
- `src/features/workspace/files/useWorkspaceFiles.ts`
- `src/services/files/fileService.ts`
- `src/lib/files.ts`
- `src/types/models.ts`
- `src/features/workspace/WorkspacePage.tsx`
- `src/features/workspace/FilesPanel.tsx`
- `src/features/workspace/useProjectPresence.ts`
- `src/services/projects/presenceService.ts`
- `src/services/projects/activityService.ts`
- `src/features/workspace/activityTimeline.ts`
- `src/features/workspace/useProjectActivity.ts`
- `src/features/workspace/ActivityPanel.tsx`
- `src/services/index.ts`
- `src/lib/supabase.ts`

Evidence reviewed from external documentation:

- Yjs project README: `https://github.com/yjs/yjs`
- Yjs `y-codemirror.next` README: `https://github.com/yjs/y-codemirror.next`
- Yjs `y-websocket` README: `https://github.com/yjs/y-websocket`
- Yjs documentation, y-websocket provider: `https://docs.yjs.dev/ecosystem/connection-provider/y-websocket.md`
- Yjs documentation, Awareness CRDT: `https://docs.yjs.dev/api/about-awareness.md`
- Yjs documentation, Awareness and Presence: `https://docs.yjs.dev/getting-started/adding-awareness.md`
- Yjs documentation, A Collaborative Editor: `https://docs.yjs.dev/getting-started/a-collaborative-editor.md`
- Yjs documentation, Shared Types: `https://docs.yjs.dev/getting-started/working-with-shared-types.md`
- Yjs documentation, Document Updates: `https://docs.yjs.dev/api/document-updates.md`
- Yjs documentation, CodeMirror editor binding: `https://docs.yjs.dev/ecosystem/editor-bindings/codemirror.md`
- Yjs documentation, y-indexeddb provider: `https://docs.yjs.dev/ecosystem/database-provider/y-indexeddb.md`
- Yjs documentation, y-leveldb provider: `https://docs.yjs.dev/ecosystem/database-provider/y-leveldb.md`
- Yjs documentation, y-redis provider: `https://docs.yjs.dev/ecosystem/database-provider/y-redis.md`
- Yjs documentation, Database Provider index: `https://docs.yjs.dev/ecosystem/database-provider.md`
- Yjs documentation, Connection Provider index: `https://docs.yjs.dev/ecosystem/connection-provider.md`
- Yjs documentation, creating a custom provider tutorial: `https://docs.yjs.dev/tutorials/creating-a-custom-provider.md`
- Supabase Realtime Limits: `https://supabase.com/docs/guides/realtime/limits`

Most current Yjs documentation says the same thing in several places:
Yjs updates are commutative, associative, and idempotent.
A provider only distributes or stores those updates.
Provider choice is separable from the document model.
Persistence is a separate concern from transport.

## 23. Libraries evaluated

### 23.1 yjs

What it actually provides:
- a CRDT framework with shared types such as `Y.Text`, `Y.Map`, `Y.Array`, `Y.XmlFragment`
- a shared document model in `Y.Doc`
- incremental, binary-encoded document updates
- update commutativity, associativity, and idempotence
- state vectors for efficient differential sync
- an Awareness CRDT in `y-protocols`, separate from document content
- an `ydoc.on('update', ...)` event for capturing incremental updates
- utilities such as `Y.encodeStateAsUpdate`, `Y.encodeStateVector`, `Y.applyUpdate`, `Y.mergeUpdates`
- provider abstractions so the transport and storage choice can be changed

What it does not provide:
- it does not include a CodeMirror 6 binding itself
- it does not include a WebSocket server
- it does not include durable database persistence by default
- it does not enforce Tandem project or file authorization
- it does not decide Tandem's room model, identity model, or session policy

Is it appropriate for Tandem:
- yes, as the recommended CRDT layer for collaborative text editing
- it matches the current file model because `Y.Text` fits plain text files
- it fits the existing architectural decision to keep CodeMirror 6 as the editor
- it keeps transport, persistence, and awareness as separable concerns

Compatibility with the current stack:
- Yjs itself has no required pairing with CodeMirror 6 or Supabase
- the relevant browser-side integration is the binding and the provider, not Yjs alone
- the current repository does not yet depend on Yjs, so compatibility is a matter of adding the
  binding and provider as the next step, not of validating an existing dependency

Maintenance and adoption considerations:
- Yjs is an established project with a long history and broad adoption
- the Yjs docs repeatedly point to multiple providers and editor bindings
- this is useful for Tandem because it reduces transport lock-in for the document layer

Infrastructure required:
- the browser-side Yjs library is one piece
- a transport and persistence path is still needed
- Yjs does not remove that requirement

### 23.2 y-codemirror.next

What it actually provides:
- a CodeMirror 6 binding for Yjs
- synchronization of a CodeMirror 6 editor with a `Y.Text` shared type
- awareness support, including remote selection ranges and cursors
- a separate shared undo/redo plugin

What it does not provide:
- it does not provide persistence
- it does not provide a transport
- it does not decide Tandem's room naming, authorization, or identity model
- it does not solve awareness privacy or Tandem session semantics

Is it appropriate for Tandem:
- yes, if Tandem keeps CodeMirror 6 for Phase 9.3
- it is the primary evidence-based binding to use with CodeMirror 6 and Yjs today

Compatibility with the current CodeMirror 6 version:
- the package README explicitly says it binds a `Y.Text` to a CodeMirror editor
- the README notes a current versioning caveat on its `main` branch between the binding and Yjs
  v14 development
- for Phase 9.2/9.3 work, the relevant current guidance is to choose the stable binding that matches
  the Yjs version Tandem adopts, and to test the binding against the installed CodeMirror 6 version
  before relying on it
- this is a real compatibility concern to validate in Phase 9.3, not a reason to delay the Phase 9.2
  decision

Maintenance and adoption considerations:
- it is maintained by the Yjs project and is the documented CodeMirror 6 binding path
- that matters because it reduces the chance that Tandem chooses an unsupported editor binding

Infrastructure required:
- no extra transport or server is provided by this package
- it still needs a provider and persistence path

### 23.3 y-websocket

What it actually provides:
- a client-side WebSocket provider for Yjs
- a server-side WebSocket relay that distributes document updates and awareness
- cross-tab support through BroadcastChannel and localStorage fallbacks
- awareness state exchange
- basic persistence hooks
- the ability to carry auth as query parameters or use cookie/header-based auth

What it does not provide:
- it does not automatically validate Supabase JWTs
- it does not automatically enforce Tandem project or file authorization
- it does not automatically persist to Supabase PostgreSQL in a Tandem-specific way
- it does not automatically map rooms to Tandem files, projects, or membership
- the basic server is a starting point, not a finished secure production backend

Is it appropriate for Tandem:
- as a transport candidate, yes
- as the package alone, no, because Tandem still needs auth, authorization, and durability on top of it

Compatibility with the current stack:
- it is compatible with Yjs as a provider
- it is independent of Supabase
- it is independent of CodeMirror 6
- it can be used with `y-codemirror.next` and Yjs together

Maintenance and adoption considerations:
- it is the Yjs-recommended WebSocket provider path in its docs
- the Yjs documentation and the `y-websocket` README both frame it as a solid choice when you want a
  central source that handles authentication and authorization
- the Yjs documentation also points to scalable alternatives when the basic server is not enough

Infrastructure required:
- a WebSocket server
- server-side Supabase/JWT validation
- Tandem project and file authorization
- a persistence implementation
- a deployment and restart-recovery story

### 23.4 y-indexeddb

What it actually provides:
- a browser-side IndexedDB persistence provider for Yjs
- local persistence across sessions
- reduced network exchange for returning clients
- offline readiness when combined with a network provider

What it does not provide:
- server-side durability
- multi-user synchronization by itself
- Tandem authorization

Is it appropriate for Tandem:
- yes, as a complementary client-side local cache
- it is especially relevant for reconnection and recovery behavior
- it is not a substitute for durable server storage

## 24. Transport options evaluated

### Option A — Self-hosted Yjs WebSocket service

Concrete form in this context:
- a Yjs-compatible WebSocket provider and server, such as `y-websocket` or a derived backend
- with Supabase JWT validation on the server
- with Tandem project and file authorization enforced by the server
- with durable persistence to a PostgreSQL/Supabase store

What it provides:
- a central server that can authenticate connections
- a provider and server that understand the Yjs update and awareness protocols
- a natural place for server-enforced authorization
- the ability to persist documents durably
- reconnection behavior built into the provider model

What it does not provide out of the box:
- Supabase JWT validation
- Tandem file and project authorization
- durable persistence in the exact form Tandem needs
- multi-instance scaling without additional design
- zero operational cost

Security and authorization:
- This is the strongest fit for the Phase 9.2 rule that authorization must stay server-enforced and
  that the browser must not receive a privileged service key.
- A WebSocket server can verify a Supabase JWT during connection setup and during room/document access.
- The server can check project membership and file access before allowing a client to join a room or
  apply updates.
- The browser can still use the normal anon/authenticated Supabase client for existing features.

Authentication model:
- The browser authenticates with Supabase as it already does.
- The collaboration server validates the same Supabase-issued token before allowing participation.
- This keeps one identity and one authorization model.

Persistence model fit:
- A self-hosted WebSocket server can persist updates and snapshots.
- The Yjs docs and the broader ecosystem repeatedly describe snapshot plus update-log persistence.
- That fits Tandem's planned durable storage path.

Reconnection and recovery:
- The provider model supports reconnection and resync.
- Durable persistence supports recovery after server restarts, if implemented.

Multi-user concurrent editing:
- Strong fit, because the server relays Yjs updates among participants in the same room.

Hosting and deployment requirements:
- a WebSocket service
- a place to run it
- the server-side authorization and persistence code
- restart and recovery handling
- possibly scaling design if usage grows

Resource usage:
- Primarily active collaborative documents need in-memory or fast-cached state.
- Unused documents should not keep large state in memory if the design is appropriate.

Scaling and multi-instance support:
- The basic `y-websocket` server is not easy to scale by itself.
- The Yjs documentation points to scalable backends when that matters.
- Tandem does not yet need to assume heavy scale, but it should not design itself into a corner.

Server restarts and recovery:
- Durable persistence is required.
- In-memory-only state is not enough.

Operational maintenance:
- Highest of the three options, because Tandem operates a new service.
- Highest control too.

Development complexity:
- Medium to high: transport, auth, authorization, and persistence all need Tandem-specific work.

Primary risks:
- If Tandem chooses a basic Yjs WebSocket server and treats it as finished, it may under-invest in
  auth, authorization, and recovery.
- If the persistence design is weak, update storage can grow or recovery can fail.
- Operational burden is real.

### Option B — Custom Yjs provider using Supabase Realtime Broadcast

Concrete form in this context:
- a custom Yjs provider in the browser
- using Supabase Realtime Broadcast to relay incremental Yjs updates and awareness
- with persistence either in browser-local IndexedDB, in Supabase PostgreSQL, or both

What it provides:
- no new WebSocket service to run
- use of an existing Supabase channel
- a provider architecture that can be custom-fit to Tandem

What it does not provide out of the box:
- Yjs-awareness of the channel
- automatic room-level authorization
- a clear answer on whether Broadcast is a good primary high-frequency sync channel

Suitability concerns:
- Supabase Realtime Broadcast is real-time, but it is a broadcast channel, not a Yjs-aware sync server.
- A provider still has to implement:
  - initial sync
  - incremental update distribution
  - state-vector or equivalent reconciliation
  - awareness protocol handling or a Tandem equivalent
  - persistence integration
- The Supabase Realtime Limits page is relevant here: it lists limits such as messages per second,
  channel joins per second, presence limits, and broadcast payload size.

Reference limits from Supabase Realtime documentation:
- Free plan: 200 concurrent connections, 100 messages per second, 100 channel joins per second,
  256 KB broadcast payload size, 72-hour replay retention, 100 replay messages per request
- Pro/Team: 10,000 concurrent connections, 2,500 messages per second, 2,500 channel joins per second,
  3,000 KB broadcast payload size, 72-hour replay retention, 100 replay messages per request
- Presence keys per object: 10 on Free, 10 on Pro/Team in the table shown
- Presence messages per second: 20 on Free, 1,000 on Pro/Team in the table shown
- Presence key size limit: up to 1,024 bytes
- These are the current published limits at the time of this addendum.

Why this matters for Tandem:
- Active typing during collaborative editing can produce frequent small updates.
- That can exceed low message-rate budgets faster than presence or activity traffic.
- Broadcast is not obviously the wrong tool, but it is not obviously the best primary document-sync
  channel either, especially if Tandem expects more than a small number of active collaborators or
  high edit frequency.
- Supabase Realtime may still be a good side channel, fallback, or metadata channel.

Persistence and recovery:
- A custom provider does not buy Tandem a durable server-side store by default.
- If Tandem persists only in the browser, recovery and multi-device continuity become weaker.
- If Tandem persists in Supabase PostgreSQL, it still needs the snapshot/update design and compaction.

Fan-out:
- Broadcast can fan out to subscribers, but the provider is still responsible for room membership,
  authorization, and efficient update delivery.

Security implications:
- Supabase Realtime channels can be secured through RLS and channel authorization where applicable.
- Even so, the browser-side provider is not a substitute for server-enforced collaboration authorization.
- If Tandem uses a custom provider over Supabase, it still needs server-side checks for the collaboration
  concept, not just for Supabase tables.

Operational complexity:
- Lower infrastructure burden than Option A, but higher provider integration burden.
- The burden shifts from operating a server to building and maintaining a custom provider.

Primary risks:
- Choosing Broadcast as the primary document-sync transport without validating message rate and payload
  constraints could force rework later.
- A custom provider can become a hidden source of complexity if it ends up reimplementing much of what a
  Yjs-aware server already provides.
- Persistence and recovery still need a deliberate design.

### Option C — Hosted collaboration service

Concrete form in this context:
- a managed Yjs-compatible collaboration provider or service
- used from the browser alongside CodeMirror 6 and Yjs
- possibly with its own credentials, billing, and data-hosting model

What it provides:
- operational simplicity
- often strong reconnection and recovery behavior
- often built-in persistence or storage options
- less server to run

What it does not provide by itself:
- Tandem project and file authorization, unless the service supports custom authorization that Tandem can
  use
- automatic alignment with Tandem's Supabase membership model
- a guarantee that it will remain a good fit at Tandem's scale, price, or privacy requirements

What to evaluate explicitly for any candidate:
- Yjs compatibility
- CodeMirror 6 integration path
- authentication model
- custom room-level permissions
- durable persistence and where it lives
- reconnection and recovery
- pricing and usage limits
- vendor lock-in
- data ownership
- privacy
- availability
- operational simplicity

Security and authorization:
- This depends heavily on the chosen service.
- Some hosted services reduce server work but can increase dependency and credential burden.
- Tandem still needs server-enforced authorization for collaboration access, even if the service is managed.

Persistence:
- Some hosted services provide persistence; some do not.
- If the service stores the authoritative collaborative state, Tandem must understand where that state
  lives and how it can be recovered, backed up, exported, or deleted.

Developer and operational trade-off:
- Fastest to start in many cases.
- Can create new external dependencies, credentials, and billing.
- May complicate future version history if Tandem cannot access durable state in a useful form.

Primary risks:
- Convenience can hide ownership, privacy, cost, and lock-in questions.
- If the service is the only durable store, Tandem has less control over version history, migration, and
  recovery.
- Project owner approval is required before adopting a paid or new external dependency.

## 25. Persistence recommendation

The question is what PostgreSQL/Supabase should store for collaborative Yjs state:
raw incremental updates, periodic encoded snapshots, both, or another model.

Recommendation:
store both, using a snapshot plus update-log model, with periodic compaction.

That means:
- store periodic full encoded Yjs document state as snapshots
- store incremental Yjs updates between snapshots
- compact by merging updates into a new snapshot and cleaning up replaced updates
- include metadata for the snapshot point, compaction state, and recovery information

Why this is the better model:
- Yjs updates are commutative, associative, and idempotent, so applying them in any order eventually
  converges as long as all needed updates are applied
- A snapshot gives fast recovery and fast initial sync
- An update log gives durability and the ability to replay recent changes
- Compaction bounds storage growth
- The snapshot plus tail model is the pattern repeatedly described in Yjs persistence guidance and in
  real-world collaborative editor implementations

What PostgreSQL/Supabase should store:
1. Document identity and metadata
2. Periodic encoded snapshots
3. Incremental updates since the last snapshot
4. Enough metadata to rebuild state on load
5. Cleanup and retention support

What it should not do:
- It should not rely only on current `project_files.content` as the durable collaborative state for
  collaborative files.
- It should not store an unbounded update log without compaction and retention.
- It should not treat the current file save model as the same thing as the collaborative document forever.

Relationship to the existing save model:
- The existing `project_files.content` and `save_file` revision model should remain for non-collaborative
  flows and as the current stable file-of-record until the collaboration model is proven.
- For collaborative files, the durable collaborative document state should become the authoritative active
  editing source, with `project_files.content` eventually kept in sync or treated as a derived representation,
  not as the primary collaboration authority.

This keeps two sources of truth from competing:
- existing `project_files` for the current stable file representation
- new durable collaborative state for the active shared document

The tricky part is the transition and coexistence, which is covered in Section 28.

Do not modify the live database in this task.

## 26. Document initialization and ownership

Canonical source of truth by stage:

- Before collaboration starts:
  - the current `project_files.content` from Supabase is the file-of-record
- When a file first enters collaborative mode:
  - initialize the collaborative document from the current server content
  - from then on, the collaborative document is the active editing source of truth for that session
- During active collaboration:
  - the durable collaborative document state is the authoritative shared state
- After collaboration ends or a file is deleted:
  - the durable collaborative state should be finalized and eventually cleaned up
  - the file representation in `project_files` should remain coherent

Existing file opened for collaboration for the first time:
- load current server content
- create or join the collaborative document for that file
- do not start from the local editor text if it differs from the current server content
- do not create a separate document from scratch and lose the existing content

Simultaneous initialization by multiple users:
- both users should converge on the same shared document identity
- the Yjs sync model handles the common case of two clients initializing toward the same shared state
- the room/document identity must be stable so late joiners do not create competing documents

Empty files:
- treat them as normal files with empty current content
- initialize the collaborative document from that empty content

Existing file content:
- preserve it as the bootstrap content
- do not silently discard historical content when collaboration starts

File rename:
- keep the collaborative document identity tied to the file, not only to the visible path
- if the file is renamed, the collaboration layer should map cleanly to the new path without losing the
  collaborative document
- the UI already handles rename; the collaboration layer should not be surprised by it

File deletion:
- stop active collaboration for that document
- notify active remote users that the file is gone
- clean up collaborative state eventually
- do not let users keep editing a dead document without a clear state

Project membership changes:
- project membership should still control who can access the file
- removing access should stop that user's participation in the collaborative document
- the collaboration channel must enforce this server-side

User access revocation:
- revoke collaboration access when access is revoked
- do not let a revoked user continue to edit or receive updates
- clean up awareness for that user

Project switching:
- leave the current collaborative documents cleanly when the user switches projects
- do not leak one project's collaborative state into another project's session

Reconnection:
- reconnect and resync using the Yjs state-tracking model
- preserve the client's own updates
- do not treat an outdated client as authoritative

Browser refresh:
- the local client should be able to reload from durable state
- a browser-only cache is helpful but not sufficient for durable recovery
- the user should not lose collaborative edits just because the tab refreshed

Collaborative session cleanup:
- stop collaboration when the file is closed, deleted, or the project is left
- clean up session state appropriately
- avoid orphaned collaborative documents where possible
- eventually clean up durable state that is no longer needed

What the design must prevent:
- lost edits
- stale legacy autosave overwrites of collaborative state
- duplicate document initialization
- orphaned collaborative documents
- unauthorized document access
- silent persistence failure

## 27. Session behavior recommendation

Recommendation:
start collaboration automatically when a shared file is opened by more than one participant.

That means:
- a file opened by one person can continue as ordinary single-user editing
- when a second authorized participant opens the same shared file, the file enters collaborative mode
- the user should not see CRDT terminology or a complex setup step
- viewers should be able to view but not broadcast edits
- members and admins can participate in editing when authorized
- owners have the same editing participation as admins, with separate project-level ownership authority

Why:
- automatic start is the simpler user experience
- manual activation can be added later if the product wants a clearer opt-in surface
- file-level activation is the right granularity because collaboration is per-file

Boundary:
- this is a session behavior decision, not a product policy freeze
- Tandem can still decide later whether to show a subtle "collaborating" indicator or a more explicit
  session start

Do not expose CRDT terminology to users.

## 28. Awareness and presence boundaries

Keep four systems separate:

1. Yjs document synchronization
   - shared editing state for one file
   - updates that change document content
   - the collaboration transport and durable state

2. Yjs awareness
   - cursors, selections, and file focus
   - the Yjs Awareness CRDT, separate from document content
   - transient collaborative presence in the file

3. Tandem project presence
   - project-level "who is here"
   - existing `project_presence` and Supabase Realtime presence channel
   - separate from file-level editor awareness

4. Tandem project activity timeline
   - project-level event log
   - existing `project_activity` and Supabase Realtime `postgres_changes` subscription
   - separate from document sync and awareness

What each system should own:
- Document sync owns shared file content state.
- Yjs awareness owns remote cursors, selections, and file editing focus inside the collaboration session.
- Project presence owns project-level presence.
- Project activity owns the event log.

Do not merge document sync into project presence or activity.
Do not merge awareness into project presence or activity.
The systems can be related, but they should not be the same channel with the same scale assumptions.

This matches the existing product distinction:
- project presence = "who is in this project"
- file awareness = "who is editing this file, where"

Do not implement cursor or selection UI in this task.
Do implement the separation decision itself.

## 29. Conflict and save semantics

Define the terms clearly:

"Synced" means:
- the local client's collaborative document is connected and has exchanged updates with the other
  participants or the durable store
- local edits have been sent and the client has received the remote state it expects
- this is about live synchronization, not durable persistence

"Saved" means:
- the user's contributions have been durably persisted according to Tandem's persistence model
- in collaborative mode, "Save" confirms durable persistence of the collaborative state, not just a
  best-effort text upload
- in non-collaborative mode, the current save model continues to mean the current file content is saved

How persistence errors are represented:
- the UI should show a clear persistence status
- a failed persistence flush should not be silent
- the user should not assume edits are durable if persistence failed

How disconnects are handled:
- local edits continue locally
- the provider should try to reconnect
- the UI should show connection state
- edits should not be lost locally

What happens when the local client has pending updates:
- pending updates should be held and sent when the connection resumes
- the client should not silently drop its own contributions
- the client should not act as authoritative if it is behind

How future version history differs from live synchronization:
- live synchronization is about current shared state
- version history is about durable, queryable, diffable past states
- Phase 9 should not collapse the two
- Phase 10 will implement user-facing version history, diff, and restore

How legacy file revision conflicts should be handled during migration:
- the current revision-based conflict model is for the existing save path
- when collaborative editing is introduced, the system should not silently mix the two models
- legacy revision conflicts should be handled as a migration and coexistence concern, not as if CRDT
  merge makes them disappear

Important caveat:
- Yjs convergence does not guarantee durable persistence.
- Yjs convergence does not guarantee that every product-level conflict is gone.
- CRDT merge handles the common text-level concurrent edit case.
- Tandem still needs explicit persistence, explicit status, and explicit conflict policy.

## 30. Comparison matrix

Scale used:
- 1 = poor fit or high risk for Tandem
- 2 = weak fit, major gaps or risks
- 3 = acceptable but with noticeable drawbacks
- 4 = good fit with manageable trade-offs
- 5 = strong fit for Tandem's goals

The scores are comparative, not exact measurements.

| Criterion | Option A: Self-hosted Yjs WebSocket service | Option B: Custom Yjs provider using Supabase Realtime Broadcast | Option C: Hosted collaboration service |
|---|---|---|---|
| Security | 4 | 3 | 3 |
| Authentication | 4 | 3 | 3 |
| Authorization | 4 | 2 | 3 |
| Yjs integration | 5 | 3 | 4 |
| CodeMirror integration | 4 | 3 | 4 |
| Persistence | 4 | 2 | 3 |
| Reliability | 4 | 2 | 4 |
| Reconnection | 4 | 2 | 4 |
| Scalability | 3 | 2 | 4 |
| Hosting | 2 | 4 | 5 |
| Cost | 2 | 4 | 2 |
| Development effort | 2 | 3 | 4 |
| Maintenance | 2 | 3 | 3 |
| Future compatibility | 4 | 2 | 3 |

Explanation of the scores:

Security:
- Option A is strongest because a dedicated server can be built to validate Supabase tokens and enforce
  authorization in one place.
- Option B can be secure, but it depends heavily on a custom provider and on Supabase channel security; it
  is weaker by default because the browser-side provider is not a substitute for server enforcement.
- Option C depends on the chosen service's security model.

Authentication:
- Option A can verify Supabase JWTs at the server.
- Option B relies on Supabase authentication and a custom provider; that is workable but not automatic.
- Option C varies by service.

Authorization:
- Option A is the clearest path to server-enforced project and file authorization for collaboration.
- Option B is the weakest on this point in this comparison because a custom provider does not automatically
  give Tandem a strong server-enforced collaboration authorization model.
- Option C depends on whether the service supports Tandem's authorization needs.

Yjs integration:
- Option A is a strong fit because Yjs-native providers and servers exist.
- Option B is weaker because Supabase Realtime Broadcast is not a Yjs-aware sync server; the provider must
  do much more.
- Option C is usually good if the service is Yjs-compatible, but it depends on the service.

CodeMirror integration:
- This is mostly about Yjs plus the CodeMirror binding, not about the transport itself.
- All options can use the same Yjs + CodeMirror binding layer.
- Option A and Option C are scored slightly higher because they reduce the need to build transport plumbing
  that could affect the integration path.
- Option B is lower because the custom provider adds an extra integration surface.

Persistence:
- Option A can be built with the snapshot/update model directly.
- Option B does not provide durable server persistence by default; it still needs a storage design.
- Option C may provide persistence, but Tandem must verify where state lives and how it is accessed.

Reliability:
- Option A can be made reliable with durable persistence and good reconnection design.
- Option B is weaker by default because Broadcast is not a Yjs-aware store and can hit rate and payload
  limits.
- Option C is often reliable, depending on the service.

Reconnection:
- Option A supports reconnection through the provider model and durable state.
- Option B requires more custom work for robust reconnection and resync.
- Option C often provides good reconnection behavior.

Scalability:
- Option A starts simpler but needs more design to scale well.
- Option B is weaker because the Supabase channel and custom provider introduce rate and payload concerns
  for high-frequency edits.
- Option C is often strongest out of the box, depending on the service.

Hosting:
- Option A requires hosting a new service.
- Option B uses existing Supabase Realtime.
- Option C uses a managed service.

Cost:
- Option A has operational cost and possibly hosting cost.
- Option B has low infrastructure cost on the surface, but can carry hidden development and reliability cost.
- Option C can add paid usage or new dependency cost.

Development effort:
- Option A requires the most custom server and persistence work up front.
- Option B requires substantial custom provider work.
- Option C often requires the least initial effort if the service fits.

Maintenance:
- Option A adds ongoing service maintenance.
- Option B adds ongoing provider maintenance.
- Option C adds ongoing dependency and vendor maintenance.

Future compatibility:
- Option A is strong if Tandem controls the server, persistence, and identity model.
- Option B is weaker because it can paint Tandem into a channel/model choice that is hard to change.
- Option C is weaker if Tandem becomes dependent on a service's persistence or features.

Overall reading:
- Option A is the strongest fit for Tandem's security, authorization, persistence, and long-term control
  goals, at the cost of hosting and engineering work.
- Option B is operationally light but architecturally the riskiest choice as the primary high-frequency
  document-sync transport.
- Option C is the simplest operationally but introduces the most external-dependency and ownership risk.

## 31. Selected direction

Selected transport:
- a Yjs-compatible WebSocket provider and server, starting from the Yjs WebSocket provider ecosystem,
  with Tandem-specific server-side Supabase JWT validation, Tandem project and file authorization, and
  durable persistence.

Selected libraries:
- Yjs for the shared document model
- y-codemirror.next for the CodeMirror 6 binding
- a Yjs WebSocket provider for the client transport
- y-indexeddb as a complementary client-side local persistence cache
- Supabase Realtime retained for existing presence, existing activity, and possible low-volume side channels

Authentication model:
- the browser authenticates with Supabase as it already does
- the collaboration server validates the same Supabase-issued token before allowing participation

Authorization model:
- server-enforced project and file authorization for collaboration access and updates
- no privileged service key exposed to the browser
- the existing Supabase membership and RLS model remains the authority for project access

Persistence strategy:
- snapshot plus update-log storage in PostgreSQL/Supabase
- periodic snapshots
- incremental updates between snapshots
- compaction and retention
- durable recovery after restarts and client interruptions

Document identity:
- a stable document identity derived from the project and file
- tied to the file, not to the current browser tab
- shared across multiple tabs for the same user and file where appropriate

Session initialization policy:
- collaboration starts automatically when a shared file is opened by more than one authorized participant
- single-participant files can continue as ordinary editing until needed
- viewers can view but not broadcast edits

Save and sync semantics:
- "Synced" means live collaborative state is connected and exchanged
- "Saved" means durable persistence is confirmed
- legacy autosave must not overwrite collaborative document state
- existing single-user save semantics continue until collaboration is proven

Awareness boundary:
- Yjs awareness carries cursors, selections, and file focus inside the collaboration session
- it stays separate from document content
- it stays separate from Tandem project presence and activity

Deployment requirements:
- a WebSocket collaboration server
- server-side Supabase JWT validation
- Tandem authorization for rooms/documents
- durable PostgreSQL/Supabase persistence
- restart and recovery handling
- operational monitoring for update-storage growth

Migration approach:
- keep the existing `project_files` save model for non-collaborative flows and as the current stable
  file-of-record until collaboration is proven
- initialize collaborative documents from current `project_files.content`
- build a new durable collaborative state path for active shared documents
- treat `project_files.content` as coherent with, but not identical to, the collaborative state once
  collaboration is active
- protect legacy autosave from overwriting collaborative state
- design coexistence and cleanup before any migration that retires the old model

Remaining risks:
- the selected transport requires a new server and new server-side code
- durable persistence still needs a concrete schema and compaction design
- the binding must be validated against the installed CodeMirror 6 and the chosen Yjs version
- the coexistence of revision-based saves and collaborative state must be handled carefully
- rate and payload limits still matter if Supabase Realtime is used for any side channel
- operational ownership of the collaboration server must be accepted

Infrastructure requirements:
- a place to host the WebSocket collaboration server
- server-side Supabase access for JWT validation and persistence
- deployment and restart-recovery capability
- storage design for snapshots and updates
- cleanup and retention design

Decisions requiring owner approval:
- whether Tandem will operate a self-hosted collaboration server for Phase 9.3
- whether the project is willing to accept the hosting, deployment, and maintenance burden that entails
- whether to use a hosted collaboration service instead, and if so, which one
- whether to commit to the snapshot/update persistence model in Supabase
- whether to keep Supabase Realtime strictly for presence/activity/side channels or also test it for
  lower-volume collaboration use
- whether to start collaboration automatically or later expose an explicit opt-in
- whether to approve Yjs and y-codemirror.next as the collaboration stack for Phase 9.3

If any of those decisions should go another way, the architecture should be adjusted before Phase 9.3
work starts.

## 32. Infrastructure and approval requirements

Phase 9.3 will need at least:
- a collaboration server or managed service
- server-side authorization for collaboration rooms and documents
- durable collaborative state storage
- reconnection and recovery behavior

If Tandem chooses Option A, it also needs:
- a deployment target for the WebSocket server
- server-side Supabase JWT validation
- persistence implementation
- restart and recovery handling

If Tandem chooses Option C, it also needs:
- provider evaluation and selection
- credentials and possibly billing
- an explicit data-ownership and lock-in decision

No environment variables, no new dependencies, and no infrastructure were added in this task.

## 33. Phase 9.3 implementation boundaries

Phase 9.3 should be bounded by:
- add collaborative editing as a separate synchronization layer around CodeMirror 6
- use Yjs as the document model
- use y-codemirror.next as the CodeMirror 6 binding
- choose and implement the selected transport
- implement server-side authorization for the collaboration channel
- implement durable persistence using the snapshot/update model
- show remote cursors and selections through awareness
- handle reconnection and offline behavior
- keep existing single-user and read-only behavior working

Phase 9.3 should not:
- replace CodeMirror
- migrate to Monaco without approval
- rewrite file persistence
- modify the live Supabase database without approval
- modify `supabase/schema.sql` without approval
- install Yjs or any dependency before the owner approves the stack
- add terminal, execution, preview, or full LSP hosting
- implement Git integration or code review
- start Phase 10 work

## 34. Verification

This task did not change application source code.
This task did not install any dependency.
This task did not modify `supabase/schema.sql`.
This task did not apply any database migration.
This task did not change live Supabase configuration.
This task did not start Phase 9.3.

Verification performed:
- `npm test -- --run`: 133 passed, 0 failed, 9 test files
- `npm run typecheck`: passed
- `npm run build`: passed

The addendum was written to:
- `docs/phase-9.2-collaborative-document-architecture.md`

The existing Phase 9.2 sections are preserved.
The addendum is appended after the existing content.

Final recommendation:
- use Yjs as the collaborative document model
- use y-codemirror.next as the CodeMirror 6 binding
- use a self-hosted Yjs-compatible WebSocket provider and server as the selected transport direction,
  with Supabase JWT validation and Tandem project/file authorization server-side
- use snapshot plus update-log persistence in PostgreSQL/Supabase with compaction
- keep Supabase Realtime for presence, activity, and possible low-volume side channels
- keep project presence, file awareness, document sync, and activity as separate systems
- start collaboration automatically when a shared file is opened by more than one authorized participant
- treat "Synced" and "Saved" as separate concepts
- protect legacy autosave from overwriting collaborative state
- keep CodeMirror 6 as the editor

Unresolved items that still need owner approval before Phase 9.3:
- whether to operate a self-hosted collaboration server or use a hosted service
- the concrete persistence schema and cleanup policy
- the exact binding and Yjs version pairing to use
- whether to expose an explicit opt-in later
- whether to test Supabase Realtime for any lower-volume collaboration use
- whether to commit to the snapshot/update model in Supabase

These are documented here so they are visible before implementation starts.

## 35. Document integrity note

This addendum is written as Section 22 and following, after the existing 21 sections.
If the original document is later reorganized, this addendum should be kept as a decision record and not
merged away without an explicit replacement decision.

For convenience, the existing document sections remain:
1. Executive recommendation
2. Current editor and persistence architecture
3. Proposed collaboration architecture
4. Technology comparison and selection rationale
5. Document identity and lifecycle
6. Synchronization model
7. Persistence and recovery model
8. Authorization and security model
9. Frontend and backend responsibilities
10. Required database structures and migrations
11. Failure handling and reconnection behavior
12. Performance and scalability considerations
13. Future version history compatibility
14. Future code review and Git compatibility
15. Testing strategy
16. Architecture diagram
17. Implementation dependency map
18. Risks and unresolved decisions
19. Proposed Phase 9.3 implementation plan
20. Assumptions requiring approval
21. Distinction summary

And this addendum adds:
22. Scope and status of this addendum
23. Libraries evaluated
24. Transport options evaluated
25. Persistence recommendation
26. Document initialization and ownership
27. Session behavior recommendation
28. Awareness and presence boundaries
29. Conflict and save semantics
30. Comparison matrix
31. Selected direction
32. Infrastructure and approval requirements
33. Phase 9.3 implementation boundaries
34. Verification
35. Document integrity note
