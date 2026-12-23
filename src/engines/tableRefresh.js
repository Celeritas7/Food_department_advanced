/**
 * Re-reads only the tables asked for, without letting an older response
 * overwrite newer data:
 *   - if a newer refresh of a table has started, this one does not apply it;
 *   - if the table was changed locally while the read was running (touch),
 *     it is read again.
 *
 * tables: { name: { fetch: () => Promise<rows>, apply: rows => void } }
 */
export function createTableRefresher(tables) {
  const latest = {};
  const edits = {};
  return {
    touch(name) { edits[name] = (edits[name] || 0) + 1; },
    async refresh(names) {
      const mine = {};
      for (const name of names) mine[name] = latest[name] = (latest[name] || 0) + 1;
      const current = name => latest[name] === mine[name];
      const applied = {};
      let pending = names;
      while (pending.length) {
        const seen = pending.map(name => edits[name] || 0);
        const results = await Promise.all(pending.map(name => tables[name].fetch()));
        const again = [];
        pending.forEach((name, i) => {
          if (!current(name)) return;
          if ((edits[name] || 0) !== seen[i]) { again.push(name); return; }
          tables[name].apply(results[i]);
          applied[name] = results[i];
        });
        pending = again;
      }
      return applied;
    },
  };
}
