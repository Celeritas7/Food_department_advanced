/**
 * Delayed deletes with Undo. The database delete is permanent, so it is held
 * back for a few seconds while the screen already hides the item.
 *
 * entry: { key, kind, ids, label, commit: () => Promise }
 *   - one pending delete per key;
 *   - only the newest one can be undone: scheduling another runs the previous;
 *   - commit reports its own errors; either way the entry is then dropped, so
 *     an item whose delete failed comes back on screen.
 */
export function createPendingDeletes({ delay = 5000, onChange = () => {} } = {}) {
  const entries = new Map();
  let newest = null;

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
    const done = () => { entries.delete(key); emit(); };
    // commit is called in this tick, so a page being hidden still sends it.
    let result;
    try { result = Promise.resolve(entry.commit()); } catch (err) { result = Promise.reject(err); }
    entry.running = result.then(done, done);
    emit();
    return entry.running;
  }

  return {
    schedule(entry) {
      if (entries.has(entry.key)) return false;
      if (newest) run(newest);
      entries.set(entry.key, { ...entry, timer: setTimeout(() => run(entry.key), delay) });
      newest = entry.key;
      emit();
      return true;
    },
    undo(key) {
      const entry = entries.get(key);
      if (!entry || entry.running) return false;
      clearTimeout(entry.timer);
      entries.delete(key);
      if (newest === key) newest = null;
      emit();
      return true;
    },
    /** Run everything still waiting; resolves when all have finished. */
    flush: () => Promise.all([...entries.keys()].map(run)),
  };
}
