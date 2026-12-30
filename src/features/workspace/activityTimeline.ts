import type { ProjectActivityEvent } from '@/types/models';

/**
 * Sort activity events newest first. Ties are broken by event id so the
 * order stays stable when two events share a timestamp.
 */
export function sortActivityEvents(events: ProjectActivityEvent[]): ProjectActivityEvent[] {
  return [...events].sort((a, b) => {
    const aTime = Date.parse(a.createdAt);
    const bTime = Date.parse(b.createdAt);
    const timeA = Number.isNaN(aTime) ? 0 : aTime;
    const timeB = Number.isNaN(bTime) ? 0 : bTime;
    if (timeB !== timeA) return timeB - timeA;
    return b.id.localeCompare(a.id);
  });
}

/**
 * Merge incoming events into an existing list without duplicates. Returns the
 * merged list and the events that were newly added.
 */
export function mergeActivityEvents(
  existing: ProjectActivityEvent[],
  incoming: ProjectActivityEvent[],
): { events: ProjectActivityEvent[]; added: ProjectActivityEvent[] } {
  const byId = new Map(existing.map((event) => [event.id, event]));
  const added: ProjectActivityEvent[] = [];

  for (const event of incoming) {
    if (!byId.has(event.id)) {
      byId.set(event.id, event);
      added.push(event);
    }
  }

  return { events: sortActivityEvents([...byId.values()]), added };
}

/**
 * Remove duplicate events by id while keeping the newest-first order.
 */
export function dedupeActivityEvents(events: ProjectActivityEvent[]): ProjectActivityEvent[] {
  const byId = new Map(events.map((event) => [event.id, event]));
  return sortActivityEvents([...byId.values()]);
}