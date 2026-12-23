/**
 * Delayed deletes with Undo. The database delete is permanent, so it is held
 * back for a few seconds while the screen already hides the item.
 *
 * entry: { key, kind, ids, label, commit: () => Promise }
 *   - one pending delete per key;
 *   - only the newest one can be undone: scheduling another runs the previous;
 *   - commit reports its own errors; either way the entry is then dropped, so
 *     an item whose delete failed comes back on screen.
 *
 * A browser drops requests sent while a page closes, so waiting deletes are
 * also written to `journal`; `resume` finishes them when the app next opens.
 */
const NO_JOURNAL = { list: () => [], add() {}, remove() {} };

export function createPendingDeletes({ delay = 5000, onChange = () => {}, journal = NO_JOURNAL } = {}) {
  const entries = new Map();
  let newest = null;
  let leaving = false;
  const finishedWhileLeaving = new Set();

  const emit = () => onChange({
    hidden: [...entries.values()].map(({ key, kind, ids }) => ({ key, kind, ids })),
    toast: newest ? { key: newest, label: entries.get(newest).label } : null,
  });

  function run(key) {
    const entry = entries.get(key);
    if (!entry) return Promise.resolve();
    if (entry.running) return entry.running;
    clearTimeout(entry.timer);
    if (newest === key) newest = null;
    const done = () => {
      entries.delete(key);
      // A closing page may cancel the request, so its result cannot be trusted.
      if (leaving) finishedWhileLeaving.add(key); else journal.remove(key);
      emit();
    };
    // commit is called in this tick, so a page being hidden still sends it.
    let result;
    try { result = Promise.resolve(entry.commit()); } catch (err) { result = Promise.reject(err); }
    entry.running = result.then(done, done);
    emit();
    return entry.running;
  }

  /** Run everything still waiting; resolves when all have finished. */
  const flush = () => Promise.all([...entries.keys()].map(run));

  return {
    flush,
    schedule(entry) {
      if (entries.has(entry.key)) return false;
      if (newest) run(newest);
      entries.set(entry.key, { ...entry, timer: setTimeout(() => run(entry.key), delay) });
      newest = entry.key;
      journal.add({ key: entry.key, kind: entry.kind, ids: entry.ids });
      emit();
      return true;
    },
    undo(key) {
      const entry = entries.get(key);
      if (!entry || entry.running) return false;
      clearTimeout(entry.timer);
      entries.delete(key);
      if (newest === key) newest = null;
      journal.remove(key);
      emit();
      return true;
    },
    /** Finish deletes a closed page left behind. No Undo: that window is over. */
    resume(commitFor) {
      const left = journal.list().filter(r => !entries.has(r.key));
      for (const r of left) entries.set(r.key, { ...r, commit: () => commitFor(r) });
      return Promise.all(left.map(r => run(r.key)));
    },
    /** The page is closing or being put aside: try now, keep the journal. */
    leave() { leaving = true; return flush(); },
    /** The same page came back (browser Back): its requests did settle. */
    back() {
      leaving = false;
      finishedWhileLeaving.forEach(key => { if (!entries.has(key)) journal.remove(key); });
      finishedWhileLeaving.clear();
    },
  };
}

/**
 * Journal kept in localStorage. Records older than `maxAge` are dropped, so an
 * item is not deleted long after it came back on another device.
 */
export function createDeleteJournal(storage, { name = 'fd_pendingDeletes', maxAge = 24 * 60 * 60 * 1000, now = Date.now } = {}) {
  const list = () => {
    try {
      const rows = JSON.parse(storage.getItem(name) || '[]');
      return Array.isArray(rows)
        ? rows.filter(r => r?.key && r.kind && Array.isArray(r.ids) && now() - r.at < maxAge) : [];
    } catch { return []; }
  };
  // Storage can be blocked or full; Undo still works, only `resume` is lost.
  const save = rows => { try { if (rows.length) storage.setItem(name, JSON.stringify(rows)); else storage.removeItem(name); } catch { /* ignored */ } };
  return {
    list,
    add: record => save([...list().filter(r => r.key !== record.key), { ...record, at: now() }]),
    remove: key => save(list().filter(r => r.key !== key)),
  };
}
