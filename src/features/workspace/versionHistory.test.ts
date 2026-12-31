import { describe, expect, it } from 'vitest';
import { groupVersionsByDate } from './versionHistory';

describe('groupVersionsByDate', () => {
  it('groups versions by date in chronological order', () => {
    const now = new Date('2026-01-03T12:00:00.000Z');
    const versions = [
      { id: '1', createdAt: '2026-01-03T10:00:00.000Z' },
      { id: '2', createdAt: '2026-01-03T09:00:00.000Z' },
      { id: '3', createdAt: '2026-01-02T08:00:00.000Z' },
    ];

    const groups = groupVersionsByDate(versions, now);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.label).toBe('Today');
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['1', '2']);
    expect(groups[1]?.label).toBe('Yesterday');
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['3']);
  });

  it('returns an empty list for no versions', () => {
    expect(groupVersionsByDate([])).toEqual([]);
  });
});
