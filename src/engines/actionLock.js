/**
 * One action per key at a time. A second call with a key that is still running
 * is ignored (resolves to undefined), so a double tap cannot run it twice.
 */
export function createActionLock(onChange = () => {}) {
  const active = new Set();
  return {
    isBusy: key => active.has(key),
    async run(key, action) {
      if (active.has(key)) return undefined;
      active.add(key);
      onChange(active);
      try {
        return await action();
      } finally {
        active.delete(key);
        onChange(active);
      }
    },
  };
}
