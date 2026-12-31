-- Tandem — Phase 2 schema for Supabase (PostgreSQL).
-- Run this once in the Supabase SQL Editor for a new project.
-- It is safe to run again: every object is created only if missing,
-- except functions, which are replaced.
--
-- Security model:
--   * Every table has Row Level Security (RLS) enabled.
--   * Project access comes from project_members only. Team membership is not
--     part of this phase and never grants project access by itself.
--   * Invitations are checked on the server by SECURITY DEFINER functions.
--     The frontend sends only the token; it never decides access.

create extension if not exists pgcrypto;

-- =========================================================
-- Tables
-- =========================================================

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  username text unique check (username ~ '^[a-z0-9](?:[a-z0-9-]{1,22}[a-z0-9])$'),
  bio text not null default '' check (char_length(bio) <= 200),
  workspace_name text check (workspace_name is null or char_length(workspace_name) between 2 and 40),
  experience text check (experience in ('beginner', 'learning', 'experienced')),
  work_mode text check (work_mode in ('solo', 'team')),
  onboarding_completed boolean not null default false,
  onboarding_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 48),
  description text not null default '' check (char_length(description) <= 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  path text not null,
  language text not null default 'Plain text',
  content text not null default '',
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, path)
);

-- Phase 7: existing databases get the revision column on re-run.
alter table public.project_files
  add column if not exists revision integer not null default 1;

-- Phase 7: folders, including empty ones. Files stay in project_files.
create table if not exists public.project_folders (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  path text not null,
  created_at timestamptz not null default now(),
  unique (project_id, path)
);

create table if not exists public.project_invitations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  role text not null default 'member' check (role in ('admin', 'member', 'viewer')),
  email text,
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id) on delete set null,
  revoked_at timestamptz
);

create index if not exists project_members_user_idx on public.project_members (user_id);
create index if not exists project_files_project_idx on public.project_files (project_id);
create index if not exists project_folders_project_idx on public.project_folders (project_id);
create index if not exists project_invitations_project_idx on public.project_invitations (project_id);

-- =========================================================
-- Phase 4: Teams
-- =========================================================
-- A team is a home for projects. Team membership gives no access to the
-- team's projects by itself: every project keeps its own project_members.
-- A project can be personal (team_id is null) or belong to one team.
-- Joining or leaving a team never changes owner_id, files or members.

create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 60),
  description text not null default '' check (char_length(description) <= 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.team_members (
  team_id uuid not null references public.teams (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  added_at timestamptz not null default now(),
  primary key (team_id, user_id)
);

create table if not exists public.team_invitations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  role text not null default 'member' check (role in ('member')),
  email text,
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id) on delete set null,
  declined_at timestamptz,
  revoked_at timestamptz
);

alter table public.projects
  add column if not exists team_id uuid references public.teams (id) on delete set null;

create index if not exists team_members_user_idx on public.team_members (user_id);
create index if not exists team_invitations_team_idx on public.team_invitations (team_id);
create index if not exists projects_team_idx on public.projects (team_id);

-- =========================================================
-- Phase 5: Project tasks
-- =========================================================
-- A task belongs to one project. Tasks are visible to project members only.
-- All changes go through the functions below, which check the signed-in
-- user's project role and that the assignee is a project member.

create table if not exists public.project_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'done')),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  assignee_id uuid references public.profiles (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists project_tasks_project_idx on public.project_tasks (project_id);
create index if not exists project_tasks_assignee_idx on public.project_tasks (assignee_id);

-- =========================================================
-- Helpers and triggers
-- =========================================================

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Create a profile row for each new auth user, by email/password or Google.
-- Email sign-up sends display_name; Google sends full_name and name. Usernames
-- are generated from the display name and made unique with a numeric suffix.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  display text;
  base text;
  candidate text;
  suffix int := 0;
begin
  display := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    split_part(new.email, '@', 1)
  );
  base := lower(regexp_replace(display, '[^a-zA-Z0-9]+', '-', 'g'));
  base := trim(both '-' from base);
  base := left(base, 20);
  if char_length(base) < 3 then
    base := 'user-' || substr(replace(new.id::text, '-', ''), 1, 6);
  end if;

  candidate := base;
  while exists (select 1 from public.profiles where username = candidate) loop
    suffix := suffix + 1;
    candidate := left(base, 20) || '-' || suffix::text;
  end loop;

  insert into public.profiles (id, display_name, username)
  values (new.id, left(display, 80), candidate);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Give a new project an owner membership and a starter README.
create or replace function public.handle_new_project()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.project_members (project_id, user_id, role)
  values (new.id, new.owner_id, 'owner');

  insert into public.project_files (project_id, path, language, content)
  values (
    new.id,
    'README.md',
    'Markdown',
    '# ' || new.name || E'\n\n' ||
      coalesce(nullif(new.description, ''), 'A new project.') ||
      E'\n\nThis project lives in PostgreSQL. Edit files, create folders and save changes in the workspace.\n'
  );

  return new;
end;
$$;

drop trigger if exists on_project_created on public.projects;
create trigger on_project_created
  after insert on public.projects
  for each row execute function public.handle_new_project();

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

drop trigger if exists project_files_set_updated_at on public.project_files;
create trigger project_files_set_updated_at
  before update on public.project_files
  for each row execute function public.set_updated_at();

-- =========================================================
-- Access helpers (SECURITY DEFINER, so policies can use them
-- without recursive RLS checks)
-- =========================================================

create or replace function public.is_project_member(p_project_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.project_members
    where project_id = p_project_id and user_id = p_user_id
  );
$$;

create or replace function public.project_role(p_project_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select role from public.project_members
  where project_id = p_project_id and user_id = p_user_id;
$$;

create or replace function public.shares_project_with(p_other uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.project_members mine
    join public.project_members theirs on theirs.project_id = mine.project_id
    where mine.user_id = auth.uid() and theirs.user_id = p_other
  );
$$;

create or replace function public.is_team_member(p_team_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.team_members
    where team_id = p_team_id and user_id = p_user_id
  );
$$;

create or replace function public.team_role(p_team_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select role from public.team_members
  where team_id = p_team_id and user_id = p_user_id;
$$;

create or replace function public.shares_team_with(p_other uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.team_members mine
    join public.team_members theirs on theirs.team_id = mine.team_id
    where mine.user_id = auth.uid() and theirs.user_id = p_other
  );
$$;

-- =========================================================
-- Row Level Security
-- =========================================================

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.project_files enable row level security;
alter table public.project_invitations enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_invitations enable row level security;
alter table public.project_tasks enable row level security;
alter table public.project_folders enable row level security;

-- Remove every older policy on these tables first. This clears any policy
-- left over from an earlier run that could block inserts or reads.
do $$
declare
  pol record;
begin
  for pol in
    select policyname, tablename
      from pg_policies
     where schemaname = 'public'
       and tablename in ('profiles', 'projects', 'project_members', 'project_files', 'project_folders',
                         'project_invitations', 'teams', 'team_members', 'team_invitations', 'project_tasks')
  loop
    execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
  end loop;
end;
$$;

-- profiles
drop policy if exists "profiles_select_self_or_collaborator" on public.profiles;
create policy "profiles_select_self_or_collaborator"
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_project_with(id) or public.shares_team_with(id));

-- A user can edit only their own profile. Finishing onboarding changes
-- onboarding_completed from false to true. After that it stays true, so the
-- client cannot quietly put an account back into onboarding.
drop policy if exists "profiles_update_self" on public.profiles;
create policy "profiles_update_self"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (
    id = auth.uid()
    and (
      onboarding_completed = (select p.onboarding_completed from public.profiles p where p.id = auth.uid())
      or onboarding_completed
    )
  );

-- Profile rows are created only by the sign-up trigger. No client insert policy.

-- projects
drop policy if exists "projects_select_member" on public.projects;
create policy "projects_select_member"
  on public.projects for select to authenticated
  using (public.is_project_member(id, auth.uid()));

drop policy if exists "projects_insert_own" on public.projects;
create policy "projects_insert_own"
  on public.projects for insert to authenticated
  with check (owner_id = auth.uid());

drop policy if exists "projects_update_admin" on public.projects;
create policy "projects_update_admin"
  on public.projects for update to authenticated
  using (public.project_role(id, auth.uid()) in ('owner', 'admin'))
  with check (public.project_role(id, auth.uid()) in ('owner', 'admin'));

drop policy if exists "projects_delete_owner" on public.projects;
create policy "projects_delete_owner"
  on public.projects for delete to authenticated
  using (public.project_role(id, auth.uid()) = 'owner');

-- project_members: readable by members. Rows are added only by triggers and
-- the invitation function, so membership cannot be granted from the client.
drop policy if exists "project_members_select_member" on public.project_members;
create policy "project_members_select_member"
  on public.project_members for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- project_files and project_folders: readable by members. There are no
-- client write policies; every change goes through the file functions below.
drop policy if exists "project_files_select_member" on public.project_files;
create policy "project_files_select_member"
  on public.project_files for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

drop policy if exists "project_folders_select_member" on public.project_folders;
create policy "project_folders_select_member"
  on public.project_folders for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- project_invitations: managed by project owners and admins. Invitees read
-- through the invitation functions below, never by listing this table.
drop policy if exists "project_invitations_admin_select" on public.project_invitations;
create policy "project_invitations_admin_select"
  on public.project_invitations for select to authenticated
  using (public.project_role(project_id, auth.uid()) in ('owner', 'admin'));

drop policy if exists "project_invitations_admin_insert" on public.project_invitations;
create policy "project_invitations_admin_insert"
  on public.project_invitations for insert to authenticated
  with check (
    public.project_role(project_id, auth.uid()) in ('owner', 'admin')
    and created_by = auth.uid()
  );

drop policy if exists "project_invitations_admin_update" on public.project_invitations;
create policy "project_invitations_admin_update"
  on public.project_invitations for update to authenticated
  using (public.project_role(project_id, auth.uid()) in ('owner', 'admin'))
  with check (public.project_role(project_id, auth.uid()) in ('owner', 'admin'));

-- teams: readable by team members. All changes go through the functions
-- below, so there is no client write policy.
drop policy if exists "teams_select_member" on public.teams;
create policy "teams_select_member"
  on public.teams for select to authenticated
  using (public.is_team_member(id, auth.uid()));

drop policy if exists "team_members_select_member" on public.team_members;
create policy "team_members_select_member"
  on public.team_members for select to authenticated
  using (public.is_team_member(team_id, auth.uid()));

drop policy if exists "team_invitations_owner_select" on public.team_invitations;
create policy "team_invitations_owner_select"
  on public.team_invitations for select to authenticated
  using (public.team_role(team_id, auth.uid()) = 'owner');

-- project_tasks: readable by project members. There are no client write
-- policies; create, update and delete go through the task functions below.
drop policy if exists "project_tasks_select_member" on public.project_tasks;
create policy "project_tasks_select_member"
  on public.project_tasks for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- =========================================================

-- =========================================================
-- Phase 8B.1: project presence
-- =========================================================
-- Presences are per project and per signed-in user. The table is the source
-- of truth; Realtime only tells clients when a row changes. A row is written
-- only by the SECURITY DEFINER functions below, which take the acting user
-- from auth.uid() and check project membership. A client cannot insert,
-- update or delete these rows directly.

create table if not exists public.project_presence (
  user_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  status text not null default 'offline' check (status in ('online', 'idle', 'offline')),
  last_seen_at timestamptz not null default now(),
  primary key (user_id, project_id)
);

create index if not exists project_presence_project_idx on public.project_presence (project_id);

alter table public.project_presence enable row level security;

-- Members of a project may read that project presence. Nobody writes through
-- the table directly; every change goes through the functions below.
drop policy if exists "project_presence_select_member" on public.project_presence;
create policy "project_presence_select_member"
  on public.project_presence for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- Report a state. An unauthorised caller cannot create a row for a project
-- they are not in. Only online and idle can be set here; offline is the
-- default and is cleared by the leave function.
create or replace function public.set_project_presence(
  p_project_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_status text := lower(coalesce(p_status, ''));
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if v_status not in ('online', 'idle') then
    return jsonb_build_object('status', 'invalid_status');
  end if;

  if not public.is_project_member(p_project_id, uid) then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  insert into public.project_presence (user_id, project_id, status, last_seen_at)
  values (uid, p_project_id, v_status, now())
  on conflict (user_id, project_id)
  do update
    set status = excluded.status,
        last_seen_at = now();

  return jsonb_build_object('status', 'ok');
end;
$$;

-- Leaving the workspace. Only the caller's own row can be cleared.
create or replace function public.clear_project_presence(p_project_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  delete from public.project_presence
   where project_id = p_project_id and user_id = uid;

  return jsonb_build_object('status', 'ok');
end;
$$;

-- Rows that have not been seen for this long are stale. Clients prune these
-- and use the table to avoid showing someone who has gone offline.
create or replace function public.live_project_presence(p_project_id uuid)
returns table (user_id uuid, status text, last_seen_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.user_id, p.status, p.last_seen_at
    from public.project_presence p
   where p.project_id = p_project_id
     and p.last_seen_at > now() - interval '90 seconds'
     and public.is_project_member(p.project_id, auth.uid())
   order by p.last_seen_at desc;
$$;

revoke all on function public.set_project_presence(uuid, text) from public;
revoke all on function public.clear_project_presence(uuid) from public;
revoke all on function public.live_project_presence(uuid) from public;
grant execute on function public.set_project_presence(uuid, text) to authenticated;
grant execute on function public.clear_project_presence(uuid) to authenticated;
grant execute on function public.live_project_presence(uuid) to authenticated;

grant select on table public.project_presence to authenticated;
revoke insert, update, delete on table public.project_presence from authenticated;

-- Realtime: expose this table on the default publication so postgres_changes
-- and presence events reach subscribed clients. We add the table instead of
-- replacing the publication, so any other tables already published stay
-- published. The guard makes the whole file safe to re-run.
do $do$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'project_presence'
  ) then
    alter publication supabase_realtime add table public.project_presence;
  end if;
end
$do$;

-- =========================================================
-- Phase 8B.3: project activity timeline
-- =========================================================
-- Activity is recorded only by the SECURITY DEFINER mutation functions below.
-- Clients may read events for projects they belong to, but cannot insert,
-- update or delete them, so actor identity and timestamps stay trustworthy.

create table if not exists public.project_activity (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  event_type text not null check (event_type in (
    'project_created',
    'member_joined',
    'member_removed',
    'file_created',
    'file_renamed',
    'file_deleted',
    'file_saved',
    'folder_created',
    'folder_renamed',
    'folder_deleted',
    'task_created',
    'task_updated',
    'task_completed',
    'task_deleted'
  )),
  entity_type text,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists project_activity_project_created_idx
  on public.project_activity (project_id, created_at desc);

alter table public.project_activity enable row level security;

drop policy if exists "project_activity_select_member" on public.project_activity;
create policy "project_activity_select_member"
  on public.project_activity for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

grant select on table public.project_activity to authenticated;
revoke insert, update, delete on table public.project_activity from authenticated;

-- Realtime: expose activity events on the default publication so subscribed
-- members receive inserts without polling. Guarded so the file stays safe to
-- re-run.
do $do$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'project_activity'
  ) then
    alter publication supabase_realtime add table public.project_activity;
  end if;
end
$do$;

-- Project creation function
-- =========================================================
-- Creates a project for the signed-in user and makes them its owner. It runs
-- as the table owner, so the insert does not depend on a policy that reads the
-- membership row created by the trigger. The owner id always comes from the
-- signed-in session, never from the browser.
create or replace function public.create_project(p_name text, p_description text default '')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_desc text := trim(coalesce(p_description, ''));
  new_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 48 or char_length(v_desc) > 240 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  insert into public.projects (owner_id, name, description)
  values (uid, v_name, v_desc)
  returning id into new_id;

  -- The trigger on_project_created normally adds these rows. Insert them here
  -- too, so creation still works if the trigger is missing.
  insert into public.project_members (project_id, user_id, role)
  values (new_id, uid, 'owner')
  on conflict (project_id, user_id) do nothing;

  insert into public.project_files (project_id, path, language, content)
  values (
    new_id,
    'README.md',
    'Markdown',
    '# ' || v_name || E'\n\n' ||
      coalesce(nullif(v_desc, ''), 'A new project.') ||
      E'\n\nThis project lives in PostgreSQL. Edit files, create folders and save changes in the workspace.\n'
  )
  on conflict (project_id, path) do nothing;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (new_id, uid, 'project_created', 'project', new_id, jsonb_build_object('name', v_name));

  return jsonb_build_object('status', 'ok', 'project_id', new_id);
end;
$$;

-- =========================================================
-- Project update function
-- =========================================================
-- Renames a project or changes its description. Only the owner or an admin
-- of the project may do this. The check runs here, not in the browser.
create or replace function public.update_project(p_project_id uuid, p_name text, p_description text default '')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_desc text := trim(coalesce(p_description, ''));
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  v_role := public.project_role(p_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 48 or char_length(v_desc) > 240 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  update public.projects
     set name = v_name, description = v_desc
   where id = p_project_id;

  return jsonb_build_object('status', 'ok', 'project_id', p_project_id);
end;
$$;

-- =========================================================
-- Invitation functions (called from the frontend with the token only)
-- =========================================================

-- Check an invitation without accepting it. Reveals only the project name
-- and a status, never the full invitation row.
create or replace function public.get_project_invitation(p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  inv record;
begin
  select pi.*, p.name as project_name
    into inv
    from public.project_invitations pi
    join public.projects p on p.id = pi.project_id
   where pi.token = p_token;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if auth.uid() is not null
     and public.is_project_member(inv.project_id, auth.uid()) then
    return jsonb_build_object('status', 'member', 'project_id', inv.project_id, 'project_name', inv.project_name);
  end if;

  if inv.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  end if;

  if inv.expires_at < now() then
    return jsonb_build_object('status', 'expired');
  end if;

  if inv.accepted_at is not null then
    return jsonb_build_object('status', 'used');
  end if;

  return jsonb_build_object(
    'status', 'valid',
    'project_name', inv.project_name,
    'requires_email', inv.email is not null
  );
end;
$$;

-- Accept an invitation for the signed-in user. Every rule is checked here,
-- not in the browser: sign-in, expiry, revocation, reuse, email match.
create or replace function public.accept_project_invitation(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv record;
  uid uuid := auth.uid();
  user_email text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select pi.*, p.name as project_name
    into inv
    from public.project_invitations pi
    join public.projects p on p.id = pi.project_id
   where pi.token = p_token
   for update of pi;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if public.is_project_member(inv.project_id, uid) then
    return jsonb_build_object('status', 'already_member', 'project_id', inv.project_id, 'project_name', inv.project_name);
  end if;

  if inv.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  end if;

  if inv.expires_at < now() then
    return jsonb_build_object('status', 'expired');
  end if;

  if inv.accepted_at is not null then
    return jsonb_build_object('status', 'used');
  end if;

  if inv.email is not null then
    select email into user_email from auth.users where id = uid;
    if user_email is null or lower(user_email) <> lower(inv.email) then
      return jsonb_build_object('status', 'email_mismatch', 'email', inv.email);
    end if;
  end if;

  insert into public.project_members (project_id, user_id, role)
  values (inv.project_id, uid, inv.role)
  on conflict (project_id, user_id) do nothing;

  if found then
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (inv.project_id, uid, 'member_joined', 'user', uid, jsonb_build_object('role', inv.role));
  end if;

  update public.project_invitations
     set accepted_at = now(), accepted_by = uid
   where id = inv.id;

  return jsonb_build_object('status', 'accepted', 'project_id', inv.project_id, 'project_name', inv.project_name);
end;
$$;

-- =========================================================
-- Phase 4: Team functions
-- =========================================================

drop trigger if exists teams_set_updated_at on public.teams;
create trigger teams_set_updated_at
  before update on public.teams
  for each row execute function public.set_updated_at();

-- Create a team. The signed-in user becomes the team owner.
create or replace function public.create_team(p_name text, p_description text default '')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_desc text := trim(coalesce(p_description, ''));
  new_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 60 or char_length(v_desc) > 240 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  insert into public.teams (owner_id, name, description)
  values (uid, v_name, v_desc)
  returning id into new_id;

  insert into public.team_members (team_id, user_id, role)
  values (new_id, uid, 'owner')
  on conflict (team_id, user_id) do nothing;

  return jsonb_build_object('status', 'ok', 'team_id', new_id);
end;
$$;

-- Change team name and description. Team owner only.
create or replace function public.update_team(p_team_id uuid, p_name text, p_description text default '')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_desc text := trim(coalesce(p_description, ''));
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if public.team_role(p_team_id, uid) is distinct from 'owner' then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 60 or char_length(v_desc) > 240 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  update public.teams
     set name = v_name, description = v_desc
   where id = p_team_id;

  return jsonb_build_object('status', 'ok', 'team_id', p_team_id);
end;
$$;

-- Create an invitation link. Team owner only. The email limit is optional.
create or replace function public.create_team_invitation(p_team_id uuid, p_email text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  inv_id uuid;
  inv_token uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if public.team_role(p_team_id, uid) is distinct from 'owner' then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  insert into public.team_invitations (team_id, email, created_by)
  values (p_team_id, v_email, uid)
  returning id, token into inv_id, inv_token;

  return jsonb_build_object('status', 'ok', 'invitation_id', inv_id, 'token', inv_token);
end;
$$;

-- Revoke an open invitation. Team owner only.
create or replace function public.revoke_team_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  inv record;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select * into inv from public.team_invitations where id = p_invitation_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if public.team_role(inv.team_id, uid) is distinct from 'owner' then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  update public.team_invitations
     set revoked_at = now()
   where id = p_invitation_id and revoked_at is null and accepted_at is null and declined_at is null;

  return jsonb_build_object('status', 'ok');
end;
$$;

-- Remove a member from a team. Team owner only, and the owner cannot be
-- removed. Project membership is separate and is not changed here.
create or replace function public.remove_team_member(p_team_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if public.team_role(p_team_id, uid) is distinct from 'owner' then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if p_user_id = uid then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  delete from public.team_members
   where team_id = p_team_id and user_id = p_user_id and role <> 'owner';

  return jsonb_build_object('status', 'ok');
end;
$$;

-- Check a team invitation without accepting it. The browser sends only the token.
create or replace function public.get_team_invitation(p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  inv record;
begin
  select ti.*, t.name as team_name
    into inv
    from public.team_invitations ti
    join public.teams t on t.id = ti.team_id
   where ti.token = p_token;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if auth.uid() is not null and public.is_team_member(inv.team_id, auth.uid()) then
    return jsonb_build_object('status', 'member', 'team_id', inv.team_id, 'team_name', inv.team_name);
  end if;

  if inv.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  end if;

  if inv.declined_at is not null then
    return jsonb_build_object('status', 'declined');
  end if;

  if inv.expires_at < now() then
    return jsonb_build_object('status', 'expired');
  end if;

  if inv.accepted_at is not null then
    return jsonb_build_object('status', 'used');
  end if;

  return jsonb_build_object(
    'status', 'valid',
    'team_name', inv.team_name,
    'requires_email', inv.email is not null
  );
end;
$$;

-- Accept a team invitation for the signed-in user. Every rule is checked here:
-- sign-in, revocation, decline, expiry, reuse and the optional email match.
create or replace function public.accept_team_invitation(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv record;
  uid uuid := auth.uid();
  user_email text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select ti.*, t.name as team_name
    into inv
    from public.team_invitations ti
    join public.teams t on t.id = ti.team_id
   where ti.token = p_token
   for update of ti;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if public.is_team_member(inv.team_id, uid) then
    return jsonb_build_object('status', 'already_member', 'team_id', inv.team_id, 'team_name', inv.team_name);
  end if;

  if inv.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  end if;

  if inv.declined_at is not null then
    return jsonb_build_object('status', 'declined');
  end if;

  if inv.expires_at < now() then
    return jsonb_build_object('status', 'expired');
  end if;

  if inv.accepted_at is not null then
    return jsonb_build_object('status', 'used');
  end if;

  if inv.email is not null then
    select email into user_email from auth.users where id = uid;
    if user_email is null or lower(user_email) <> lower(inv.email) then
      return jsonb_build_object('status', 'email_mismatch', 'email', inv.email);
    end if;
  end if;

  insert into public.team_members (team_id, user_id, role)
  values (inv.team_id, uid, 'member')
  on conflict (team_id, user_id) do nothing;

  update public.team_invitations
     set accepted_at = now(), accepted_by = uid
   where id = inv.id;

  return jsonb_build_object('status', 'accepted', 'team_id', inv.team_id, 'team_name', inv.team_name);
end;
$$;

-- Reject a team invitation. Signed-in user only.
create or replace function public.decline_team_invitation(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv record;
  uid uuid := auth.uid();
  user_email text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select ti.*, t.name as team_name
    into inv
    from public.team_invitations ti
    join public.teams t on t.id = ti.team_id
   where ti.token = p_token
   for update of ti;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if inv.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  end if;

  if inv.declined_at is not null then
    return jsonb_build_object('status', 'declined');
  end if;

  if inv.expires_at < now() then
    return jsonb_build_object('status', 'expired');
  end if;

  if inv.accepted_at is not null then
    return jsonb_build_object('status', 'used');
  end if;

  if inv.email is not null then
    select email into user_email from auth.users where id = uid;
    if user_email is null or lower(user_email) <> lower(inv.email) then
      return jsonb_build_object('status', 'email_mismatch', 'email', inv.email);
    end if;
  end if;

  update public.team_invitations
     set declined_at = now()
   where id = inv.id;

  return jsonb_build_object('status', 'declined', 'team_name', inv.team_name);
end;
$$;

-- Put a project in a team, or make it personal again (p_team_id null).
-- Project owner only, and only to a team the owner belongs to. Ownership,
-- members and files are not changed. No team member gets project access.
create or replace function public.set_project_team(p_project_id uuid, p_team_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  owner uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select owner_id into owner from public.projects where id = p_project_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if owner <> uid then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if p_team_id is not null and not public.is_team_member(p_team_id, uid) then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  update public.projects set team_id = p_team_id where id = p_project_id;

  return jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'team_id', p_team_id);
end;
$$;

-- =========================================================
-- Phase 5: Task functions
-- =========================================================

drop trigger if exists project_tasks_set_updated_at on public.project_tasks;
create trigger project_tasks_set_updated_at
  before update on public.project_tasks
  for each row execute function public.set_updated_at();

-- Create a task. Project owner, admin or member only. The assignee, when given,
-- must be a member of the same project.
create or replace function public.create_task(
  p_project_id uuid,
  p_title text,
  p_description text default '',
  p_status text default 'todo',
  p_priority text default 'medium',
  p_assignee_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_title text := trim(coalesce(p_title, ''));
  v_desc text := coalesce(p_description, '');
  v_role text;
  new_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  v_role := public.project_role(p_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 120 or char_length(v_desc) > 2000 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if p_status not in ('todo', 'in_progress', 'done') or p_priority not in ('low', 'medium', 'high') then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if p_assignee_id is not null and not public.is_project_member(p_project_id, p_assignee_id) then
    return jsonb_build_object('status', 'invalid_assignee');
  end if;

  insert into public.project_tasks (project_id, title, description, status, priority, assignee_id, created_by)
  values (p_project_id, v_title, v_desc, p_status, p_priority, p_assignee_id, uid)
  returning id into new_id;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (p_project_id, uid, 'task_created', 'task', new_id, jsonb_build_object('title', v_title, 'status', p_status));

  return jsonb_build_object('status', 'ok', 'task_id', new_id);
end;
$$;

-- Change a task. Project owner, admin or member only.
create or replace function public.update_task(
  p_task_id uuid,
  p_title text,
  p_description text default '',
  p_status text default 'todo',
  p_priority text default 'medium',
  p_assignee_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_title text := trim(coalesce(p_title, ''));
  v_desc text := coalesce(p_description, '');
  v_project_id uuid;
  v_old_title text;
  v_old_description text;
  v_old_status text;
  v_old_priority text;
  v_old_assignee_id uuid;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select project_id, title, description, status, priority, assignee_id
    into v_project_id, v_old_title, v_old_description, v_old_status, v_old_priority, v_old_assignee_id
    from public.project_tasks where id = p_task_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 120 or char_length(v_desc) > 2000 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if p_status not in ('todo', 'in_progress', 'done') or p_priority not in ('low', 'medium', 'high') then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if p_assignee_id is not null and not public.is_project_member(v_project_id, p_assignee_id) then
    return jsonb_build_object('status', 'invalid_assignee');
  end if;

  -- Only project owners and admins may change task assignment. Regular members
  -- must use claim_task/release_task for their own assignment changes.
  if p_assignee_id is distinct from v_old_assignee_id
     and v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if v_title = v_old_title
     and v_desc = v_old_description
     and p_status = v_old_status
     and p_priority = v_old_priority
     and p_assignee_id is not distinct from v_old_assignee_id then
    return jsonb_build_object('status', 'ok', 'task_id', p_task_id);
  end if;

  update public.project_tasks
     set title = v_title,
         description = v_desc,
         status = p_status,
         priority = p_priority,
         assignee_id = p_assignee_id
   where id = p_task_id;

  if p_status = 'done' and v_old_status is distinct from 'done' then
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (v_project_id, uid, 'task_completed', 'task', p_task_id,
            jsonb_build_object('title', v_title, 'status', p_status,
                               'assignee_id', p_assignee_id,
                               'assignee_name', (select display_name from public.profiles where id = p_assignee_id),
                               'previous_assignee_id', v_old_assignee_id,
                               'previous_assignee_name', (select display_name from public.profiles where id = v_old_assignee_id)));
  else
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (v_project_id, uid, 'task_updated', 'task', p_task_id,
            jsonb_build_object('title', v_title, 'status', p_status,
                               'assignee_id', p_assignee_id,
                               'assignee_name', (select display_name from public.profiles where id = p_assignee_id),
                               'previous_assignee_id', v_old_assignee_id,
                               'previous_assignee_name', (select display_name from public.profiles where id = v_old_assignee_id)));
  end if;

  return jsonb_build_object('status', 'ok', 'task_id', p_task_id);
end;
$$;

-- Change only the status of a task. Project owner, admin or member only.
create or replace function public.set_task_status(p_task_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_project_id uuid;
  v_title text;
  v_old_status text;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select project_id, title, status into v_project_id, v_title, v_old_status from public.project_tasks where id = p_task_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if p_status is null or p_status not in ('todo', 'in_progress', 'done') then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if p_status = v_old_status then
    return jsonb_build_object('status', 'ok', 'task_id', p_task_id);
  end if;

  update public.project_tasks set status = p_status where id = p_task_id;

  if p_status = 'done' then
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (v_project_id, uid, 'task_completed', 'task', p_task_id, jsonb_build_object('title', v_title, 'status', p_status));
  else
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (v_project_id, uid, 'task_updated', 'task', p_task_id, jsonb_build_object('title', v_title, 'status', p_status));
  end if;

  return jsonb_build_object('status', 'ok', 'task_id', p_task_id);
end;
$$;

-- Delete a task. Project owner, admin or member only.
create or replace function public.delete_task(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_project_id uuid;
  v_title text;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select project_id, title into v_project_id, v_title from public.project_tasks where id = p_task_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v_project_id, uid, 'task_deleted', 'task', p_task_id, jsonb_build_object('title', v_title));

  delete from public.project_tasks where id = p_task_id;

  return jsonb_build_object('status', 'ok');
end;
$$;

-- =========================================================
-- Phase 8C.1: Task ownership and assignment
-- =========================================================
-- Claiming and releasing ownership are separate atomic operations so two
-- members cannot both claim the same unassigned task.

create or replace function public.claim_task(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_project_id uuid;
  v_title text;
  v_role text;
  v_claimed_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select project_id, title into v_project_id, v_title
    from public.project_tasks where id = p_task_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  update public.project_tasks
     set assignee_id = uid
   where id = p_task_id and assignee_id is null
  returning id into v_claimed_id;

  if v_claimed_id is null then
    return jsonb_build_object('status', 'already_assigned');
  end if;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v_project_id, uid, 'task_updated', 'task', p_task_id,
          jsonb_build_object('title', v_title,
                             'status', (select status from public.project_tasks where id = p_task_id),
                             'assignee_id', uid,
                             'assignee_name', (select display_name from public.profiles where id = uid),
                             'previous_assignee_id', null,
                             'previous_assignee_name', null,
                             'claimed', true));

  return jsonb_build_object('status', 'ok', 'task_id', p_task_id, 'assignee_id', uid);
end;
$$;

create or replace function public.release_task(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_project_id uuid;
  v_title text;
  v_role text;
  v_assignee_id uuid;
  v_released_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select project_id, title, assignee_id into v_project_id, v_title, v_assignee_id
    from public.project_tasks where id = p_task_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if v_assignee_id is null then
    return jsonb_build_object('status', 'ok', 'task_id', p_task_id, 'assignee_id', null);
  end if;

  if v_assignee_id is distinct from uid and v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  update public.project_tasks
     set assignee_id = null
   where id = p_task_id and assignee_id is not null
  returning id into v_released_id;

  if v_released_id is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v_project_id, uid, 'task_updated', 'task', p_task_id,
          jsonb_build_object('title', v_title,
                             'status', (select status from public.project_tasks where id = p_task_id),
                             'assignee_id', null,
                             'assignee_name', null,
                             'previous_assignee_id', v_assignee_id,
                             'previous_assignee_name', (select display_name from public.profiles where id = v_assignee_id),
                             'released', true));

  return jsonb_build_object('status', 'ok', 'task_id', p_task_id, 'assignee_id', null);
end;
$$;

-- =========================================================
-- Phase 7: File editing
-- =========================================================
-- Files stay in project_files. project_folders stores folders, including
-- empty ones. Every change goes through the functions below. They check
-- project membership and role (viewers cannot change files), validate paths
-- and use project_files.revision so an old tab cannot overwrite a newer save.

-- One folder row for every parent folder of an existing file.
insert into public.project_folders (project_id, path)
select distinct f.project_id, array_to_string((string_to_array(f.path, '/'))[1:i], '/')
  from public.project_files f
 cross join lateral generate_series(1, array_length(string_to_array(f.path, '/'), 1) - 1) as i
 where array_length(string_to_array(f.path, '/'), 1) > 1
on conflict (project_id, path) do nothing;

-- Path rules. They must match src/lib/files.ts.
-- Letters, numbers, . _ - @ + only. No spaces, no backslash, no empty
-- segment, no . or .. segment, no leading or trailing slash.
create or replace function public.is_valid_file_path(p_path text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  seg text;
  n integer := 0;
begin
  if p_path is null or p_path <> btrim(p_path) then return false; end if;
  if char_length(p_path) < 1 or char_length(p_path) > 255 then return false; end if;
  if position(E'\\' in p_path) > 0 then return false; end if;
  if left(p_path, 1) = '/' or right(p_path, 1) = '/' then return false; end if;

  foreach seg in array string_to_array(p_path, '/') loop
    n := n + 1;
    if n > 20 then return false; end if;
    if seg is null or seg = '' or seg = '.' or seg = '..' then return false; end if;
    if char_length(seg) > 64 then return false; end if;
    if seg !~ '^[A-Za-z0-9_@+.-]+$' then return false; end if;
  end loop;

  return n >= 1;
end;
$$;

-- Language label from the file name. Must match detectLanguage in src/lib/files.ts.
create or replace function public.file_language_for_path(p_path text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  name text := lower(regexp_replace(coalesce(p_path, ''), '^.*/', ''));
  ext text;
begin
  ext := (regexp_match(name, '\.([a-z0-9]+)$'))[1];
  if ext is null then return 'Plain text'; end if;

  return case ext
    when 'tsx' then 'TSX'
    when 'jsx' then 'JSX'
    when 'ts' then 'TypeScript'
    when 'mts' then 'TypeScript'
    when 'cts' then 'TypeScript'
    when 'js' then 'JavaScript'
    when 'mjs' then 'JavaScript'
    when 'cjs' then 'JavaScript'
    when 'html' then 'HTML'
    when 'htm' then 'HTML'
    when 'css' then 'CSS'
    when 'json' then 'JSON'
    when 'md' then 'Markdown'
    when 'markdown' then 'Markdown'
    when 'py' then 'Python'
    when 'sql' then 'SQL'
    when 'xml' then 'XML'
    else 'Plain text'
  end;
end;
$$;

-- Internal helper: make sure every parent folder of a path has a row.
create or replace function public.ensure_parent_folders(p_project_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  parts text[] := string_to_array(p_path, '/');
  i integer;
begin
  for i in 1 .. array_length(parts, 1) - 1 loop
    insert into public.project_folders (project_id, path)
    values (p_project_id, array_to_string(parts[1:i], '/'))
    on conflict (project_id, path) do nothing;
  end loop;
end;
$$;

-- Create a file. Owner, admin or member only.
create or replace function public.create_file(p_project_id uuid, p_path text, p_content text default '')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_path text := btrim(coalesce(p_path, ''));
  v_content text := coalesce(p_content, '');
  v_role text;
  v_lang text;
  v_id uuid;
  v_rev integer;
  v_ts timestamptz;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  v_role := public.project_role(p_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if not public.is_valid_file_path(v_path) then
    return jsonb_build_object('status', 'invalid_path');
  end if;

  if octet_length(v_content) > 524288 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  -- A file and a folder cannot share a path, and a file cannot live under a file.
  if exists (select 1 from public.project_files where project_id = p_project_id and path = v_path)
     or exists (select 1 from public.project_folders where project_id = p_project_id and path = v_path) then
    return jsonb_build_object('status', 'exists');
  end if;
  if exists (
    select 1 from public.project_files f
     where f.project_id = p_project_id
       and left(v_path, char_length(f.path) + 1) = f.path || '/'
  ) then
    return jsonb_build_object('status', 'exists');
  end if;

  v_lang := public.file_language_for_path(v_path);

  begin
    perform public.ensure_parent_folders(p_project_id, v_path);
    insert into public.project_files (project_id, path, language, content)
    values (p_project_id, v_path, v_lang, v_content)
    returning id, revision, updated_at into v_id, v_rev, v_ts;
  exception when unique_violation then
    return jsonb_build_object('status', 'exists');
  end;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (p_project_id, uid, 'file_created', 'file', v_id, jsonb_build_object('path', v_path));

  return jsonb_build_object('status', 'ok', 'file_id', v_id, 'path', v_path, 'language', v_lang,
                            'revision', v_rev, 'updated_at', v_ts);
end;
$$;

-- The project_folders table is created next to project_files above.

-- Create a folder. Owner, admin or member only.
create or replace function public.create_folder(p_project_id uuid, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_path text := btrim(coalesce(p_path, ''));
  v_role text;
  v_id uuid;
  v_ts timestamptz;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  v_role := public.project_role(p_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if not public.is_valid_file_path(v_path) then
    return jsonb_build_object('status', 'invalid_path');
  end if;

  if exists (select 1 from public.project_files where project_id = p_project_id and path = v_path)
     or exists (select 1 from public.project_folders where project_id = p_project_id and path = v_path) then
    return jsonb_build_object('status', 'exists');
  end if;
  if exists (
    select 1 from public.project_files f
     where f.project_id = p_project_id
       and left(v_path, char_length(f.path) + 1) = f.path || '/'
  ) then
    return jsonb_build_object('status', 'exists');
  end if;

  begin
    perform public.ensure_parent_folders(p_project_id, v_path);
    insert into public.project_folders (project_id, path)
    values (p_project_id, v_path)
    returning id, created_at into v_id, v_ts;
  exception when unique_violation then
    return jsonb_build_object('status', 'exists');
  end;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (p_project_id, uid, 'folder_created', 'folder', v_id, jsonb_build_object('path', v_path));

  return jsonb_build_object('status', 'ok', 'folder_id', v_id, 'path', v_path, 'created_at', v_ts);
end;
$$;

-- Save file text. Only when the server revision still equals the expected
-- revision. On a mismatch nothing changes and the current server copy is
-- returned with status 'conflict'.
create or replace function public.save_file(p_file_id uuid, p_content text, p_expected_revision integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  f record;
  v_role text;
  v_content text := coalesce(p_content, '');
  v_rev integer;
  v_ts timestamptz;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select id, project_id, path, revision, content, updated_at into f
    from public.project_files where id = p_file_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(f.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  -- A file with durable collaborative state is one-way. Legacy saves must not
  -- overwrite collaborative state after the file becomes collaborative.
  if exists (select 1 from public.collaborative_documents where file_id = p_file_id) then
    return jsonb_build_object('status', 'collaborative');
  end if;

  if p_expected_revision is null or p_expected_revision < 1 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if octet_length(v_content) > 524288 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if f.revision <> p_expected_revision then
    return jsonb_build_object('status', 'conflict', 'current_revision', f.revision,
                              'current_content', f.content, 'current_updated_at', f.updated_at);
  end if;

  update public.project_files
     set content = v_content, revision = revision + 1
   where id = p_file_id and revision = p_expected_revision
  returning revision, updated_at into v_rev, v_ts;

  if not found then
    -- Another save landed between the read and the update.
    select revision, content, updated_at into f
      from public.project_files where id = p_file_id;
    return jsonb_build_object('status', 'conflict', 'current_revision', f.revision,
                              'current_content', f.content, 'current_updated_at', f.updated_at);
  end if;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (f.project_id, uid, 'file_saved', 'file', p_file_id, jsonb_build_object('path', f.path));

  return jsonb_build_object('status', 'ok', 'revision', v_rev, 'updated_at', v_ts);
end;
$$;

-- Rename or move one file. Owner, admin or member only.
create or replace function public.rename_file(p_file_id uuid, p_new_path text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  f record;
  v_role text;
  v_path text := btrim(coalesce(p_new_path, ''));
  v_lang text;
  v_rev integer;
  v_ts timestamptz;
  v_content text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select id, project_id, path, language, revision, content, updated_at into f
    from public.project_files where id = p_file_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(f.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if not public.is_valid_file_path(v_path) then
    return jsonb_build_object('status', 'invalid_path');
  end if;

  if v_path = f.path then
    return jsonb_build_object('status', 'ok', 'file_id', p_file_id, 'path', f.path, 'language', f.language,
                              'revision', f.revision, 'updated_at', f.updated_at, 'content', f.content);
  end if;

  if exists (select 1 from public.project_files where project_id = f.project_id and path = v_path and id <> p_file_id)
     or exists (select 1 from public.project_folders where project_id = f.project_id and path = v_path) then
    return jsonb_build_object('status', 'exists');
  end if;
  if exists (
    select 1 from public.project_files o
     where o.project_id = f.project_id and o.id <> p_file_id
       and left(v_path, char_length(o.path) + 1) = o.path || '/'
  ) then
    return jsonb_build_object('status', 'exists');
  end if;

  v_lang := public.file_language_for_path(v_path);

  begin
    perform public.ensure_parent_folders(f.project_id, v_path);
    update public.project_files
       set path = v_path, language = v_lang, revision = revision + 1
     where id = p_file_id
    returning revision, updated_at into v_rev, v_ts;
    select content into v_content from public.project_files where id = p_file_id;
  exception when unique_violation then
    return jsonb_build_object('status', 'exists');
  end;

  if v_path <> f.path then
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (f.project_id, uid, 'file_renamed', 'file', p_file_id, jsonb_build_object('old_path', f.path, 'new_path', v_path));
  end if;

  return jsonb_build_object('status', 'ok', 'file_id', p_file_id, 'path', v_path, 'language', v_lang,
                            'revision', v_rev, 'updated_at', v_ts, 'content', coalesce(v_content, f.content));
end;
$$;

-- Rename or move a folder. Every file and folder inside moves with it and
-- each moved file gets a new revision. Owner, admin or member only.
create or replace function public.rename_folder(p_folder_id uuid, p_new_path text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  fo record;
  v_role text;
  v_path text := btrim(coalesce(p_new_path, ''));
  v_files integer := 0;
  v_folders integer := 0;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select id, project_id, path into fo from public.project_folders where id = p_folder_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(fo.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if not public.is_valid_file_path(v_path) then
    return jsonb_build_object('status', 'invalid_path');
  end if;

  if v_path = fo.path then
    return jsonb_build_object('status', 'ok', 'folder_id', p_folder_id, 'path', fo.path,
                              'renamed_files', 0, 'renamed_folders', 0);
  end if;

  -- Nothing may exist at the target or inside it, and no ancestor may be a file.
  if exists (
    select 1 from public.project_folders where project_id = fo.project_id
      and (path = v_path or left(path, char_length(v_path) + 1) = v_path || '/')
  ) or exists (
    select 1 from public.project_files where project_id = fo.project_id
      and (path = v_path or left(path, char_length(v_path) + 1) = v_path || '/')
  ) or exists (
    select 1 from public.project_files f where f.project_id = fo.project_id
      and left(v_path, char_length(f.path) + 1) = f.path || '/'
  ) then
    return jsonb_build_object('status', 'exists');
  end if;

  -- A folder cannot move inside itself.
  if left(v_path, char_length(fo.path) + 1) = fo.path || '/' then
    return jsonb_build_object('status', 'invalid_path');
  end if;

  begin
    perform public.ensure_parent_folders(fo.project_id, v_path);

    update public.project_folders
       set path = v_path || substring(path from char_length(fo.path) + 1)
     where project_id = fo.project_id and id <> p_folder_id
       and left(path, char_length(fo.path) + 1) = fo.path || '/';
    get diagnostics v_folders = row_count;

    update public.project_files
       set path = v_path || substring(path from char_length(fo.path) + 1),
           revision = revision + 1
     where project_id = fo.project_id
       and left(path, char_length(fo.path) + 1) = fo.path || '/';
    get diagnostics v_files = row_count;

    update public.project_folders set path = v_path where id = p_folder_id;
  exception when unique_violation then
    return jsonb_build_object('status', 'exists');
  end;

  if v_path <> fo.path then
    insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
    values (fo.project_id, uid, 'folder_renamed', 'folder', p_folder_id, jsonb_build_object('old_path', fo.path, 'new_path', v_path));
  end if;

  return jsonb_build_object('status', 'ok', 'folder_id', p_folder_id, 'path', v_path,
                            'renamed_files', v_files, 'renamed_folders', v_folders + 1);
end;
$$;

-- Delete one file. Owner, admin or member only.
create or replace function public.delete_file(p_file_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_project_id uuid;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select project_id into v_project_id from public.project_files where id = p_file_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  select v_project_id, uid, 'file_deleted', 'file', p_file_id, jsonb_build_object('path', path)
    from public.project_files where id = p_file_id;

  delete from public.project_files where id = p_file_id;

  return jsonb_build_object('status', 'ok');
end;
$$;

-- Delete a folder and everything inside it. Owner, admin or member only.
create or replace function public.delete_folder(p_folder_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  fo record;
  v_role text;
  v_files integer := 0;
  v_folders integer := 0;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select id, project_id, path into fo from public.project_folders where id = p_folder_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(fo.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  delete from public.project_files
   where project_id = fo.project_id
     and left(path, char_length(fo.path) + 1) = fo.path || '/';
  get diagnostics v_files = row_count;

  delete from public.project_folders
   where project_id = fo.project_id
     and (id = p_folder_id or left(path, char_length(fo.path) + 1) = fo.path || '/');
  get diagnostics v_folders = row_count;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (fo.project_id, uid, 'folder_deleted', 'folder', p_folder_id, jsonb_build_object('path', fo.path));

  return jsonb_build_object('status', 'ok', 'deleted_files', v_files, 'deleted_folders', v_folders);
end;
$$;

-- =========================================================
-- Table privileges
-- =========================================================
-- Row Level Security decides which rows a user may read or change.
-- These grants let the signed-in role reach the tables at all.
-- The public (anon) role gets no table access: invitations use the two
-- functions below instead.

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete
  on table public.profiles,
           public.projects,
           public.project_members,
           public.project_files,
           public.project_invitations,
           public.teams,
           public.team_members,
           public.team_invitations,
           public.project_tasks
  to authenticated;

-- Phase 6 hardening: a project is created by create_project and renamed by
-- update_project. A direct table write could change owner_id or team_id and
-- skip the owner-only and team-membership checks, so the client may only
-- rename or re-describe a project directly. Delete stays owner-only by RLS.
revoke insert, update on table public.projects from authenticated;
grant update (name, description) on table public.projects to authenticated;

-- Phase 7: files and folders are read by project members. All writes go
-- through the file functions, so the client gets read access only. A direct
-- write could skip the role, path, size and revision checks.
grant select on table public.project_folders to authenticated;
revoke insert, update, delete on table public.project_folders from authenticated;
revoke insert, update, delete on table public.project_files from authenticated;

-- =========================================================
-- Function permissions
-- =========================================================

revoke all on function public.get_project_invitation(uuid) from public;
revoke all on function public.accept_project_invitation(uuid) from public;
revoke all on function public.create_project(text, text) from public;
revoke all on function public.update_project(uuid, text, text) from public;
grant execute on function public.get_project_invitation(uuid) to anon, authenticated;
grant execute on function public.accept_project_invitation(uuid) to authenticated;
grant execute on function public.create_project(text, text) to authenticated;
grant execute on function public.update_project(uuid, text, text) to authenticated;

revoke all on function public.create_team(text, text) from public;
revoke all on function public.update_team(uuid, text, text) from public;
revoke all on function public.create_team_invitation(uuid, text) from public;
revoke all on function public.revoke_team_invitation(uuid) from public;
revoke all on function public.remove_team_member(uuid, uuid) from public;
revoke all on function public.get_team_invitation(uuid) from public;
revoke all on function public.accept_team_invitation(uuid) from public;
revoke all on function public.decline_team_invitation(uuid) from public;
revoke all on function public.set_project_team(uuid, uuid) from public;
grant execute on function public.create_team(text, text) to authenticated;
grant execute on function public.update_team(uuid, text, text) to authenticated;
grant execute on function public.create_team_invitation(uuid, text) to authenticated;
grant execute on function public.revoke_team_invitation(uuid) to authenticated;
grant execute on function public.remove_team_member(uuid, uuid) to authenticated;
grant execute on function public.get_team_invitation(uuid) to anon, authenticated;
grant execute on function public.accept_team_invitation(uuid) to authenticated;
grant execute on function public.decline_team_invitation(uuid) to authenticated;
grant execute on function public.set_project_team(uuid, uuid) to authenticated;

revoke all on function public.create_task(uuid, text, text, text, text, uuid) from public;
revoke all on function public.update_task(uuid, text, text, text, text, uuid) from public;
revoke all on function public.set_task_status(uuid, text) from public;
revoke all on function public.delete_task(uuid) from public;
revoke all on function public.claim_task(uuid) from public;
revoke all on function public.release_task(uuid) from public;
grant execute on function public.create_task(uuid, text, text, text, text, uuid) to authenticated;
grant execute on function public.update_task(uuid, text, text, text, text, uuid) to authenticated;
grant execute on function public.set_task_status(uuid, text) to authenticated;
grant execute on function public.delete_task(uuid) to authenticated;
grant execute on function public.claim_task(uuid) to authenticated;
grant execute on function public.release_task(uuid) to authenticated;

revoke all on function public.is_valid_file_path(text) from public;
revoke all on function public.file_language_for_path(text) from public;
revoke all on function public.ensure_parent_folders(uuid, text) from public;
revoke all on function public.create_file(uuid, text, text) from public;
revoke all on function public.create_folder(uuid, text) from public;
revoke all on function public.save_file(uuid, text, integer) from public;
revoke all on function public.rename_file(uuid, text) from public;
revoke all on function public.rename_folder(uuid, text) from public;
revoke all on function public.delete_file(uuid) from public;
revoke all on function public.delete_folder(uuid) from public;
grant execute on function public.create_file(uuid, text, text) to authenticated;
grant execute on function public.create_folder(uuid, text) to authenticated;
grant execute on function public.save_file(uuid, text, integer) to authenticated;
grant execute on function public.rename_file(uuid, text) to authenticated;
grant execute on function public.rename_folder(uuid, text) to authenticated;
grant execute on function public.delete_file(uuid) to authenticated;
grant execute on function public.delete_folder(uuid) to authenticated;

revoke all on function public.is_project_member(uuid, uuid) from public;
revoke all on function public.project_role(uuid, uuid) from public;
revoke all on function public.shares_project_with(uuid) from public;
revoke all on function public.is_team_member(uuid, uuid) from public;
revoke all on function public.team_role(uuid, uuid) from public;
revoke all on function public.shares_team_with(uuid) from public;
grant execute on function public.is_project_member(uuid, uuid) to authenticated;
grant execute on function public.project_role(uuid, uuid) to authenticated;
grant execute on function public.shares_project_with(uuid) to authenticated;
grant execute on function public.is_team_member(uuid, uuid) to authenticated;
grant execute on function public.team_role(uuid, uuid) to authenticated;
grant execute on function public.shares_team_with(uuid) to authenticated;

-- Trigger functions are not callable through the API.
revoke all on function public.handle_new_user() from public;
revoke all on function public.handle_new_project() from public;
revoke all on function public.set_updated_at() from public;

-- =========================================================
-- Phase 8A: Project member management (invite, roles, remove)
-- =========================================================
-- A project invitation carries the project role it grants. Only the project
-- owner or admin may create, revoke or change membership. Every check runs
-- inside SECURITY DEFINER functions, so the browser cannot act on a user's
-- behalf. Accepting a link is the only way a new member is added.

-- Create an invitation. Project owner or admin only. The role is chosen by
-- the creator and stored on the row, so a client cannot ask for an owner.
create or replace function public.create_project_invitation(
  p_project_id uuid,
  p_role text default 'member',
  p_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_role text := lower(trim(coalesce(p_role, 'member')));
  existing_role text;
  inv_id uuid;
  inv_token uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  if not public.is_project_member(p_project_id, uid)
     or public.project_role(p_project_id, uid) not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if v_role not in ('admin', 'member', 'viewer') then
    return jsonb_build_object('status', 'invalid_input',
                             'message', 'Choose a valid role: admin, member or viewer.');
  end if;

  if v_role = 'admin' and public.project_role(p_project_id, uid) = 'admin' then
    return jsonb_build_object(
      'status', 'not_allowed',
      'message', 'Only the project owner can invite someone as an admin.'
    );
  end if;

  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then
    return jsonb_build_object('status', 'invalid_input',
                             'message', 'Enter a valid email address, or leave it empty for a link anyone can use.');
  end if;

  -- An open invitation for the same person is not duplicated. The existing
  -- link is returned so the owner can share it again if it was lost.
  if v_email is not null then
    select id, token, role into inv_id, inv_token, existing_role
      from public.project_invitations
     where project_id = p_project_id
       and email = v_email
       and accepted_at is null
       and revoked_at is null
       and expires_at > now()
     order by created_at desc
     limit 1;
    if found then
      return jsonb_build_object(
        'status', 'ok',
        'invitation_id', inv_id,
        'token', inv_token,
        'reused', true,
        'role', existing_role,
        'email', v_email
      );
    end if;
  end if;

  insert into public.project_invitations (project_id, token, role, email, created_by)
  values (p_project_id, gen_random_uuid(), v_role, v_email, uid)
  returning id, token into inv_id, inv_token;

  return jsonb_build_object('status', 'ok', 'invitation_id', inv_id, 'token', inv_token,
                           'role', v_role, 'email', v_email);
end;
$$;

-- Revoke an open invitation. Project owner or admin only.
create or replace function public.revoke_project_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  inv record;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select * into inv
   from public.project_invitations
   where id = p_invitation_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if public.project_role(inv.project_id, uid) not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  update public.project_invitations
     set revoked_at = now()
   where id = p_invitation_id
     and revoked_at is null
     and accepted_at is null;

  return jsonb_build_object('status', 'ok');
end;
$$;

-- Change a member's role. Project owner or admin only. The project owner
-- cannot be changed, and an admin cannot grant or change the admin role.
create or replace function public.update_project_member(
  p_project_id uuid,
  p_user_id uuid,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_role text := lower(trim(coalesce(p_role, '')));
  current_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select role into current_role
   from public.project_members
   where project_id = p_project_id and user_id = p_user_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if public.project_role(p_project_id, uid) not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if current_role = 'owner' then
    return jsonb_build_object('status', 'not_allowed', 'message', 'The project owner cannot be changed.');
  end if;

  if v_role not in ('admin', 'member', 'viewer') then
    return jsonb_build_object('status', 'invalid_input',
                             'message', 'Choose a valid role: admin, member or viewer.');
  end if;

  if public.project_role(p_project_id, uid) = 'admin' then
    if v_role = 'admin' then
      return jsonb_build_object('status', 'not_allowed',
                               'message', 'Only the project owner can grant the admin role.');
    end if;
    if current_role = 'admin' then
      return jsonb_build_object('status', 'not_allowed',
                               'message', 'Only the project owner can change an admin role.');
    end if;
  end if;

  update public.project_members
     set role = v_role
   where project_id = p_project_id and user_id = p_user_id;

  return jsonb_build_object('status', 'ok', 'project_id', p_project_id,
                           'user_id', p_user_id, 'role', v_role);
end;
$$;

-- Remove a member. Project owner or admin only. The owner cannot be removed.
-- This immediately removes access to the project row, files, tasks and the
-- membership list through Row Level Security.
create or replace function public.remove_project_member(p_project_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  current_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;

  select role into current_role
   from public.project_members
   where project_id = p_project_id and user_id = p_user_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if public.project_role(p_project_id, uid) not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if current_role = 'owner' then
    return jsonb_build_object('status', 'not_allowed', 'message', 'The project owner cannot be removed.');
  end if;

  delete from public.project_members
   where project_id = p_project_id and user_id = p_user_id and role <> 'owner';

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (p_project_id, uid, 'member_removed', 'user', p_user_id, jsonb_build_object('role', current_role, 'name', (select display_name from public.profiles where id = p_user_id)));

  return jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'user_id', p_user_id);
end;
$$;
-- =========================================================
-- Phase 8A: member management functions are callable by signed-in users only
-- =========================================================

revoke all on function public.create_project_invitation(uuid, text, text) from public;
revoke all on function public.revoke_project_invitation(uuid) from public;
revoke all on function public.update_project_member(uuid, uuid, text) from public;
revoke all on function public.remove_project_member(uuid, uuid) from public;
grant execute on function public.create_project_invitation(uuid, text, text) to authenticated;
grant execute on function public.revoke_project_invitation(uuid) to authenticated;
grant execute on function public.update_project_member(uuid, uuid, text) to authenticated;
grant execute on function public.remove_project_member(uuid, uuid) to authenticated;

-- Realtime: expose project_activity so workspace timelines update live.
do $do$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'project_activity'
  ) then
    alter publication supabase_realtime add table public.project_activity;
  end if;
end
$do$;

-- Ask the API layer to reload its schema cache after this script runs.
notify pgrst, 'reload schema';
-- =========================================================
-- Phase 9.5C.1: durable collaborative document persistence
-- =========================================================
-- Additive only. Existing files, saves, authentication and collaboration
-- behavior remain unchanged. These objects store Yjs state durably for future
-- server integration; the current in-memory collaboration path is untouched.

-- A file and its project must be a real pair. This supports the foreign key
-- below without changing existing file rows.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'project_files_id_project_id_unique'
       and conrelid = 'public.project_files'::regclass
  ) then
    alter table public.project_files
      add constraint project_files_id_project_id_unique unique (id, project_id);
  end if;
end;
$$;

create table if not exists public.collaborative_documents (
  file_id uuid not null,
  project_id uuid not null,
  state text not null default 'collaborative'
    check (state in ('collaborative', 'needs_recovery', 'deleting')),
  schema_version smallint not null default 1,
  current_snapshot_id uuid,
  bootstrap_revision integer,
  last_error text,
  recovery_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (file_id),
  constraint collaborative_documents_file_project_fk
    foreign key (file_id, project_id)
    references public.project_files (id, project_id)
    on delete cascade,
  constraint collaborative_documents_project_fk
    foreign key (project_id)
    references public.projects (id)
    on delete cascade
);

create table if not exists public.collaborative_document_snapshots (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.collaborative_documents (file_id) on delete cascade,
  version integer not null check (version >= 1),
  through_seq bigint not null default 0 check (through_seq >= 0),
  data bytea not null,
  state_vector bytea not null,
  sha256 bytea not null,
  byte_size integer not null check (byte_size >= 0),
  created_at timestamptz not null default now(),
  unique (file_id, version)
);

create table if not exists public.collaborative_document_updates (
  id bigserial primary key,
  file_id uuid not null references public.collaborative_documents (file_id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  batch_id uuid not null,
  seq bigint not null check (seq >= 1),
  data bytea not null,
  sha256 bytea not null,
  byte_size integer not null check (byte_size >= 0),
  created_at timestamptz not null default now(),
  unique (file_id, batch_id),
  unique (file_id, seq)
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'collaborative_documents_current_snapshot_fk'
       and conrelid = 'public.collaborative_documents'::regclass
  ) then
    alter table public.collaborative_documents
      add constraint collaborative_documents_current_snapshot_fk
      foreign key (current_snapshot_id)
      references public.collaborative_document_snapshots (id)
      on delete set null;
  end if;
end;
$$;

create index if not exists collaborative_documents_project_idx
  on public.collaborative_documents (project_id);

create index if not exists collaborative_document_snapshots_file_version_idx
  on public.collaborative_document_snapshots (file_id, version desc);

create index if not exists collaborative_document_updates_file_seq_idx
  on public.collaborative_document_updates (file_id, seq);

alter table public.collaborative_documents enable row level security;
alter table public.collaborative_document_snapshots enable row level security;
alter table public.collaborative_document_updates enable row level security;

revoke all on table public.collaborative_documents from public, anon, authenticated;
revoke all on table public.collaborative_document_snapshots from public, anon, authenticated;
revoke all on table public.collaborative_document_updates from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.collaborative_documents to service_role;
    grant select, insert, update, delete on table public.collaborative_document_snapshots to service_role;
    grant select, insert, update, delete on table public.collaborative_document_updates to service_role;
  end if;
end;
$$;

drop trigger if exists collaborative_documents_set_updated_at on public.collaborative_documents;
create trigger collaborative_documents_set_updated_at
  before update on public.collaborative_documents
  for each row execute function public.set_updated_at();

create or replace function public.collab_get_or_create_document(
  p_file_id uuid,
  p_project_id uuid,
  p_initial_snapshot bytea,
  p_state_vector bytea,
  p_sha256 bytea,
  p_bootstrap_revision integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  f record;
  v_doc public.collaborative_documents%rowtype;
  v_snapshot public.collaborative_document_snapshots%rowtype;
  v_created boolean := false;
  v_bootstrap_revision integer;
begin
  if p_file_id is null or p_project_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_initial_snapshot is null or octet_length(p_initial_snapshot) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_state_vector is null or octet_length(p_state_vector) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_sha256 is null or octet_length(p_sha256) <> 32 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_bootstrap_revision is not null and p_bootstrap_revision < 1 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_file_id::text)::bigint);

  select id, project_id, revision into f
    from public.project_files
   where id = p_file_id and project_id = p_project_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_doc
    from public.collaborative_documents
   where file_id = p_file_id;

  if not found then
    v_bootstrap_revision := coalesce(p_bootstrap_revision, f.revision);
    insert into public.collaborative_documents (
      file_id, project_id, state, schema_version, bootstrap_revision
    )
    values (
      p_file_id, p_project_id, 'collaborative', 1, v_bootstrap_revision
    )
    returning * into v_doc;

    insert into public.collaborative_document_snapshots (
      file_id, version, through_seq, data, state_vector, sha256, byte_size
    )
    values (
      p_file_id, 1, 0, p_initial_snapshot, p_state_vector, p_sha256,
      octet_length(p_initial_snapshot)
    )
    returning * into v_snapshot;

    update public.collaborative_documents
       set current_snapshot_id = v_snapshot.id,
           updated_at = now()
     where file_id = p_file_id
    returning * into v_doc;

    v_created := true;
  end if;

  if v_doc.current_snapshot_id is null then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  select * into v_snapshot
    from public.collaborative_document_snapshots
   where id = v_doc.current_snapshot_id;

  if not found then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'file_id', v_doc.file_id,
    'project_id', v_doc.project_id,
    'state', v_doc.state,
    'schema_version', v_doc.schema_version,
    'created', v_created,
    'bootstrap_revision', v_doc.bootstrap_revision,
    'current_snapshot_id', v_doc.current_snapshot_id,
    'snapshot', jsonb_build_object(
      'id', v_snapshot.id,
      'version', v_snapshot.version,
      'through_seq', v_snapshot.through_seq,
      'data', encode(v_snapshot.data, 'base64'),
      'state_vector', encode(v_snapshot.state_vector, 'base64'),
      'sha256', encode(v_snapshot.sha256, 'base64'),
      'byte_size', v_snapshot.byte_size,
      'created_at', v_snapshot.created_at
    )
  );
end;
$$;

create or replace function public.collab_load_document(p_file_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc public.collaborative_documents%rowtype;
  v_snapshot public.collaborative_document_snapshots%rowtype;
  v_updates jsonb;
begin
  if p_file_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  select * into v_doc
    from public.collaborative_documents
   where file_id = p_file_id;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if v_doc.current_snapshot_id is null then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  select * into v_snapshot
    from public.collaborative_document_snapshots
   where id = v_doc.current_snapshot_id;

  if not found then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', u.id,
    'batch_id', u.batch_id,
    'seq', u.seq,
    'data', encode(u.data, 'base64'),
    'sha256', encode(u.sha256, 'base64'),
    'byte_size', u.byte_size,
    'created_at', u.created_at
  ) order by u.seq), '[]'::jsonb)
  into v_updates
  from public.collaborative_document_updates u
  where u.file_id = p_file_id
    and u.seq > v_snapshot.through_seq;

  return jsonb_build_object(
    'status', 'ok',
    'document', jsonb_build_object(
      'file_id', v_doc.file_id,
      'project_id', v_doc.project_id,
      'state', v_doc.state,
      'schema_version', v_doc.schema_version,
      'current_snapshot_id', v_doc.current_snapshot_id,
      'bootstrap_revision', v_doc.bootstrap_revision,
      'last_error', v_doc.last_error,
      'recovery_reason', v_doc.recovery_reason,
      'created_at', v_doc.created_at,
      'updated_at', v_doc.updated_at
    ),
    'snapshot', jsonb_build_object(
      'id', v_snapshot.id,
      'version', v_snapshot.version,
      'through_seq', v_snapshot.through_seq,
      'data', encode(v_snapshot.data, 'base64'),
      'state_vector', encode(v_snapshot.state_vector, 'base64'),
      'sha256', encode(v_snapshot.sha256, 'base64'),
      'byte_size', v_snapshot.byte_size,
      'created_at', v_snapshot.created_at
    ),
    'updates', v_updates
  );
end;
$$;

create or replace function public.collab_append_update(
  p_file_id uuid,
  p_batch_id uuid,
  p_data bytea,
  p_sha256 bytea
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc public.collaborative_documents%rowtype;
  v_snapshot public.collaborative_document_snapshots%rowtype;
  v_existing public.collaborative_document_updates%rowtype;
  v_next_seq bigint;
  v_inserted public.collaborative_document_updates%rowtype;
begin
  if p_file_id is null or p_batch_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_data is null or octet_length(p_data) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_sha256 is null or octet_length(p_sha256) <> 32 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_file_id::text)::bigint);

  select * into v_doc
    from public.collaborative_documents
   where file_id = p_file_id;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_doc.state <> 'collaborative' then
    return jsonb_build_object('status', 'not_allowed', 'state', v_doc.state);
  end if;
  if v_doc.current_snapshot_id is null then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  select * into v_snapshot
    from public.collaborative_document_snapshots
   where id = v_doc.current_snapshot_id;

  if not found then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  select * into v_existing
    from public.collaborative_document_updates
   where file_id = p_file_id and batch_id = p_batch_id;

  if found then
    if v_existing.sha256 = p_sha256 then
      return jsonb_build_object(
        'status', 'duplicate',
        'file_id', p_file_id,
        'batch_id', p_batch_id,
        'seq', v_existing.seq
      );
    end if;
    return jsonb_build_object('status', 'conflict', 'file_id', p_file_id, 'batch_id', p_batch_id);
  end if;

  select coalesce(max(seq), v_snapshot.through_seq) + 1
    into v_next_seq
    from public.collaborative_document_updates
   where file_id = p_file_id;

  insert into public.collaborative_document_updates (
    file_id, project_id, batch_id, seq, data, sha256, byte_size
  )
  values (
    p_file_id, v_doc.project_id, p_batch_id, v_next_seq, p_data, p_sha256,
    octet_length(p_data)
  )
  returning * into v_inserted;

  update public.collaborative_documents
     set updated_at = now()
   where file_id = p_file_id;

  return jsonb_build_object(
    'status', 'ok',
    'file_id', p_file_id,
    'batch_id', p_batch_id,
    'seq', v_inserted.seq,
    'byte_size', v_inserted.byte_size
  );
end;
$$;

create or replace function public.collab_create_snapshot(
  p_file_id uuid,
  p_through_seq bigint,
  p_data bytea,
  p_state_vector bytea,
  p_sha256 bytea
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc public.collaborative_documents%rowtype;
  v_old_snapshot public.collaborative_document_snapshots%rowtype;
  v_new_snapshot public.collaborative_document_snapshots%rowtype;
  v_new_version integer;
  v_old_through_seq bigint;
  v_max_seq bigint;
begin
  if p_file_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_through_seq is null or p_through_seq < 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_data is null or octet_length(p_data) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_state_vector is null or octet_length(p_state_vector) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_sha256 is null or octet_length(p_sha256) <> 32 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_file_id::text)::bigint);

  select * into v_doc
    from public.collaborative_documents
   where file_id = p_file_id;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_doc.state <> 'collaborative' then
    return jsonb_build_object('status', 'not_allowed', 'state', v_doc.state);
  end if;
  if v_doc.current_snapshot_id is null then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  select * into v_old_snapshot
    from public.collaborative_document_snapshots
   where id = v_doc.current_snapshot_id;

  if not found then
    return jsonb_build_object('status', 'inconsistent', 'file_id', p_file_id);
  end if;

  if p_through_seq < v_old_snapshot.through_seq then
    return jsonb_build_object(
      'status', 'conflict',
      'current_through_seq', v_old_snapshot.through_seq
    );
  end if;

  if p_through_seq = v_old_snapshot.through_seq and p_sha256 = v_old_snapshot.sha256 then
    return jsonb_build_object(
      'status', 'duplicate',
      'snapshot_id', v_old_snapshot.id,
      'version', v_old_snapshot.version,
      'through_seq', v_old_snapshot.through_seq
    );
  end if;

  select coalesce(max(seq), v_old_snapshot.through_seq)
    into v_max_seq
    from public.collaborative_document_updates
   where file_id = p_file_id;

  if p_through_seq > v_max_seq then
    return jsonb_build_object(
      'status', 'conflict',
      'max_through_seq', v_max_seq
    );
  end if;

  select coalesce(max(version), 0) + 1
    into v_new_version
    from public.collaborative_document_snapshots
   where file_id = p_file_id;

  v_old_through_seq := v_old_snapshot.through_seq;

  insert into public.collaborative_document_snapshots (
    file_id, version, through_seq, data, state_vector, sha256, byte_size
  )
  values (
    p_file_id, v_new_version, p_through_seq, p_data, p_state_vector, p_sha256,
    octet_length(p_data)
  )
  returning * into v_new_snapshot;

  update public.collaborative_documents
     set current_snapshot_id = v_new_snapshot.id,
         updated_at = now()
   where file_id = p_file_id;

  delete from public.collaborative_document_updates
   where file_id = p_file_id
     and seq <= v_old_through_seq;

  delete from public.collaborative_document_snapshots
   where file_id = p_file_id
     and version < v_new_version - 1;

  return jsonb_build_object(
    'status', 'ok',
    'file_id', p_file_id,
    'snapshot_id', v_new_snapshot.id,
    'version', v_new_snapshot.version,
    'through_seq', v_new_snapshot.through_seq
  );
end;
$$;

create or replace function public.collab_mark_recovery(
  p_file_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc public.collaborative_documents%rowtype;
begin
  if p_file_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_file_id::text)::bigint);

  select * into v_doc
    from public.collaborative_documents
   where file_id = p_file_id;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  update public.collaborative_documents
     set state = 'needs_recovery',
         recovery_reason = coalesce(nullif(btrim(coalesce(p_reason, '')), ''), recovery_reason),
         updated_at = now()
   where file_id = p_file_id;

  return jsonb_build_object('status', 'ok', 'file_id', p_file_id, 'state', 'needs_recovery');
end;
$$;

create or replace function public.collab_clear_recovery(
  p_file_id uuid,
  p_snapshot_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc public.collaborative_documents%rowtype;
  v_snapshot public.collaborative_document_snapshots%rowtype;
begin
  if p_file_id is null or p_snapshot_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_file_id::text)::bigint);

  select * into v_doc
    from public.collaborative_documents
   where file_id = p_file_id;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if v_doc.state <> 'needs_recovery' then
    return jsonb_build_object('status', 'not_allowed', 'state', v_doc.state);
  end if;

  select * into v_snapshot
    from public.collaborative_document_snapshots
   where id = p_snapshot_id and file_id = p_file_id;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  update public.collaborative_documents
     set state = 'collaborative',
         current_snapshot_id = p_snapshot_id,
         recovery_reason = null,
         last_error = null,
         updated_at = now()
   where file_id = p_file_id;

  return jsonb_build_object(
    'status', 'ok',
    'file_id', p_file_id,
    'state', 'collaborative',
    'current_snapshot_id', p_snapshot_id
  );
end;
$$;

revoke all on function public.collab_get_or_create_document(uuid, uuid, bytea, bytea, bytea, integer) from public;
revoke all on function public.collab_load_document(uuid) from public;
revoke all on function public.collab_append_update(uuid, uuid, bytea, bytea) from public;
revoke all on function public.collab_create_snapshot(uuid, bigint, bytea, bytea, bytea) from public;
revoke all on function public.collab_mark_recovery(uuid, text) from public;
revoke all on function public.collab_clear_recovery(uuid, uuid) from public;

revoke all on function public.collab_get_or_create_document(uuid, uuid, bytea, bytea, bytea, integer) from anon, authenticated;
revoke all on function public.collab_load_document(uuid) from anon, authenticated;
revoke all on function public.collab_append_update(uuid, uuid, bytea, bytea) from anon, authenticated;
revoke all on function public.collab_create_snapshot(uuid, bigint, bytea, bytea, bytea) from anon, authenticated;
revoke all on function public.collab_mark_recovery(uuid, text) from anon, authenticated;
revoke all on function public.collab_clear_recovery(uuid, uuid) from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.collab_get_or_create_document(uuid, uuid, bytea, bytea, bytea, integer) to service_role;
    grant execute on function public.collab_load_document(uuid) to service_role;
    grant execute on function public.collab_append_update(uuid, uuid, bytea, bytea) to service_role;
    grant execute on function public.collab_create_snapshot(uuid, bigint, bytea, bytea, bytea) to service_role;
    grant execute on function public.collab_mark_recovery(uuid, text) to service_role;
    grant execute on function public.collab_clear_recovery(uuid, uuid) to service_role;
  end if;
end;
$$;

-- =========================================================
-- Phase 10.1: Version history foundation
-- =========================================================
-- User-facing version history is separate from Yjs persistence. These tables
-- store meaningful, inspectable historical project states. Yjs updates remain
-- the live document source of truth; versions reference them where useful.

create table if not exists public.project_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  version_type text not null check (version_type in ('checkpoint', 'named')),
  title text,
  description text not null default '',
  created_by uuid references public.profiles (id) on delete set null,
  parent_version_id uuid references public.project_versions (id) on delete set null,
  restored_from_version_id uuid references public.project_versions (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint project_versions_named_requires_title
    check (version_type <> 'named' or (title is not null and char_length(title) between 1 and 120))
);

create index if not exists project_versions_project_created_idx
  on public.project_versions (project_id, created_at desc);

create index if not exists project_versions_parent_idx
  on public.project_versions (parent_version_id);

create table if not exists public.project_version_files (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references public.project_versions (id) on delete cascade,
  file_id uuid references public.project_files (id) on delete set null,
  path text not null,
  language text not null default 'Plain text',
  content text not null default '',
  content_sha256 text not null,
  byte_size integer not null default 0 check (byte_size >= 0),
  is_collaborative boolean not null default false,
  collaborative_snapshot_id uuid references public.collaborative_document_snapshots (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (version_id, path)
);

create index if not exists project_version_files_version_idx
  on public.project_version_files (version_id);

create table if not exists public.version_restore_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  version_id uuid not null references public.project_versions (id) on delete cascade,
  restored_by uuid references public.profiles (id) on delete set null,
  scope text not null check (scope in ('project', 'file')),
  file_id uuid references public.project_files (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists version_restore_events_project_created_idx
  on public.version_restore_events (project_id, created_at desc);

-- RLS
alter table public.project_versions enable row level security;
alter table public.project_version_files enable row level security;
alter table public.version_restore_events enable row level security;

drop policy if exists "project_versions_select_member" on public.project_versions;
create policy "project_versions_select_member"
  on public.project_versions for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

drop policy if exists "project_versions_insert_editor_named" on public.project_versions;
create policy "project_versions_insert_editor_named"
  on public.project_versions for insert to authenticated
  with check (
    version_type = 'named'
    and title is not null
    and public.project_role(project_id, auth.uid()) in ('owner', 'admin', 'member')
  );

drop policy if exists "project_version_files_select_member" on public.project_version_files;
create policy "project_version_files_select_member"
  on public.project_version_files for select to authenticated
  using (
    exists (
      select 1 from public.project_versions v
      where v.id = version_id
        and public.is_project_member(v.project_id, auth.uid())
    )
  );

drop policy if exists "version_restore_events_select_member" on public.version_restore_events;
create policy "version_restore_events_select_member"
  on public.version_restore_events for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

drop policy if exists "version_restore_events_insert_editor" on public.version_restore_events;
create policy "version_restore_events_insert_editor"
  on public.version_restore_events for insert to authenticated
  with check (
    public.project_role(project_id, auth.uid()) in ('owner', 'admin', 'member')
  );

grant select on table public.project_versions to authenticated;
grant insert on table public.project_versions to authenticated;
grant select on table public.project_version_files to authenticated;
grant select, insert on table public.version_restore_events to authenticated;

revoke update, delete on table public.project_versions from authenticated;
revoke insert, update, delete on table public.project_version_files from authenticated;
revoke update, delete on table public.version_restore_events from authenticated;

revoke all on table public.project_versions from anon;
revoke all on table public.project_version_files from anon;
revoke all on table public.version_restore_events from anon;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.project_versions to service_role;
    grant select, insert, update, delete on table public.project_version_files to service_role;
    grant select, insert, update, delete on table public.version_restore_events to service_role;
  end if;
end;
$$;

-- =========================================================
-- Phase 10.2: automatic project checkpoint RPC
-- =========================================================
-- Trusted server-side creation of a project checkpoint. The function stores
-- one consistent project version and all of its file snapshots in one
-- transaction. Direct browser access is not allowed.

create or replace function public.create_project_checkpoint(
  p_project_id uuid,
  p_created_by uuid,
  p_description text default '',
  p_files jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_project_exists boolean;
  v_role text;
  v_file jsonb;
  v_path text;
  v_content text;
  v_language text;
  v_file_id uuid;
  v_snapshot_id uuid;
  v_collaborative boolean;
  v_latest_version_id uuid;
  v_latest_checkpoint_id uuid;
  v_duplicate boolean;
  v_version_id uuid;
  v_created_at timestamptz;
  v_count integer := 0;
  v_hash text;
  v_paths text[] := array[]::text[];
begin
  if p_project_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  select exists (select 1 from public.projects where id = p_project_id) into v_project_exists;
  if not v_project_exists then
    return jsonb_build_object('status', 'not_found');
  end if;

  if p_created_by is null then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  v_role := public.project_role(p_project_id, p_created_by);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if jsonb_array_length(p_files) > 500 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  perform pg_advisory_xact_lock(hashtext('project_checkpoint:' || p_project_id::text));

  select id into v_latest_version_id
    from public.project_versions
   where project_id = p_project_id
   order by created_at desc, id desc
   limit 1;

  select id into v_latest_checkpoint_id
    from public.project_versions
   where project_id = p_project_id and version_type = 'checkpoint'
   order by created_at desc, id desc
   limit 1;

  if v_latest_checkpoint_id is not null then
    v_duplicate := true;
    if (select count(*) from public.project_version_files where version_id = v_latest_checkpoint_id) <> jsonb_array_length(p_files) then
      v_duplicate := false;
    else
      for v_file in select * from jsonb_array_elements(p_files) loop
        v_path := btrim(coalesce(v_file ->> 'path', ''));
        v_content := coalesce(v_file ->> 'content', '');
        v_hash := encode(digest(v_content, 'sha256'), 'hex');
        if not exists (
          select 1 from public.project_version_files
           where version_id = v_latest_checkpoint_id
             and path = v_path
             and content_sha256 = v_hash
        ) then
          v_duplicate := false;
          exit;
        end if;
      end loop;
    end if;

    if v_duplicate then
      select created_at into v_created_at from public.project_versions where id = v_latest_checkpoint_id;
      return jsonb_build_object(
        'status', 'duplicate',
        'version_id', v_latest_checkpoint_id,
        'created_at', v_created_at,
        'file_count', jsonb_array_length(p_files)
      );
    end if;
  end if;

  insert into public.project_versions (
    project_id, version_type, title, description, created_by, parent_version_id, restored_from_version_id
  ) values (
    p_project_id, 'checkpoint', null, coalesce(p_description, ''), p_created_by, v_latest_version_id, null
  ) returning id, created_at into v_version_id, v_created_at;

  for v_file in select * from jsonb_array_elements(p_files) loop
    v_path := btrim(coalesce(v_file ->> 'path', ''));
    if not public.is_valid_file_path(v_path) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    if v_path = any(v_paths) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    v_paths := array_append(v_paths, v_path);

    v_content := coalesce(v_file ->> 'content', '');
    if octet_length(v_content) > 524288 then
      return jsonb_build_object('status', 'invalid_input');
    end if;

    v_language := coalesce(nullif(v_file ->> 'language', ''), public.file_language_for_path(v_path));

    begin
      v_file_id := nullif(v_file ->> 'file_id', '')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('status', 'invalid_input');
    end;

    if v_file_id is not null then
      if not exists (select 1 from public.project_files where id = v_file_id and project_id = p_project_id) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
    end if;

    v_collaborative := coalesce((v_file ->> 'is_collaborative')::boolean, false);

    begin
      v_snapshot_id := nullif(v_file ->> 'collaborative_snapshot_id', '')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('status', 'invalid_input');
    end;

    if v_snapshot_id is not null then
      if v_file_id is null or not exists (
        select 1 from public.collaborative_document_snapshots s
         where s.id = v_snapshot_id and s.file_id = v_file_id
      ) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
    end if;

    begin
      insert into public.project_version_files (
        version_id, file_id, path, language, content, content_sha256, byte_size, is_collaborative, collaborative_snapshot_id
      ) values (
        v_version_id, v_file_id, v_path, v_language, v_content,
        encode(digest(v_content, 'sha256'), 'hex'), octet_length(v_content), v_collaborative, v_snapshot_id
      );
    exception when unique_violation then
      return jsonb_build_object('status', 'invalid_input');
    end;

    v_count := v_count + 1;
  end loop;

  return jsonb_build_object(
    'status', 'ok',
    'version_id', v_version_id,
    'created_at', v_created_at,
    'file_count', v_count
  );
end;
$$;

revoke all on function public.create_project_checkpoint(uuid, uuid, text, jsonb) from public;
revoke all on function public.create_project_checkpoint(uuid, uuid, text, jsonb) from anon;
revoke all on function public.create_project_checkpoint(uuid, uuid, text, jsonb) from authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.create_project_checkpoint(uuid, uuid, text, jsonb) to service_role;
  end if;
end;
$$;

-- =========================================================
-- Phase 10.3: named versions and milestone management
-- =========================================================

alter table public.project_versions
  add column if not exists scope text not null default 'project';

alter table public.project_versions
  add column if not exists target_file_id uuid references public.project_files (id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'project_versions_scope_check'
  ) then
    alter table public.project_versions
      add constraint project_versions_scope_check check (scope in ('project', 'file'));
  end if;
end;
$$;

create or replace function public.create_project_named_version(
  p_project_id uuid,
  p_created_by uuid,
  p_title text,
  p_description text default '',
  p_scope text default 'project',
  p_target_file_id uuid default null,
  p_files jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_project_exists boolean;
  v_role text;
  v_title text := btrim(coalesce(p_title, ''));
  v_scope text := coalesce(p_scope, 'project');
  v_file jsonb;
  v_path text;
  v_content text;
  v_language text;
  v_file_id uuid;
  v_snapshot_id uuid;
  v_collaborative boolean;
  v_latest_version_id uuid;
  v_latest_named_id uuid;
  v_duplicate boolean;
  v_version_id uuid;
  v_created_at timestamptz;
  v_count integer := 0;
  v_paths text[] := array[]::text[];
begin
  if p_project_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if p_created_by is null then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  select exists (select 1 from public.projects where id = p_project_id) into v_project_exists;
  if not v_project_exists then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_role := public.project_role(p_project_id, p_created_by);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  if char_length(v_title) < 1 or char_length(v_title) > 120 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if v_scope not in ('project', 'file') then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if jsonb_array_length(p_files) > 500 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  if v_scope = 'file' then
    if p_target_file_id is null then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    if not exists (select 1 from public.project_files where id = p_target_file_id and project_id = p_project_id) then
      return jsonb_build_object('status', 'not_found');
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('project_named_version:' || p_project_id::text));

  select id into v_latest_version_id
    from public.project_versions
   where project_id = p_project_id
   order by created_at desc, id desc
   limit 1;

  select id into v_latest_named_id
    from public.project_versions
   where project_id = p_project_id and version_type = 'named'
   order by created_at desc, id desc
   limit 1;

  if v_latest_named_id is not null then
    v_duplicate := true;
    if (select count(*) from public.project_version_files where version_id = v_latest_named_id) <> jsonb_array_length(p_files) then
      v_duplicate := false;
    else
      for v_file in select * from jsonb_array_elements(p_files) loop
        v_path := btrim(coalesce(v_file ->> 'path', ''));
        v_content := coalesce(v_file ->> 'content', '');
        if not exists (
          select 1 from public.project_version_files
           where version_id = v_latest_named_id
             and path = v_path
             and content_sha256 = encode(digest(v_content, 'sha256'), 'hex')
        ) then
          v_duplicate := false;
          exit;
        end if;
      end loop;
    end if;
    if v_duplicate and exists (
      select 1 from public.project_versions where id = v_latest_named_id and title = v_title
    ) then
      select created_at into v_created_at from public.project_versions where id = v_latest_named_id;
      return jsonb_build_object(
        'status', 'duplicate',
        'version_id', v_latest_named_id,
        'created_at', v_created_at,
        'file_count', jsonb_array_length(p_files)
      );
    end if;
  end if;

  insert into public.project_versions (
    project_id, version_type, title, description, created_by, parent_version_id, restored_from_version_id, scope, target_file_id
  ) values (
    p_project_id, 'named', v_title, coalesce(p_description, ''), p_created_by, v_latest_version_id, null, v_scope, p_target_file_id
  ) returning id, created_at into v_version_id, v_created_at;

  for v_file in select * from jsonb_array_elements(p_files) loop
    v_path := btrim(coalesce(v_file ->> 'path', ''));
    if not public.is_valid_file_path(v_path) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    if v_path = any(v_paths) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    v_paths := array_append(v_paths, v_path);
    v_content := coalesce(v_file ->> 'content', '');
    if octet_length(v_content) > 524288 then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    v_language := coalesce(nullif(v_file ->> 'language', ''), public.file_language_for_path(v_path));
    begin
      v_file_id := nullif(v_file ->> 'file_id', '')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('status', 'invalid_input');
    end;
    if v_file_id is not null and not exists (select 1 from public.project_files where id = v_file_id and project_id = p_project_id) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    v_collaborative := coalesce((v_file ->> 'is_collaborative')::boolean, false);
    begin
      v_snapshot_id := nullif(v_file ->> 'collaborative_snapshot_id', '')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('status', 'invalid_input');
    end;
    if v_snapshot_id is not null then
      if v_file_id is null or not exists (
        select 1 from public.collaborative_document_snapshots s where s.id = v_snapshot_id and s.file_id = v_file_id
      ) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
    end if;
    begin
      insert into public.project_version_files (
        version_id, file_id, path, language, content, content_sha256, byte_size, is_collaborative, collaborative_snapshot_id
      ) values (
        v_version_id, v_file_id, v_path, v_language, v_content,
        encode(digest(v_content, 'sha256'), 'hex'), octet_length(v_content), v_collaborative, v_snapshot_id
      );
    exception when unique_violation then
      return jsonb_build_object('status', 'invalid_input');
    end;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object(
    'status', 'ok',
    'version_id', v_version_id,
    'created_at', v_created_at,
    'file_count', v_count
  );
end;
$$;

create or replace function public.update_project_named_version(
  p_version_id uuid,
  p_title text default null,
  p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_title text;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  select id, project_id, version_type, title, description into v
    from public.project_versions where id = p_version_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v.version_type <> 'named' then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  v_title := v.title;
  if p_title is not null then
    v_title := btrim(p_title);
    if char_length(v_title) < 1 or char_length(v_title) > 120 then
      return jsonb_build_object('status', 'invalid_input');
    end if;
  end if;
  update public.project_versions
     set title = v_title,
         description = coalesce(p_description, description)
   where id = p_version_id;
  return jsonb_build_object('status', 'ok', 'version_id', p_version_id);
end;
$$;

revoke all on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) from public;
revoke all on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) from anon;
revoke all on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) from authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) to service_role;
  end if;
end;
$$;

revoke all on function public.update_project_named_version(uuid, text, text) from public;
revoke all on function public.update_project_named_version(uuid, text, text) from anon;
grant execute on function public.update_project_named_version(uuid, text, text) to authenticated;

-- =========================================================
-- Phase 10.6: Version restoration
-- =========================================================

create or replace function public.restore_project_file(
  p_version_id uuid,
  p_file_path text,
  p_expected_revision integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_version record;
  v_vf record;
  v_project_id uuid;
  v_role text;
  v_current record;
  v_path text := btrim(coalesce(p_file_path, ''));
  v_content text;
  v_language text;
  v_new_revision integer;
  v_safety_version_id uuid;
  v_collab boolean;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  if p_version_id is null or v_path = '' then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  select id, project_id into v_version
    from public.project_versions where id = p_version_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_project_id := v_version.project_id;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  select id, version_id, path, language, content, content_sha256, is_collaborative
    into v_vf
    from public.project_version_files
   where version_id = p_version_id and path = v_path
   limit 1;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_content := coalesce(v_vf.content, '');
  v_language := coalesce(v_vf.language, 'Plain text');
  v_collab := coalesce(v_vf.is_collaborative, false);

  perform pg_advisory_xact_lock(hashtext('restore:' || v_project_id::text));

  select id, revision into v_current
    from public.project_files
   where project_id = v_project_id and path = v_path
     for update;

  if found then
    if p_expected_revision is not null and v_current.revision <> p_expected_revision then
      return jsonb_build_object('status', 'conflict', 'current_revision', v_current.revision);
    end if;
  end if;

  perform public.ensure_parent_folders(v_project_id, v_path);

  insert into public.project_versions (project_id, version_type, title, description, created_by, scope, target_file_id, parent_version_id, restored_from_version_id, created_at)
  values (v_project_id, 'checkpoint', null, 'Safety checkpoint before file restore', uid, 'project', null, null, null, now())
  returning id into v_safety_version_id;

  insert into public.project_version_files (version_id, file_id, path, language, content, content_sha256, byte_size, is_collaborative, collaborative_snapshot_id)
  select v_safety_version_id, pf.id, pf.path, pf.language, pf.content,
         encode(digest(pf.content, 'sha256'), 'hex'), octet_length(pf.content),
         exists (select 1 from public.collaborative_documents cd where cd.file_id = pf.id),
         (select cd.current_snapshot_id from public.collaborative_documents cd where cd.file_id = pf.id)
    from public.project_files pf
   where pf.project_id = v_project_id;

  if v_current.id is not null then
    update public.project_files
       set content = v_content,
           language = v_language,
           revision = revision + 1
     where id = v_current.id
       and (p_expected_revision is null or revision = p_expected_revision)
    returning revision into v_new_revision;
    if not found then
      select revision into v_current.revision from public.project_files where id = v_current.id;
      return jsonb_build_object('status', 'conflict', 'current_revision', v_current.revision);
    end if;
  else
    insert into public.project_files (project_id, path, language, content, revision)
    values (v_project_id, v_path, v_language, v_content, 1)
    returning id, revision into v_current.id, v_new_revision;
  end if;

  if v_collab then
    delete from public.collaborative_documents where file_id = v_current.id;
  end if;

  insert into public.version_restore_events (project_id, version_id, restored_by, scope, file_id)
  values (v_project_id, p_version_id, uid, 'file', v_current.id);

  return jsonb_build_object('status', 'ok', 'revision', v_new_revision, 'safety_version_id', v_safety_version_id);
end;
$$;

create or replace function public.restore_project(
  p_version_id uuid,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_version record;
  v_project_id uuid;
  v_role text;
  v_safety_version_id uuid;
  v_max_updated timestamptz;
  v_restored_count integer := 0;
  v_deleted_count integer := 0;
  v_added_count integer := 0;
  v_vf record;
  v_existing record;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  if p_version_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  select id, project_id into v_version
    from public.project_versions where id = p_version_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_project_id := v_version.project_id;

  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  perform pg_advisory_xact_lock(hashtext('restore:' || v_project_id::text));

  select id from public.project_files where project_id = v_project_id for update;

  select max(updated_at) into v_max_updated from public.project_files where project_id = v_project_id;
  if p_expected_updated_at is not null and v_max_updated is distinct from p_expected_updated_at then
    return jsonb_build_object('status', 'conflict');
  end if;

  insert into public.project_versions (project_id, version_type, title, description, created_by, scope, target_file_id, parent_version_id, restored_from_version_id, created_at)
  values (v_project_id, 'checkpoint', null, 'Safety checkpoint before project restore', uid, 'project', null, null, null, now())
  returning id into v_safety_version_id;

  insert into public.project_version_files (version_id, file_id, path, language, content, content_sha256, byte_size, is_collaborative, collaborative_snapshot_id)
  select v_safety_version_id, pf.id, pf.path, pf.language, pf.content,
         encode(digest(pf.content, 'sha256'), 'hex'), octet_length(pf.content),
         exists (select 1 from public.collaborative_documents cd where cd.file_id = pf.id),
         (select cd.current_snapshot_id from public.collaborative_documents cd where cd.file_id = pf.id)
    from public.project_files pf
   where pf.project_id = v_project_id;

  for v_vf in
    select path, language, content, is_collaborative from public.project_version_files where version_id = p_version_id
  loop
    perform public.ensure_parent_folders(v_project_id, v_vf.path);
    select id into v_existing from public.project_files where project_id = v_project_id and path = v_vf.path;
    if found then
      update public.project_files
         set content = coalesce(v_vf.content, ''),
             language = coalesce(v_vf.language, 'Plain text'),
             revision = revision + 1
       where project_id = v_project_id and path = v_vf.path;
      v_restored_count := v_restored_count + 1;
    else
      insert into public.project_files (project_id, path, language, content, revision)
      values (v_project_id, v_vf.path, coalesce(v_vf.language, 'Plain text'), coalesce(v_vf.content, ''), 1);
      v_restored_count := v_restored_count + 1;
      v_added_count := v_added_count + 1;
    end if;
    delete from public.collaborative_documents
     where file_id in (select id from public.project_files where project_id = v_project_id and path = v_vf.path);
  end loop;

  for v_existing in
    select id, path from public.project_files where project_id = v_project_id
      and path not in (select path from public.project_version_files where version_id = p_version_id)
  loop
    delete from public.collaborative_documents where file_id = v_existing.id;
    delete from public.project_files where id = v_existing.id;
    v_deleted_count := v_deleted_count + 1;
  end loop;

  insert into public.version_restore_events (project_id, version_id, restored_by, scope, file_id)
  values (v_project_id, p_version_id, uid, 'project', null);

  return jsonb_build_object(
    'status', 'ok',
    'safety_version_id', v_safety_version_id,
    'restored', v_restored_count,
    'added', v_added_count,
    'deleted', v_deleted_count
  );
end;
$$;

revoke all on function public.restore_project_file(uuid, text, integer) from public;
revoke all on function public.restore_project_file(uuid, text, integer) from anon;
grant execute on function public.restore_project_file(uuid, text, integer) to authenticated;

revoke all on function public.restore_project(uuid, timestamptz) from public;
revoke all on function public.restore_project(uuid, timestamptz) from anon;
grant execute on function public.restore_project(uuid, timestamptz) to authenticated;

-- =========================================================
-- Phase 11: Code review & development workflow
-- =========================================================

alter table public.project_activity drop constraint if exists project_activity_event_type_check;
alter table public.project_activity add constraint project_activity_event_type_check check (event_type in (
  'project_created',
  'member_joined',
  'member_removed',
  'file_created',
  'file_renamed',
  'file_deleted',
  'file_saved',
  'folder_created',
  'folder_renamed',
  'folder_deleted',
  'task_created',
  'task_updated',
  'task_completed',
  'task_deleted',
  'contribution_submitted',
  'contribution_reviewed',
  'contribution_approved',
  'contribution_changes_requested',
  'contribution_accepted',
  'contribution_closed',
  'contribution_commented'
));

create table if not exists public.project_contributions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  title text not null,
  description text not null default '',
  status text not null default 'draft' check (status in ('draft', 'open', 'changes_requested', 'approved', 'accepted', 'closed')),
  base_version_id uuid references public.project_versions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id) on delete set null,
  closed_at timestamptz,
  closed_by uuid references public.profiles (id) on delete set null,
  constraint project_contributions_title_length check (char_length(title) between 1 and 160)
);

create index if not exists project_contributions_project_created_idx
  on public.project_contributions (project_id, created_at desc);
create index if not exists project_contributions_author_idx
  on public.project_contributions (author_id, created_at desc);

create table if not exists public.contribution_files (
  id uuid primary key default gen_random_uuid(),
  contribution_id uuid not null references public.project_contributions (id) on delete cascade,
  path text not null,
  language text not null default 'Plain text',
  content text not null default '',
  content_sha256 text not null,
  base_file_id uuid references public.project_files (id) on delete set null,
  base_revision integer,
  is_collaborative boolean not null default false,
  created_at timestamptz not null default now(),
  unique (contribution_id, path)
);

create index if not exists contribution_files_contribution_idx
  on public.contribution_files (contribution_id);

create table if not exists public.contribution_reviews (
  id uuid primary key default gen_random_uuid(),
  contribution_id uuid not null references public.project_contributions (id) on delete cascade,
  reviewer_id uuid references public.profiles (id) on delete set null,
  decision text not null check (decision in ('approved', 'changes_requested')),
  body text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists contribution_reviews_contribution_created_idx
  on public.contribution_reviews (contribution_id, created_at desc);

create table if not exists public.contribution_comments (
  id uuid primary key default gen_random_uuid(),
  contribution_id uuid not null references public.project_contributions (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  parent_comment_id uuid references public.contribution_comments (id) on delete cascade,
  file_path text,
  line_number integer,
  body text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null
);

create index if not exists contribution_comments_contribution_created_idx
  on public.contribution_comments (contribution_id, created_at);

-- updated_at trigger
drop trigger if exists project_contributions_set_updated_at on public.project_contributions;
create trigger project_contributions_set_updated_at
  before update on public.project_contributions
  for each row execute function public.set_updated_at();

-- RLS
alter table public.project_contributions enable row level security;
alter table public.contribution_files enable row level security;
alter table public.contribution_reviews enable row level security;
alter table public.contribution_comments enable row level security;

drop policy if exists "project_contributions_select_member" on public.project_contributions;
create policy "project_contributions_select_member"
  on public.project_contributions for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

drop policy if exists "contribution_files_select_member" on public.contribution_files;
create policy "contribution_files_select_member"
  on public.contribution_files for select to authenticated
  using (
    exists (
      select 1 from public.project_contributions c
       where c.id = contribution_id
         and public.is_project_member(c.project_id, auth.uid())
    )
  );

drop policy if exists "contribution_reviews_select_member" on public.contribution_reviews;
create policy "contribution_reviews_select_member"
  on public.contribution_reviews for select to authenticated
  using (
    exists (
      select 1 from public.project_contributions c
       where c.id = contribution_id
         and public.is_project_member(c.project_id, auth.uid())
    )
  );

drop policy if exists "contribution_comments_select_member" on public.contribution_comments;
create policy "contribution_comments_select_member"
  on public.contribution_comments for select to authenticated
  using (
    exists (
      select 1 from public.project_contributions c
       where c.id = contribution_id
         and public.is_project_member(c.project_id, auth.uid())
    )
  );

grant select on table public.project_contributions to authenticated;
grant select on table public.contribution_files to authenticated;
grant select on table public.contribution_reviews to authenticated;
grant select on table public.contribution_comments to authenticated;

revoke insert, update, delete on table public.project_contributions from authenticated;
revoke insert, update, delete on table public.contribution_files from authenticated;
revoke insert, update, delete on table public.contribution_reviews from authenticated;
revoke insert, update, delete on table public.contribution_comments from authenticated;

revoke all on table public.project_contributions from anon;
revoke all on table public.contribution_files from anon;
revoke all on table public.contribution_reviews from anon;
revoke all on table public.contribution_comments from anon;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.project_contributions to service_role;
    grant select, insert, update, delete on table public.contribution_files to service_role;
    grant select, insert, update, delete on table public.contribution_reviews to service_role;
    grant select, insert, update, delete on table public.contribution_comments to service_role;
  end if;
end;
$$;

-- create_contribution
create or replace function public.create_contribution(
  p_project_id uuid,
  p_title text,
  p_description text default '',
  p_base_version_id uuid default null,
  p_files jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v_role text;
  v_title text := btrim(coalesce(p_title, ''));
  v_file jsonb;
  v_path text;
  v_content text;
  v_language text;
  v_file_id uuid;
  v_base_revision integer;
  v_collaborative boolean;
  v_count integer := 0;
  v_paths text[] := array[]::text[];
  v_contribution_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  if p_project_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if char_length(v_title) < 1 or char_length(v_title) > 160 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  v_role := public.project_role(p_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if p_base_version_id is not null then
    if not exists (select 1 from public.project_versions where id = p_base_version_id and project_id = p_project_id) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
  end if;
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) = 0 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  if jsonb_array_length(p_files) > 500 then
    return jsonb_build_object('status', 'invalid_input');
  end if;

  insert into public.project_contributions (project_id, author_id, title, description, status, base_version_id)
  values (p_project_id, uid, v_title, coalesce(p_description, ''), 'draft', p_base_version_id)
  returning id into v_contribution_id;

  for v_file in select * from jsonb_array_elements(p_files) loop
    v_path := btrim(coalesce(v_file ->> 'path', ''));
    if not public.is_valid_file_path(v_path) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    if v_path = any(v_paths) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    v_paths := array_append(v_paths, v_path);
    v_content := coalesce(v_file ->> 'content', '');
    if octet_length(v_content) > 524288 then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    v_language := coalesce(nullif(v_file ->> 'language', ''), public.file_language_for_path(v_path));
    begin
      v_file_id := nullif(v_file ->> 'base_file_id', '')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('status', 'invalid_input');
    end;
    if v_file_id is not null then
      if not exists (select 1 from public.project_files where id = v_file_id and project_id = p_project_id) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
    end if;
    begin
      v_base_revision := nullif(v_file ->> 'base_revision', '')::integer;
    exception when invalid_text_representation then
      return jsonb_build_object('status', 'invalid_input');
    end;
    v_collaborative := coalesce((v_file ->> 'is_collaborative')::boolean, false);
    insert into public.contribution_files (contribution_id, path, language, content, content_sha256, base_file_id, base_revision, is_collaborative)
    values (v_contribution_id, v_path, v_language, v_content, encode(digest(v_content, 'sha256'), 'hex'), v_file_id, v_base_revision, v_collaborative);
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('status', 'ok', 'contribution_id', v_contribution_id, 'file_count', v_count);
end;
$$;

-- update_contribution
create or replace function public.update_contribution(
  p_contribution_id uuid,
  p_title text default null,
  p_description text default null,
  p_files jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
  v_title text;
  v_file jsonb;
  v_path text;
  v_content text;
  v_language text;
  v_file_id uuid;
  v_base_revision integer;
  v_collaborative boolean;
  v_paths text[] := array[]::text[];
  v_count integer := 0;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  if p_contribution_id is null then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  perform pg_advisory_xact_lock(hashtext('contribution:' || p_contribution_id::text));
  select id, project_id, author_id, status into v
    from public.project_contributions where id = p_contribution_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.author_id is distinct from uid and v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if p_files is not null then
    if v.status not in ('draft', 'changes_requested') then
      return jsonb_build_object('status', 'not_allowed');
    end if;
  else
    if v.status not in ('draft', 'changes_requested', 'approved') then
      return jsonb_build_object('status', 'not_allowed');
    end if;
  end if;

  v_title := v.title;
  if p_title is not null then
    v_title := btrim(p_title);
    if char_length(v_title) < 1 or char_length(v_title) > 160 then
      return jsonb_build_object('status', 'invalid_input');
    end if;
  end if;

  update public.project_contributions
     set title = v_title,
         description = coalesce(p_description, description)
   where id = p_contribution_id;

  if p_files is not null then
    if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) = 0 then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    if jsonb_array_length(p_files) > 500 then
      return jsonb_build_object('status', 'invalid_input');
    end if;
    delete from public.contribution_files where contribution_id = p_contribution_id;
    for v_file in select * from jsonb_array_elements(p_files) loop
      v_path := btrim(coalesce(v_file ->> 'path', ''));
      if not public.is_valid_file_path(v_path) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
      if v_path = any(v_paths) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
      v_paths := array_append(v_paths, v_path);
      v_content := coalesce(v_file ->> 'content', '');
      if octet_length(v_content) > 524288 then
        return jsonb_build_object('status', 'invalid_input');
      end if;
      v_language := coalesce(nullif(v_file ->> 'language', ''), public.file_language_for_path(v_path));
      begin
        v_file_id := nullif(v_file ->> 'base_file_id', '')::uuid;
      exception when invalid_text_representation then
        return jsonb_build_object('status', 'invalid_input');
      end;
      if v_file_id is not null and not exists (select 1 from public.project_files where id = v_file_id and project_id = v.project_id) then
        return jsonb_build_object('status', 'invalid_input');
      end if;
      begin
        v_base_revision := nullif(v_file ->> 'base_revision', '')::integer;
      exception when invalid_text_representation then
        return jsonb_build_object('status', 'invalid_input');
      end;
      v_collaborative := coalesce((v_file ->> 'is_collaborative')::boolean, false);
      insert into public.contribution_files (contribution_id, path, language, content, content_sha256, base_file_id, base_revision, is_collaborative)
      values (p_contribution_id, v_path, v_language, v_content, encode(digest(v_content, 'sha256'), 'hex'), v_file_id, v_base_revision, v_collaborative);
      v_count := v_count + 1;
    end loop;
  end if;

  -- invalidate prior reviews and approval when content changes
  if p_files is not null then
    delete from public.contribution_reviews where contribution_id = p_contribution_id;
    update public.project_contributions
       set status = 'draft',
           reviewed_at = null
     where id = p_contribution_id and status in ('changes_requested', 'approved');
  end if;

  return jsonb_build_object('status', 'ok', 'file_count', v_count);
end;
$$;

-- submit_contribution
create or replace function public.submit_contribution(p_contribution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  perform pg_advisory_xact_lock(hashtext('contribution:' || p_contribution_id::text));
  select id, project_id, author_id, status into v from public.project_contributions where id = p_contribution_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.author_id is distinct from uid and v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.status not in ('draft', 'changes_requested') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if not exists (select 1 from public.contribution_files where contribution_id = p_contribution_id) then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  update public.project_contributions
     set status = 'open', submitted_at = now(), updated_at = now()
   where id = p_contribution_id;
  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v.project_id, uid, 'contribution_submitted', 'contribution', p_contribution_id, jsonb_build_object('title', (select title from public.project_contributions where id = p_contribution_id)));
  return jsonb_build_object('status', 'ok');
end;
$$;

-- review_contribution
create or replace function public.review_contribution(
  p_contribution_id uuid,
  p_decision text,
  p_body text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
  v_event text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  if p_decision not in ('approved', 'changes_requested') then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  perform pg_advisory_xact_lock(hashtext('contribution:' || p_contribution_id::text));
  select id, project_id, author_id, status into v from public.project_contributions where id = p_contribution_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v.author_id = uid then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role in ('viewer') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.status not in ('open', 'changes_requested', 'approved') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  insert into public.contribution_reviews (contribution_id, reviewer_id, decision, body)
  values (p_contribution_id, uid, p_decision, coalesce(p_body, ''));
  update public.project_contributions
     set status = case when p_decision = 'approved' then 'approved' else 'changes_requested' end,
         reviewed_at = now(), updated_at = now()
   where id = p_contribution_id;
  v_event := case when p_decision = 'approved' then 'contribution_approved' else 'contribution_changes_requested' end;
  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v.project_id, uid, v_event, 'contribution', p_contribution_id, jsonb_build_object('decision', p_decision));
  return jsonb_build_object('status', 'ok');
end;
$$;

-- close_contribution
create or replace function public.close_contribution(p_contribution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  perform pg_advisory_xact_lock(hashtext('contribution:' || p_contribution_id::text));
  select id, project_id, author_id, status into v from public.project_contributions where id = p_contribution_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.author_id is distinct from uid and v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.status = 'accepted' then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  update public.project_contributions
     set status = 'closed', closed_at = now(), closed_by = uid, updated_at = now()
   where id = p_contribution_id;
  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v.project_id, uid, 'contribution_closed', 'contribution', p_contribution_id, '{}'::jsonb);
  return jsonb_build_object('status', 'ok');
end;
$$;

-- accept_contribution
create or replace function public.accept_contribution(p_contribution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
  v_project_id uuid;
  v_safety_version_id uuid;
  v_applied integer := 0;
  v_deleted integer := 0;
  v_added integer := 0;
  v_cf record;
  v_existing record;
  v_file_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  perform pg_advisory_xact_lock(hashtext('contribution:' || p_contribution_id::text));
  select id, project_id, status, title, base_version_id into v from public.project_contributions where id = p_contribution_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_project_id := v.project_id;
  v_role := public.project_role(v_project_id, uid);
  if v_role is null or v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.status = 'accepted' then
    return jsonb_build_object('status', 'already_accepted');
  end if;
  if v.status <> 'approved' then
    return jsonb_build_object('status', 'not_allowed');
  end if;

  -- conflict checks
  for v_cf in select * from public.contribution_files where contribution_id = p_contribution_id loop
    if v_cf.base_file_id is not null then
      if not exists (
        select 1 from public.project_files
         where id = v_cf.base_file_id and project_id = v_project_id and revision = v_cf.base_revision
      ) then
        return jsonb_build_object('status', 'conflict');
      end if;
    else
      if exists (select 1 from public.project_files where project_id = v_project_id and path = v_cf.path) then
        return jsonb_build_object('status', 'conflict');
      end if;
    end if;
  end loop;

  -- reject if the project changed outside the contribution's tracked files
  if v.base_version_id is not null then
    if exists (
      select 1
        from public.project_files pf
       where pf.project_id = v_project_id
         and pf.path not in (select path from public.contribution_files where contribution_id = p_contribution_id)
         and (
           not exists (
             select 1 from public.project_version_files pvf
              where pvf.version_id = v.base_version_id and pvf.path = pf.path
           )
           or exists (
             select 1 from public.project_version_files pvf
              where pvf.version_id = v.base_version_id
                and pvf.path = pf.path
                and pvf.content_sha256 is distinct from encode(digest(pf.content, 'sha256'), 'hex')
           )
         )
    ) then
      return jsonb_build_object('status', 'conflict');
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('restore:' || v_project_id::text));

  -- safety checkpoint
  insert into public.project_versions (project_id, version_type, title, description, created_by, scope, target_file_id, parent_version_id, restored_from_version_id, created_at)
  values (v_project_id, 'checkpoint', null, 'Safety checkpoint before contribution acceptance', uid, 'project', null, null, null, now())
  returning id into v_safety_version_id;

  insert into public.project_version_files (version_id, file_id, path, language, content, content_sha256, byte_size, is_collaborative, collaborative_snapshot_id)
  select v_safety_version_id, pf.id, pf.path, pf.language, pf.content,
         encode(digest(pf.content, 'sha256'), 'hex'), octet_length(pf.content),
         exists (select 1 from public.collaborative_documents cd where cd.file_id = pf.id),
         (select cd.current_snapshot_id from public.collaborative_documents cd where cd.file_id = pf.id)
    from public.project_files pf
   where pf.project_id = v_project_id;

  -- apply changes
  for v_cf in select * from public.contribution_files where contribution_id = p_contribution_id loop
    perform public.ensure_parent_folders(v_project_id, v_cf.path);
    select id into v_existing from public.project_files where project_id = v_project_id and path = v_cf.path;
    if found then
      update public.project_files
         set content = v_cf.content,
             language = v_cf.language,
             revision = revision + 1
       where id = v_existing.id;
      v_file_id := v_existing.id;
    else
      insert into public.project_files (project_id, path, language, content, revision)
      values (v_project_id, v_cf.path, v_cf.language, v_cf.content, 1)
      returning id into v_file_id;
      v_added := v_added + 1;
    end if;
    v_applied := v_applied + 1;
    delete from public.collaborative_documents where file_id = v_file_id;
  end loop;

  -- delete files removed by the contribution (only those known at the base version)
  for v_existing in
    select id, path from public.project_files
     where project_id = v_project_id
       and path not in (select path from public.contribution_files where contribution_id = p_contribution_id)
       and v.base_version_id is not null
       and exists (
            select 1 from public.project_version_files pvf
             where pvf.version_id = v.base_version_id and pvf.path = public.project_files.path
       )
  loop
    delete from public.collaborative_documents where file_id = v_existing.id;
    delete from public.project_files where id = v_existing.id;
    v_deleted := v_deleted + 1;
  end loop;

  update public.project_contributions
     set status = 'accepted', accepted_by = uid, accepted_at = now(), updated_at = now()
   where id = p_contribution_id;

  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v_project_id, uid, 'contribution_accepted', 'contribution', p_contribution_id, jsonb_build_object('title', v.title));

  return jsonb_build_object(
    'status', 'ok',
    'safety_version_id', v_safety_version_id,
    'applied', v_applied,
    'added', v_added,
    'deleted', v_deleted
  );
end;
$$;

-- add_contribution_comment
create or replace function public.add_contribution_comment(
  p_contribution_id uuid,
  p_body text,
  p_file_path text default null,
  p_line_number integer default null,
  p_parent_comment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
  v_body text := btrim(coalesce(p_body, ''));
  v_comment_id uuid;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  if char_length(v_body) < 1 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  select id, project_id into v from public.project_contributions where id = p_contribution_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role = 'viewer' then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if p_parent_comment_id is not null then
    if not exists (select 1 from public.contribution_comments where id = p_parent_comment_id and contribution_id = p_contribution_id) then
      return jsonb_build_object('status', 'invalid_input');
    end if;
  end if;
  if p_line_number is not null and p_line_number < 1 then
    return jsonb_build_object('status', 'invalid_input');
  end if;
  insert into public.contribution_comments (contribution_id, author_id, parent_comment_id, file_path, line_number, body)
  values (p_contribution_id, uid, p_parent_comment_id, nullif(btrim(coalesce(p_file_path, '')), ''), p_line_number, v_body)
  returning id into v_comment_id;
  insert into public.project_activity (project_id, actor_id, event_type, entity_type, entity_id, metadata)
  values (v.project_id, uid, 'contribution_commented', 'contribution', p_contribution_id, jsonb_build_object('comment_id', v_comment_id));
  return jsonb_build_object('status', 'ok', 'comment_id', v_comment_id);
end;
$$;

-- resolve_contribution_comment
create or replace function public.resolve_contribution_comment(p_comment_id uuid, p_resolved boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  v record;
  v_role text;
begin
  if uid is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  select cc.id, cc.contribution_id, cc.author_id, pc.project_id
    into v
    from public.contribution_comments cc
    join public.project_contributions pc on pc.id = cc.contribution_id
   where cc.id = p_comment_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  v_role := public.project_role(v.project_id, uid);
  if v_role is null or v_role = 'viewer' then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if v.author_id is distinct from uid and v_role not in ('owner', 'admin') then
    return jsonb_build_object('status', 'not_allowed');
  end if;
  if p_resolved then
    update public.contribution_comments
       set resolved_at = now(), resolved_by = uid
     where id = p_comment_id;
  else
    update public.contribution_comments
       set resolved_at = null, resolved_by = null
     where id = p_comment_id;
  end if;
  return jsonb_build_object('status', 'ok');
end;
$$;

-- grants
revoke all on function public.create_contribution(uuid, text, text, uuid, jsonb) from public;
revoke all on function public.create_contribution(uuid, text, text, uuid, jsonb) from anon;
grant execute on function public.create_contribution(uuid, text, text, uuid, jsonb) to authenticated;

revoke all on function public.update_contribution(uuid, text, text, jsonb) from public;
revoke all on function public.update_contribution(uuid, text, text, jsonb) from anon;
grant execute on function public.update_contribution(uuid, text, text, jsonb) to authenticated;

revoke all on function public.submit_contribution(uuid) from public;
revoke all on function public.submit_contribution(uuid) from anon;
grant execute on function public.submit_contribution(uuid) to authenticated;

revoke all on function public.review_contribution(uuid, text, text) from public;
revoke all on function public.review_contribution(uuid, text, text) from anon;
grant execute on function public.review_contribution(uuid, text, text) to authenticated;

revoke all on function public.close_contribution(uuid) from public;
revoke all on function public.close_contribution(uuid) from anon;
grant execute on function public.close_contribution(uuid) to authenticated;

revoke all on function public.accept_contribution(uuid) from public;
revoke all on function public.accept_contribution(uuid) from anon;
grant execute on function public.accept_contribution(uuid) to authenticated;

revoke all on function public.add_contribution_comment(uuid, text, text, integer, uuid) from public;
revoke all on function public.add_contribution_comment(uuid, text, text, integer, uuid) from anon;
grant execute on function public.add_contribution_comment(uuid, text, text, integer, uuid) to authenticated;

revoke all on function public.resolve_contribution_comment(uuid, boolean) from public;
revoke all on function public.resolve_contribution_comment(uuid, boolean) from anon;
grant execute on function public.resolve_contribution_comment(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
