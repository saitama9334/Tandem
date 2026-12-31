// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { COLLABORATOR_COLORS } from '../collaboration/awareness';

interface Peer {
  doc: Y.Doc;
  ytext: Y.Text;
  awareness: Awareness;
  undo: Y.UndoManager;
  view: EditorView;
  host: HTMLDivElement;
}

const hosts: HTMLDivElement[] = [];

function createPeer(name: string, userId: string, colorIndex: number, initialText = ''): Peer {
  const doc = new Y.Doc();
  const ytext = doc.getText('content');
  if (initialText) ytext.insert(0, initialText);

  const awareness = new Awareness(doc);
  const palette = COLLABORATOR_COLORS[colorIndex];
  awareness.setLocalStateField('user', {
    id: userId,
    name,
    color: palette.color,
    colorLight: palette.colorLight,
  });

  const undo = new Y.UndoManager(ytext);
  const host = document.createElement('div');
  document.body.appendChild(host);
  hosts.push(host);

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: ytext.toString(),
      extensions: [
        yCollab(ytext, awareness, { undoManager: undo }),
        Prec.highest(keymap.of(yUndoManagerKeymap)),
      ],
    }),
  });

  return { doc, ytext, awareness, undo, view, host };
}

function linkDocs(a: Peer, b: Peer): () => void {
  const forward = (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote-link') return;
    Y.applyUpdate(b.doc, update, 'remote-link');
  };
  const backward = (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote-link') return;
    Y.applyUpdate(a.doc, update, 'remote-link');
  };
  a.doc.on('update', forward);
  b.doc.on('update', backward);
  // Initial state exchange.
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote-link');
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote-link');
  return () => {
    a.doc.off('update', forward);
    b.doc.off('update', backward);
  };
}

function setSelection(peer: Peer, from: number, to: number): void {
  peer.awareness.setLocalStateField('cursor', {
    anchor: Y.createRelativePositionFromTypeIndex(peer.ytext, from),
    head: Y.createRelativePositionFromTypeIndex(peer.ytext, to),
  });
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

describe('CodeMirror 6 collaboration binding and awareness', () => {
  it('syncs document changes and live selections between two editors', async () => {
    const alice = createPeer('Alice', 'user-alice', 0, 'Hello world');
    const bob = createPeer('Bob', 'user-bob', 1);
    const unlink = linkDocs(alice, bob);

    try {
      expect(alice.view.state.doc.toString()).toBe('Hello world');
      expect(bob.view.state.doc.toString()).toBe('Hello world');

      // Alice selects "Hello" (0..5). Bob's editor receives the remote selection.
      setSelection(alice, 0, 5);
      bob.awareness.setLocalStateField('cursor', {
        anchor: Y.createRelativePositionFromTypeIndex(bob.ytext, 11),
        head: Y.createRelativePositionFromTypeIndex(bob.ytext, 11),
      });
      // Push awareness state directly (in the app y-websocket does this).
      const state = alice.awareness.getStates().get(alice.awareness.clientID);
      bob.awareness.states.set(alice.awareness.clientID, state!);
      bob.awareness.emit('change', [
        { added: [alice.awareness.clientID], updated: [], removed: [] },
        'test',
      ]);
      await tick();

      const selectionMark = bob.host.querySelector('.cm-ySelection') as HTMLElement | null;
      expect(selectionMark).not.toBeNull();
      expect(selectionMark!.getAttribute('style')).toContain(
        `background-color: ${COLLABORATOR_COLORS[0].colorLight}`,
      );
      const label = bob.host.querySelector('.cm-ySelectionInfo') as HTMLElement | null;
      expect(label).not.toBeNull();
      expect(label!.textContent).toBe('Alice');
      const caret = bob.host.querySelector('.cm-ySelectionCaret') as HTMLElement | null;
      expect(caret).not.toBeNull();
      expect(caret!.getAttribute('style')).toContain(`background-color: ${COLLABORATOR_COLORS[0].color}`);

      // Alice edits; Bob's editor receives the document change without a save.
      alice.view.dispatch({ changes: { from: 11, to: 11, insert: '!' } });
      await tick();
      expect(alice.ytext.toString()).toBe('Hello world!');
      expect(bob.view.state.doc.toString()).toBe('Hello world!');

      // Bob edits; Alice receives it.
      bob.view.dispatch({ changes: { from: 0, to: 0, insert: '>> ' } });
      await tick();
      expect(alice.view.state.doc.toString()).toBe('>> Hello world!');

      // The remote selection remains anchored to the same text after edits.
      await tick();
      expect(bob.host.querySelector('.cm-ySelectionInfo')?.textContent).toBe('Alice');
    } finally {
      unlink();
      alice.view.destroy();
      bob.view.destroy();
      alice.undo.destroy();
      bob.undo.destroy();
      alice.doc.destroy();
      bob.doc.destroy();
    }
  });

  it('renders two remote collaborators with distinct colors', async () => {
    const alice = createPeer('Alice', 'user-alice', 0, 'Hello world');
    const bob = createPeer('Bob', 'user-bob', 1);
    const carol = createPeer('Carol', 'user-carol', 2);
    const unlinkA = linkDocs(alice, bob);
    const unlinkB = linkDocs(alice, carol);

    try {
      setSelection(bob, 0, 3);
      setSelection(carol, 6, 11);

      for (const awareness of [bob.awareness, carol.awareness]) {
        const state = awareness.getStates().get(awareness.clientID);
        alice.awareness.states.set(awareness.clientID, state!);
      }
      alice.awareness.emit('change', [
        { added: [bob.awareness.clientID, carol.awareness.clientID], updated: [], removed: [] },
        'test',
      ]);
      await tick();

      const labels = Array.from(alice.host.querySelectorAll('.cm-ySelectionInfo')).map(
        (node) => node.textContent,
      );
      expect(labels.sort()).toEqual(['Bob', 'Carol']);

      const carets = Array.from(alice.host.querySelectorAll('.cm-ySelectionCaret')) as HTMLElement[];
      const styles = carets.map((node) => node.getAttribute('style') ?? '');
      expect(styles.some((style) => style.includes(COLLABORATOR_COLORS[1].color))).toBe(true);
      expect(styles.some((style) => style.includes(COLLABORATOR_COLORS[2].color))).toBe(true);
      expect(COLLABORATOR_COLORS[1].color).not.toBe(COLLABORATOR_COLORS[2].color);
    } finally {
      unlinkA();
      unlinkB();
      for (const peer of [alice, bob, carol]) {
        peer.view.destroy();
        peer.undo.destroy();
        peer.doc.destroy();
      }
    }
  });

  it('merges local and remote edits safely after disconnect and reconnect', async () => {
    const alice = createPeer('Alice', 'user-alice', 0, 'Hello');
    const bob = createPeer('Bob', 'user-bob', 1);
    let connected = true;
    const forward = (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote-link' && connected) Y.applyUpdate(bob.doc, update, 'remote-link');
    };
    const backward = (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote-link' && connected) Y.applyUpdate(alice.doc, update, 'remote-link');
    };
    alice.doc.on('update', forward);
    bob.doc.on('update', backward);
    Y.applyUpdate(bob.doc, Y.encodeStateAsUpdate(alice.doc), 'remote-link');
    Y.applyUpdate(alice.doc, Y.encodeStateAsUpdate(bob.doc), 'remote-link');

    try {
      await tick();
      expect(bob.view.state.doc.toString()).toBe('Hello');

      // Network drops. Each side edits locally while disconnected.
      connected = false;
      alice.view.dispatch({ changes: { from: 5, to: 5, insert: ' A' } });
      bob.view.dispatch({ changes: { from: 0, to: 0, insert: 'B ' } });
      await tick();
      expect(alice.view.state.doc.toString()).toBe('Hello A');
      expect(bob.view.state.doc.toString()).toBe('B Hello');

      // Reconnect: exchange the missing Yjs updates both ways, as the
      // provider does after sync step 1 / sync step 2.
      connected = true;
      Y.applyUpdate(bob.doc, Y.encodeStateAsUpdate(alice.doc, Y.encodeStateVector(bob.doc)), 'remote-link');
      Y.applyUpdate(alice.doc, Y.encodeStateAsUpdate(bob.doc, Y.encodeStateVector(alice.doc)), 'remote-link');
      await tick();

      const merged = alice.view.state.doc.toString();
      expect(bob.view.state.doc.toString()).toBe(merged);
      expect(merged).toContain('Hello A');
      expect(merged).toContain('B ');
      expect(alice.view.state.doc.toString()).toBe(alice.ytext.toString());
      expect(bob.view.state.doc.toString()).toBe(bob.ytext.toString());
    } finally {
      alice.doc.off('update', forward);
      bob.doc.off('update', backward);
      alice.view.destroy();
      bob.view.destroy();
      alice.undo.destroy();
      bob.undo.destroy();
      alice.doc.destroy();
      bob.doc.destroy();
    }
  });

  it('keeps a read-only editor view free of local changes while still showing remote cursors', async () => {
    const editor = createPeer('Editor', 'user-editor', 0, 'Hello world');
    const viewerDoc = new Y.Doc();
    const viewerText = viewerDoc.getText('content');
    const viewerAwareness = new Awareness(viewerDoc);
    viewerAwareness.setLocalStateField('user', {
      id: 'user-viewer',
      name: 'Viewer',
      color: COLLABORATOR_COLORS[3].color,
      colorLight: COLLABORATOR_COLORS[3].colorLight,
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    hosts.push(host);

    const viewerView = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: '',
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          yCollab(viewerText, viewerAwareness, { undoManager: false }),
        ],
      }),
    });

    try {
      Y.applyUpdate(viewerDoc, Y.encodeStateAsUpdate(editor.doc), 'remote');
      await tick();
      expect(viewerView.state.doc.toString()).toBe('Hello world');

      // Viewer moves its selection: editor sees a remote cursor labelled Viewer.
      viewerAwareness.setLocalStateField('cursor', {
        anchor: Y.createRelativePositionFromTypeIndex(viewerText, 1),
        head: Y.createRelativePositionFromTypeIndex(viewerText, 4),
      });
      const viewerState = viewerAwareness.getStates().get(viewerAwareness.clientID);
      editor.awareness.states.set(viewerAwareness.clientID, viewerState!);
      editor.awareness.emit('change', [
        { added: [viewerAwareness.clientID], updated: [], removed: [] },
        'test',
      ]);
      await tick();
      expect(editor.host.querySelector('.cm-ySelectionInfo')?.textContent).toBe('Viewer');

      // Editor edits; viewer receives the update read-only.
      editor.view.dispatch({ changes: { from: 11, to: 11, insert: ' from editor' } });
      Y.applyUpdate(viewerDoc, Y.encodeStateAsUpdate(editor.doc), 'remote');
      await tick();
      expect(viewerView.state.doc.toString()).toBe('Hello world from editor');
    } finally {
      viewerView.destroy();
      viewerAwareness.destroy();
      viewerDoc.destroy();
      editor.view.destroy();
      editor.undo.destroy();
      editor.doc.destroy();
    }
  });
});
