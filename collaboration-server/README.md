# Tandem collaboration server

Standalone Yjs 13 WebSocket server for Tandem collaborative documents.
It provides document synchronization, Supabase JWT authentication,
Supabase-backed authorization, viewer read-only enforcement and periodic
session revalidation.

## Startup configuration

Development and production use the same server binary. The difference is
configuration and network placement:

- **Development:** run `npm run typecheck`, `npm run build` and `npm start`
  from `collaboration-server/`. Set the environment variables in the shell
  or a local env file that is not committed. Defaults bind to `localhost`.
- **Production:** set `HOST` and `PORT` for the deployment, put the server
  behind TLS termination (clients connect with `wss://`), and inject
  `SUPABASE_URL` and `SUPABASE_ANON_KEY` from the host's secret
  configuration. Do not place any service-role key in browser code or in
  `VITE_` variables. The anon key is public by design; authorization still
  depends on the user's access token and Row Level Security.

Startup fails closed. The process exits if `SUPABASE_URL` or
`SUPABASE_ANON_KEY` is missing or invalid. The server also refuses to start
without authentication and authorization configured.

## Environment variables

| Name | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SUPABASE_URL` (or `VITE_SUPABASE_URL`) | yes | - | Project URL for JWKS and PostgREST |
| `SUPABASE_ANON_KEY` (or `VITE_SUPABASE_ANON_KEY`) | yes | - | Public anon key used as the PostgREST `apikey` header |
| `SUPABASE_JWT_AUDIENCE` | no | `authenticated` | Expected `aud` claim |
| `SUPABASE_JWT_ISSUER` | no | `${SUPABASE_URL}/auth/v1` | Expected `iss` claim |
| `HOST` | no | `localhost` | Listen host |
| `PORT` | no | `1234` | Listen port |
| `COLLABORATION_REVALIDATION_INTERVAL_MS` | no | `15000` | Periodic session revalidation interval; `0` disables it |

## Authentication architecture

1. A client connects to `/<room>` where the room is
   `tandem:<projectId>:<fileId>` (or `?projectId=...&fileId=...`).
2. The server reads the Supabase access token from
   `Authorization: Bearer <token>`, or from the y-websocket `?token=`
   query parameter as a client fallback.
3. The token is verified cryptographically against the project's JWKS.
   Supported algorithms are RS256, ES256, ES384 and ES512. The token
   algorithm must match the key type and declared algorithm.
4. The server checks signature, `exp`, `nbf`, `iat`, `iss`, `aud` and the
   `sub` user id. The verified `sub` claim is the only user identity the
   server accepts. Client-supplied user ids or roles are never trusted.
5. Missing configuration, fetch failures, unknown keys, malformed tokens
   and unsupported algorithms all reject the connection.

Tandem's Supabase project publishes its asymmetric signing key at
`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`. Its OpenID configuration
lists `RS256`, `ES256`, `ES384` and `ES512`; the current published key is
`ES256`. The server caches keys and refetches the JWKS when a token names an
unknown `kid`, so key rotation works without a restart. Raw access tokens
are never logged.

## Authorization model

Authorization queries Tandem's existing Supabase tables through PostgREST
using the user's own access token and the public anon key. Row Level
Security is the source of truth:

- `profiles`: the user has a valid profile row.
- `project_members`: the user's role in the project.
- `project_files`: the file exists and belongs to the requested project.

Permission policy:

| Role | Access |
| --- | --- |
| `owner` | read and edit |
| `admin` | read and edit |
| `member` | read and edit |
| `viewer` | read only; must connect with `mode=read-only` |
| non-member | rejected |

No service-role key is used. No separate membership or role system is
introduced. Invalid ids are rejected before any lookup. Database lookup
failures, timeouts and non-success responses deny access. A viewer that
requests read-write access is rejected with HTTP 403.

## Viewer read-only enforcement

Viewer connections join the shared Yjs document for state sync and
awareness, but the server uses a read-only message handler instead of the
standard editable handler:

- Sync step 1 from the viewer is answered with sync step 2 containing the
  current document state relative to the viewer's state vector. The viewer
  receives initial state and live editor updates.
- Sync step 2 and document update messages that originate from a viewer are
  parsed and dropped. They never reach the shared document, so the
  authoritative state is unchanged.
- Awareness messages are applied normally.
- Editable connections still use the standard Yjs server handler, so other
  editors keep synchronizing.

The server permission decides read-only behavior, not a client role claim.

## Active-session revocation

There is no push notification channel from Supabase to this server for
`project_members` changes, and role changes do not insert a
`project_activity` row. The server therefore revalidates every active
connection on a timer:

- Token expired: connection closes with code `4401`.
- Membership removed, authorization lookup fails, or edit rights change
  (for example editor downgraded to viewer): connection closes with code
  `4403`; the client must reconnect and be authorized again.

Worst-case revocation delay equals the revalidation interval (15 seconds by
default). This is periodic revalidation, not immediate revocation.

## Git repository foundation (Phase 12.1)

The server package now contains a provider-independent Git foundation under
`src/git/`. It stores one isolated bare repository per project on the server
filesystem and reuses the existing Supabase JWT authentication and project
membership authorization.

Storage layout (root from `GIT_REPOSITORY_ROOT`):

- `<repositoryRoot>/<projectId>.git` — bare Git repository
- `<repositoryRoot>/<projectId>.meta.json` — repository metadata

Core pieces:

- `repositoryStore.ts` — repository lifecycle, branches, commits, remotes and
  sync state. All operations for one project are serialized by an in-process
  mutex.
- `gitRunner.ts` — runs Git with an argument array and `shell: false`, with a
  sanitized environment so ambient `GIT_*` variables cannot redirect Git.
- `paths.ts` — UUID project validation and root-containment checks. Storage
  paths are derived only from validated project ids.
- `service.ts` — `GitService` applies project authorization (members read;
  owner/admin/member write; owner deletes) through the existing
  `AuthorizationService`.
- `provider.ts` — minimal `GitProvider` boundary; no GitHub-specific code is
  imported by core operations. No credentials are stored yet.

Environment variables:

| Name | Required | Default | Purpose |
| --- | --- | --- | --- |
| `GIT_REPOSITORY_ROOT` | no | OS temp dir `tandem-git-repositories` | Bare repository storage root |
| `GIT_DEFAULT_BRANCH` | no | `main` | Default branch for new repositories |
| `GIT_COMMAND_TIMEOUT_MS` | no | `30000` | Git command timeout in milliseconds |

### Phase 12.2: repository connection and import

The server now exposes three authenticated Git endpoints:

- `POST /git/inspect-repository` — clones a remote into isolated staging,
  validates it, and returns a preview. When `projectId` is supplied it also
  checks project membership and reports path conflicts.
- `POST /git/import-repository` — imports a validated remote into a project.
  Requires project owner or admin. Never overwrites existing project files;
  the only replacement allowed is an explicitly confirmed starter `README.md`
  in a brand-new project.
- `GET /git/connection?projectId=<uuid>` — returns the project's connection
  metadata for members.

Connection metadata is stored next to the bare repository in
`<projectId>.connection.json`. No database table was added.

The import engine (`src/git/importEngine.ts`) clones into
`<root>/.imports/<uuid>`, disables Git hooks with `core.hooksPath`, rejects
submodules and symbolic links, validates every path with Tandem workspace
rules, enforces file count/size/total limits, and cleans staging on failure.

Workspace files are written through the existing `create_file` and
`delete_file` database functions using the signed-in user's access token, so
existing permissions, path rules and file limits still apply. An initial named
version is created through `create_project_named_version` when the server has
`SUPABASE_SERVICE_ROLE_KEY` configured; otherwise the import continues and
returns a warning.

Relationship between the three states in this phase:

- **Git repository state:** the imported bare repository preserves full commit
  history and branch references. There is no push or pull yet.
- **Tandem project file state:** the default branch files are copied into
  `project_files` and become the workspace working copy. Tandem edits do not
  change the bare repository.
- **Tandem version history:** one initial named version records the imported
  file set when the service role key is configured.

This phase does not add GitHub OAuth, GitHub repository browsing, branch or
commit UI, push/pull, pull requests, webhooks or AI Git operations.

### Phase 12.3: Git branch management

The server exposes authenticated local branch endpoints:

- `GET /git/branches?projectId=<uuid>` — list branches with default and current
  indicators.
- `GET /git/current-branch?projectId=<uuid>` — return the current branch.
- `POST /git/branches/create` — create a branch from the current branch.
- `POST /git/branches/switch` — switch branches and update the workspace.
- `POST /git/branches/rename` — rename a local branch.
- `POST /git/branches/delete` — delete a local branch.

All endpoints require a verified JWT. Listing and reading branches require
project membership (viewers can read). Creating, switching, renaming and
deleting require an editable project role (owner, admin or member). The
current branch is stored in the connection metadata (`currentBranch`). The
default branch cannot be renamed or deleted, and the current branch cannot be
deleted.

Branch switching uses the shared safe tree reader (`treeFiles.ts`), so files on
the target branch must pass the same checks as an import (no symlinks or
submodules, valid Tandem paths, size and count limits, no binary files).

The workspace synchronization strategy:

- The workspace is the working copy of the current branch. Saved workspace
  edits that are not in Git are treated as uncommitted changes.
- The server compares the current branch tree, the target branch tree and the
  project files. Paths changed only in the workspace are kept.
- If a path was changed in the workspace and also differs on the target
  branch (or the target deletes or adds it differently), the switch is blocked
  with structured conflicts. Nothing is changed.
- Otherwise deletes, updates (through `save_file` with revision checks),
  creates and empty-folder cleanup are applied. If any step fails, applied
  changes are reversed, the stored current branch is kept, and the request
  returns a structured error.
- The whole operation holds the per-project repository lock shared with other
  Git operations. Branch refs do not change during a switch; only the current
  branch state and workspace files change.

Limitations in this phase:

- Empty repositories have no branches; creating or switching a branch returns
  `empty_repository` until the repository has a commit.
- `save_file` refuses files with live collaborative state. A switch that must
  change such a file fails safely and rolls back.
- The workspace UI blocks switching while open editor tabs have unsaved
  client-side changes. Save or discard them first.
- No commits, push, pull, merge or remote branch operations are added.

## Scripts and dependencies

- `npm run typecheck`
- `npm run build` then `npm start`
- `npm test`

The server stays on the approved Yjs 13 line: `yjs@13.6.33`,
`y-protocols@1.0.7`, `y-websocket@3.1.0`, `@y/websocket-server@0.1.1`.

## Integration test requirements

The automated suite in `tests/` uses:

- local RSA/EC key pairs for real cryptographic JWT verification,
- a local HTTP server that imitates the PostgREST requests for the
  Supabase-backed authorization data source,
- real WebSocket and Yjs protocol tests for viewer enforcement,
  two-client synchronization and revocation.

A live end-to-end Supabase integration test is pending. It requires:

- a real Supabase user access token (never commit or print it),
- a real project id and file id from that Supabase project,
- one user with edit access (owner, admin or member),
- one user with viewer access for that project,
- one user who is not a member of the project.

## Current limitations

- Live end-to-end integration with a real Supabase-issued access token has
  not been run. Authentication and authorization are verified with real
  crypto and a mock PostgREST only.
- Revocation is periodic (revalidation interval), not immediate.
- A connection keeps the token it connected with; when the token expires,
  the next revalidation pass closes it and the client must reconnect with
  a refreshed token.
- The y-websocket client fallback sends the token in the query string.
  Reverse proxies and access logs must not log query strings.
- Viewer awareness states are applied but awareness cleanup is limited;
  cursor and selection features are out of scope for Phase 9.3.
- Document persistence and editor integration are out of scope for Phase
  9.3.
