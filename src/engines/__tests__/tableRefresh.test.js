import { describe, expect, test } from '@jest/globals';
import { createTableRefresher } from '../tableRefresh.js';

function setup() {
  const reads = [], applied = [];
  const table = name => ({
    fetch: () => new Promise(resolve => reads.push({ name, resolve })),
    apply: rows => applied.push([name, rows]),
  });
  return { reads, applied, refresher: createTableRefresher({ dishes: table('dishes'), ingredients: table('ingredients') }) };
}
const tick = () => new Promise(r => setTimeout(r, 0));

describe('table refresh', () => {
  test('reads only the tables asked for', async () => {
    const { reads, applied, refresher } = setup();
    const done = refresher.refresh(['dishes']);
    expect(reads.map(r => r.name)).toEqual(['dishes']);
    reads[0].resolve('new');
    await done;
    expect(applied).toEqual([['dishes', 'new']]);
  });

  test('an older response never overwrites a newer one', async () => {
    const { reads, applied, refresher } = setup();
    const first = refresher.refresh(['dishes']);
    const second = refresher.refresh(['dishes']);
    reads[1].resolve('newer');
    await second;
    reads[0].resolve('older');
    await first;
    expect(applied).toEqual([['dishes', 'newer']]);
  });

  test('reads again when the table was changed locally during the read', async () => {
    const { reads, applied, refresher } = setup();
    const done = refresher.refresh(['dishes']);
    refresher.touch('dishes');
    reads[0].resolve('stale');
    await tick();
    reads[1].resolve('fresh');
    await done;
    expect(applied).toEqual([['dishes', 'fresh']]);
  });
});
