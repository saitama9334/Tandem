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
});