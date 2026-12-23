import { describe, expect, test } from '@jest/globals';
import { checkDishAvailability } from '../availability.js';
import { missingCount, missingLines } from '../missingItems.js';

describe('missing items', () => {
  test('words what the availability engine reports', () => {
    const dish = { id: 'd', status: 'Planned' };
    const availability = checkDishAvailability(dish,
      [{ dish_id: 'd', ingredient_id: 's', qty: 200 }, { dish_id: 'd', ingredient_id: 'p', qty: 100 }],
      [{ dish_id: 'd', intermediate_id: 'x', qty: 2 }],
      [{ id: 's', name: 'Spinach', unit: 'g', stock_qty: 50 }, { id: 'p', name: 'Paneer', unit: 'g', stock_qty: 0 }],
      [{ id: 'x', name: 'Dashi', stock_qty: 1 }]);
    expect(missingCount(availability)).toBe(3);
    expect(missingLines(availability)).toEqual([
      'Spinach: need 200 g, have 50 g', 'Paneer: none in stock', 'Dashi: need 2, have 1']);
  });
  test('passes on the engine reason, e.g. an unknown quantity', () => {
    expect(missingLines({ missingIngredients: [{ name: 'Salt', reason: 'Check stock' }] })).toEqual(['Salt: Check stock']);
  });
});
