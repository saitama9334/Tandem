import { describe, it, expect } from 'vitest';
import { buildDocumentIdentity, documentIdentityToRoom } from '../src/identity.js';
import * as Y from 'yjs';

describe('document identity', () => {
  it('builds a stable identity from project and file ids', () => {
    const result = buildDocumentIdentity('proj-1', 'file-1');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.identity.projectId).toBe('proj-1');
      expect(result.identity.fileId).toBe('file-1');
    }
  });

  it('rejects a missing project id', () => {
    const result = buildDocumentIdentity('', 'file-1');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('projectId is required');
    }
  });

  it('rejects a missing file id', () => {
    const result = buildDocumentIdentity('proj-1', '');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('fileId is required');
    }
  });

  it('rejects non-string ids', () => {
    expect(buildDocumentIdentity(null as unknown as string, 'file-1').ok).toBe(false);
    expect(buildDocumentIdentity('proj-1', undefined as unknown as string).ok).toBe(false);
  });

  it('produces a stable room path from an identity', () => {
    const result = buildDocumentIdentity('proj-1', 'file-1');
    if (!result.ok) throw new Error('unexpected');

    expect(documentIdentityToRoom(result.identity)).toBe('tandem:proj-1:file-1');
  });

  it('two clients with the same identity map to the same room', () => {
    const a = buildDocumentIdentity('proj-1', 'file-1');
    const b = buildDocumentIdentity('proj-1', 'file-1');
    if (!a.ok || !b.ok) throw new Error('unexpected');

    expect(documentIdentityToRoom(a.identity)).toBe(documentIdentityToRoom(b.identity));
  });

  it('different files map to different rooms', () => {
    const a = buildDocumentIdentity('proj-1', 'file-a');
    const b = buildDocumentIdentity('proj-1', 'file-b');
    if (!a.ok || !b.ok) throw new Error('unexpected');

    expect(documentIdentityToRoom(a.identity)).not.toBe(documentIdentityToRoom(b.identity));
  });
});

describe('Yjs document lifecycle', () => {
  it('creates a document with the expected shared text type', () => {
    const doc = new Y.Doc();
    const text = doc.getText('content');

    expect(text).toBeDefined();
    text.insert(0, 'hello');
    expect(text.toString()).toBe('hello');

    doc.destroy();
  });

  it('supports basic insert and delete operations', () => {
    const doc = new Y.Doc();
    const text = doc.getText('content');

    text.insert(0, 'abc');
    text.insert(3, 'def');
    expect(text.toString()).toBe('abcdef');

    text.delete(3, 3);
    expect(text.toString()).toBe('abc');

    doc.destroy();
  });

  it('destroys the document without crashing the process', () => {
    const doc = new Y.Doc();
    const text = doc.getText('content');
    text.insert(0, 'x');

    expect(text.length).toBe(1);

    expect(() => doc.destroy()).not.toThrow();
  });
});
