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
