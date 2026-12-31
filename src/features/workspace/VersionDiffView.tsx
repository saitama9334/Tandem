import { ArrowLeft, FileCode2, GitCompare } from 'lucide-react';
import { useMemo } from 'react';
import type { ProjectVersionSummary } from '@/types/models';
import { Badge, Button, EmptyState, ErrorState, Select, Skeleton } from '@/components/ui';
import { useVersionDiff } from './useVersionDiff';
import { formatDate } from '@/lib/format';
import './versionHistory.css';

function versionTitle(version: { versionType: string; title: string | null }): string {
  if (version.versionType === 'named') return version.title ?? 'Named version';
  return 'Automatic checkpoint';
}

interface VersionDiffViewProps {
  versions: ProjectVersionSummary[];
  onBack: () => void;
}

function versionLabel(version: ProjectVersionSummary): string {
  const title = version.versionType === 'named' ? (version.title ?? 'Named version') : 'Automatic checkpoint';
  return `${title} · ${formatDate(version.createdAt)}`;
}

const STATUS_LABEL: Record<string, string> = {
  added: 'Added',
  modified: 'Modified',
  deleted: 'Deleted',
  unchanged: 'Unchanged',
  renamed: 'Renamed',
};

const STATUS_TONE: Record<string, 'warn' | 'danger' | 'neutral' | 'accent' | 'info'> = {
  added: 'info',
  modified: 'warn',
  deleted: 'danger',
  unchanged: 'neutral',
  renamed: 'accent',
};

export function VersionDiffView({ versions, onBack }: VersionDiffViewProps) {
  const diff = useVersionDiff(versions);
  const filtered = diff.filteredChanges;

  const sortedVersions = useMemo(
    () => [...versions].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [versions],
  );

  return (
    <div className="version-history">
      <div className="version-history__head">
        <h2 className="version-history__title">Compare versions</h2>
        <div className="version-history__head-actions">
          <Button size="sm" variant="secondary" iconLeft={<ArrowLeft size={13} aria-hidden="true" />} onClick={onBack}>
            Back to history
          </Button>
        </div>
      </div>

      <div className="version-diff__selectors">
        <Select
          label="Older version (base)"
          value={diff.baseId ?? ''}
          onChange={(event) => diff.setBaseId(event.target.value || null)}
        >
          <option value="">Select a version…</option>
          {sortedVersions.map((version) => (
            <option key={version.id} value={version.id}>
              {versionLabel(version)}
            </option>
          ))}
        </Select>
        <Select
          label="Newer version (compare)"
          value={diff.compareId ?? ''}
          onChange={(event) => diff.setCompareId(event.target.value || null)}
        >
          <option value="">Select a version…</option>
          {sortedVersions.map((version) => (
            <option key={version.id} value={version.id}>
              {versionLabel(version)}
            </option>
          ))}
        </Select>
      </div>

      {diff.baseVersion && diff.compareVersion && (
        <div className="version-diff__pair">
          <Badge tone="neutral">{diff.baseVersion.versionType === 'named' ? 'Named' : 'Checkpoint'}</Badge>
          <span className="version-diff__pair-text">
            {versionTitle(diff.baseVersion)} → {versionTitle(diff.compareVersion)}
          </span>
        </div>
      )}

      {diff.compatibilityError && (
        <div className="version-history__banner">
          <span>{diff.compatibilityError}</span>
        </div>
      )}

      {!diff.baseId || !diff.compareId ? (
        <EmptyState
          compact
          icon={<GitCompare size={18} />}
          title="Choose two versions"
          description="Select an older version and a newer version to see what changed."
        />
      ) : diff.changesStatus === 'loading' ? (
        <div aria-busy="true">
          <Skeleton height={24} radius={8} />
          <div style={{ height: 8 }} />
          <Skeleton height={64} radius={8} />
        </div>
      ) : diff.changesStatus === 'error' ? (
        <ErrorState title="Changes could not be loaded" message={diff.changesError ?? 'Try again.'} />
      ) : diff.changes && diff.changes.length === 0 ? (
        <EmptyState compact title="No files" description="These versions contain no file snapshots." />
      ) : (
        <>
          <div className="version-diff__summary">
            {(['added', 'modified', 'deleted', 'renamed', 'unchanged'] as const).map((status) => {
              const count = diff.changes?.filter((c) => c.status === status).length ?? 0;
              if (count === 0 && status === 'unchanged') {
                // keep unchanged toggle available only if present
              }
              return (
                <button
                  key={status}
                  type="button"
                  className={`version-diff__chip${diff.categoryFilter === status ? ' is-active' : ''}`}
                  onClick={() => diff.setCategoryFilter(diff.categoryFilter === status ? 'all' : status)}
                  disabled={count === 0}
                >
                  <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
                  <span>{count}</span>
                </button>
              );
            })}
            {diff.categoryFilter !== 'all' && (
              <button
                type="button"
                className="version-diff__chip version-diff__chip--clear"
                onClick={() => diff.setCategoryFilter('all')}
              >
                Show all
              </button>
            )}
          </div>

          <div className="version-diff__body">
            <div className="version-diff__file-list">
              {filtered.length === 0 ? (
                <p className="version-history__files-empty">No files in this category.</p>
              ) : (
                <ul className="version-history__file-list">
                  {filtered.map((change) => {
                    const active = diff.selectedPath === change.path;
                    return (
                      <li key={change.path}>
                        <button
                          type="button"
                          className={`version-history__file version-diff__file${active ? ' is-active' : ''}`}
                          onClick={() => diff.selectFile(change)}
                          aria-pressed={active}
                        >
                          <div className="version-history__file-head">
                            <span className="version-history__file-path mono">{change.path}</span>
                            <Badge tone={STATUS_TONE[change.status]}>{STATUS_LABEL[change.status]}</Badge>
                          </div>
                          {change.status === 'renamed' && change.oldPath && (
                            <div className="version-history__file-meta">
                              <span className="mono">{change.oldPath}</span>
                              <span>→</span>
                            </div>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="version-diff__viewer">
              {!diff.selectedPath ? (
                <EmptyState compact icon={<FileCode2 size={18} />} title="Select a file" description="Choose a file from the list to inspect its differences." />
              ) : diff.contentStatus === 'loading' ? (
                <div aria-busy="true">
                  <Skeleton height={20} radius={6} />
                  <div style={{ height: 8 }} />
                  <Skeleton height={200} radius={8} />
                </div>
              ) : diff.contentStatus === 'error' ? (
                <ErrorState title="File could not be loaded" message={diff.contentError ?? 'Try again.'} />
              ) : (
                <>
                  <div className="version-diff__file-head">
                    <span className="version-history__file-path mono">{diff.selectedPath}</span>
                    {diff.selectedChange && (
                      <Badge tone={STATUS_TONE[diff.selectedChange.status]}>{STATUS_LABEL[diff.selectedChange.status]}</Badge>
                    )}
                  </div>

                  {diff.baseMissing && (
                    <div className="version-history__banner">
                      <span>Base version does not contain this file.</span>
                    </div>
                  )}
                  {diff.compareMissing && (
                    <div className="version-history__banner">
                      <span>Comparison version does not contain this file.</span>
                    </div>
                  )}

                  {diff.diffTooLarge ? (
                    <div className="version-history__details-empty">
                      <p>This file is too large to diff in the browser.</p>
                    </div>
                  ) : diff.diff && diff.diff.length === 0 ? (
                    <div className="version-history__details-empty">
                      <p>No differences. The file is identical in both versions.</p>
                    </div>
                  ) : (
                    <pre className="version-diff__code">
                      <code>
                        {diff.diff?.map((line, index) => {
                          const cls =
                            line.op === 'added'
                              ? 'version-diff__line version-diff__line--added'
                              : line.op === 'removed'
                                ? 'version-diff__line version-diff__line--removed'
                                : 'version-diff__line';
                          const marker = line.op === 'added' ? '+' : line.op === 'removed' ? '-' : ' ';
                          return (
                            <div key={index} className={cls}>
                              <span className="version-diff__lineno">{line.oldLineNo ?? ''}</span>
                              <span className="version-diff__lineno">{line.newLineNo ?? ''}</span>
                              <span className="version-diff__marker" aria-hidden="true">{marker}</span>
                              <span className="version-diff__content">{line.content === '' ? ' ' : line.content}</span>
                            </div>
                          );
                        })}
                      </code>
                    </pre>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
