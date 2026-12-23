import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createDeleteJournal, createPendingDeletes } from '../pendingDeletes.js';

function setup() {
  const runs = [], states = [];
  const pending = createPendingDeletes({ onChange: s => states.push(s) });
  const entry = (key, commit = async () => { runs.push(key); }) => ({ key, kind: 'dish', ids: [key], label: key, commit });
  return { pending, entry, runs, state: () => states.at(-1) };
}

describe('pending deletes', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('hides at once and deletes only after 5 s', async () => {
    const { pending, entry, runs, state } = setup();
    pending.schedule(entry('a'));
    expect(state().hidden.map(h => h.key)).toEqual(['a']);
    await jest.advanceTimersByTimeAsync(4999);
    expect(runs).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect(runs).toEqual(['a']);
    expect(state()).toEqual({ hidden: [], toast: null });
  });

  test('Undo sends nothing', async () => {
    const { pending, entry, runs, state } = setup();
    pending.schedule(entry('a'));
    expect(pending.undo('a')).toBe(true);
    await jest.advanceTimersByTimeAsync(10000);
    expect(runs).toEqual([]);
    expect(state()).toEqual({ hidden: [], toast: null });
  });

  test('a second delete runs the first and takes over the toast', async () => {
    const { pending, entry, runs, state } = setup();
    pending.schedule(entry('a'));
    pending.schedule(entry('b'));
    expect(runs).toEqual(['a']);
    expect(state().toast.key).toBe('b');
    expect(pending.undo('a')).toBe(false);
  });

  test('the same item cannot be pending twice', () => {
    const { pending, entry, runs } = setup();
    expect(pending.schedule(entry('a'))).toBe(true);
    expect(pending.schedule(entry('a'))).toBe(false);
    expect(runs).toEqual([]);
  });

  test('flush runs at once, and the timer does not run it again', async () => {
    const { pending, entry, runs } = setup();
    pending.schedule(entry('a'));
    const done = pending.flush();
    expect(runs).toEqual(['a']);
    await done;
    await jest.advanceTimersByTimeAsync(10000);
    expect(runs).toEqual(['a']);
  });

  test('a failed delete stops hiding the item', async () => {
    const { pending, entry, state } = setup();
    pending.schedule(entry('a', async () => { throw new Error('offline'); }));
    await jest.advanceTimersByTimeAsync(5000);
    expect(state().hidden).toEqual([]);
  });
});

describe('deletes left behind by a closed page', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
  const open = storage => {
    const states = [], journal = createDeleteJournal(storage);
    return { pending: createPendingDeletes({ onChange: s => states.push(s), journal }), journal, states };
  };
  const never = () => new Promise(() => {});
  const entry = commit => ({ key: 'dish:a', kind: 'dish', ids: ['a'], label: 'a deleted', commit });

  test('are finished on the next open, once, hidden and without an Undo toast', async () => {
    const storage = memory();
    const first = open(storage);
    first.pending.schedule(entry(never));
    first.pending.leave(); // the browser drops the request: it never settles

    const next = open(storage), runs = [];
    const done = next.pending.resume(async r => { runs.push(r.ids); });
    expect(next.states.at(-1)).toMatchObject({ hidden: [{ kind: 'dish', ids: ['a'] }], toast: null });
    await done;
    expect(runs).toEqual([['a']]);
    await open(storage).pending.resume(async r => { runs.push(r.ids); });
    expect(runs).toHaveLength(1);
  });

  test('are kept when the closing page sees its request fail', async () => {
    const storage = memory(), { pending, journal } = open(storage);
    pending.schedule(entry(async () => { throw new Error('cancelled'); }));
    await pending.leave();
    expect(journal.list()).toHaveLength(1);
    pending.back(); // the page came back, so the user saw the failure
    expect(journal.list()).toEqual([]);
  });

  test('do not include undone, finished or day-old deletes', async () => {
    const storage = memory(), { pending, journal } = open(storage);
    pending.schedule(entry(never));
    pending.undo('dish:a');
    expect(journal.list()).toEqual([]);
    pending.schedule(entry(async () => {}));
    await jest.advanceTimersByTimeAsync(5000);
    expect(journal.list()).toEqual([]);
    pending.schedule(entry(never));
    jest.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    expect(journal.list()).toEqual([]);
  });

  test('blocked or damaged storage does not break deleting', async () => {
    const blocked = () => { throw new Error('blocked'); };
    const { pending } = open({ getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(pending.schedule(entry(async () => {}))).toBe(true);
    await pending.flush();
    expect(createDeleteJournal({ ...memory(), getItem: () => '{bad' }).list()).toEqual([]);
  });
});
