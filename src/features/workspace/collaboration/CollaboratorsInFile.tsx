import { Avatar } from '@/components/ui';
import type { Collaborator } from './awareness';
import type { CollaborationStatus } from './useEditorCollaboration';

/**
 * Compact list of other people in the active file.
 * Names and colors come from awareness; the list updates on join/leave.
 */
export function CollaboratorsInFile({
  collaborators,
  status,
}: {
  collaborators: readonly Collaborator[];
  status: CollaborationStatus;
}) {
  if (status === 'idle') return null;

  return (
    <span className="fx__collab-list" aria-label="Collaborators in this file">
      {collaborators.map((collaborator) => (
        <span
          key={collaborator.userId ?? collaborator.clientId}
          className="fx__collab-chip"
          title={`${collaborator.name} is in this file`}
        >
          <span
            className="fx__collab-dot"
            style={{ backgroundColor: collaborator.color }}
            aria-hidden="true"
          />
          <Avatar name={collaborator.name} size="sm" className="fx__collab-avatar" />
          <span className="fx__collab-name">{collaborator.name}</span>
        </span>
      ))}
      {collaborators.length === 0 && status === 'connecting' && (
        <span className="fx__collab-status">Connecting…</span>
      )}
      {collaborators.length === 0 && status === 'reconnecting' && (
        <span className="fx__collab-status">Reconnecting…</span>
      )}
      {collaborators.length === 0 && status === 'unavailable' && (
        <span className="fx__collab-status">Live collaboration offline</span>
      )}
      {collaborators.length === 0 && status === 'unauthorized' && (
        <span className="fx__collab-status">Collaboration access ended</span>
      )}
      {collaborators.length === 0 && status === 'persistence_unavailable' && (
        <span className="fx__collab-status">Durable save unavailable</span>
      )}
      {collaborators.length === 0 && status === 'recovery_required' && (
        <span className="fx__collab-status">Recovery required</span>
      )}
      {collaborators.length > 0 && status === 'reconnecting' && (
        <span className="fx__collab-status">Reconnecting…</span>
      )}
    </span>
  );
}
