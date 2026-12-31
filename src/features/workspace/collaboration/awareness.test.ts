import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import { Awareness } from 'y-protocols/awareness';
import {
  COLLABORATOR_COLORS,
  assignCollaboratorColors,
  buildAwarenessUser,
  collaboratorsFromAwareness,
  normalizeAwarenessUser,
  reconcileLocalColor,
  remoteCollaborators,
} from './awareness';

function makeAwareness(): { doc: Y.Doc; awareness: Awareness } {
  const doc = new Y.Doc();
  return { doc, awareness: new Awareness(doc) };
}

function encodeAwareness(awareness: Awareness): Uint8Array {
  const clientIds = Array.from(awareness.getStates().keys());
  return awarenessProtocol.encodeAwarenessUpdate(awareness, clientIds);
}

function applyAwareness(target: Awareness, update: Uint8Array): void {
  awarenessProtocol.applyAwarenessUpdate(target, update, 'test');
}

function createUserClient(id: string, name: string): { doc: Y.Doc; awareness: Awareness } {
  const client = makeAwareness();
  const palette = assignCollaboratorColors([id]).get(id) ?? COLLABORATOR_COLORS[0];
  client.awareness.setLocalState({ user: buildAwarenessUser(id, name, palette) });
  return client;
}

function destroyClients(clients: Array<{ doc: Y.Doc }>): void {
  for (const client of clients) client.doc.destroy();
}

describe('collaborator awareness identity helpers', () => {
  it('assigns distinct, deterministic colors for active users', () => {
    const ids = ['user-a', 'user-b', 'user-c', 'user-d'];
    const first = assignCollaboratorColors(ids);
    const second = assignCollaboratorColors([...ids].reverse());

    const colors = ids.map((id) => first.get(id)!.color);
    expect(new Set(colors).size).toBe(ids.length);
    for (const id of ids) {
      expect(second.get(id)).toEqual(first.get(id));
      expect(COLLABORATOR_COLORS.map((c) => c.color)).toContain(first.get(id)!.color);
    }
  });

  it('resolves hash collisions so colors stay distinct', () => {
    const paletteSize = COLLABORATOR_COLORS.length;
    const byBucket = new Map<number, string>();
    let collidingA = '';
    let collidingB = '';
    for (let i = 0; i < 500 && !collidingB; i += 1) {
      const id = `probe-user-${i}`;
      const bucket = assignCollaboratorColors([id]).get(id)!;
      const index = COLLABORATOR_COLORS.indexOf(bucket);
      if (index >= 0) {
        const existing = byBucket.get(index);
        if (existing && existing !== id) {
          collidingA = existing;
          collidingB = id;
          break;
        }
        byBucket.set(index, id);
      }
    }
    expect(collidingB).not.toBe('');
    expect(paletteSize).toBeGreaterThan(1);
    const colors = assignCollaboratorColors([collidingA, collidingB]);
    expect(colors.get(collidingA)!.color).not.toBe(colors.get(collidingB)!.color);
  });

  it('sanitizes awareness user payloads and keeps only display fields', () => {
    expect(normalizeAwarenessUser(null)).toBeNull();
    expect(normalizeAwarenessUser('oops')).toBeNull();
    expect(normalizeAwarenessUser({ id: 'u1\n', name: '  Alice\u0000  Smith  ' })).toEqual({
      id: 'u1',
      name: 'Alice Smith',
    });
    expect(normalizeAwarenessUser({ name: 'x'.repeat(100) })!.name.length).toBe(40);
    expect(normalizeAwarenessUser({ token: 'secret' })).toBeNull();

    const user = buildAwarenessUser('u1', 'Alice', COLLABORATOR_COLORS[0]);
    expect(Object.keys(user).sort()).toEqual(['color', 'colorLight', 'id', 'name']);
    expect(user).toEqual({
      id: 'u1',
      name: 'Alice',
      color: COLLABORATOR_COLORS[0].color,
      colorLight: COLLABORATOR_COLORS[0].colorLight,
    });
    expect(buildAwarenessUser('u1', '', COLLABORATOR_COLORS[0]).name).toBe('Collaborator');
  });

  it('uses trusted member names and falls back gracefully', () => {
    const local = makeAwareness();
    const remote = makeAwareness();
    local.awareness.setLocalState({ user: { id: 'u-local', name: 'Local' } });
    remote.awareness.setLocalState({
      user: { id: 'u-remote', name: 'Client Name', color: '#000000' },
    });

    // Read the remote state from the local awareness instance by applying a real update.
    applyAwareness(local.awareness, encodeAwareness(remote.awareness));

    const members = [
      { userId: 'u-local', name: 'Local User' },
      { userId: 'u-remote', name: 'Trusted Name' },
    ];
    const all = collaboratorsFromAwareness(local.awareness, members);
    const remoteEntry = all.find((entry) => entry.clientId === remote.awareness.clientID)!;
    expect(remoteEntry.name).toBe('Trusted Name');
    expect(remoteEntry.userId).toBe('u-remote');
    expect(remoteEntry.color).not.toBe('#000000');

    const remoteOnly = remoteCollaborators(all);
    expect(remoteOnly).toHaveLength(1);
    expect(remoteOnly[0].name).toBe('Trusted Name');

    // Missing profile data falls back to the sanitized awareness name.
    const fallback = collaboratorsFromAwareness(local.awareness, []);
    expect(fallback.find((entry) => entry.clientId === remote.awareness.clientID)!.name).toBe('Client Name');

    local.doc.destroy();
    remote.doc.destroy();
  });

  it('ignores malformed states and deduplicates the same user across tabs', () => {
    const viewer = makeAwareness();
    const tabA = new Y.Doc();
    const tabB = new Y.Doc();
    const awarenessA = new Awareness(tabA);
    const awarenessB = new Awareness(tabB);
    awarenessA.setLocalState({ user: { id: 'u-same', name: 'Sam' } });
    awarenessB.setLocalState({
      user: { id: 'u-same', name: 'Sam' },
      cursor: { anchor: {}, head: {} },
    });

    applyAwareness(viewer.awareness, encodeAwareness(awarenessA));
    applyAwareness(viewer.awareness, encodeAwareness(awarenessB));
    viewer.awareness.setLocalState({ user: { id: 'u-me', name: 'Me' } });

    // Inject a malformed state entry directly into the awareness map to prove it is ignored.
    viewer.awareness.states.set(999999, { user: 'not-an-object', cursor: 'bad' } as never);

    const collaborators = collaboratorsFromAwareness(viewer.awareness, []);
    expect(collaborators.some((c) => c.clientId === 999999)).toBe(false);
    const remote = remoteCollaborators(collaborators);
    expect(remote.filter((c) => c.userId === 'u-same')).toHaveLength(1);
    expect(remote.find((c) => c.userId === 'u-same')!.hasCursor).toBe(true);
    expect(remote.some((c) => c.isLocal)).toBe(false);

    viewer.doc.destroy();
    tabA.destroy();
    tabB.destroy();
  });

  it('reconciles the local color to a distinct value across active users', () => {
    const mine = makeAwareness();
    mine.awareness.setLocalState({
      user: buildAwarenessUser('u-me', 'Me', COLLABORATOR_COLORS[0]),
    });

    const otherDoc = new Y.Doc();
    const other = new Awareness(otherDoc);
    other.setLocalState({ user: { id: 'u-other', name: 'Other' } });
    applyAwareness(mine.awareness, encodeAwareness(other));

    const expected = assignCollaboratorColors(['u-me', 'u-other']).get('u-me')!;
    const wrong = COLLABORATOR_COLORS.find((c) => c.color !== expected.color)!;
    mine.awareness.setLocalStateField('user', buildAwarenessUser('u-me', 'Me', wrong));
    expect(reconcileLocalColor(mine.awareness, 'u-me', 'Me')).toBe(true);
    const local = mine.awareness.getLocalState() as { user: { id: string; name: string; color: string } };
    expect(local.user.color).toBe(expected.color);
    expect(local.user.name).toBe('Me');
    expect(reconcileLocalColor(mine.awareness, 'u-me', 'Me')).toBe(false);

    mine.doc.destroy();
    otherDoc.destroy();
  });

  it('gives observers the same colors when awareness arrives in different orders', () => {
    const users = [
      createUserClient('user-c', 'Carol'),
      createUserClient('user-a', 'Alice'),
      createUserClient('user-b', 'Bob'),
      createUserClient('user-d', 'Dan'),
    ];
    const observerForward = makeAwareness();
    const observerReverse = makeAwareness();
    observerForward.awareness.setLocalState({ user: { id: 'observer-f', name: 'F' } });
    observerReverse.awareness.setLocalState({ user: { id: 'observer-r', name: 'R' } });

    for (const user of users) applyAwareness(observerForward.awareness, encodeAwareness(user.awareness));
    for (const user of [...users].reverse()) {
      applyAwareness(observerReverse.awareness, encodeAwareness(user.awareness));
    }
    // Observers see each other as active collaborators in the same room.
    applyAwareness(observerForward.awareness, encodeAwareness(observerReverse.awareness));
    applyAwareness(observerReverse.awareness, encodeAwareness(observerForward.awareness));

    const forward = collaboratorsFromAwareness(observerForward.awareness, []);
    const reverse = collaboratorsFromAwareness(observerReverse.awareness, []);
    const activeIds = ['observer-f', 'observer-r', 'user-a', 'user-b', 'user-c', 'user-d'];
    for (const user of users) {
      const userAwareness = user.awareness;
      const userId = (userAwareness.getLocalState() as { user: { id: string } }).user.id;
      const forwardColor = forward.find((c) => c.userId === userId)!.color;
      const reverseColor = reverse.find((c) => c.userId === userId)!.color;
      expect(forwardColor).toBe(reverseColor);
      expect(forwardColor).toBe(assignCollaboratorColors(activeIds).get(userId)!.color);
    }
    // Each user learns about the other active collaborators and publishes the
    // same color the observers compute.
    const expected = assignCollaboratorColors(activeIds);
    for (const user of users) {
      for (const other of users) {
        if (other !== user) applyAwareness(user.awareness, encodeAwareness(other.awareness));
      }
      applyAwareness(user.awareness, encodeAwareness(observerForward.awareness));
      reconcileLocalColor(user.awareness, (user.awareness.getLocalState() as { user: { id: string } }).user.id, '');
    }
    for (const user of users) {
      const userId = (user.awareness.getLocalState() as { user: { id: string } }).user.id;
      const published = (user.awareness.getLocalState() as { user: { color: string } }).user.color;
      expect(published).toBe(expected.get(userId)!.color);
    }

    destroyClients([
      ...users,
      { doc: observerForward.doc },
      { doc: observerReverse.doc },
    ]);
  });

  it('converges on consistent colors for simultaneous joins and after a reconnect', () => {
    const userA = createUserClient('user-a', 'Alice');
    const userB = createUserClient('user-b', 'Bob');
    const observer = makeAwareness();
    observer.awareness.setLocalState({ user: { id: 'observer', name: 'Observer' } });

    // A and B join at the same moment; the observer receives them in either order.
    applyAwareness(observer.awareness, encodeAwareness(userA.awareness));
    applyAwareness(observer.awareness, encodeAwareness(userB.awareness));

    const all = collaboratorsFromAwareness(observer.awareness, []);
    const colorFor = (userId: string) => all.find((c) => c.userId === userId)!.color;
    expect(new Set([colorFor('user-a'), colorFor('user-b'), colorFor('observer')]).size).toBe(3);

    // Each client learns about the others and publishes the matching color.
    applyAwareness(userA.awareness, encodeAwareness(userB.awareness));
    applyAwareness(userA.awareness, encodeAwareness(observer.awareness));
    applyAwareness(userB.awareness, encodeAwareness(userA.awareness));
    applyAwareness(userB.awareness, encodeAwareness(observer.awareness));
    reconcileLocalColor(userA.awareness, 'user-a', 'Alice');
    reconcileLocalColor(userB.awareness, 'user-b', 'Bob');
    expect(reconcileLocalColor(userA.awareness, 'user-a', 'Alice')).toBe(false);
    expect(reconcileLocalColor(userB.awareness, 'user-b', 'Bob')).toBe(false);

    const publishedA = (userA.awareness.getLocalState() as { user: { color: string } }).user.color;
    const publishedB = (userB.awareness.getLocalState() as { user: { color: string } }).user.color;
    expect(publishedA).toBe(colorFor('user-a'));
    expect(publishedB).toBe(colorFor('user-b'));

    // B disconnects: remaining clients agree on a mapping for the smaller set.
    const bobState = userB.awareness.clientID;
    awarenessProtocol.removeAwarenessStates(
      observer.awareness,
      [bobState],
      'test-disconnect',
    );
    const withoutB = collaboratorsFromAwareness(observer.awareness, []);
    const mappingWithoutB = assignCollaboratorColors(['observer', 'user-a']);
    expect(withoutB.find((c) => c.userId === 'user-a')!.color).toBe(mappingWithoutB.get('user-a')!.color);
    expect(reconcileLocalColor(observer.awareness, 'observer', 'Observer')).toBe(true);
    expect(reconcileLocalColor(observer.awareness, 'observer', 'Observer')).toBe(false);

    // B reconnects with a fresh client id and the same user id: the mapping
    // returns to the three-user agreement and B is not duplicated.
    const userBReconnected = createUserClient('user-b', 'Bob');
    applyAwareness(observer.awareness, encodeAwareness(userBReconnected.awareness));
    applyAwareness(userA.awareness, encodeAwareness(userBReconnected.awareness));
    const afterReconnect = collaboratorsFromAwareness(observer.awareness, []);
    const finalMapping = assignCollaboratorColors(['observer', 'user-a', 'user-b']);
    expect(afterReconnect.find((c) => c.userId === 'user-a')!.color).toBe(finalMapping.get('user-a')!.color);
    expect(afterReconnect.find((c) => c.userId === 'user-b')!.color).toBe(finalMapping.get('user-b')!.color);
    expect(afterReconnect.filter((c) => c.userId === 'user-b')).toHaveLength(1);

    destroyClients([userA, { doc: userBReconnected.doc }, { doc: observer.doc }]);
  });

  it('gives the same user in multiple tabs one color and one chip entry', () => {
    const tabA = makeAwareness();
    const tabB = makeAwareness();
    const tabC = makeAwareness();
    const observer = makeAwareness();
    tabA.awareness.setLocalState({
      user: { id: 'user-same', name: 'Sam' },
      cursor: { anchor: {}, head: {} },
    });
    tabB.awareness.setLocalState({ user: { id: 'user-same', name: 'Sam' } });
    tabC.awareness.setLocalState({ user: { id: 'user-other', name: 'Other' } });
    observer.awareness.setLocalState({ user: { id: 'observer', name: 'Me' } });

    for (const tab of [tabA, tabB, tabC]) {
      applyAwareness(observer.awareness, encodeAwareness(tab.awareness));
    }
    const all = collaboratorsFromAwareness(observer.awareness, []);
    const sameUserEntries = all.filter((c) => c.userId === 'user-same');
    expect(sameUserEntries).toHaveLength(2);
    expect(sameUserEntries[0].color).toBe(sameUserEntries[1].color);

    const remote = remoteCollaborators(all);
    expect(remote.filter((c) => c.userId === 'user-same')).toHaveLength(1);
    expect(remote.find((c) => c.userId === 'user-same')!.hasCursor).toBe(true);
    expect(remote.find((c) => c.userId === 'user-same')!.color).toBe(sameUserEntries[0].color);

    // Both tabs reconcile to their one shared color.
    for (const tab of [tabA, tabB]) {
      reconcileLocalColor(tab.awareness, 'user-same', 'Sam');
    }
    const colorA = (tabA.awareness.getLocalState() as { user: { color: string } }).user.color;
    const colorB = (tabB.awareness.getLocalState() as { user: { color: string } }).user.color;
    expect(colorA).toBe(colorB);
    expect(colorA).toBe(assignCollaboratorColors(['observer', 'user-same', 'user-other']).get('user-same')!.color);

    destroyClients([{ doc: tabA.doc }, { doc: tabB.doc }, { doc: tabC.doc }, { doc: observer.doc }]);
  });

  it('keeps deterministic colors when there are more active users than palette colors', () => {
    const ids = Array.from({ length: COLLABORATOR_COLORS.length + 3 }, (_, index) => `user-${index}`);
    const mapping = assignCollaboratorColors(ids);
    const reversed = assignCollaboratorColors([...ids].reverse());
    const expectedColors = new Set(COLLABORATOR_COLORS.map((c) => c.color));

    expect(mapping.size).toBe(ids.length);
    for (const id of ids) {
      expect(mapping.get(id)).toEqual(reversed.get(id));
      expect(expectedColors.has(mapping.get(id)!.color)).toBe(true);
    }
    // All palette colors are used, then colors repeat deterministically.
    expect(new Set(Array.from(mapping.values()).map((c) => c.color)).size).toBe(
      COLLABORATOR_COLORS.length,
    );

    const users = ids.map((id) => createUserClient(id, id));
    const observer = makeAwareness();
    observer.awareness.setLocalState({ user: { id: 'observer', name: 'Observer' } });
    for (const user of users) {
      applyAwareness(observer.awareness, encodeAwareness(user.awareness));
    }
    const display = collaboratorsFromAwareness(observer.awareness, []);
    expect(display).toHaveLength(ids.length + 1);
    const observerColor = display.find((c) => c.userId === 'observer')!.color;
    expect(observerColor).toBe(assignCollaboratorColors(['observer', ...ids]).get('observer')!.color);
    // A second observer that receives the users in the opposite order agrees.
    const observer2 = makeAwareness();
    observer2.awareness.setLocalState({ user: { id: 'observer', name: 'Observer' } });
    for (const user of [...users].reverse()) {
      applyAwareness(observer2.awareness, encodeAwareness(user.awareness));
    }
    const display2 = collaboratorsFromAwareness(observer2.awareness, []);
    for (const id of ids) {
      expect(display.find((c) => c.userId === id)!.color).toBe(
        display2.find((c) => c.userId === id)!.color,
      );
    }
    // Reconciliation is a no-op after the first fix, even with duplicates.
    reconcileLocalColor(observer.awareness, 'observer', 'Observer');
    expect(reconcileLocalColor(observer.awareness, 'observer', 'Observer')).toBe(false);

    destroyClients([...users, { doc: observer.doc }, { doc: observer2.doc }]);
  });

  it('matches published local color to the displayed color for cursor-only peers', () => {
    const mine = makeAwareness();
    mine.awareness.setLocalState({ user: buildAwarenessUser('u-me', 'Me', COLLABORATOR_COLORS[0]) });
    const cursorPeer = makeAwareness();
    cursorPeer.awareness.setLocalState({ cursor: { anchor: {}, head: {} } });
    applyAwareness(mine.awareness, encodeAwareness(cursorPeer.awareness));

    reconcileLocalColor(mine.awareness, 'u-me', 'Me');
    const published = (mine.awareness.getLocalState() as { user: { color: string } }).user.color;
    const displayed = collaboratorsFromAwareness(mine.awareness, []).find((c) => c.isLocal)!.color;
    expect(published).toBe(displayed);
    expect(displayed).toBe(
      assignCollaboratorColors(['u-me', `client:${cursorPeer.awareness.clientID}`]).get('u-me')!.color,
    );

    mine.doc.destroy();
    cursorPeer.doc.destroy();
  });
});
