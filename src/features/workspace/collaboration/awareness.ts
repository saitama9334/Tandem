import type { Awareness } from 'y-protocols/awareness';

/**
 * Editor awareness identity and color helpers (Phase 9.4).
 *
 * Yjs awareness is an ephemeral layer that carries cursors and selections.
 * It never grants access: the collaboration server authorizes every WebSocket
 * connection from the Supabase JWT and stores the verified user id on the
 * connection. Values here are display-only.
 */

export interface CollaboratorColor {
  color: string;
  /** Translucent background used for remote selection marks. */
  colorLight: string;
}

/**
 * Distinct, accessible colors that work on Tandem's light editor surface.
 * Color is derived from the user id and shared by every client, so the same
 * collaborator sees the same color everywhere.
 */
export const COLLABORATOR_COLORS: readonly CollaboratorColor[] = [
  { color: '#1f6b4f', colorLight: 'rgba(31, 107, 79, 0.16)' },
  { color: '#b45309', colorLight: 'rgba(180, 83, 9, 0.16)' },
  { color: '#1d4ed8', colorLight: 'rgba(29, 78, 216, 0.16)' },
  { color: '#b91c1c', colorLight: 'rgba(185, 28, 28, 0.15)' },
  { color: '#7c3aed', colorLight: 'rgba(124, 58, 237, 0.15)' },
  { color: '#0e7490', colorLight: 'rgba(14, 116, 144, 0.16)' },
  { color: '#be185d', colorLight: 'rgba(190, 24, 93, 0.14)' },
  { color: '#4d7c0f', colorLight: 'rgba(77, 124, 15, 0.16)' },
  { color: '#c2410c', colorLight: 'rgba(194, 65, 12, 0.15)' },
  { color: '#475569', colorLight: 'rgba(71, 85, 105, 0.16)' },
];

export interface AwarenessUser {
  id: string;
  name: string;
  color: string;
  colorLight: string;
}

export interface Collaborator {
  /** Yjs awareness client id for this state. */
  clientId: number;
  /** Display-only user id from the awareness payload; access control never uses it. */
  userId: string | null;
  name: string;
  color: string;
  colorLight: string;
  isLocal: boolean;
  hasCursor: boolean;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Assign a distinct color to each active user id.
 *
 * The list is sorted and probed on collision, so every client that sees the
 * same set of participants computes the same mapping. Colors can change when
 * the active user set changes (someone joins or leaves), because collisions
 * are resolved against the current set. With more active users than palette
 * entries, colors repeat deterministically.
 */
export function assignCollaboratorColors(userIds: readonly string[]): Map<string, CollaboratorColor> {
  const unique = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0))).sort();
  const result = new Map<string, CollaboratorColor>();
  const used = new Set<number>();
  for (const id of unique) {
    const count = COLLABORATOR_COLORS.length;
    let index = hashString(id) % count;
    for (let probes = 0; probes < count && used.has(index); probes += 1) {
      index = (index + 1) % count;
    }
    used.add(index);
    result.set(id, COLLABORATOR_COLORS[index]);
  }
  return result;
}

function sanitizeName(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

/**
 * Read only the fields we display. Extra client fields are ignored and are
 * never forwarded into the UI.
 */
export function normalizeAwarenessUser(raw: unknown): { id: string; name: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 128) : '';
  const name = typeof record.name === 'string' ? sanitizeName(record.name) : '';
  if (!id && !name) return null;
  return { id, name };
}

/** Build the local awareness `user` field. Never include tokens or emails. */
export function buildAwarenessUser(
  userId: string,
  displayName: string,
  color: CollaboratorColor,
): AwarenessUser {
  return {
    id: userId,
    name: sanitizeName(displayName) || 'Collaborator',
    color: color.color,
    colorLight: color.colorLight,
  };
}

function hasCursorPayload(cursor: unknown): boolean {
  if (!cursor || typeof cursor !== 'object') return false;
  const record = cursor as { anchor?: unknown; head?: unknown };
  return (
    typeof record.anchor === 'object' &&
    record.anchor !== null &&
    typeof record.head === 'object' &&
    record.head !== null
  );
}

/**
 * Turn the current awareness states into display-ready collaborator entries.
 *
 * Names come from the authenticated project member list when the user id is
 * known. Awareness names are a graceful fallback when profile data is missing.
 */
export function collaboratorsFromAwareness(
  awareness: Awareness,
  members: ReadonlyArray<{ userId: string; name: string }>,
): Collaborator[] {
  const memberNames = new Map<string, string>();
  for (const member of members) {
    const name = sanitizeName(member.name);
    if (name) memberNames.set(member.userId, name);
  }

  const entries: Array<{
    clientId: number;
    userId: string | null;
    rawName: string;
    hasCursor: boolean;
  }> = [];

  awareness.getStates().forEach((state, clientId) => {
    if (!state || typeof state !== 'object') return;
    const record = state as { user?: unknown; cursor?: unknown };
    const user = normalizeAwarenessUser(record.user);
    const hasCursor = hasCursorPayload(record.cursor);
    if (!user && !hasCursor) return;
    entries.push({
      clientId,
      userId: user?.id || null,
      rawName: user?.name || '',
      hasCursor,
    });
  });

  const colorKeys = entries.map((entry) => entry.userId ?? `client:${entry.clientId}`);
  const colors = assignCollaboratorColors(colorKeys);
  const selfClientId = awareness.clientID;

  return entries
    .map((entry) => {
      const key = entry.userId ?? `client:${entry.clientId}`;
      const chosen = colors.get(key) ?? COLLABORATOR_COLORS[0];
      const trustedName = entry.userId ? memberNames.get(entry.userId) : undefined;
      return {
        clientId: entry.clientId,
        userId: entry.userId,
        name: trustedName || entry.rawName || 'Collaborator',
        color: chosen.color,
        colorLight: chosen.colorLight,
        isLocal: entry.clientId === selfClientId,
        hasCursor: entry.hasCursor,
      };
    })
    .sort((a, b) => Number(a.isLocal) - Number(b.isLocal) || a.name.localeCompare(b.name) || a.clientId - b.clientId);
}

/**
 * Remote collaborators without duplicate users (for example the same signed-in
 * user with the same file open in two tabs).
 */
export function remoteCollaborators(collaborators: readonly Collaborator[]): Collaborator[] {
  const map = new Map<string, Collaborator>();
  for (const collaborator of collaborators) {
    if (collaborator.isLocal) continue;
    const key = collaborator.userId ? `user:${collaborator.userId}` : `client:${collaborator.clientId}`;
    const existing = map.get(key);
    if (!existing || (!existing.hasCursor && collaborator.hasCursor)) {
      map.set(key, collaborator);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => a.name.localeCompare(b.name) || a.clientId - b.clientId,
  );
}

/**
 * Compute the color this client should publish for itself so active colors
 * stay distinct. Returns null when the color already matches.
 */
export function reconcileLocalColor(
  awareness: Awareness,
  userId: string,
  displayName: string,
): boolean {
  // Use the same key set as collaboratorsFromAwareness so the color this
  // client publishes matches the color every client computes for it.
  const keys = new Set<string>([userId]);
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === awareness.clientID) return;
    if (!state || typeof state !== 'object') return;
    const record = state as { user?: unknown; cursor?: unknown };
    const user = normalizeAwarenessUser(record.user);
    if (user?.id) keys.add(user.id);
    else if (hasCursorPayload(record.cursor)) keys.add(`client:${clientId}`);
  });
  const colors = assignCollaboratorColors(Array.from(keys));
  const desired = colors.get(userId) ?? COLLABORATOR_COLORS[0];
  const local = awareness.getLocalState() as { user?: AwarenessUser } | null;
  if (
    local?.user &&
    local.user.id === userId &&
    local.user.name === (sanitizeName(displayName) || 'Collaborator') &&
    local.user.color === desired.color &&
    local.user.colorLight === desired.colorLight
  ) {
    return false;
  }
  awareness.setLocalStateField('user', buildAwarenessUser(userId, displayName, desired));
  return true;
}
