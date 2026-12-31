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
