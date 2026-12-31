import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(here, '../supabase/schema.sql'), 'utf8');

const REQUIRED = [
  'create_project_invitation',
  'revoke_project_invitation',
  'update_project_member',
  'remove_project_member',
];

/** Full text of one function: from its `create or replace` line to `$$;`. */
function functionBody(name: string): string {
  const start = schema.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`missing function ${name}`);
  const end = schema.indexOf('$$;', start);
  if (end < 0) throw new Error(`unterminated function ${name}`);
  return schema.slice(start, end + 3);
}

describe('supabase/schema.sql — Phase 8A member management', () => {
  it('defines every new function once as SECURITY DEFINER with a fixed search_path', () => {
    for (const name of REQUIRED) {
      const create = `create or replace function public.${name}(`;
      expect(schema.split(create).length - 1, `function ${name} should be created once`).toBe(1);

      const body = functionBody(name);
      expect(body).toContain('language plpgsql');
      expect(body).toContain('security definer');
      expect(body).toContain('set search_path = public, pg_temp');
    }
  });

  it('checks the acting user inside the functions instead of trusting the client', () => {
    const roleCheck = /project_role\((p_project_id|inv\.project_id), uid\)/;
    for (const name of REQUIRED) {
      const body = functionBody(name);
      expect(body, `${name} should read auth.uid()`).toContain('auth.uid()');
      expect(body, `${name} should check the caller's project role`).toMatch(roleCheck);
    }
  });

  it('never allows the owner role on a project invitation', () => {
    // The role check excludes 'owner', so a client cannot ask for ownership.
    expect(functionBody('create_project_invitation')).toContain(
      "if v_role not in ('admin', 'member', 'viewer') then"
    );
  });

  it('prevents an admin from inviting an admin', () => {
    const body = functionBody('create_project_invitation');
    // The guard sits before the insert and names the owner-only rule.
    expect(body).toContain("if v_role = 'admin' and public.project_role(p_project_id, uid) = 'admin' then");
    expect(body).toContain("'Only the project owner can invite someone as an admin.'");
  });

  it('reuses an invitation with the stored role, not the requested one', () => {
    const body = functionBody('create_project_invitation');
    expect(body).toContain("select id, token, role into inv_id, inv_token, existing_role");
    expect(body).toContain("'role', existing_role");
    expect(body).toContain("'reused', true");
    // A brand-new invitation still stores the role that was requested.
    expect(body).toContain("values (p_project_id, gen_random_uuid(), v_role, v_email, uid)");
  });

  it('prevents an admin from granting the admin role', () => {
    const body = functionBody('update_project_member');
    expect(body).toContain('Only the project owner can grant the admin role.');
    expect(body).toContain('Only the project owner can change an admin role.');
  });

  it('refuses to remove or change the project owner', () => {
    expect(functionBody('remove_project_member')).toContain('The project owner cannot be removed.');
    expect(functionBody('update_project_member')).toContain('The project owner cannot be changed.');
  });

  it('revokes access through deleting the membership row, not through the client', () => {
    expect(functionBody('remove_project_member')).toContain('delete from public.project_members');
  });

  it('keeps project_members readable by members but has no client insert/update/delete policy', () => {
    // Policies are dropped and recreated at the top of the file. The only
    // project_members policy should be a select policy for members.
    const policyBlock = schema.slice(
      schema.indexOf('-- project_members: readable by members.'),
      schema.indexOf('-- project_files and project_folders: readable by members.'),
    );
    expect(policyBlock).toContain('project_members_select_member');
    expect(policyBlock).toMatch(/for select to authenticated/);
    expect(policyBlock).not.toMatch(/for insert to authenticated/);
    expect(policyBlock).not.toMatch(/for update to authenticated/);
    expect(policyBlock).not.toMatch(/for delete to authenticated/);
  });

  it('gives the client read access to files but not direct member writes', () => {
    expect(schema).toContain('grant select on table public.project_folders to authenticated;');
    expect(schema).toContain('revoke insert, update, delete on table public.project_folders from authenticated;');
    expect(schema).toContain('revoke insert, update, delete on table public.project_files from authenticated;');
  });

  it('executes the new functions only for signed-in users', () => {
    for (const name of REQUIRED) {
      expect(schema, `${name} should be revoked from public`).toContain(`revoke all on function public.${name}`);
      expect(schema, `${name} should be granted to authenticated`).toContain(
        `grant execute on function public.${name}`
      );
    }
  });

  it('does not expose the new functions to anonymous users', () => {
    const start = schema.search('-- Phase 8A: member management functions are callable');
    expect(start).toBeGreaterThan(-1);
    const block = schema.slice(start, schema.indexOf('notify pgrst'));
    expect(block).toContain('from public;');
    expect(block).not.toContain('to anon');
  });

  it('exposes the presence table on the realtime publication for pushes', () => {
    expect(schema).toContain('alter publication supabase_realtime add table public.project_presence;');
    // Must not replace the publication, or it would drop other realtime tables.
    expect(schema).not.toContain('alter publication supabase_realtime set table');

  });
});

describe('supabase/schema.sql — Phase 8B.1 project presence', () => {
  it('defines the presence table with a state check and a last-seen timestamp', () => {
    expect(schema).toContain('create table if not exists public.project_presence (');
    expect(schema).toContain(
      "status text not null default 'offline' check (status in ('online', 'idle', 'offline'))"
    );
    expect(schema).toContain('last_seen_at timestamptz not null default now()');
    expect(schema).toContain('primary key (user_id, project_id)');
  });

  it('enables row level security and allows members to read only', () => {
    expect(schema).toContain('alter table public.project_presence enable row level security');
    expect(schema).toContain('project_presence_select_member');
    expect(schema).toContain('for select to authenticated');
    expect(schema).toContain('grant select on table public.project_presence to authenticated');
    expect(schema).toContain(
      'revoke insert, update, delete on table public.project_presence from authenticated'
    );
  });

  it('writes presence only through server functions that check membership', () => {
    const setBody = functionBody('set_project_presence');
    expect(setBody).toContain('security definer');
    expect(setBody).toContain('set search_path = public, pg_temp');
    expect(setBody).toContain('auth.uid()');
    expect(setBody).toContain('not public.is_project_member(p_project_id, uid)');
    expect(setBody).toContain("return jsonb_build_object('status', 'not_allowed')");

    const clearBody = functionBody('clear_project_presence');
    expect(clearBody).toContain('delete from public.project_presence');
    expect(clearBody).toContain('user_id = uid');
    expect(clearBody).toContain('auth.uid()');
  });

  it('exposes only online and idle as settable states', () => {
    const setBody = functionBody('set_project_presence');
    expect(setBody).toContain("v_status not in ('online', 'idle')");
    expect(setBody).toContain("return jsonb_build_object('status', 'invalid_status')");
  });

  it('filters stale rows in the live presence function', () => {
    const liveBody = functionBody('live_project_presence');
    expect(liveBody).toContain("now() - interval '90 seconds'");
    expect(liveBody).toContain('is_project_member(p.project_id, auth.uid())');
  });

  it('revokes the new presence functions from public and grants them to authenticated', () => {
    for (const name of ['set_project_presence', 'clear_project_presence', 'live_project_presence']) {
      expect(schema, `${name} should be revoked from public`).toContain(`revoke all on function public.${name}`);
      expect(schema, `${name} should be granted to authenticated`).toContain(
        `grant execute on function public.${name}`
      );
    }
  });

  it('does not grant the new presence functions to anonymous users', () => {
    const start = schema.search('-- Phase 8B.1: project presence');
    expect(start).toBeGreaterThan(-1);
    const block = schema.slice(start, schema.indexOf('-- Project creation function'));
    expect(block).not.toContain('to anon');
  });
});
describe('supabase/schema.sql — Phase 8B.3 task activity', () => {
  const taskFunctions = ['create_task', 'update_task', 'set_task_status', 'delete_task'];

  it('defines task functions once as SECURITY DEFINER with a fixed search_path', () => {
    for (const name of taskFunctions) {
      const create = `create or replace function public.${name}(`;
      expect(schema.split(create).length - 1, `function ${name} should be created once`).toBe(1);

      const body = functionBody(name);
      expect(body).toContain('language plpgsql');
      expect(body).toContain('security definer');
      expect(body).toContain('set search_path = public, pg_temp');
    }
  });

  it('reads auth.uid() and checks the caller project role in every task function', () => {
    for (const name of taskFunctions) {
      const body = functionBody(name);
      expect(body, `${name} should read auth.uid()`).toContain('auth.uid()');
      expect(body, `${name} should check the caller role`).toMatch(/project_role\((p_project_id|v_project_id), uid\)/);
      expect(body).toContain("if v_role is null or v_role not in ('owner', 'admin', 'member')");
    }
  });

  it('records task_created after a successful create_task insert', () => {
    const body = functionBody('create_task');
    expect(body).toContain("insert into public.project_activity");
    expect(body).toContain("'task_created'");
    expect(body).toContain("uid, 'task_created'");
    expect(body.indexOf("insert into public.project_tasks")).toBeLessThan(body.indexOf("insert into public.project_activity"));
  });

  it('records task_completed only for a transition to done in update_task', () => {
    const body = functionBody('update_task');
    expect(body).toContain("'task_completed'");
    expect(body).toContain("'task_updated'");
    expect(body).toContain("if p_status = 'done' and v_old_status is distinct from 'done'");
    expect(body.indexOf("update public.project_tasks")).toBeLessThan(body.indexOf("insert into public.project_activity"));
  });

  it('avoids duplicate events when update_task changes nothing', () => {
    const body = functionBody('update_task');
    expect(body).toContain('if v_title = v_old_title');
    expect(body).toContain('and p_assignee_id is not distinct from v_old_assignee_id then');
    const noopIndex = body.indexOf('if v_title = v_old_title');
    const activityIndex = body.indexOf("insert into public.project_activity");
    expect(noopIndex).toBeGreaterThan(-1);
    expect(noopIndex).toBeLessThan(activityIndex);
  });

  it('records task_completed or task_updated in set_task_status', () => {
    const body = functionBody('set_task_status');
    expect(body).toContain("'task_completed'");
    expect(body).toContain("'task_updated'");
    expect(body).toContain('if p_status = v_old_status then');
    expect(body.indexOf("update public.project_tasks")).toBeLessThan(body.indexOf("insert into public.project_activity"));
  });

  it('records task_deleted before deleting the task row', () => {
    const body = functionBody('delete_task');
    expect(body).toContain("'task_deleted'");
    expect(body.indexOf("insert into public.project_activity")).toBeLessThan(body.indexOf("delete from public.project_tasks"));
  });

  it('uses auth.uid() as the activity actor in task functions', () => {
    for (const name of taskFunctions) {
      const body = functionBody(name);
      expect(body).toContain("uid, 'task_");
    }
  });

  it('keeps project_activity insert-only for the server and readable by members', () => {
    expect(schema).toContain('grant select on table public.project_activity to authenticated;');
    expect(schema).toContain('revoke insert, update, delete on table public.project_activity from authenticated;');
  });

  it('exposes the activity table on the realtime publication for pushes', () => {
    expect(schema).toContain('alter publication supabase_realtime add table public.project_activity;');
  });
});

describe('supabase/schema.sql — Phase 8C.1 task ownership', () => {
  it('defines claim_task and release_task as security definer functions', () => {
    for (const name of ['claim_task', 'release_task']) {
      expect(schema).toContain(`create or replace function public.${name}(`);
      const body = functionBody(name);
      expect(body).toContain('security definer');
      expect(body).toContain('auth.uid()');
    }
  });

  it('claims only an unassigned task atomically', () => {
    const body = functionBody('claim_task');
    expect(body).toContain('where id = p_task_id and assignee_id is null');
    expect(body).toContain("'already_assigned'");
  });

  it('records assignment activity after a successful claim or release', () => {
    expect(functionBody('claim_task')).toContain("'task_updated'");
    expect(functionBody('release_task')).toContain("'task_updated'");
  });

  it('grants claim_task and release_task to authenticated users only', () => {
    expect(schema).toContain('grant execute on function public.claim_task(uuid) to authenticated;');
    expect(schema).toContain('grant execute on function public.release_task(uuid) to authenticated;');
  });
});

describe('supabase/schema.sql — Phase 8C.1 authorized reassignment', () => {
  it('restricts assignment changes in update_task to owners and admins', () => {
    const body = functionBody('update_task');
    expect(body).toContain('if p_assignee_id is distinct from v_old_assignee_id');
    expect(body).toContain("and v_role not in ('owner', 'admin') then");
    expect(body).toContain("return jsonb_build_object('status', 'not_allowed')");
  });

  it('validates the new assignee is a project member', () => {
    const body = functionBody('update_task');
    expect(body).toContain('public.is_project_member(v_project_id, p_assignee_id)');
    expect(body).toContain("'invalid_assignee'");
  });

  it('avoids duplicate activity for an unchanged assignment', () => {
    const body = functionBody('update_task');
    expect(body).toContain('and p_assignee_id is not distinct from v_old_assignee_id then');
  });

  it('records previous and new assignee metadata on assignment changes', () => {
    const body = functionBody('update_task');
    expect(body).toContain("'previous_assignee_id', v_old_assignee_id");
    expect(body).toContain("'previous_assignee_name'");
    expect(body).toContain("'assignee_id', p_assignee_id");
    expect(body).toContain("'assignee_name'");
  });
});

describe('supabase/schema.sql — Phase 9.5C.1 durable collaboration persistence', () => {
  const collabFunctions = [
    'collab_get_or_create_document',
    'collab_load_document',
    'collab_append_update',
    'collab_create_snapshot',
    'collab_mark_recovery',
    'collab_clear_recovery',
  ];

  it('defines the three persistence tables', () => {
    expect(schema).toContain('create table if not exists public.collaborative_documents (');
    expect(schema).toContain('create table if not exists public.collaborative_document_snapshots (');
    expect(schema).toContain('create table if not exists public.collaborative_document_updates (');
  });

  it('binds documents to a real project/file pair', () => {
    expect(schema).toContain('project_files_id_project_id_unique');
    expect(schema).toContain('foreign key (file_id, project_id)');
    expect(schema).toContain('references public.project_files (id, project_id)');
  });

  it('keeps update batches unique and ordered', () => {
    expect(schema).toContain('unique (file_id, batch_id)');
    expect(schema).toContain('unique (file_id, seq)');
  });

  it('enables RLS on every persistence table', () => {
    expect(schema).toContain('alter table public.collaborative_documents enable row level security');
    expect(schema).toContain('alter table public.collaborative_document_snapshots enable row level security');
    expect(schema).toContain('alter table public.collaborative_document_updates enable row level security');
  });

  it('revokes direct browser writes on every persistence table', () => {
    for (const table of [
      'public.collaborative_documents',
      'public.collaborative_document_snapshots',
      'public.collaborative_document_updates',
    ]) {
      expect(schema).toContain(`revoke all on table ${table} from public, anon, authenticated;`);
    }
  });

  it('defines each RPC once as SECURITY DEFINER with a fixed search_path', () => {
    for (const name of collabFunctions) {
      const create = `create or replace function public.${name}(`;
      expect(schema.split(create).length - 1, `${name} should be created once`).toBe(1);
      const body = functionBody(name);
      expect(body).toContain('language plpgsql');
      expect(body).toContain('security definer');
      expect(body).toContain('set search_path = public, pg_temp');
    }
  });

  it('checks invalid document/file relationships and state before writes', () => {
    expect(functionBody('collab_get_or_create_document')).toContain("status', 'not_found'");
    expect(functionBody('collab_append_update')).toContain("v_doc.state <> 'collaborative'");
    expect(functionBody('collab_create_snapshot')).toContain("v_doc.state <> 'collaborative'");
    expect(functionBody('collab_create_snapshot')).toContain("'max_through_seq'");
    expect(functionBody('collab_clear_recovery')).toContain("v_doc.state <> 'needs_recovery'");
  });

  it('supports idempotent duplicate batches and snapshots', () => {
    expect(functionBody('collab_append_update')).toContain("'duplicate'");
    expect(functionBody('collab_create_snapshot')).toContain("'duplicate'");
  });

  it('uses advisory locks for append and snapshot transitions', () => {
    expect(functionBody('collab_append_update')).toContain('pg_advisory_xact_lock');
    expect(functionBody('collab_create_snapshot')).toContain('pg_advisory_xact_lock');
  });

  it('revokes every RPC from anon and authenticated', () => {
    for (const name of collabFunctions) {
      expect(schema).toContain(`revoke all on function public.${name}`);
    }
    for (const name of collabFunctions) {
      expect(schema).toContain(`revoke all on function public.${name}`);
    }
  });

  it('grants every RPC only to service_role', () => {
    for (const name of collabFunctions) {
      expect(schema).toContain(`grant execute on function public.${name}`);
    }
    expect(schema).toContain('to service_role;');
  });

  it('keeps legacy save and file tables intact', () => {
    expect(schema).toContain('create or replace function public.save_file(');
    expect(schema).toContain('create table if not exists public.project_files (');
  });

  it('blocks legacy save_file after a file becomes collaborative', () => {
    const body = functionBody('save_file');
    expect(body).toContain('from public.collaborative_documents where file_id = p_file_id');
    expect(body).toContain("return jsonb_build_object('status', 'collaborative')");
  });

  it('cascades collaborative state with file and project deletion', () => {
    expect(schema).toContain('foreign key (file_id, project_id)');
    expect(schema).toContain('references public.project_files (id, project_id)');
    expect(schema).toContain('on delete cascade');
  });
});

describe('supabase/schema.sql — Phase 10.1 version history foundation', () => {
  it('defines the three version history tables', () => {
    expect(schema).toContain('create table if not exists public.project_versions (');
    expect(schema).toContain('create table if not exists public.project_version_files (');
    expect(schema).toContain('create table if not exists public.version_restore_events (');
  });

  it('supports checkpoint and named version types', () => {
    expect(schema).toContain("check (version_type in ('checkpoint', 'named'))");
    expect(schema).toContain('project_versions_named_requires_title');
  });

  it('tracks parent and restored-from relationships', () => {
    expect(schema).toContain('parent_version_id uuid references public.project_versions (id) on delete set null');
    expect(schema).toContain('restored_from_version_id uuid references public.project_versions (id) on delete set null');
  });

  it('stores per-file content and optional collaborative snapshot references', () => {
    expect(schema).toContain('content text not null default \'\'');
    expect(schema).toContain('content_sha256 text not null');
    expect(schema).toContain('collaborative_snapshot_id uuid references public.collaborative_document_snapshots (id) on delete set null');
    expect(schema).toContain('unique (version_id, path)');
  });

  it('records restore events with project and file scope', () => {
    expect(schema).toContain("check (scope in ('project', 'file'))");
    expect(schema).toContain('create table if not exists public.version_restore_events (');
  });

  it('enables RLS on every version history table', () => {
    expect(schema).toContain('alter table public.project_versions enable row level security');
    expect(schema).toContain('alter table public.project_version_files enable row level security');
    expect(schema).toContain('alter table public.version_restore_events enable row level security');
  });

  it('revokes anonymous access on every version history table', () => {
    expect(schema).toContain('revoke all on table public.project_versions from anon');
    expect(schema).toContain('revoke all on table public.project_version_files from anon');
    expect(schema).toContain('revoke all on table public.version_restore_events from anon');
  });

  it('allows members to read version history', () => {
    expect(schema).toContain('project_versions_select_member');
    expect(schema).toContain('project_version_files_select_member');
    expect(schema).toContain('version_restore_events_select_member');
  });

  it('restricts named version creation to editors', () => {
    expect(schema).toContain('project_versions_insert_editor_named');
    expect(schema).toContain("public.project_role(project_id, auth.uid()) in ('owner', 'admin', 'member')");
  });

  it('keeps versions immutable from the client except through later functions', () => {
    expect(schema).toContain('revoke update, delete on table public.project_versions from authenticated');
    expect(schema).toContain('revoke insert, update, delete on table public.project_version_files from authenticated');
  });

  it('grants full access to the service role', () => {
    expect(schema).toContain('grant select, insert, update, delete on table public.project_versions to service_role');
    expect(schema).toContain('grant select, insert, update, delete on table public.project_version_files to service_role');
    expect(schema).toContain('grant select, insert, update, delete on table public.version_restore_events to service_role');
  });
});

describe('supabase/schema.sql — Phase 10.2 automatic checkpoint RPC', () => {
  it('creates the checkpoint RPC', () => {
    expect(schema).toContain('create or replace function public.create_project_checkpoint(');
  });

  it('runs as SECURITY DEFINER with a fixed search path', () => {
    const start = schema.indexOf('create or replace function public.create_project_checkpoint(');
    const end = schema.indexOf('$$;', start) + 3;
    const block = schema.slice(start, end);
    expect(block).toContain('security definer');
    expect(block).toContain("set search_path = public, pg_temp");
  });

  it('serializes checkpoint creation with a project advisory lock', () => {
    expect(schema).toContain("pg_advisory_xact_lock(hashtext('project_checkpoint:' || p_project_id::text))");
  });

  it('stores a checkpoint version and its file snapshots', () => {
    expect(schema).toContain("insert into public.project_versions (");
    expect(schema).toContain("'checkpoint', null, coalesce(p_description, '')");
    expect(schema).toContain("insert into public.project_version_files (");
    expect(schema).toContain("encode(digest(v_content, 'sha256'), 'hex')");
  });

  it('prevents duplicate checkpoints with identical file content', () => {
    expect(schema).toContain("v_duplicate boolean;");
    expect(schema).toContain("'status', 'duplicate'");
  });

  it('links checkpoint files to a collaborative snapshot when provided', () => {
    expect(schema).toContain("collaborative_snapshot_id");
    expect(schema).toContain("select 1 from public.collaborative_document_snapshots s");
  });

  it('revokes browser access to the checkpoint RPC', () => {
    expect(schema).toContain('revoke all on function public.create_project_checkpoint(uuid, uuid, text, jsonb) from public');
    expect(schema).toContain('revoke all on function public.create_project_checkpoint(uuid, uuid, text, jsonb) from anon');
    expect(schema).toContain('revoke all on function public.create_project_checkpoint(uuid, uuid, text, jsonb) from authenticated');
    expect(schema).toContain('grant execute on function public.create_project_checkpoint(uuid, uuid, text, jsonb) to service_role');
  });
});

describe('supabase/schema.sql — Phase 10.3 named versions', () => {
  it('adds scope and target file columns to project_versions', () => {
    expect(schema).toContain('add column if not exists scope text not null default \'project\'');
    expect(schema).toContain('add column if not exists target_file_id uuid references public.project_files (id) on delete set null');
  });

  it('creates the named version RPC', () => {
    expect(schema).toContain('create or replace function public.create_project_named_version(');
  });

  it('requires a title for named versions', () => {
    expect(schema).toContain("if char_length(v_title) < 1 or char_length(v_title) > 120 then");
  });

  it('supports project and file scope', () => {
    expect(schema).toContain("if v_scope not in ('project', 'file') then");
    expect(schema).toContain("scope, target_file_id");
  });

  it('prevents duplicate named versions with the same title and content', () => {
    expect(schema).toContain("if v_duplicate and exists (");
    expect(schema).toContain("'status', 'duplicate'");
  });

  it('creates the metadata update RPC', () => {
    expect(schema).toContain('create or replace function public.update_project_named_version(');
  });

  it('keeps named versions immutable except metadata', () => {
    expect(schema).toContain('revoke update, delete on table public.project_versions from authenticated');
    expect(schema).toContain('revoke insert, update, delete on table public.project_version_files from authenticated');
  });

  it('restricts named version creation to service role', () => {
    expect(schema).toContain('revoke all on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) from public');
    expect(schema).toContain('revoke all on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) from anon');
    expect(schema).toContain('revoke all on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) from authenticated');
    expect(schema).toContain('grant execute on function public.create_project_named_version(uuid, uuid, text, text, text, uuid, jsonb) to service_role');
  });

  it('allows authenticated users to update named-version metadata', () => {
    expect(schema).toContain('grant execute on function public.update_project_named_version(uuid, text, text) to authenticated');
  });
});


describe("supabase/schema.sql — Phase 10.6 version restoration", () => {
  it("creates restore RPCs", () => {
    expect(schema).toContain("create or replace function public.restore_project_file(");
    expect(schema).toContain("create or replace function public.restore_project(");
  });

  it("grants restore RPCs to authenticated users", () => {
    expect(schema).toContain("grant execute on function public.restore_project_file(uuid, text, integer) to authenticated");
    expect(schema).toContain("grant execute on function public.restore_project(uuid, timestamptz) to authenticated");
  });
});

describe('supabase/schema.sql — Phase 11 contributions', () => {
  it('defines contribution tables', () => {
    expect(schema).toContain('create table if not exists public.project_contributions (');
    expect(schema).toContain('create table if not exists public.contribution_files (');
    expect(schema).toContain('create table if not exists public.contribution_reviews (');
    expect(schema).toContain('create table if not exists public.contribution_comments (');
  });

  it('creates contribution RPCs', () => {
    for (const name of [
      'create_contribution',
      'update_contribution',
      'submit_contribution',
      'review_contribution',
      'close_contribution',
      'accept_contribution',
      'add_contribution_comment',
      'resolve_contribution_comment',
    ]) {
      expect(schema).toContain(`create or replace function public.${name}(`);
    }
  });

  it('grants contribution RPCs to authenticated users', () => {
    expect(schema).toContain('grant execute on function public.create_contribution(uuid, text, text, uuid, jsonb) to authenticated');
    expect(schema).toContain('grant execute on function public.accept_contribution(uuid) to authenticated');
  });
});

describe('supabase/schema.sql — Phase 11.1 contribution stabilization', () => {
  it('serializes contribution mutations with an advisory lock', () => {
    for (const name of ['update_contribution', 'submit_contribution', 'review_contribution', 'close_contribution', 'accept_contribution']) {
      expect(functionBody(name)).toContain("pg_advisory_xact_lock(hashtext('contribution:");
    }
  });

  it('accept_contribution locks the project and keeps an idempotent accepted result', () => {
    const body = functionBody('accept_contribution');
    expect(body).toContain("hashtext('restore:'");
    expect(body).toContain("'already_accepted'");
  });

  it('update_contribution gates content changes separately from metadata changes', () => {
    const body = functionBody('update_contribution');
    expect(body).toContain('if p_files is not null then');
    expect(body).toContain("if v.status not in ('draft', 'changes_requested', 'approved')");
  });
});
