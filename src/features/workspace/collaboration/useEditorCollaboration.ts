import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { WebsocketProvider } from 'y-websocket';
import { supabase } from '@/lib/supabase';
import type { ProjectMemberInfo, User } from '@/types/models';
import { getCollaborationServerUrl, collaborationRoom } from './config';
import { applyDeterministicSeed } from './seed';
import {
  COLLABORATOR_COLORS,
  assignCollaboratorColors,
  buildAwarenessUser,
  collaboratorsFromAwareness,
  reconcileLocalColor,
  remoteCollaborators,
  type Collaborator,
} from './awareness';

/**
 * One collaborative editor session for the active file.
 *
 * - Creates exactly one Y.Doc, Awareness and WebsocketProvider per active file.
 * - Cleans all of them up when the file changes, the tab closes, the project
 *   changes or the component unmounts.
 * - Publishes only display identity in awareness (never tokens).
 * - Signs the WebSocket with the current Supabase access token and asks for
 *   read-only mode when the signed-in user cannot edit the project.
 * - Seeds an empty room from the current file content with a deterministic
 *   update, so two clients seeding at the same time do not duplicate text.
 * - If the first sync does not finish within 3 seconds, the session is
 *   destroyed and the editor stays on the normal local save path. No local
 *   edits are replaced by a late sync.
 */

export type CollaborationStatus =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'unavailable'
  | 'unauthorized';

export interface EditorCollaborationBinding {
  ytext: Y.Text;
  awareness: Awareness;
  undoManager: Y.UndoManager;
}

export interface EditorCollaborationState {
  status: CollaborationStatus;
  collaborators: Collaborator[];
  binding: EditorCollaborationBinding | null;
}

export interface UseEditorCollaborationOptions {
  projectId: string;
  fileId: string | null;
  canEdit: boolean;
  user: User | null;
  members: ProjectMemberInfo[];
  seedContent: string;
}

interface KeyedCollaborationState extends EditorCollaborationState {
  key: string;
}

/** How long to wait for the first sync before falling back to local editing. */
export const INITIAL_SYNC_TIMEOUT_MS = 3000;

const IDLE_STATE: EditorCollaborationState = {
  status: 'idle',
  collaborators: [],
  binding: null,
};

const IDLE_KEYED_STATE: KeyedCollaborationState = { key: '', ...IDLE_STATE };

function makeSessionKey(
  serverUrl: string | null,
  projectId: string,
  fileId: string | null,
  canEdit: boolean,
  userId: string | null,
  userName: string,
): string {
  return [serverUrl ?? '', projectId, fileId ?? '', canEdit ? 'rw' : 'ro', userId ?? '', userName].join('|');
}

function disposeSession(
  provider: WebsocketProvider,
  awareness: Awareness,
  undoManager: Y.UndoManager,
  doc: Y.Doc,
): void {
  try {
    awareness.setLocalState(null);
  } catch {
    // Awareness already destroyed.
  }
  try {
    provider.destroy();
  } catch {
    // Provider already destroyed.
  }
  try {
    undoManager.destroy();
  } catch {
    // Undo manager already destroyed.
  }
  try {
    // Destroying the doc also destroys its awareness instance.
    doc.destroy();
  } catch {
    // Document already destroyed.
  }
}

export function useEditorCollaboration({
  projectId,
  fileId,
  canEdit,
  user,
  members,
  seedContent,
}: UseEditorCollaborationOptions): EditorCollaborationState {
  const [state, setState] = useState<KeyedCollaborationState>(IDLE_KEYED_STATE);

  const membersRef = useRef(members);
  membersRef.current = members;
  const seedRef = useRef(seedContent);
  seedRef.current = seedContent;

  const userId = user?.id ?? null;
  const userName = user?.name ?? '';
  const serverUrl = getCollaborationServerUrl();
  const sessionKey = makeSessionKey(serverUrl, projectId, fileId, canEdit, userId, userName);
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;

  useEffect(() => {
    if (!serverUrl || !fileId || !userId) {
      setState(IDLE_KEYED_STATE);
      return;
    }

    const key = sessionKey;
    let disposed = false;
    let cleanupDone = false;
    let ready = false;
    let tokenRefreshTried = false;
    let providerRef: WebsocketProvider | null = null;
    let awarenessRef: Awareness | null = null;
    let undoRef: Y.UndoManager | null = null;
    let docRef: Y.Doc | null = null;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;

    const clearStartupTimer = () => {
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
    };

    const cleanup = () => {
      if (cleanupDone) return;
      cleanupDone = true;
      clearStartupTimer();
      if (providerRef && awarenessRef && undoRef && docRef) {
        disposeSession(providerRef, awarenessRef, undoRef, docRef);
      }
      providerRef = null;
      awarenessRef = null;
      undoRef = null;
      docRef = null;
    };

    const fail = (status: CollaborationStatus) => {
      if (disposed || cleanupDone) return;
      cleanup();
      setState({ key, status, collaborators: [], binding: null });
    };

    setState({ key, status: 'connecting', collaborators: [], binding: null });

    // The timeout covers the whole startup: token lookup and first sync.
    startupTimer = setTimeout(() => {
      if (!ready && !disposed && !cleanupDone) {
        fail('unavailable');
      }
    }, INITIAL_SYNC_TIMEOUT_MS);

    const init = async () => {
      if (!supabase) {
        if (!disposed && !cleanupDone) {
          cleanup();
          setState({ key, ...IDLE_STATE });
        }
        return;
      }

      let token: string | undefined;
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        token = data.session?.access_token;
      } catch {
        token = undefined;
      }
      if (disposed || cleanupDone) return;
      if (!token) {
        clearStartupTimer();
        setState({ key, status: 'unavailable', collaborators: [], binding: null });
        return;
      }

      const doc = new Y.Doc();
      const ytext = doc.getText('content');
      const awareness = new Awareness(doc);
      const undoManager = new Y.UndoManager(ytext);
      docRef = doc;
      awarenessRef = awareness;
      undoRef = undoManager;

      const initialColor =
        assignCollaboratorColors([userId]).get(userId) ?? COLLABORATOR_COLORS[0];
      awareness.setLocalState({
        user: buildAwarenessUser(userId, userName, initialColor),
      });

      const params: Record<string, string> = { token };
      if (!canEdit) params.mode = 'read-only';

      const provider = new WebsocketProvider(
        serverUrl,
        collaborationRoom(projectId, fileId),
        doc,
        { awareness, params, disableBc: true },
      );
      providerRef = provider;

      const publishCollaborators = () => {
        if (disposed || cleanupDone) return;
        reconcileLocalColor(awareness, userId, userName);
        const next = remoteCollaborators(
          collaboratorsFromAwareness(awareness, membersRef.current),
        );
        setState((previous) =>
          previous.key === key && previous.binding
            ? { ...previous, collaborators: next }
            : previous,
        );
      };

      awareness.on('change', publishCollaborators);

      provider.on('status', (event: { status: string }) => {
        if (disposed || cleanupDone) return;
        setState((previous) => {
          if (previous.key !== key) return previous;
          if (event.status === 'disconnected') {
            if (previous.status === 'live' || previous.status === 'reconnecting') {
              return { ...previous, status: 'reconnecting', collaborators: [] };
            }
            return previous;
          }
          if (event.status === 'connected' && previous.status === 'reconnecting') {
            return { ...previous, status: 'reconnecting' };
          }
          return previous;
        });
      });

      provider.on('sync', (isSynced: boolean) => {
        if (disposed || cleanupDone || !isSynced) return;
        if (!ready) {
          ready = true;
          clearStartupTimer();
          if (sessionKeyRef.current !== key) return;
          // Only a document with no Yjs history is seeded. An existing room
          // (even one whose text was cleared) is never overwritten.
          applyDeterministicSeed(doc, fileId, seedRef.current);
          const binding: EditorCollaborationBinding = { ytext, awareness, undoManager };
          const next = remoteCollaborators(
            collaboratorsFromAwareness(awareness, membersRef.current),
          );
          setState({ key, status: 'live', collaborators: next, binding });
          reconcileLocalColor(awareness, userId, userName);
        } else {
          setState((previous) =>
            previous.key === key && previous.binding
              ? { ...previous, status: 'live' }
              : previous,
          );
        }
      });

      provider.on('closed', (event: { code: number; reason?: string }) => {
        if (disposed || cleanupDone) return;
        if (event.code === 4401 && !tokenRefreshTried && supabase) {
          tokenRefreshTried = true;
          void supabase.auth
            .getSession()
            .then(({ data }) => {
              if (disposed || cleanupDone) return;
              const nextToken = data.session?.access_token;
              if (!nextToken) {
                fail('unauthorized');
                return;
              }
              (provider as unknown as { params: Record<string, string> }).params = {
                ...params,
                token: nextToken,
              };
              (provider as unknown as { connect(): void }).connect();
            })
            .catch(() => fail('unauthorized'));
          return;
        }
        fail('unauthorized');
      });
    };

    void init();

    return () => {
      disposed = true;
      cleanup();
    };
    // members and seed content are read through refs so the session stays
    // attached while the member list or buffer text updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverUrl, projectId, fileId, canEdit, userId, userName, sessionKey]);

  // Never expose a binding or status from a previous file/session during the
  // render before the new effect runs. This keeps a stale binding from
  // replacing the new file's text in the editor.
  return useMemo(() => {
    if (state.key === sessionKey) {
      return {
        status: state.status,
        collaborators: state.collaborators,
        binding: state.binding,
      };
    }
    if (!serverUrl || !fileId || !userId) return IDLE_STATE;
    return { status: 'connecting', collaborators: [], binding: null };
  }, [state, sessionKey, serverUrl, fileId, userId]);
}
