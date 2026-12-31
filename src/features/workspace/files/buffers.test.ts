import { describe, expect, it } from 'vitest';
import type { ProjectFile } from '@/types/models';
import {
  applyFileMoved,
  applyRemoteFile,
  beginSave,
  completeSave,
  editBuffer,
  hasUnsavedChanges,
  isDirty,
  makeBuffer,
  markCollaborativeBuffer,
  reloadBuffer,
  statusLabel,
} from './buffers';

const base: ProjectFile = {
  id: 'file-1',
  path: 'src/app.ts',
  language: 'TypeScript',
  content: 'const a = 1;\n',
  revision: 3,
  updatedAt: '2026-01-01T10:00:00Z',
};

describe('file buffers', () => {
  it('starts clean', () => {
    const buffer = makeBuffer(base);
    expect(buffer.status).toBe('saved');
    expect(isDirty(buffer)).toBe(false);
    expect(hasUnsavedChanges(buffer)).toBe(false);
    expect(beginSave(buffer)).toBeNull();
    expect(statusLabel(buffer)).toBe('Saved');
  });

  it('tracks edits and returns to saved when the text matches the server copy', () => {
    let buffer = makeBuffer(base);
    buffer = editBuffer(buffer, 'const a = 2;\n');
    expect(buffer.status).toBe('dirty');
    expect(buffer.editSeq).toBe(1);
    expect(isDirty(buffer)).toBe(true);
    expect(hasUnsavedChanges(buffer)).toBe(true);
    expect(statusLabel(buffer)).toBe('Unsaved changes');

    buffer = editBuffer(buffer, base.content);
    expect(buffer.status).toBe('saved');
    expect(isDirty(buffer)).toBe(false);
    expect(beginSave(buffer)).toBeNull();
  });

  it('marks saved only after the server confirms and adopts the new revision', () => {
    let buffer = makeBuffer(base);
    buffer = editBuffer(buffer, 'const a = 2;\n');
    const started = beginSave(buffer)!;
    expect(started.snapshot).toEqual({ seq: 1, content: 'const a = 2;\n', expectedRevision: 3, overwrite: false });
    expect(started.buffer.status).toBe('saving');
    expect(isDirty(started.buffer)).toBe(true);

    buffer = completeSave(started.buffer, started.snapshot, {
      kind: 'saved',
      revision: 4,
      updatedAt: '2026-01-01T10:05:00Z',
    });
    expect(buffer.status).toBe('saved');
    expect(buffer.savedContent).toBe('const a = 2;\n');
    expect(buffer.revision).toBe(4);
    expect(buffer.lastSavedAt).toBe('2026-01-01T10:05:00Z');
    expect(isDirty(buffer)).toBe(false);
    expect(beginSave(buffer)).toBeNull();
  });

  it('never starts a second save while one is running', () => {
    let buffer = editBuffer(makeBuffer(base), 'x');
    const started = beginSave(buffer)!;
    buffer = started.buffer;
    expect(beginSave(buffer)).toBeNull();

    // Edits during the request keep the newer text and stay dirty after the answer.
    const edited = editBuffer(buffer, 'xy');
    expect(edited.status).toBe('saving');
    expect(edited.editSeq).toBe(2);

    const done = completeSave(edited, started.snapshot, {
      kind: 'saved',
      revision: 4,
      updatedAt: '2026-01-01T10:05:00Z',
    });
    expect(done.status).toBe('dirty');
    expect(done.content).toBe('xy');
    expect(done.savedContent).toBe('x');
    expect(done.revision).toBe(4);

    // The next save sends the newer text against the new revision.
    const next = beginSave(done)!;
    expect(next.snapshot).toEqual({ seq: 2, content: 'xy', expectedRevision: 4, overwrite: false });
  });

  it('returns to saved when the text was edited back to the saved text during the save', () => {
    let buffer = editBuffer(makeBuffer(base), 'x');
    const started = beginSave(buffer)!;
    buffer = editBuffer(started.buffer, base.content);
    const done = completeSave(buffer, started.snapshot, {
      kind: 'saved',
      revision: 4,
      updatedAt: '2026-01-01T10:05:00Z',
    });
    expect(done.status).toBe('dirty');
    expect(done.savedContent).toBe('x');
    expect(done.content).toBe(base.content);
  });

  it('stops on a stale revision and keeps the local text', () => {
    let buffer = editBuffer(makeBuffer(base), 'mine');
    const started = beginSave(buffer)!;
    buffer = started.buffer;
    buffer = completeSave(buffer, started.snapshot, {
      kind: 'conflict',
      currentRevision: 5,
      currentContent: 'theirs',
      currentUpdatedAt: '2026-01-01T10:07:00Z',
    });
    expect(buffer.status).toBe('conflict');
    expect(buffer.content).toBe('mine');
    expect(buffer.savedContent).toBe(base.content);
    expect(buffer.revision).toBe(3);
    expect(buffer.conflict).toEqual({ content: 'theirs', revision: 5, updatedAt: '2026-01-01T10:07:00Z' });
    expect(isDirty(buffer)).toBe(true);
    expect(statusLabel(buffer)).toBe('Changed on the server');

    // No autosave until the user decides.
    expect(beginSave(buffer)).toBeNull();

    // Editing keeps the conflict.
    const edited = editBuffer(buffer, 'mine, more');
    expect(edited.status).toBe('conflict');
    expect(beginSave(edited)).toBeNull();

    // Keeping my version saves against the server revision that won.
    const overwrite = beginSave(edited, { overwrite: true })!;
    expect(overwrite.snapshot).toEqual({ seq: 2, content: 'mine, more', expectedRevision: 5, overwrite: true });
    const saved = completeSave(overwrite.buffer, overwrite.snapshot, {
      kind: 'saved',
      revision: 6,
      updatedAt: '2026-01-01T10:08:00Z',
    });
    expect(saved.status).toBe('saved');
    expect(saved.conflict).toBeNull();
    expect(saved.revision).toBe(6);
    expect(saved.savedContent).toBe('mine, more');
  });

  it('keeps edits on a failed save and allows a retry with the same revision', () => {
    let buffer = editBuffer(makeBuffer(base), 'mine');
    const started = beginSave(buffer)!;
    buffer = completeSave(started.buffer, started.snapshot, { kind: 'error', message: 'Could not reach the server.' });
    expect(buffer.status).toBe('error');
    expect(buffer.error).toBe('Could not reach the server.');
    expect(buffer.content).toBe('mine');
    expect(buffer.savedContent).toBe(base.content);
    expect(hasUnsavedChanges(buffer)).toBe(true);
    expect(statusLabel(buffer)).toBe('Save failed');

    const retry = beginSave(buffer)!;
    expect(retry.snapshot.expectedRevision).toBe(3);
    expect(retry.snapshot.content).toBe('mine');
    const saved = completeSave(retry.buffer, retry.snapshot, {
      kind: 'saved',
      revision: 4,
      updatedAt: '2026-01-01T10:09:00Z',
    });
    expect(saved.status).toBe('saved');
    expect(saved.error).toBeNull();
  });

  it('ignores a late answer after the tab was reloaded', () => {
    let buffer = editBuffer(makeBuffer(base), 'mine');
    const started = beginSave(buffer)!;
    const reloaded = reloadBuffer(started.buffer, { ...base, content: 'theirs', revision: 5 });
    expect(reloaded.status).toBe('saved');
    expect(reloaded.content).toBe('theirs');
    expect(reloaded.docEpoch).toBe(1);

    // The old request answers after the reload. It must not overwrite the newer copy.
    const late = completeSave(reloaded, started.snapshot, {
      kind: 'saved',
      revision: 4,
      updatedAt: '2026-01-01T10:05:00Z',
    });
    expect(late).toBe(reloaded);
    expect(late.content).toBe('theirs');
    expect(late.revision).toBe(5);
  });

  it('handles a server copy that changed while the tab was open', () => {
    const clean = makeBuffer(base);
    const fromServer = { ...base, content: 'new server text', revision: 4, updatedAt: '2026-01-01T11:00:00Z' };

    const replaced = applyRemoteFile(clean, fromServer);
    expect(replaced.status).toBe('saved');
    expect(replaced.content).toBe('new server text');
    expect(replaced.docEpoch).toBe(1);

    const dirty = editBuffer(makeBuffer(base), 'local edit');
    const conflicted = applyRemoteFile(dirty, fromServer);
    expect(conflicted.status).toBe('conflict');
    expect(conflicted.content).toBe('local edit');
    expect(conflicted.conflict?.content).toBe('new server text');
    expect(conflicted.conflict?.revision).toBe(4);
  });

  it('updates path and revision on a rename without losing edits', () => {
    const dirty = editBuffer(makeBuffer(base), 'local edit');
    const moved = applyFileMoved(dirty, {
      path: 'src/renamed.ts',
      language: 'TypeScript',
      revision: 4,
      updatedAt: '2026-01-01T10:10:00Z',
      content: base.content,
    });
    expect(moved.path).toBe('src/renamed.ts');
    expect(moved.revision).toBe(4);
    expect(moved.content).toBe('local edit');
    expect(moved.status).toBe('dirty');

    // A rename that also finds newer server text reports a conflict for a dirty buffer.
    const conflict = applyFileMoved(dirty, {
      path: 'src/renamed.ts',
      language: 'TypeScript',
      revision: 5,
      updatedAt: '2026-01-01T10:11:00Z',
      content: 'other text',
    });
    expect(conflict.status).toBe('conflict');
    expect(conflict.conflict?.content).toBe('other text');

    // A clean buffer simply takes the server copy.
    const cleanMoved = applyFileMoved(makeBuffer(base), {
      path: 'src/renamed.ts',
      language: 'TypeScript',
      revision: 6,
      updatedAt: '2026-01-01T10:12:00Z',
      content: 'other text',
    });
    expect(cleanMoved.status).toBe('saved');
    expect(cleanMoved.content).toBe('other text');
  });

  it('keeps collaborative text authoritative across rename and server refresh', () => {
    const collaborative = {
      ...makeBuffer(base),
      content: 'collaborative text',
      savedContent: 'collaborative text',
      collaborative: true,
    };
    expect(hasUnsavedChanges(collaborative)).toBe(false);
    expect(beginSave(collaborative)).toBeNull();

    const moved = applyFileMoved(collaborative, {
      path: 'src/moved.ts',
      language: 'TypeScript',
      revision: 9,
      updatedAt: '2026-01-01T10:20:00Z',
      content: 'stale legacy content',
    });
    expect(moved.path).toBe('src/moved.ts');
    expect(moved.content).toBe('collaborative text');
    expect(moved.status).toBe('saved');
    expect(beginSave(moved)).toBeNull();

    const refreshed = applyRemoteFile(moved, {
      ...base,
      path: 'src/moved.ts',
      revision: 10,
      content: 'another stale legacy copy',
    });
    expect(refreshed.content).toBe('collaborative text');
    expect(refreshed.status).toBe('saved');
  });

  it('preserves collaborative text when reloading from the server', () => {
    const collaborative = {
      ...makeBuffer(base),
      content: 'collaborative text',
      savedContent: 'collaborative text',
      collaborative: true,
    };
    const reloaded = reloadBuffer(collaborative, { ...base, content: 'stale legacy content', revision: 7 });
    expect(reloaded.content).toBe('collaborative text');
    expect(reloaded.savedContent).toBe('collaborative text');
    expect(reloaded.status).toBe('saved');
    expect(reloaded.collaborative).toBe(true);
    expect(reloaded.docEpoch).toBe(1);

    const marked = markCollaborativeBuffer(makeBuffer(base));
    expect(marked.collaborative).toBe(true);
    expect(marked.content).toBe(base.content);
  });
});
