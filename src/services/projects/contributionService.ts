import type {
  AsyncResult,
  ContributionComment,
  ContributionDetail,
  ContributionFile,
  ContributionReview,
  ContributionSummary,
  ContributionStatus,
} from '@/types/models';
import { isUuid, mapDataError, notConfigured, serviceFail, serviceOk, supabase } from '@/lib/supabase';

export interface ContributionService {
  list(projectId: string): Promise<AsyncResult<ContributionSummary[]>>;
  get(contributionId: string): Promise<AsyncResult<ContributionDetail>>;
  create(
    projectId: string,
    title: string,
    description: string,
    baseVersionId: string | null,
    files: Array<{
      path: string;
      language: string;
      content: string;
      baseFileId: string | null;
      baseRevision: number | null;
      isCollaborative: boolean;
    }>,
  ): Promise<AsyncResult<{ id: string; fileCount: number }>>;
  update(
    contributionId: string,
    title: string,
    description: string,
    files: Array<{
      path: string;
      language: string;
      content: string;
      baseFileId: string | null;
      baseRevision: number | null;
      isCollaborative: boolean;
    }> | null,
  ): Promise<AsyncResult<null>>;
  submit(contributionId: string): Promise<AsyncResult<null>>;
  review(contributionId: string, decision: 'approved' | 'changes_requested', body: string): Promise<AsyncResult<null>>;
  close(contributionId: string): Promise<AsyncResult<null>>;
  accept(contributionId: string): Promise<AsyncResult<{ applied: number; added: number; deleted: number; safetyVersionId: string }>>;
  addComment(
    contributionId: string,
    body: string,
    filePath: string | null,
    lineNumber: number | null,
    parentCommentId: string | null,
  ): Promise<AsyncResult<{ id: string }>>;
  resolveComment(commentId: string, resolved: boolean): Promise<AsyncResult<null>>;
  listComments(contributionId: string): Promise<AsyncResult<ContributionComment[]>>;
  listReviews(contributionId: string): Promise<AsyncResult<ContributionReview[]>>;
}

interface ContributionRow {
  id: string;
  project_id: string;
  author_id: string | null;
  title: string;
  description: string | null;
  status: ContributionStatus;
  base_version_id: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  reviewed_at: string | null;
  accepted_at: string | null;
  accepted_by: string | null;
}

interface ContributionFileRow {
  id: string;
  contribution_id: string;
  path: string;
  language: string;
  content: string;
  content_sha256: string;
  base_file_id: string | null;
  base_revision: number | null;
  is_collaborative: boolean;
  created_at: string;
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

async function namesFor(ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!supabase || ids.length === 0) return names;
  const { data } = await supabase.from('profiles').select('id, display_name').in('id', ids);
  for (const row of (data ?? []) as Array<{ id: string; display_name: string }>) {
    names.set(row.id, row.display_name);
  }
  return names;
}

function mapFile(row: ContributionFileRow): ContributionFile {
  return {
    id: row.id,
    contributionId: row.contribution_id,
    path: row.path,
    language: row.language,
    content: row.content,
    contentSha256: row.content_sha256,
    baseFileId: row.base_file_id,
    baseRevision: row.base_revision,
    isCollaborative: row.is_collaborative,
    createdAt: row.created_at,
  };
}

export function createSupabaseContributionService(): ContributionService {
  return {
    async list(projectId) {
      if (!supabase) return notConfigured<ContributionSummary[]>();
      if (!isUuid(projectId)) return serviceOk<ContributionSummary[]>([]);
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase
        .from('project_contributions')
        .select('id, project_id, author_id, title, description, status, base_version_id, created_at, updated_at, submitted_at, reviewed_at, accepted_at, accepted_by')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false });
      if (error) return { ok: false, error: mapDataError(error, 'Contributions could not be loaded. Try again.') };

      const rows = (data ?? []) as unknown as ContributionRow[];
      const ids = new Set<string>();
      for (const row of rows) {
        if (row.author_id) ids.add(row.author_id);
      }
      const names = await namesFor([...ids]);

      // file counts
      const contributionIds = rows.map((r) => r.id);
      const counts = new Map<string, number>();
      if (contributionIds.length > 0) {
        const { data: fileRows } = await supabase
          .from('contribution_files')
          .select('contribution_id')
          .in('contribution_id', contributionIds);
        for (const fr of (fileRows ?? []) as Array<{ contribution_id: string }>) {
          counts.set(fr.contribution_id, (counts.get(fr.contribution_id) ?? 0) + 1);
        }
      }

      const summaries: ContributionSummary[] = rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        authorId: row.author_id,
        authorName: row.author_id ? names.get(row.author_id) ?? 'Former member' : 'System',
        title: row.title,
        description: row.description ?? '',
        status: row.status,
        baseVersionId: row.base_version_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        submittedAt: row.submitted_at,
        reviewedAt: row.reviewed_at,
        acceptedAt: row.accepted_at,
        acceptedById: row.accepted_by,
        fileCount: counts.get(row.id) ?? 0,
      }));

      return serviceOk<ContributionSummary[]>(summaries);
    },

    async get(contributionId) {
      if (!supabase) return notConfigured<ContributionDetail>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const { data, error } = await supabase
        .from('project_contributions')
        .select('id, project_id, author_id, title, description, status, base_version_id, created_at, updated_at, submitted_at, reviewed_at, accepted_at, accepted_by')
        .eq('id', contributionId)
        .limit(1);
      if (error) return { ok: false, error: mapDataError(error, 'That contribution could not be loaded. Try again.') };
      const row = ((data ?? []) as unknown as ContributionRow[])[0];
      if (!row) return serviceFail('not_found', 'That contribution could not be found.');

      const { data: fileData, error: fileError } = await supabase
        .from('contribution_files')
        .select('id, contribution_id, path, language, content, content_sha256, base_file_id, base_revision, is_collaborative, created_at')
        .eq('contribution_id', contributionId)
        .order('path', { ascending: true });
      if (fileError) return { ok: false, error: mapDataError(fileError, 'That contribution could not be loaded. Try again.') };

      const authorIds = row.author_id ? [row.author_id] : [];
      const names = await namesFor(authorIds);

      const summary: ContributionSummary = {
        id: row.id,
        projectId: row.project_id,
        authorId: row.author_id,
        authorName: row.author_id ? names.get(row.author_id) ?? 'Former member' : 'System',
        title: row.title,
        description: row.description ?? '',
        status: row.status,
        baseVersionId: row.base_version_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        submittedAt: row.submitted_at,
        reviewedAt: row.reviewed_at,
        acceptedAt: row.accepted_at,
        acceptedById: row.accepted_by,
        fileCount: ((fileData ?? []) as unknown[]).length,
      };

      const files: ContributionFile[] = ((fileData ?? []) as unknown as ContributionFileRow[]).map(mapFile);

      return serviceOk<ContributionDetail>({ ...summary, files });
    },

    async create(projectId, title, description, baseVersionId, files) {
      if (!supabase) return notConfigured<{ id: string; fileCount: number }>();
      if (!isUuid(projectId)) return serviceFail('not_found', 'Project not found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const payload = files.map((f) => ({
        path: f.path,
        language: f.language,
        content: f.content,
        base_file_id: f.baseFileId,
        base_revision: f.baseRevision,
        is_collaborative: f.isCollaborative,
      }));

      const { data, error } = await supabase.rpc('create_contribution', {
        p_project_id: projectId,
        p_title: title.trim(),
        p_description: description.trim(),
        p_base_version_id: baseVersionId,
        p_files: payload,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The contribution could not be created. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; contribution_id?: string; file_count?: number };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to create a contribution.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the contribution title and files.');
      if (result.status === 'not_found') return serviceFail('not_found', 'The project or base version could not be found.');
      if (result.status !== 'ok' || !result.contribution_id) return serviceFail('request_failed', 'The contribution could not be created. Try again.');
      return serviceOk({ id: String(result.contribution_id), fileCount: Number(result.file_count ?? 0) });
    },

    async update(contributionId, title, description, files) {
      if (!supabase) return notConfigured<null>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');

      const payload = files
        ? files.map((f) => ({
            path: f.path,
            language: f.language,
            content: f.content,
            base_file_id: f.baseFileId,
            base_revision: f.baseRevision,
            is_collaborative: f.isCollaborative,
          }))
        : null;

      const { data, error } = await supabase.rpc('update_contribution', {
        p_contribution_id: contributionId,
        p_title: title.trim(),
        p_description: description.trim(),
        p_files: payload,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The contribution could not be updated. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to update this contribution.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That contribution could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the contribution details.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The contribution could not be updated. Try again.');
      return serviceOk(null);
    },

    async submit(contributionId) {
      if (!supabase) return notConfigured<null>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase.rpc('submit_contribution', { p_contribution_id: contributionId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The contribution could not be submitted. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to submit this contribution.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That contribution could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Add at least one file before submitting.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The contribution could not be submitted. Try again.');
      return serviceOk(null);
    },

    async review(contributionId, decision, body) {
      if (!supabase) return notConfigured<null>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase.rpc('review_contribution', {
        p_contribution_id: contributionId,
        p_decision: decision,
        p_body: body,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The review could not be saved. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You cannot review this contribution.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That contribution could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the review decision.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The review could not be saved. Try again.');
      return serviceOk(null);
    },

    async close(contributionId) {
      if (!supabase) return notConfigured<null>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase.rpc('close_contribution', { p_contribution_id: contributionId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The contribution could not be closed. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to close this contribution.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That contribution could not be found.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The contribution could not be closed. Try again.');
      return serviceOk(null);
    },

    async accept(contributionId) {
      if (!supabase) return notConfigured<{ applied: number; added: number; deleted: number; safetyVersionId: string }>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase.rpc('accept_contribution', { p_contribution_id: contributionId });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The contribution could not be accepted. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; applied?: number; added?: number; deleted?: number; safety_version_id?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to accept this contribution.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That contribution could not be found.');
      if (result.status === 'already_accepted') return serviceOk({ applied: 0, added: 0, deleted: 0, safetyVersionId: '' });
      if (result.status === 'conflict') return serviceFail('conflict', 'The project changed since this contribution was reviewed. Refresh and try again.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The contribution could not be accepted. Try again.');
      return serviceOk({
        applied: Number(result.applied ?? 0),
        added: Number(result.added ?? 0),
        deleted: Number(result.deleted ?? 0),
        safetyVersionId: String(result.safety_version_id ?? ''),
      });
    },

    async addComment(contributionId, body, filePath, lineNumber, parentCommentId) {
      if (!supabase) return notConfigured<{ id: string }>();
      if (!isUuid(contributionId)) return serviceFail('not_found', 'That contribution could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase.rpc('add_contribution_comment', {
        p_contribution_id: contributionId,
        p_body: body,
        p_file_path: filePath,
        p_line_number: lineNumber,
        p_parent_comment_id: parentCommentId,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The comment could not be added. Try again.') };
      }
      const result = (data ?? {}) as { status?: string; comment_id?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to comment.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That contribution could not be found.');
      if (result.status === 'invalid_input') return serviceFail('invalid_input', 'Check the comment.');
      if (result.status !== 'ok' || !result.comment_id) return serviceFail('request_failed', 'The comment could not be added. Try again.');
      return serviceOk({ id: String(result.comment_id) });
    },

    async resolveComment(commentId, resolved) {
      if (!supabase) return notConfigured<null>();
      if (!isUuid(commentId)) return serviceFail('not_found', 'That comment could not be found.');
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase.rpc('resolve_contribution_comment', {
        p_comment_id: commentId,
        p_resolved: resolved,
      });
      if (error) {
        if (error.code === 'PGRST202') return serviceFail('not_configured', 'The database is missing the contribution functions. Run supabase/schema.sql and try again.');
        return { ok: false, error: mapDataError(error, 'The comment could not be updated. Try again.') };
      }
      const result = (data ?? {}) as { status?: string };
      if (result.status === 'unauthenticated') return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      if (result.status === 'not_allowed') return serviceFail('not_allowed', 'You do not have permission to resolve this comment.');
      if (result.status === 'not_found') return serviceFail('not_found', 'That comment could not be found.');
      if (result.status !== 'ok') return serviceFail('request_failed', 'The comment could not be updated. Try again.');
      return serviceOk(null);
    },

    async listComments(contributionId) {
      if (!supabase) return notConfigured<ContributionComment[]>();
      if (!isUuid(contributionId)) return serviceOk<ContributionComment[]>([]);
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase
        .from('contribution_comments')
        .select('id, contribution_id, author_id, parent_comment_id, file_path, line_number, body, created_at, resolved_at, resolved_by')
        .eq('contribution_id', contributionId)
        .order('created_at', { ascending: true });
      if (error) return { ok: false, error: mapDataError(error, 'Comments could not be loaded. Try again.') };
      const rows = (data ?? []) as Array<{
        id: string;
        contribution_id: string;
        author_id: string | null;
        parent_comment_id: string | null;
        file_path: string | null;
        line_number: number | null;
        body: string;
        created_at: string;
        resolved_at: string | null;
        resolved_by: string | null;
      }>;
      const ids = new Set<string>();
      for (const r of rows) if (r.author_id) ids.add(r.author_id);
      const names = await namesFor([...ids]);
      const comments: ContributionComment[] = rows.map((r) => ({
        id: r.id,
        contributionId: r.contribution_id,
        authorId: r.author_id,
        authorName: r.author_id ? names.get(r.author_id) ?? 'Former member' : 'System',
        parentCommentId: r.parent_comment_id,
        filePath: r.file_path,
        lineNumber: r.line_number,
        body: r.body,
        createdAt: r.created_at,
        resolvedAt: r.resolved_at,
        resolvedById: r.resolved_by,
      }));
      return serviceOk<ContributionComment[]>(comments);
    },

    async listReviews(contributionId) {
      if (!supabase) return notConfigured<ContributionReview[]>();
      if (!isUuid(contributionId)) return serviceOk<ContributionReview[]>([]);
      const uid = await currentUserId();
      if (!uid) return serviceFail('session_expired', 'Your session has ended. Sign in again.');
      const { data, error } = await supabase
        .from('contribution_reviews')
        .select('id, contribution_id, reviewer_id, decision, body, created_at')
        .eq('contribution_id', contributionId)
        .order('created_at', { ascending: false });
      if (error) return { ok: false, error: mapDataError(error, 'Reviews could not be loaded. Try again.') };
      const rows = (data ?? []) as Array<{
        id: string;
        contribution_id: string;
        reviewer_id: string | null;
        decision: 'approved' | 'changes_requested';
        body: string;
        created_at: string;
      }>;
      const ids = new Set<string>();
      for (const r of rows) if (r.reviewer_id) ids.add(r.reviewer_id);
      const names = await namesFor([...ids]);
      const reviews: ContributionReview[] = rows.map((r) => ({
        id: r.id,
        contributionId: r.contribution_id,
        reviewerId: r.reviewer_id,
        reviewerName: r.reviewer_id ? names.get(r.reviewer_id) ?? 'Former member' : 'System',
        decision: r.decision,
        body: r.body,
        createdAt: r.created_at,
      }));
      return serviceOk<ContributionReview[]>(reviews);
    },
  };
}
