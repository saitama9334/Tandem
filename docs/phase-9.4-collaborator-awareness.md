# Tandem — Phase 9.4: Live Cursors, Selections & Collaborator Awareness

This document records the implementation and verification of Phase 9.4.
Phase 9.3 (authentication, authorization, viewer read-only enforcement,
revocation) is frozen and unchanged in behavior.

## 1. Scope and status

Implemented:

- Real Yjs awareness inside the existing CodeMirror 6 editor using
  `y-codemirror.next`.
- Live remote cursors and selections with distinct, stable colors and name
  labels.
- Collaborator chips in the editor toolbar that show who is in the active
  file and update on join/leave/reconnect.
- Awareness carries only display identity (`user.id`, `user.name`, color).
  It never carries access tokens, emails, roles or permission values.
- Awareness cleanup on tab close, file switch, project switch, unmount and
  reconnect.
- Server-side guard for malformed/oversized awareness frames from read-only
  connections.

Not implemented (out of scope):

- Durable collaborative document persistence or version history.
- CodeMirror replacement, file save rewrite, terminal, Git or AI features.
- Yjs 14 upgrade.
- A second cursor synchronization system.

## 2. Architecture

```
CodeMirror 6 EditorView
  + y-codemirror.next (yCollab: Y.Text binding + remote cursor/selection decorations)
        |
   Y.Doc (one per active file) --- Y.Text("content")
        |                              |
   Awareness (one per Y.Doc)     WebsocketProvider (y-websocket)
        |                              |
        +--- awareness protocol -------+---> collaboration server (/tandem:<projectId>:<fileId>)
                                               (Phase 9.3 JWT + Supabase RLS authorization)
```

Boundaries kept separate:

- **Document content**: `Y.Text` synced by the collaboration server.
- **Editor awareness**: ephemeral `y-protocols` Awareness (cursors, selections,
  display identity). Separate from document content and never persisted.
- **Project presence**: existing Supabase `project_presence` and Realtime
  system in `useProjectPresence` is untouched.
- **Activity**: existing `project_activity` system is untouched.
- **Supabase file storage**: existing autosave/conflict flow in
  `useWorkspaceFiles` is kept. Remote collaborative changes update the buffer
  and use the existing save path for editors; viewers update their read-only
  snapshot locally without saving.

The browser connects only when `VITE_COLLABORATION_URL` is configured. If it
is not set, the editor runs exactly as before (Supabase save flow, no live
cursor layer). If the first connection does not sync within 3 seconds, the
editor falls back to local editing for that file.

## 3. Awareness data model

Local awareness state:

```json
{
  "user": {
    "id": "<authenticated user id>",
    "name": "<authenticated display name>",
    "color": "#1f6b4f",
    "colorLight": "rgba(31, 107, 79, 0.16)"
  },
  "cursor": {
    "anchor": { "...Yjs relative position..." },
    "head":   { "...Yjs relative position..." }
  }
}
```

- `cursor` is written by `y-codemirror.next` from the local CodeMirror
  selection whenever the editor has focus. Relative positions are used, so
  selections shift correctly when remote document changes arrive.
- Only the fields above are published. No token, email, role or project data
  is placed in awareness.
- `src/features/workspace/collaboration/config.ts` builds the room name
  `tandem:<projectId>:<fileId>`, matching the server parser.

## 4. Cursor and selection synchronization

- `yCollab(ytext, awareness, { undoManager })` is reconfigured into a
  CodeMirror `Compartment` when the first sync completes. It binds the editor
  text to the shared `Y.Text`, sends local edits as Yjs updates, applies
  remote updates, and renders remote carets/selections.
- Cursor movement and selections update live through the awareness protocol
  without saving the document.
- `yUndoManagerKeymap` is enabled with the collaborative undo manager while
  the binding is active.
- Visual rendering: remote selections use `colorLight`; remote carets use
  `color`. Labels use the collaborator name and are styled compactly
  (`pages.css` `.cm-ySelectionInfo`), with a hover state, so they do not
  permanently block editing.
- Read-only viewers get a non-editable CodeMirror view, still bound to the
  shared document and awareness, so they see live content and cursors.
  Viewer local edits cannot occur, and the server still drops any viewer
  document update (Phase 9.3 enforcement).
- Editing is briefly blocked (`readOnly`) only while the initial collaborative
  sync is in progress. When the session is live, edits flow through Yjs and
  the existing buffer/autosave path.
- If token lookup plus first sync do not finish within 3 seconds
  (`INITIAL_SYNC_TIMEOUT_MS`), the provider, document and awareness are
  destroyed and the session becomes `unavailable`. The editor returns to the
  normal local editing and save path. A late sync event cannot attach or
  overwrite local text because the session is already cleaned up. The user can
  retry live collaboration by reopening the file.
- After a live session starts, a transient disconnect keeps the same Y.Doc and
  editor binding. Local edits made while offline stay in the Y.Doc and merge
  with remote edits when the connection returns; the session status shows
  `reconnecting`.

### Deterministic empty-room seeding

The Phase 9.3 server keeps Yjs documents in memory, so a new room starts
empty. On first sync, the client seeds the room only when the Yjs document has
no history at all (an empty state vector), using the current file content
loaded from Supabase (`seed.ts`). The deterministic seed client id is derived
from the file id and content. Two editors seeding the same snapshot at the
same time generate identical Yjs operations, so the text appears exactly
once. A room whose text was intentionally deleted or cleared still has Yjs
history and is not re-seeded, so stale Supabase content cannot overwrite an
existing collaborative document. If two clients seed different snapshots into
a never-used room at the same moment, their seed ids differ and Yjs keeps both
inserts in a deterministic order (both clients converge; neither snapshot is
lost). This is a bootstrap from the existing file-of-record, not durable
collaborative persistence.

## 5. Identity handling

- The collaboration server authorizes every WebSocket with the verified
  Supabase JWT and uses the verified `sub` as the user identity. Awareness
  never grants access.
- The browser reads the current Supabase session token with
  `supabase.auth.getSession()` and passes it to the WebSocket connection.
  It is not written to React state, logs or awareness.
- Awareness `user` fields are display-only. The client sanitizes them:
  strings are trimmed, control characters removed, names capped at 40
  characters, user ids capped at 128. Extra client-supplied fields are
  ignored.
- The collaborator list resolves names from the authenticated project member
  data already loaded for the workspace (`project.members`). If profile data
  is missing, the sanitized awareness name is used; if that is missing too,
  the label is `Collaborator`.
- Colors are derived deterministically from user ids (`assignCollaboratorColors`)
  with collision probing, so every client computes the same distinct color
  for active participants. When the participant set changes, each client
  reconciles its own color so active colors stay distinct. The palette has
  10 colors; beyond that colors repeat.

## 6. Lifecycle and cleanup

- One `Y.Doc`, `Awareness`, `UndoManager` and `WebsocketProvider` is created
  per active file by `useEditorCollaboration`. State is keyed by the active
  session; when the file, project or role changes, the hook returns a
  `connecting` state with no binding during the render before the old effect
  is cleaned up. A stale binding from the previous file can never replace the
  new file's text.
- Closing a tab, switching files, switching projects or unmounting destroys
  the provider, clears local awareness and destroys the document. The server
  removes awareness states controlled by a closed connection.
- The hook only binds when the active file and buffer exist; `disableBc` is
  set to keep each tab's provider independent.
- Reconnect: y-websocket reconnects with the same Yjs client id; the server
  clears remote awareness on disconnect and rebroadcasts local awareness on
  connect, so a transient reconnect does not duplicate the cursor.
- Terminal close code `4401` (expired token): the hook tries one session
  refresh and reconnects with the new token. Terminal close code `4403`
  (membership removed, role downgraded, lookup failure) marks the session
  `unauthorized`, makes the editor read-only and shows a notice. Other close
  codes keep the session in `reconnecting`.
- `CollaboratorsInFile` shows remote collaborators (deduplicated by user id
  so the same user in two tabs appears once), connection status when no one
  else is present, and removes entries as awareness states disappear.
- Server read-only awareness handling validates frame size: read-only messages
  over 64 KiB and awareness updates over 32 KiB are dropped. Malformed
  awareness updates are caught and ignored. Awareness states from a viewer
  are cleaned up on disconnect through the server's connected awareness
  tracking.

## 7. Security and permission enforcement

Phase 9.3 behavior is preserved:

- WebSocket upgrades require a valid Supabase JWT and pass project/file role
  authorization before Yjs sync starts.
- Owner/admin/member connect editable; viewer connects in `mode=read-only`;
  non-members and file/project mismatches are rejected with HTTP 403.
- Viewer document updates (sync step 2 and updates) are still dropped by the
  server's read-only handler; viewer awareness is allowed and broadcast.
- Awareness messages never change roles or access. A client-supplied role in
  awareness is ignored.
- No service-role key is used in the browser. Only the public anon key and the
  signed-in user's access token are used as before.
- Awareness does not expose tokens or sensitive authentication data.

## 8. Dependency compatibility

Added to the root app (approved Yjs 13 line):

| Package | Version | Reason |
| --- | --- | --- |
| `yjs` | `13.6.33` | Same version as the collaboration server (Yjs 13, not 14) |
| `y-protocols` | `1.0.7` | Awareness protocol; same version as the server |
| `y-websocket` | `3.1.0` | Client provider; same version as the server tests |
| `y-codemirror.next` | `0.3.6` | CodeMirror 6 binding; peers are `@codemirror/state ^6.0.0`, `@codemirror/view ^6.0.0`, `yjs ^13.5.6` |
| `jsdom` (dev) | `31.3.0` | Runs real CodeMirror integration tests in Vitest |

Installed CodeMirror packages remain `@codemirror/state 6.7.6` and
`@codemirror/view 6.44.5`. No Yjs 14 package is installed. `npm audit` reports
no vulnerabilities after the dependency additions.

## 9. Testing

Automated coverage added:

- `collaboration-server/tests/awareness.test.ts` (real WebSocket + Yjs
  awareness protocol):
  - two editors exchange user, cursor and selection awareness; document sync
    still works;
  - viewer receives editor awareness and sends awareness, while viewer
    document updates are still rejected;
  - awareness is isolated per room and cleaned up when switching files;
  - reconnect and full re-creation do not leave duplicate cursors;
  - local and remote edits made during a disconnect merge safely after a real
    reconnect;
  - malformed and oversized awareness frames from a viewer are ignored
    without breaking the session.
- `src/features/workspace/collaboration/awareness.test.ts`: identity
  sanitization, trusted member name resolution with fallback, distinct
  deterministic colors including collision handling, malformed state
  handling, same-user dedupe, local color reconciliation, color agreement for
  observers with different awareness arrival orders, simultaneous joins and
  reconnect, same user in multiple tabs, and more active users than palette
  colors.
- `src/features/workspace/collaboration/seed.test.ts` (real Yjs documents and
  updates): deterministic seed bytes for the same snapshot, two simultaneous
  seeds keep the content exactly once, reconnect/repeated sync never
  duplicates, an existing collaborative document and a cleared used room are
  never overwritten, and differing simultaneous snapshots converge in a
  deterministic order.
- `src/features/workspace/collaboration/useEditorCollaboration.test.ts`
  (jsdom, mocked provider and Supabase session): 3-second timeout falls back
  to local editing with no binding, a late sync is ignored, missing token
  becomes unavailable, file switching never exposes the old binding, and a
  transient reconnect keeps the same document and offline edits.
- `src/features/workspace/files/collaborationEditor.test.ts` (jsdom, real
  CodeMirror 6 + `y-codemirror.next`): live document sync, remote selection
  marks and cursor labels, two remote collaborators with distinct colors,
  offline edits merging safely on reconnect, read-only viewer rendering
  remote cursors while receiving editor updates.

Existing suites are retained: Phase 9.3 collaboration-server tests
(authentication, authorization, viewer read-only, revocation, two-client
sync) and all existing frontend tests.

## 10. Limitations

- Live end-to-end verification with a real Supabase-issued user token and a
  running collaboration server against real project data was not run (no user
  access token is available in this environment). The server tests use real
  protocols with mock authorization callbacks; frontend tests use real
  CodeMirror, Yjs and awareness locally.
- The collaboration server keeps documents in memory. Seeding covers new
  rooms; an existing in-memory room is not reloaded when the Supabase file
  changes outside collaboration, and collaborative state is lost on server
  restart. Durable persistence is out of scope for Phase 9.4.
- If two clients seed different Supabase snapshots into a brand-new empty room
  at the same moment, both snapshots are kept in a deterministic order. This
  is safe but shows both texts; normally both clients load the same file
  snapshot and only one copy appears.
- After the 3-second initial sync timeout, live collaboration stays
  `unavailable` for that file session. Local edits keep working through the
  normal save path; reopening the file starts a new attempt.
- The same signed-in user with the same file open in two tabs is deduplicated
  in the collaborator chip list, but CodeMirror may still render two remote
  carets for the two separate awareness client ids.
- Awareness identity values (name, color) are display-only and client
  supplied. A malicious authorized client could spoof another display name; it
  cannot gain access or change roles through awareness.
- The y-websocket client sends the access token in the query string. Reverse
  proxies and access logs must not log query strings.
- The awareness color palette has 10 colors. Colors are computed from the
  sorted active user id set, so every client that sees the same participants
  agrees on colors. Colors can change for some users when someone joins or
  leaves because collisions are resolved against the active set. With more
  than 10 active users, colors repeat deterministically.
- Remote cursor labels are shown with compact styling; very narrow screens
  still hide collaborator names in the chip list and keep only avatars/color
  dots.

## 11. Future integration considerations

- Add durable collaborative document persistence and load existing
  collaborative state before seeding.
- Add server-side identity stamping for editable awareness states if cursor
  spoofing becomes a product concern.
- Consider extending collaborator presence to all open tabs/files, not only
  the active file.
- Live integration testing requires a real Supabase user token, real project
  and file ids, and a running collaboration server.
