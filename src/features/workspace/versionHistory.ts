export interface VersionGroupItem {
  createdAt: string;
}

export function dayLabel(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function groupVersionsByDate<T extends VersionGroupItem>(
  versions: T[],
  now: Date = new Date(),
): Array<{ label: string; items: T[] }> {
  const groups: Array<{ label: string; items: T[] }> = [];
  for (const version of versions) {
    const label = dayLabel(version.createdAt, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(version);
    else groups.push({ label, items: [version] });
  }
  return groups;
}
