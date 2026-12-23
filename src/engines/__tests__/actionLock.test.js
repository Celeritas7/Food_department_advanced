import { describe, expect, test } from '@jest/globals';
import { createActionLock } from '../actionLock.js';

describe('action lock', () => {
  test('ignores a second tap with the same key, but not another key', async () => {
    const lock = createActionLock();
    let release, runs = 0;
    const slow = () => { runs++; return new Promise(r => { release = r; }); };
    const first = lock.run('buy:milk', slow);
    expect(lock.isBusy('buy:milk')).toBe(true);
    await expect(lock.run('buy:milk', slow)).resolves.toBeUndefined();
    await expect(lock.run('buy:egg', async () => 'ok')).resolves.toBe('ok');
    release('done');
    await expect(first).resolves.toBe('done');
    expect(runs).toBe(1);
    expect(lock.isBusy('buy:milk')).toBe(false);
  });

  test('frees the key after an error', async () => {
    const lock = createActionLock();
    await expect(lock.run('k', async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect(lock.isBusy('k')).toBe(false);
  });
});
