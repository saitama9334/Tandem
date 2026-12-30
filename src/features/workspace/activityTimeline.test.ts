import { describe, expect, it } from 'vitest';
import type { ProjectActivityEvent } from '@/types/models';
import { dedupeActivityEvents, mergeActivityEvents, sortActivityEvents } from './activityTimeline';

function event(id: string, createdAt: string): ProjectActivityEvent {
  return {
    id,
    projectId: 'project-1',
    actorId: 'user-1',
    actorName: 'Ada',
    eventType: 'task_created',
    entityType: 'task',
    entityId: id,
    metadata: { title: id },
    createdAt,
  };
}

describe('activityTimeline', () => {
  it('sorts events newest first', () => {
    const sorted = sortActivityEvents([event('a', '2026-01-01T00:00:00Z'), event('b', '2026-01-02T00:00:00Z')]);
    expect(sorted.map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('breaks timestamp ties by id', () => {
    const sorted = sortActivityEvents([event('a', '2026-01-01T00:00:00Z'), event('b', '2026-01-01T00:00:00Z')]);
    expect(sorted.map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('deduplicates merged events by id', () => {
    const existing = [event('a', '2026-01-01T00:00:00Z')];
    const incoming = [event('a', '2026-01-01T00:00:00Z'), event('b', '2026-01-02T00:00:00Z')];
    const result = mergeActivityEvents(existing, incoming);
    expect(result.events.map((item) => item.id)).toEqual(['b', 'a']);
    expect(result.added.map((item) => item.id)).toEqual(['b']);
  });

  it('handles multiple rapid events in chronological order', () => {
    const result = mergeActivityEvents([], [
      event('a', '2026-01-01T00:00:01Z'),
      event('b', '2026-01-01T00:00:02Z'),
      event('c', '2026-01-01T00:00:03Z'),
    ]);
    expect(result.events.map((item) => item.id)).toEqual(['c', 'b', 'a']);
    expect(result.added).toHaveLength(3);
  });

  it('preserves older events when new ones arrive', () => {
    const existing = [event('old', '2026-01-01T00:00:00Z')];
    const result = mergeActivityEvents(existing, [event('new', '2026-01-02T00:00:00Z')]);
    expect(result.events.map((item) => item.id)).toEqual(['new', 'old']);
  });

  it('dedupes a flat list', () => {
    const result = dedupeActivityEvents([event('a', '2026-01-01T00:00:00Z'), event('a', '2026-01-01T00:00:00Z')]);
    expect(result).toHaveLength(1);
  });

  it('counts genuinely new events for syncLatest offset updates', () => {
    const existing = [event('old', '2026-01-01T00:00:00Z')];
    const incoming = [event('new-1', '2026-01-02T00:00:00Z'), event('new-2', '2026-01-03T00:00:00Z')];
    const result = mergeActivityEvents(existing, incoming);
    expect(result.added).toHaveLength(2);
  });

  it('does not count duplicate events for offset updates', () => {
    const existing = [event('same', '2026-01-01T00:00:00Z')];
    const incoming = [event('same', '2026-01-01T00:00:00Z')];
    const result = mergeActivityEvents(existing, incoming);
    expect(result.added).toHaveLength(0);
  });

  it('counts multiple rapid incoming events correctly', () => {
    const result = mergeActivityEvents([], [
      event('one', '2026-01-01T00:00:01Z'),
      event('two', '2026-01-01T00:00:02Z'),
      event('three', '2026-01-01T00:00:03Z'),
    ]);
    expect(result.added).toHaveLength(3);
  });
});