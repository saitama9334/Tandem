import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyDeterministicSeed,
  encodeDeterministicSeed,
  isCollaborationDocEmpty,
  seedClientId,
} from './seed';

/** Push all missing Yjs updates from one document to another, like a server sync. */
function syncDocs(source: Y.Doc, target: Y.Doc): void {
  Y.applyUpdate(target, Y.encodeStateAsUpdate(source, Y.encodeStateVector(target)));
}

describe('deterministic collaborative document seed', () => {
  it('produces the same update bytes for the same file snapshot', () => {
    const a = encodeDeterministicSeed('file-1', 'const x = 1;\n');
    const b = encodeDeterministicSeed('file-1', 'const x = 1;\n');
    const otherFile = encodeDeterministicSeed('file-2', 'const x = 1;\n');
    const otherContent = encodeDeterministicSeed('file-1', 'const x = 2;\n');
    expect(a).not.toBeNull();
    expect(Array.from(a!)).toEqual(Array.from(b!));
    expect(Array.from(a!)).not.toEqual(Array.from(otherFile!));
    expect(Array.from(a!)).not.toEqual(Array.from(otherContent!));
    expect(seedClientId('file-1')).toBe(seedClientId('file-1'));
    expect(seedClientId('file-1')).not.toBe(seedClientId('file-2'));
    // Different snapshots for the same file use different seed ids, so Yjs
    // never receives conflicting structs under one client id.
    expect(seedClientId('file-1', 'one')).not.toBe(seedClientId('file-1', 'two'));
    expect(encodeDeterministicSeed('file-1', '')).toBeNull();
  });

  it('shows original content exactly once when two clients seed the same empty room', () => {
    const content = 'Hello tandem';
    // Both clients open an empty room at the same time and seed locally.
    const clientA = new Y.Doc();
    const clientB = new Y.Doc();
    expect(applyDeterministicSeed(clientA, 'file-1', content)).toBe(true);
    expect(applyDeterministicSeed(clientB, 'file-1', content)).toBe(true);

    // Exchange the real Yjs updates both ways (what the server relays).
    const updateA = Y.encodeStateAsUpdate(clientA);
    const updateB = Y.encodeStateAsUpdate(clientB);
    Y.applyUpdate(clientA, updateB);
    Y.applyUpdate(clientB, updateA);

    expect(clientA.getText('content').toString()).toBe(content);
    expect(clientB.getText('content').toString()).toBe(content);
    expect(Array.from(Y.encodeStateVector(clientA))).toEqual(Array.from(Y.encodeStateVector(clientB)));
    // Both clients reject a repeated seed once the room is initialized.
    expect(applyDeterministicSeed(clientA, 'file-1', content)).toBe(false);
    expect(applyDeterministicSeed(clientB, 'file-1', content)).toBe(false);
    expect(clientA.getText('content').toString()).toBe(content);

    clientA.destroy();
    clientB.destroy();
  });

  it('does not duplicate seeded content on reconnect or repeated sync', () => {
    const serverDoc = new Y.Doc();
    const client = new Y.Doc();

    // First connection: client syncs with the empty room, then seeds it.
    syncDocs(serverDoc, client);
    expect(applyDeterministicSeed(client, 'file-1', 'Shared text')).toBe(true);
    syncDocs(client, serverDoc);
    expect(serverDoc.getText('content').toString()).toBe('Shared text');

    // Second client joins later and receives the existing room.
    const lateClient = new Y.Doc();
    syncDocs(serverDoc, lateClient);
    expect(lateClient.getText('content').toString()).toBe('Shared text');
    expect(applyDeterministicSeed(lateClient, 'file-1', 'stale snapshot')).toBe(false);

    // First client disconnects, reconnects and syncs again.
    syncDocs(client, serverDoc);
    syncDocs(serverDoc, client);
    syncDocs(client, serverDoc);
    expect(client.getText('content').toString()).toBe('Shared text');
    expect(serverDoc.getText('content').toString()).toBe('Shared text');
    expect(lateClient.getText('content').toString()).toBe('Shared text');

    client.destroy();
    lateClient.destroy();
    serverDoc.destroy();
  });

  it('never overwrites an existing collaborative document with stale Supabase content', () => {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, 'live collaborative content');
    expect(isCollaborationDocEmpty(doc)).toBe(false);
    expect(applyDeterministicSeed(doc, 'file-1', 'stale file content')).toBe(false);
    expect(doc.getText('content').toString()).toBe('live collaborative content');
    doc.destroy();
  });

  it('does not re-seed a used room whose text was intentionally cleared', () => {
    const room = new Y.Doc();
    // A real collaborator edited the room and then deleted all text.
    room.getText('content').insert(0, 'temporary');
    room.getText('content').delete(0, 'temporary'.length);
    expect(room.getText('content').length).toBe(0);
    expect(isCollaborationDocEmpty(room)).toBe(false);

    expect(applyDeterministicSeed(room, 'file-1', 'old Supabase content')).toBe(false);
    expect(room.getText('content').toString()).toBe('');

    const joiningClient = new Y.Doc();
    syncDocs(room, joiningClient);
    expect(applyDeterministicSeed(joiningClient, 'file-1', 'old Supabase content')).toBe(false);
    expect(joiningClient.getText('content').toString()).toBe('');

    room.destroy();
    joiningClient.destroy();
  });

  it('keeps both snapshots in a deterministic order when simultaneous seeds differ', () => {
    // Two clients hold different Supabase snapshots for a brand-new room.
    // Their seed ids differ, so Yjs keeps both inserts and converges.
    const clientA = new Y.Doc();
    const clientB = new Y.Doc();
    expect(applyDeterministicSeed(clientA, 'file-1', 'Snapshot A')).toBe(true);
    expect(applyDeterministicSeed(clientB, 'file-1', 'Snapshot B')).toBe(true);

    Y.applyUpdate(clientA, Y.encodeStateAsUpdate(clientB));
    Y.applyUpdate(clientB, Y.encodeStateAsUpdate(clientA));

    expect(clientA.getText('content').toString()).toBe(clientB.getText('content').toString());
    expect(clientA.getText('content').toString()).toContain('Snapshot A');
    expect(clientA.getText('content').toString()).toContain('Snapshot B');
    clientA.destroy();
    clientB.destroy();
  });

  it('seeds only an empty document with content', () => {
    const doc = new Y.Doc();
    expect(isCollaborationDocEmpty(doc)).toBe(true);
    expect(applyDeterministicSeed(doc, 'file-1', '')).toBe(false);
    expect(isCollaborationDocEmpty(doc)).toBe(true);
    expect(applyDeterministicSeed(doc, 'file-1', 'seeded content')).toBe(true);
    expect(doc.getText('content').toString()).toBe('seeded content');
    expect(applyDeterministicSeed(doc, 'file-1', 'again')).toBe(false);
    doc.destroy();
  });
});
