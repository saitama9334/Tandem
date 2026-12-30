# Tandem

Tandem is a browser-based collaborative development environment (CDE).
Core promise: **Build together without the complexity.**
Philosophy: **Complexity underneath. Simplicity on top.**

Current state: **foundation handoff (end of Phase 6)**. Accounts, profiles, onboarding,
personal projects, project invitations, teams, team invitations, project sharing and project
tasks are live and backed by Supabase. The workspace has a read-only file viewer and a task
board. There is no file editor, live collaboration, review flow, terminal, preview or code
execution yet.

## Stack and dependencies

- Vite 6, React 19, TypeScript 5.7 (strict), React Router 7
- Plain CSS with design tokens (`src/styles/tokens.css`), no CSS framework
- `lucide-react` icons, `@fontsource-variable` Inter and JetBrains Mono
- `@supabase/supabase-js` (Auth + Postgres through PostgREST)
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
| `project_files` | File path, language, content | Project members | Project trigger (starter README) only; no editor yet |
| `project_invitations` | Shareable project invite link, optional email, role, expiry | Project owner and admin | Owner/admin insert or update (RLS); accept through `accept_project_invitation` |
| `teams` | Team name, description, owner | Team members | `create_team`, `update_team` |
| `team_members` | Team role per user (`owner`, `member`) | Team members | `create_team`, `accept_team_invitation`, `remove_team_member` |
| `team_invitations` | Team invite link, optional email, expiry | Team owner | `create_team_invitation`, `revoke_team_invitation`, accept/decline functions |
| `project_tasks` | Task title, description, status, priority, assignee, creator | Project members | `create_task`, `update_task`, `set_task_status`, `delete_task` |

All functions are `SECURITY DEFINER` with a fixed `search_path`, and take the acting user from
`auth.uid()`, never from the browser. Expired, revoked, used, declined and wrong-email
invitations are rejected inside the database functions and return a status the page shows.

Project invitations can only be created in SQL for now (see below). Team invitations are
created in the app.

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
- Projects: create, list, open, rename/describe, delete (owner only); read-only file viewer.
- Teams: create, edit, view members, create invite links (open or email-limited), copy, revoke,
  remove members. Team invites are accepted or declined at `/team-invite/:token`.
- Project sharing: owner puts a project in one of their teams or makes it personal again.
  Ownership, files, members and dates do not change. Team membership alone gives no project
  access.
- Tasks: create, filter by status, view details, edit, assign to a project member, quick status
  change, delete. Priority Low/Medium/High. Owner, admin and member edit; viewer reads only.
- Empty, loading and error states on every data screen; clear messages for rejected actions.

## Not built yet

File editor and saving, version history, project member management UI, creating project
invitations in the app, live collaboration and presence, review/approval, terminal, preview,
code execution, AI help, activity feed, team deletion, account deletion, email change.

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
    workspace/             WorkspacePage, TasksPanel
    account/, settings/    AccountPage, SettingsPage
  services/
    index.ts               Service registry
    auth/                  AuthService + Supabase adapter
    projects/              ProjectService + Supabase adapter
    invitations/           Project invitation functions
    teams/                 Team and team invitation functions
    tasks/                 Task functions
  lib/                     supabase client, validation, formatting, safe redirect paths, cn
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
3. **Project invitation management** is SQL-only; there is no UI to create, list or revoke them,
   and `role: admin` cannot be granted from the app yet. Project admin exists in the schema but
   no screen assigns it.
4. **No UI for team deletion or member leaving a team on their own.** Only the owner removes
   members, and a team cannot be deleted in the app.
5. **Profile updates are row-level, not column-level.** A user can still write fields such as
   `created_at` on their own profile through the API. Tighten with column grants if needed.
6. **Activity history** does not exist. Tasks keep only `created_at` and `updated_at`. A real
   activity feed needs a persisted events table; do not build one from guesswork.
7. **No real-time updates.** Screens read on open or after an action. Live collaboration needs a
   presence and change channel plus conflict rules.
8. **No automated tests in the repo.** The flows were tested with live database scripts during
   development. Add unit tests for validation and integration tests for RPCs before large
   changes.
9. **Google sign-in depends on external setup** (provider enabled, redirect URLs). Google users
   have no password until they set one with password recovery.
10. **Password reset email** uses Supabase's built-in sender, which is rate-limited. Connect a
    real email sender before real use.
11. **File storage** is a single README per project. The file editor, saving, path safety and
    version history still need design.
12. **Bundle size:** one JS chunk of about 655 kB (180 kB gzip). Add route-level code splitting
    when the workspace grows.
13. **No environment split.** One Supabase project is used for development; create a separate
    production project and run `schema.sql` there before deploying.
14. **No git repository and no CI yet.** See the handoff steps below.
15. **Workspace layout is desktop-first.** See "Responsive behavior" for what was checked.

## Responsive behavior

- Breakpoints in use: 1180px (workspace side panel moves under the viewer), 1080px (dashboard,
  account, landing grids collapse), 960px (app sidebar becomes a drawer with a scrim and a
  menu button), 900px and 760px (landing page), 720px and 640px (phone layout).
- On phones: forms, lists, task items, cards and page headers stack in one column; inputs use
  16px text so phones do not zoom on focus; dialogs fit the screen and scroll inside; buttons
  wrap in dialog footers; the landing header keeps only the logo and one button.
- Tabs in the workspace scroll sideways on narrow screens.

## GitHub handoff

The project is **not** a git repository yet, and no GitHub repository has been created.

Ready to commit: everything except the ignored paths below.

- `src/`, `supabase/schema.sql`, `index.html`, `package.json`, `package-lock.json`,
  `vite.config.ts`, `tsconfig.json`, `.env.example`, `.gitignore`, `README.md`
- Ignored: `.env.local`, `.env`, `.env.*` (except `.env.example`), `node_modules`, `dist`,
  `.freebuff`, `.cloud-attachments`, logs, OS files.

First commit:

```bash
git init
git add .
git status          # confirm .env.local and node_modules are NOT listed
git commit -m "Tandem foundation: auth, projects, teams, team invites, tasks"
git branch -M main
git remote add origin <your-repo-url>
git push -u origin main
```

Before the first push, check that `.env.local` is not staged. If a key ever leaked, rotate it
in Supabase.

Deployment notes: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the host, build with
`npm run build`, serve `dist/` with a rewrite of all paths to `index.html`, and add the
production URL, `/reset-password` and `/auth/callback` to Supabase Redirect URLs.

## Suggested next steps

1. Security hardening: email confirmation, rate limits, project invitation UI with roles,
   tighter column grants, automated RLS tests.
2. Real-time foundation: Supabase Realtime subscriptions and a persisted activity/events table.
3. File editor, saving and version history.
4. Review flow, safe code execution, terminal, preview and AI help.
