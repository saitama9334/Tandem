import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { WebsocketProvider } from 'y-websocket';
import { supabase } from '@/lib/supabase';
import type { ProjectMemberInfo, User } from '@/types/models';
import { getCollaborationServerUrl, collaborationRoom } from './config';
import { applyDeterministicSeed } from './seed';
import {
  MESSAGE_DURABILITY_ACK,
  readDurabilityAck,
  sendDurabilityProbe,
  type DurabilityAck,
} from './durability';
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
 * - Tracks durable persistence separately from WebSocket sync. A local edit is
 *   only shown as durably saved after the server answers a durability probe
 *   after the persistence RPC has committed.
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
  | 'unauthorized'
  | 'persistence_unavailable'
  | 'recovery_required';

export type EditorDurabilityStatus =
  | 'idle'
  | 'read_only'
  | 'pending_sync'
  | 'awaiting_durable'
  | 'durably_saved'
  | 'unavailable'
  | 'recovery_required'
  | 'unauthorized';

export interface EditorCollaborationBinding {
  ytext: Y.Text;
  awareness: Awareness;
  undoManager: Y.UndoManager;
}

export interface EditorCollaborationState {
  status: CollaborationStatus;
  durability: EditorDurabilityStatus;
  durableSeq: number | null;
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
  durability: 'idle',
  durableSeq: null,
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

function durabilityForFailure(status: CollaborationStatus): EditorDurabilityStatus {
  if (status === 'recovery_required') return 'recovery_required';
  if (status === 'unauthorized') return 'unauthorized';
  if (status === 'persistence_unavailable' || status === 'unavailable') return 'unavailable';
  return 'idle';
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

    let localEditSeq = 0;
    let durableEditSeq = 0;
    let probeCounter = 0;
    let currentProbe: { id: string; editSeq: number } | null = null;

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
      setState({
        key,
        status,
        durability: durabilityForFailure(status),
        durableSeq: null,
        collaborators: [],
        binding: null,
      });
    };

    setState({
      key,
      status: 'connecting',
      durability: canEdit ? 'awaiting_durable' : 'read_only',
      durableSeq: null,
      collaborators: [],
      binding: null,
    });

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
        setState({
          key,
          status: 'unavailable',
          durability: 'unavailable',
          durableSeq: null,
          collaborators: [],
          binding: null,
        });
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

      const setDurability = (
        durability: EditorDurabilityStatus,
        durableSeq: number | null = null,
      ) => {
        if (disposed || cleanupDone) return;
        setState((previous) => {
          if (previous.key !== key) return previous;
          return { ...previous, durability, durableSeq };
        });
      };

      const sendProbe = () => {
        if (!canEdit || disposed || cleanupDone || !ready) return;
        const id = `${userId}-${Date.now()}-${probeCounter++}`;
        const editSeq = localEditSeq;
        if (!sendDurabilityProbe(provider, id)) {
          currentProbe = null;
          setDurability('pending_sync');
          return;
        }
        currentProbe = { id, editSeq };
        setDurability('awaiting_durable');
      };

      const handleAck = (ack: DurabilityAck) => {
        if (disposed || cleanupDone) return;
        if (!currentProbe || ack.probeId !== currentProbe.id) return;
        const matched = currentProbe;
        currentProbe = null;

        if (ack.status === 'durable') {
          durableEditSeq = Math.max(durableEditSeq, matched.editSeq);
          if (durableEditSeq >= localEditSeq) {
            setDurability('durably_saved', ack.seq);
          } else {
            // Newer local edits are still waiting. Send a fresh probe.
            sendProbe();
          }
          return;
        }

        if (ack.status === 'recovery_required') {
          setDurability('recovery_required');
          return;
        }
        if (ack.status === 'deleted') {
          setDurability('unauthorized');
          return;
        }
        setDurability('unavailable');
      };

      const messageHandlers = (provider as unknown as {
        messageHandlers?: Array<((encoder: unknown, decoder: never) => void) | undefined>;
      }).messageHandlers;
      if (Array.isArray(messageHandlers)) {
        messageHandlers[MESSAGE_DURABILITY_ACK] = (_encoder, decoder) => {
          const ack = readDurabilityAck(decoder);
          if (ack) handleAck(ack);
        };
      }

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

      doc.on('update', (_update: Uint8Array, origin: unknown) => {
        if (disposed || cleanupDone || !ready) return;
        // Remote changes and the deterministic client seed are not local edits.
        if (
          origin === provider ||
          origin === 'tandem-seed' ||
          origin === 'persistence-load'
        ) {
          return;
        }
        localEditSeq += 1;
        setDurability('pending_sync');
        sendProbe();
      });

      provider.on('status', (event: { status: string }) => {
        if (disposed || cleanupDone) return;
        setState((previous) => {
          if (previous.key !== key) return previous;
          if (event.status === 'disconnected') {
            if (previous.status === 'live' || previous.status === 'reconnecting') {
              const nextDurability: EditorDurabilityStatus =
                canEdit && durableEditSeq < localEditSeq
                  ? 'pending_sync'
                  : previous.durability;
              return {
                ...previous,
                status: 'reconnecting',
                durability: nextDurability,
                collaborators: [],
              };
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
          const seeded = applyDeterministicSeed(doc, fileId, seedRef.current);
          if (seeded && canEdit) {
            localEditSeq += 1;
          }
          const binding: EditorCollaborationBinding = { ytext, awareness, undoManager };
          const next = remoteCollaborators(
            collaboratorsFromAwareness(awareness, membersRef.current),
          );
          setState({
            key,
            status: 'live',
            durability: canEdit ? 'awaiting_durable' : 'read_only',
            durableSeq: null,
            collaborators: next,
            binding,
          });
          reconcileLocalColor(awareness, userId, userName);
          if (canEdit) sendProbe();
        } else {
          setState((previous) =>
            previous.key === key && previous.binding
              ? { ...previous, status: 'live' }
              : previous,
          );
          // After reconnect, a previous pending edit still needs a new probe.
          if (canEdit && (durableEditSeq < localEditSeq || !currentProbe)) {
            sendProbe();
          }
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
        if (event.code === 4412) {
          fail('recovery_required');
          return;
        }
        if (event.code === 4503 || event.code === 4429) {
          fail('persistence_unavailable');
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
        durability: state.durability,
        durableSeq: state.durableSeq,
        collaborators: state.collaborators,
        binding: state.binding,
      };
    }
    if (!serverUrl || !fileId || !userId) return IDLE_STATE;
    return {
      status: 'connecting',
      durability: canEdit ? 'awaiting_durable' : 'read_only',
      durableSeq: null,
      collaborators: [],
      binding: null,
    };
  }, [state, sessionKey, serverUrl, fileId, userId, canEdit]);
}
