/**
 * Today screen helpers and saved-state migration.
 * Run with: npm test -- src/engines/__tests__/today.test.js
 */
import {
  daysSince, getUseSoonItems, getExpirySuggestions, getFridgeDishes, getReadyDishes,
  migratePage, migrateDishTab, MORE_PAGES,
} from '../today.js';

const sp = (status, daysRemaining) => ({ status, daysRemaining });

describe('getUseSoonItems', () => {
  const ings = [
    { id: 'a', name: 'Milk', stock_qty: 1, shelf_life_days: 7, _spoilage: sp('NearExpiry', 2) },
    { id: 'b', name: 'Lemon', stock_qty: 2, shelf_life_days: 14, _spoilage: sp('Expired', -3) },
    { id: 'c', name: 'Rice', stock_qty: 5, shelf_life_days: 365, _spoilage: sp('Fresh', 200) },
    { id: 'd', name: 'Salt', stock_qty: 9, shelf_life_days: null, _spoilage: sp('Expired', -9) },
    { id: 'e', name: 'Used cream', stock_qty: 0, shelf_life_days: 5, _spoilage: sp('Expired', -1) },
  ];
  it('keeps in-stock perishables that are expired or near expiry, most urgent first', () => {
    expect(getUseSoonItems(ings).map(i => i.id)).toEqual(['b', 'a']);
  });
  it('returns an empty list for no input', () => {
    expect(getUseSoonItems()).toEqual([]);
  });
});

describe('getExpirySuggestions', () => {
  const useSoon = [
    { id: 'milk', name: 'Milk', _spoilage: sp('NearExpiry', 1) },
    { id: 'lemon', name: 'Lemon', _spoilage: sp('Expired', -2) },
  ];
  const dishes = [
    { id: 'pud', name: 'Pudding', status: 'Planned', _availability: { canCook: true, completeness: 100 } },
    { id: 'tart', name: 'Lemon tart', status: 'Not planned', _availability: { canCook: true, completeness: 100 } },
    { id: 'pie', name: 'Milk pie', status: 'Planned', _availability: { canCook: false, completeness: 50, missing: [{}], missingInts: [] } },
    { id: 'old', name: 'Cooked milk', status: 'Cooked', _availability: { canCook: true } },
    { id: 'none', name: 'Toast', status: 'Planned', _availability: { canCook: true } },
  ];
  const links = [
    { dish_id: 'pud', ingredient_id: 'milk' },
    { dish_id: 'tart', ingredient_id: 'lemon' },
    { dish_id: 'pie', ingredient_id: 'milk' },
    { dish_id: 'old', ingredient_id: 'milk' },
    { dish_id: 'none', ingredient_id: 'bread' },
  ];
  it('ranks ready dishes with fresh items first, then ones using an expired item, then not ready', () => {
    const out = getExpirySuggestions(dishes, links, useSoon);
    expect(out.map(s => s.dish.id)).toEqual(['pud', 'tart', 'pie']);
    expect(out[1].usesExpired).toBe(true);
    expect(out[2].missingCount).toBe(1);
  });
  it('is empty when nothing is expiring', () => {
    expect(getExpirySuggestions(dishes, links, [])).toEqual([]);
  });
});

describe('getFridgeDishes', () => {
  const now = new Date('2026-12-17T12:00:00+09:00').getTime();
  it('lists In Fridge dishes oldest first with whole days stored', () => {
    const out = getFridgeDishes([
      { id: 'new', status: 'In Fridge', stored_at: '2026-12-16T12:00:00+09:00' },
      { id: 'old', status: 'In Fridge', stored_at: '2026-12-12T12:00:00+09:00' },
      { id: 'cooked', status: 'Cooked' },
    ], now);
    expect(out.map(f => [f.dish.id, f.days])).toEqual([['old', 5], ['new', 1]]);
  });
  it('treats a future or missing date safely', () => {
    expect(daysSince(null, now)).toBeNull();
    expect(daysSince('2026-12-20T00:00:00Z', now)).toBe(0);
  });
});

describe('getReadyDishes', () => {
  it('keeps cookable, not-yet-cooked dishes: In Progress, then Planned, then others', () => {
    const ok = { canCook: true };
    const out = getReadyDishes([
      { id: 'np', name: 'B', status: 'Not planned', priority: 1, _availability: ok },
      { id: 'pl', name: 'C', status: 'Planned', priority: 3, _availability: ok },
      { id: 'ip', name: 'D', status: 'In Progress', priority: 3, _availability: ok },
      { id: 'boost', name: 'E', status: 'Planned', priority: 3, _availability: ok, _priorityBoost: [{ daysRemaining: 1 }] },
      { id: 'short', name: 'F', status: 'In Progress', _availability: { canCook: false } },
      { id: 'fridge', name: 'G', status: 'In Fridge', _availability: ok },
      { id: 'done', name: 'H', status: 'Cooked', _availability: ok },
    ]);
    expect(out.map(d => d.id)).toEqual(['ip', 'boost', 'pl', 'np']);
  });
});

describe('saved-state migration', () => {
  it('maps the removed Expiry page to Today and unknown pages to Today', () => {
    expect(migratePage('alert')).toBe('today');
    expect(migratePage(null)).toBe('today');
    expect(migratePage('nonsense')).toBe('today');
    expect(migratePage('shop')).toBe('shop');
    expect(migratePage('fermentation')).toBe('fermentation');
  });
  it('highlights More for the pages it opens', () => {
    expect(MORE_PAGES).toEqual(expect.arrayContaining(['int', 'data', 'cat', 'fermentation', 'more']));
  });
  it('maps the old six dish tabs onto four tabs plus filter chips', () => {
    expect(migrateDishTab('planner')).toEqual({ tab: 'planner', plannedOnly: false, cookedOnly: false });
    expect(migrateDishTab('planned')).toEqual({ tab: 'planner', plannedOnly: true, cookedOnly: false });
    expect(migrateDishTab('progress')).toEqual({ tab: 'progress', plannedOnly: false, cookedOnly: false });
    expect(migrateDishTab('cooked')).toEqual({ tab: 'all', plannedOnly: false, cookedOnly: true });
    expect(migrateDishTab('fridge')).toEqual({ tab: 'fridge', plannedOnly: false, cookedOnly: false });
    expect(migrateDishTab('all')).toEqual({ tab: 'all', plannedOnly: false, cookedOnly: false });
    expect(migrateDishTab(null)).toEqual({ tab: 'planner', plannedOnly: false, cookedOnly: false });
  });
  it('keeps a saved chip on its own tab', () => {
    expect(migrateDishTab('planner', true)).toEqual({ tab: 'planner', plannedOnly: true, cookedOnly: false });
    expect(migrateDishTab('all', false, true)).toEqual({ tab: 'all', plannedOnly: false, cookedOnly: true });
  });
});
