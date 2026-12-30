# Tandem

Tandem is a browser-based collaborative development environment (CDE).
Core promise: **Build together without the complexity.**
Philosophy: **Complexity underneath. Simplicity on top.**

Current state: **Phase 8C.2 (real-time presence and task coordination views)**. Accounts, profiles, onboarding,
personal projects, project invitations, teams, team invitations, project sharing, project
tasks, file editor and real-time project presence are live and backed by Supabase. The workspace
has a file editor with folders, tabs, syntax highlighting, autosave and manual save, a task
board with All, Pending, Mine, and Recently completed task views, and a live presence panel
showing who is online or idle in each project. There is no review flow, terminal, preview or
code execution yet.

## Stack and dependencies

- Vite 6, React 19, TypeScript 5.7 (strict), React Router 7
- Plain CSS with design tokens (`src/styles/tokens.css`), no CSS framework
- `lucide-react` icons, `@fontsource-variable` Inter and JetBrains Mono
- `@supabase/supabase-js` (Auth + Postgres through PostgREST)
- CodeMirror 6 (`codemirror` and language packs) for the code editor
- Vitest for unit tests
- Backend: Supabase (PostgreSQL 15+, Auth). The browser talks to the database with the public
  anon key; PostgreSQL Row Level Security and database functions decide what each user can do.

## Environment variables

| Name | Where | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | `.env.local` (local), host env (production) | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | `.env.local` (local), host env (production) | Supabase anon / publishable key |

Copy `.env.example` to `.env.local` and fill in both values.
Both values are public by design. **Never** put the `service_role` key or a database password
in a `VITE_` variable or in this repo. `.env.local` is ignored by git.

## First-time setup

1. `npm install`
2. Create a Supabase project at https://supabase.com/dashboard.
3. In **SQL Editor**, paste and run `supabase/schema.sql`. It creates all tables, triggers,
   access rules and functions. It is safe to run again on an existing database; it does not
   drop tables or data.
4. **Authentication → Sign In / Providers → Email**: turn **Confirm email** OFF (this build
   signs new users in at once).
5. **Authentication → URL Configuration**: set **Site URL** to `http://127.0.0.1:5173` and
   add `http://127.0.0.1:5173/reset-password` and `http://127.0.0.1:5173/auth/callback` to
   **Redirect URLs**. Add your production URL and its `/reset-password` and `/auth/callback`
   paths when you deploy.
6. **Project Settings → API**: copy the Project URL and the `anon` (publishable) key into
   `.env.local`.
7. `npm run dev` and open http://127.0.0.1:5173.

### Google sign-in (optional)

1. In Google Cloud Console, configure the OAuth consent screen.
2. Create an OAuth client ID of type **Web application**, and add the authorized redirect
   URI `https://<project-ref>.supabase.co/auth/v1/callback`.
3. In Supabase **Authentication → Sign In / Providers → Google**, enable it and paste the
   Client ID and Client secret.
4. Add `http://127.0.0.1:5173/auth/callback` (and the production one) to Supabase Redirect URLs.

If the provider is off, the button shows a clear error saying Google sign-in is not enabled.

## Scripts

```bash
npm run dev        # http://127.0.0.1:5173
npm run build      # typecheck + production build to dist/
npm run typecheck  # tsc --noEmit
npm test           # run unit tests (Vitest)
npm run preview    # serve the built dist/
```

`dist/` is a single-page app. Production hosting must rewrite unknown paths to `index.html`.

## Database setup

`supabase/schema.sql` is the single source of truth. It creates:

| Table | Purpose | Who can read | How rows change |
| --- | --- | --- | --- |
| `profiles` | Display name, username, bio, workspace, onboarding | Self, people who share a project or team | Own row only (RLS); rows created by a sign-up trigger |
| `projects` | Project name, description, owner, optional team | Project members | `create_project`, `update_project`, `set_project_team` functions; delete by owner (RLS) |
| `project_members` | Project role per user (`owner`, `admin`, `member`, `viewer`) | Project members | Project trigger and `accept_project_invitation` only |
| `project_files` | File path, language, content, revision | Project members | `create_file`, `save_file`, `rename_file`, `delete_file`, `rename_folder` (SECURITY DEFINER) |
| `project_folders` | Folder paths per project | Project members | Created and removed by the file functions above |
| `project_invitations` | Shareable project invite link, optional email, role, expiry | Project owner and admin | Owner/admin insert or update (RLS); accept through `accept_project_invitation` |
| `teams` | Team name, description, owner | Team members | `create_team`, `update_team` |
| `team_members` | Team role per user (`owner`, `member`) | Team members | `create_team`, `accept_team_invitation`, `remove_team_member` |
| `team_invitations` | Team invite link, optional email, expiry | Team owner | `create_team_invitation`, `revoke_team_invitation`, accept/decline functions |
| `project_tasks` | Task title, description, status, priority, assignee, creator | Project members | `create_task`, `update_task`, `set_task_status`, `delete_task` |

All functions are `SECURITY DEFINER` with a fixed `search_path`, and take the acting user from
`auth.uid()`, never from the browser. Expired, revoked, used, declined and wrong-email
invitations are rejected inside the database functions and return a status the page shows.

Project invitations are created in the app from the workspace member list (Phase 8A), so
the owner picks the role and the app sends the token to the database. Team invitations are
also created in the app.

### Try a project invitation

Open a project you own or admin, choose **Members**, then **Invite**. Choose the role
(member, admin or viewer) and optionally an email. The app shows a link that works once.
You can also create one in SQL as the project owner (you need at least one project first):

```sql
select public.create_project_invitation(
  (select id from public.projects order by created_at desc limit 1),
  'member',
  null
);
```

### Try a project invitation

Run this in the Supabase SQL Editor as the project owner to create an invite link
(you need at least one project first):

```sql
insert into public.project_invitations (project_id, role, email)
select id, 'member', null
from public.projects
order by created_at desc
limit 1
returning token;
```

Open `http://127.0.0.1:5173/invite/<token>`. To test the recovery screens:
`update public.project_invitations set expires_at = now() - interval '1 day' where token = '<token>';`
or set `revoked_at`, or open the link twice. With an email set, only that account can accept.

## Routes

| Path | Access | Purpose |
| --- | --- | --- |
| `/` | public | Landing page |
| `/signin`, `/signup` | public | Authentication |
| `/forgot-password`, `/reset-password` | public | Password recovery |
| `/auth/callback` | public | Google sign-in return point |
| `/invite/:token` | public | Project invitation check and acceptance |
| `/team-invite/:token` | public | Team invitation, accept or decline |
| `/onboarding` | signed in, not finished | Optional setup, or skip |
| `/app` | signed in, onboarded | Dashboard |
| `/app/projects`, `/app/projects/:projectId` | signed in, onboarded | Project list, workspace (Files, Tasks) |
| `/app/teams`, `/app/teams/:teamId` | signed in, onboarded | Teams list, team details |
| `/app/account`, `/app/settings` | signed in, onboarded | Profile and workspace settings |

Unknown `/app/*` paths redirect to `/app`. Unknown paths show the 404 page.

## What works (verified against the live database)

- Email/password sign-up and sign-in, Google sign-in, sign-out, session persistence and refresh,
  password recovery.
- Onboarding with skip; profile and workspace settings.
- Projects: create, list, open, rename/describe, delete (owner only).
- Files: browse folders, create files and folders, edit with syntax highlighting, tabs, autosave
  and manual save (Ctrl/Cmd+S), rename and delete (files and folders, including a Delete button in
  the editor toolbar), dirty/saved state, save conflicts resolved by reload or overwrite, autosave
  retries after a transient failure with backoff, viewer read-only for viewers.
- Teams: create, edit, view members, create invite links (open or email-limited), copy, revoke,
  remove members. Team invites are accepted or declined at `/team-invite/:token`.
- Project sharing: owner puts a project in one of their teams or makes it personal again.
  Ownership, files, members and dates do not change. Team membership alone gives no project
  access.
- Tasks: create, filter by status, view details, edit, assign to a project member, quick status
  change, delete. Priority Low/Medium/High. Owner, admin and member edit; viewer reads only.
  Workspace task panel has All, Pending, Mine and Recently completed views.
  Recently completed shows only completed tasks, sorted by `updatedAt` descending with
  deterministic tie-breaking. Empty states are context-aware: the project has no tasks, the
  selected view has no tasks, or the active status filter excludes the tasks in the view.
- Empty, loading and error states on every data screen; clear messages for rejected actions.

## Not built yet

Version history, project member management UI (the workspace **Members** panel already handles
invites, roles, revocation and removal), live
collaboration (multi-user editing), review/approval, terminal, preview, code execution, AI help,
activity feed, team deletion, account deletion, email change.

The "Preview" and "Review" workspace tabs and the tool list in the workspace are labelled
**Planned** and show an explanation. They are not dead buttons that pretend to work.

## Structure

```
src/
  main.tsx                 Entry: fonts, styles, router, AuthProvider
  app/
    App.tsx                Route table
    guards.tsx             RequireSession, RequireOnboarded, RequireOnboardingPending
  components/
    ui/                    Button, Field (Input/Textarea/Select), Modal, Badge, Alert, Spinner, ...
    layout/                AppShell (sidebar, mobile drawer), PageHeader
  features/
    marketing/             LandingPage, MarketingHeader, WorkspacePreview, NotFoundPage
    auth/                  AuthProvider, SignIn, SignUp, ForgotPassword, ResetPassword, OAuth callback
    invitations/           InvitePage, TeamInvitePage
    onboarding/            OnboardingPage
    dashboard/             DashboardPage
    projects/              ProjectsPage, ProjectCard, useProjects
    teams/                 TeamsPage, TeamDetailPage
    workspace/             WorkspacePage, TasksPanel, FilesPanel, ActivityPanel, PresenceBar,
                           files/ (buffers, CodeEditor, FileTree, useWorkspaceFiles),
                           useProjectPresence, useProjectActivity, activityTimeline
    account/, settings/    AccountPage, SettingsPage
  services/
    index.ts               Service registry
    auth/                  AuthService + Supabase adapter
    projects/              ProjectService + Supabase adapter
    invitations/           Project invitation functions
    teams/                 Team and team invitation functions
    tasks/                 Task functions
    files/                 File and folder functions
  lib/                     supabase client, validation, formatting, safe redirect paths, cn,
                           files.ts (path rules, language detection, tree helpers)
  types/models.ts          Shared domain types
supabase/schema.sql        Tables, triggers, RLS policies, functions, grants
```

## Architecture decisions

- **Database is the security boundary.** The browser is untrusted. Every rule (ownership, role,
  membership, assignee, invitation validity) is checked in PostgreSQL, not only in the UI.
- **Mutations use database functions** (`SECURITY DEFINER`) so multi-row changes stay atomic
  and do not depend on RLS `RETURNING` behaviour. Reads use PostgREST selects guarded by RLS.
- **Reads never trust a client-sent user id.** RPCs use `auth.uid()`.
- **Team membership is separate from project access.** `projects.team_id` is only a label and
  never widens `project_members`-based visibility. Project task visibility is also
  `project_members` only.
- **Personal to shared is reversible.** A project starts personal with one owner membership;
  putting it in a team does not change owner, files or members.
- **Services wrap data access** per feature (`src/services/<feature>`), with a small registry
  in `src/services/index.ts`, so screens never call `supabase` directly.
- **Shared validation** rules live in `src/lib/validation.ts`.
- **Safe redirects.** After sign-in only internal paths are accepted as the next destination.
- **Honest UI.** Features not built are marked Planned with a short explanation.

## Known limitations and gaps (for the hardening phase)

1. **Email ownership is not proven at sign-up.** Confirm email is OFF. Turn it on before real
   use and update the sign-up flow to handle "check your inbox".
2. **Rate limiting** is only what Supabase Auth provides. Add app-level limits (for example on
   task creation, team creation and invitation creation) before public launch.
3. **Project invitation management** now has a UI: the workspace **Members** panel lets the owner or an admin invite a person (optionally by email, with a role), copy the link, revoke an open invitation, change a role, and remove a member. Owners may invite as Admin, Member or Viewer; admins may invite as Member or Viewer only, and only the owner can grant or change the admin role. Removing a member deletes their membership immediately, so access ends at once.
4. **No UI for team deletion or member leaving a team on their own.** Only the owner removes
   members, and a team cannot be deleted in the app.
5. **Profile updates are row-level, not column-level.** A user can still write fields such as
   `created_at` on their own profile through the API. Tighten with column grants if needed.
6. **Activity history exists per project.** Every project has a `project_activity` timeline that
   records project creation, member joins and removals, file and folder changes, and task
   events (created, updated, completed, deleted). The workspace **Activity** tab shows it and
   updates live through Supabase Realtime. A site-wide activity feed across projects is not
   built. Do not build one from guesswork.
7. **Real-time presence is built in; live editing is not.** Each workspace shows who is
   online or idle in that project. Presence uses a per-project Supabase Realtime presence
   channel for live join/leave, backed by a server-checked table and RPCs that enforce
   membership and a 90 second stale rule. Editing is still last-write-wins per file with
   revision checks. Live collaboration needs a change channel plus conflict rules.
   Live presence was checked with two real signed-in users (membership gating, isolation,
   clear scoping, stale cleanup, and Realtime join events). This is not production tuned:
   add load and abuse tests before a wide rollout.
8. **Tests are small.**    Unit tests cover file path validation, save-state rules and file service
   conflict mapping (28 tests), plus task coordination behaviors and empty states (133 tests),
   and presence and member-management service behavior.
   Live database authorization is not checked by a script in this repository; add integration
   tests for RPCs before large changes.
9. **Google sign-in depends on external setup** (provider enabled, redirect URLs). Google users
   have no password until they set one with password recovery.
10. **Password reset email** uses Supabase's built-in sender, which is rate-limited. Connect a
    real email sender before real use.
11. **File storage** is plain text in PostgreSQL (`project_files`), limited to 512 KB per file.
    Version history is not implemented; each save bumps a revision number for conflict
    detection only.
12. **Bundle size:** the main chunk is about 691 kB and the CodeMirror chunk about 694 kB.
    Add route-level code splitting when the workspace grows.
13. **No environment split.** One Supabase project is used for development; create a separate
    production project and run `schema.sql` there before deploying.
14. **No CI yet.** The repository is on GitHub; see "GitHub repository" below.
15. **Workspace layout is desktop-first.** See "Responsive behavior" for what was checked.

## Responsive behavior

- Breakpoints in use: 1180px (workspace side panel moves under the viewer), 1080px (dashboard,
  account, landing grids collapse), 960px (app sidebar becomes a drawer with a scrim and a
  menu button), 900px and 760px (landing page), 720px and 640px (phone layout).
- On phones: forms, lists, task items, cards and page headers stack in one column; inputs use
  16px text so phones do not zoom on focus; dialogs fit the screen and scroll inside; buttons
  wrap in dialog footers; the landing header keeps only the logo and one button.
- Tabs in the workspace scroll sideways on narrow screens.

## Testing the file editor (Phase 7A)

1. Run `npm run dev` and sign in.
2. Open a project. The **Files** tab shows a starter `README.md`.
3. Create a folder (for example `src/lib`) and a file inside it. The tree expands and the
   file opens in a tab.
4. Type in the editor. The tab shows a dot while there are unsaved changes. After about one
   second the file saves and the dot clears.
5. Press Ctrl+S (or Cmd+S on Mac) to save at once.
6. Open the same file in two tabs of the same browser? Not supported; instead test conflicts
   by editing in two browsers signed in as the same user, or by changing the row in Supabase.
   The editor shows "This file changed elsewhere" with **Reload from server** and
   **Keep my version**.
7. Rename a file or folder from its row menu. Moving a folder moves every file inside it.
8. Delete a file or folder. Deleting a folder removes its contents.
9. Switch to the **Tasks** tab and back to **Files**: open tabs and unsaved text are kept.
10. Close the browser tab with unsaved changes: the browser asks before leaving.
11. Sign in as a viewer (invite with role `viewer`): the editor is read-only and create,
    rename and delete are not available.
12. Run `npm test` for the 20 unit tests and `npm run build` for the production build.

If you changed `supabase/schema.sql`, run the whole file again in the Supabase SQL Editor.
It is safe to re-run.

## GitHub repository

The project is on GitHub: https://github.com/saitama9334/Tandem (branch `main`).

Clone it:

```bash
git clone https://github.com/saitama9334/Tandem.git
cd Tandem
npm install
```

Then follow "First-time setup" above to create `.env.local` and your own Supabase project.

Committed: `src/`, `supabase/schema.sql`, `index.html`, `package.json`, `package-lock.json`,
`vite.config.ts`, `tsconfig.json`, `.env.example`, `.gitignore`, `README.md`.

Ignored by git: `.env.local`, `.env`, `.env.*` (except `.env.example`), `node_modules`, `dist`,
`.freebuff`, `.cloud-attachments`, logs, OS files.

Before each commit, run `git status` and confirm that `.env.local` is not listed. If a key
ever leaked, rotate it in Supabase.

After a change:

```bash
git add .
git commit -m "short message about the change"
git push
```

Deployment notes: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the host, build with
`npm run build`, serve `dist/` with a rewrite of all paths to `index.html`, and add the
production URL, `/reset-password` and `/auth/callback` to Supabase Redirect URLs.

## Suggested next steps

1. Security hardening: email confirmation, rate limits, tighter column grants, automated RLS tests.
2. Real-time foundation: Supabase Realtime subscriptions and a persisted activity/events table.
3. Version history and file-level review.
4. Review flow, safe code execution, terminal, preview and AI help.
