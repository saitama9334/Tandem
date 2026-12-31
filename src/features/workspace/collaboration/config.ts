/**
 * Collaboration endpoint and room naming for the browser.
 *
 * The server is optional in development: when VITE_COLLABORATION_URL is not
 * set, the editor keeps working with its existing Supabase save flow and no
 * live cursor layer.
 */

export function getCollaborationServerUrl(): string | null {
  const raw = import.meta.env.VITE_COLLABORATION_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

/** Must match the room format parsed by the collaboration server. */
export function collaborationRoom(projectId: string, fileId: string): string {
  return `tandem:${projectId}:${fileId}`;
}

export interface InvalidationResult {
  attempted: boolean;
  ok: boolean;
  message?: string;
}

/**
 * Ask the collaboration server to invalidate live Yjs documents after a
 * version restore. Returns without throwing; callers decide how to surface
 * failures. When the collaboration server is not configured this is a no-op.
 */
export async function invalidateCollaborativeDocuments(
  projectId: string,
  fileId: string | null,
  getAccessToken: () => Promise<string | null>,
): Promise<InvalidationResult> {
  const baseUrl = getCollaborationServerUrl();
  if (!baseUrl) {
    return { attempted: false, ok: true };
  }
  const token = await getAccessToken();
  if (!token) {
    return { attempted: true, ok: false, message: 'No active session.' };
  }
  const httpUrl = baseUrl.replace(/^wss?:\/\//i, 'http://').replace(/\/+$/, '');
  try {
    const response = await fetch(`${httpUrl}/invalidate-document`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ projectId, fileId }),
    });
    if (!response.ok) {
      return { attempted: true, ok: false, message: `Invalidation failed (${response.status}).` };
    }
    return { attempted: true, ok: true };
  } catch (error) {
    return { attempted: true, ok: false, message: error instanceof Error ? error.message : 'Invalidation failed.' };
  }
}
