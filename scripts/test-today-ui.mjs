// Phone-first layout checks without a browser or production connection:
// Today sections and actions, More rows, Shop without the expiry tab, and
// the 4 Dishes sub-tabs with their Planned / Cooked chips and old-state migration.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createServer } from 'vite';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.sessionStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
};

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const load = async path => (await server.ssrLoadModule(path)).default;
const TodayPage = await load('/src/components/pages/TodayPage.jsx');
const MorePage = await load('/src/components/pages/MorePage.jsx');
const ShopPage = await load('/src/components/pages/ShopPage.jsx');
const DishesPage = await load('/src/components/pages/DishesPage.jsx');

let tree;
const text = () => JSON.stringify(tree.toJSON());
const buttons = () => tree.root.findAllByType('button');
const textOf = n => (typeof n === 'string' ? n : (n.children || []).map(textOf).join(''));
const label = n => textOf(n).replace(/\s+/g, ' ').trim();
const button = name => buttons().find(b => label(b) === name || label(b).startsWith(name));
const click = async name => { const b = button(name); assert.ok(b, 'Missing button ' + name); await act(async () => { await b.props.onClick({ stopPropagation() {} }); }); };
const render = el => act(() => { tree = TestRenderer.create(el); });

const sp = (status, daysRemaining) => ({ status, daysRemaining });
const ingredients = [
  { id: 'milk', name: 'Milk', unit: 'ml', stock_qty: 500, shelf_life_days: 7, _spoilage: sp('NearExpiry', 1) },
  { id: 'lemon', name: 'Lemon', unit: 'pieces', stock_qty: 2, shelf_life_days: 14, _spoilage: sp('Expired', -2) },
  { id: 'rice', name: 'Rice', unit: 'g', stock_qty: 900, shelf_life_days: 365, _spoilage: sp('Fresh', 200) },
];
const dishes = [
  { id: 'curry', name: 'Curry', status: 'In Fridge', stored_at: new Date(Date.now() - 4 * 86400000).toISOString(), priority: 3 },
  { id: 'pud', name: 'Pudding', status: 'Planned', priority: 3, _availability: { canCook: true, completeness: 100 } },
  { id: 'onig', name: 'Onigiri', status: 'In Progress', priority: 3, _availability: { canCook: true, completeness: 100 } },
  { id: 'pie', name: 'Milk pie', status: 'Not planned', priority: 3, _availability: { canCook: false, completeness: 50, missing: [{ ingredientId: 'x' }], missingInts: [] } },
  { id: 'cake', name: 'Cake', status: 'Cooked', priority: 3, _availability: { canCook: true } },
];
const dishIngs = [
  { dish_id: 'pud', ingredient_id: 'milk', qty: 200 },
  { dish_id: 'pie', ingredient_id: 'milk', qty: 300 },
  { dish_id: 'onig', ingredient_id: 'rice', qty: 150 },
];

try {
  // ─── Today ───
  const calls = [];
  render(React.createElement(TodayPage, {
    ingredients, dishes, dishIngs, toBuyCount: 5,
    onMarkEaten: (d, notes) => calls.push(['eaten', d.id, notes]),
    onClearIngredient: async (ing, reason) => { calls.push(['clear', ing.id, reason]); return { logId: 'log1', prevStockQty: ing.stock_qty }; },
    onUndoClearIngredient: async (ing, logId, prev) => calls.push(['undo', ing.id, logId, prev]),
    onBuy: ing => calls.push(['buy', ing.id]),
    onCook: d => calls.push(['cook', d.id]),
    onRecipe: d => calls.push(['recipe', d.id]),
    onOpenDishes: () => calls.push(['dishes']),
    onOpenShop: () => calls.push(['shop']),
  }));
  const t = text();
  for (const s of ['2 to use soon', '1 in the fridge', '5 to buy', 'Eat first from the fridge', 'Use soon', 'Ready to cook', 'To buy', '4 days in the fridge'])
    assert.ok(t.includes(s), 'Today is missing: ' + s);
  assert.ok(!t.includes('Rice'), 'Fresh rice must not be in Use soon');
  assert.ok(!t.includes('Cake'), 'Cooked dish must not be offered');
  // Ready to cook: In Progress first, then Planned; not-ready dish not offered there
  const cookButtons = buttons().filter(b => label(b) === 'Cook');
  assert.ok(cookButtons.length >= 2);
  await click('✅ Eaten'); assert.deepEqual(calls.at(-1), ['eaten', 'curry', null]);
  await click('Buy'); assert.deepEqual(calls.at(-1), ['buy', 'lemon'], 'Buy is offered for the expired item');
  assert.equal(buttons().filter(b => label(b) === 'Buy').length, 1, 'Buy only where it applies');
  await click('✓ Used up');
  await click('Used it'); assert.deepEqual(calls.at(-1), ['clear', 'lemon', 'used']);
  assert.ok(text().includes('marked as used up'), 'Undo toast shown');
  await click('Undo'); assert.deepEqual(calls.at(-1), ['undo', 'lemon', 'log1', 2]);
  await click('See all'); assert.deepEqual(calls.at(-1), ['dishes']);
  await click('Open the shopping list'); assert.deepEqual(calls.at(-1), ['shop']);
  act(() => tree.unmount());

  // Empty states
  render(React.createElement(TodayPage, { ingredients: [], dishes: [], dishIngs: [], toBuyCount: 0, onOpenShop() {} }));
  for (const s of ['Nothing in the fridge right now.', 'Nothing is about to expire.', "Nothing can be cooked with what's in stock yet.", 'Nothing to buy'])
    assert.ok(text().includes(s), 'Empty state missing: ' + s);
  act(() => tree.unmount());

  // ─── More ───
  const opened = [];
  render(React.createElement(MorePage, { onOpen: k => opened.push(k) }));
  for (const name of ['Preps', 'Fermentation batches', 'Categories', 'Data and backup']) await click(name); // row label then hint
  assert.deepEqual(opened, ['int', 'fermentation', 'cat', 'data']);
  act(() => tree.unmount());

  // ─── Shop: no Use It Up tab, In Stock reachable from the list ───
  render(React.createElement(ShopPage, {
    shoppingList: { toBuy: 1, list: [
      { id: 'milk', name: 'Milk', unit: 'ml', stock: 100, needed: 400, deficit: 300, toBuy: true, priority: 3 },
      { id: 'rice', name: 'Rice', unit: 'g', stock: 900, needed: 150, deficit: 0, toBuy: false, priority: 3 },
    ] },
    ingredients, dishes: [{ ...dishes[2] }], dishIngs, dishInts: [], intermediates: [], onBuy() {},
  }));
  assert.ok(!text().includes('Use It Up'), 'Use It Up tab removed');
  assert.ok(!text().includes('Expiring Ingredients'), 'Expiry list removed from Shop');
  await click('✓ Already in stock for these dishes (1)');
  assert.ok(text().includes('Rice') && text().includes('Back to shopping list'));
  await click('← Back to shopping list');
  assert.ok(text().includes('Shopping List'));
  act(() => tree.unmount());

  // ─── Dishes: 4 sub-tabs, chips, migration of old saved tabs ───
  const dishProps = { dishes, dishIngs, dishInts: [], ingredients, intermediates: [], onAdd() {}, onEdit() {}, onCook() {}, onQuickStatus() {}, onManage() {}, onRecipe() {}, onStoreInFridge() {}, onMarkEaten() {}, onMarkWasted() {}, onRevert() {} };
  const tabLabels = () => tree.root.findAllByProps({ role: 'group', 'aria-label': 'Dish views' })[0].findAllByType('button').map(b => label(b).replace(/\d+$/, '').trim());

  store.set('fd_dishTab', 'planned');
  render(React.createElement(DishesPage, dishProps));
  assert.deepEqual(tabLabels(), ['📖Plan', '🔥Cooking', '🧊Fridge', '🗂️All']);
  assert.equal(store.get('fd_dishTab'), 'planner');
  assert.equal(button('📋 Planned only').props['aria-pressed'], true, 'old Planned tab → Plan + Planned only');
  assert.ok(text().includes('Pudding') && !text().includes('Milk pie'));
  await click('📋 Planned only');
  assert.ok(text().includes('Milk pie'), 'Plan without the chip is the Menu Planner');
  act(() => tree.unmount());

  store.set('fd_dishTab', 'cooked');
  render(React.createElement(DishesPage, dishProps));
  assert.equal(store.get('fd_dishTab'), 'all');
  assert.equal(button('✅ Cooked').props['aria-pressed'], true, 'old Cooked tab → All + Cooked');
  assert.ok(text().includes('Cake') && !text().includes('Pudding'));
  act(() => tree.unmount());

  store.set('fd_dishTab', 'progress');
  render(React.createElement(DishesPage, dishProps));
  assert.ok(text().includes('Onigiri') && !text().includes('Pudding'), 'old In Progress → Cooking');
  act(() => tree.unmount());

  // ─── Unplan with Undo, on the Plan tab ───
  const statusCalls = [];
  let current = dishes;
  const onQuickStatus = async (d, status, options) => {
    statusCalls.push([d.id, status, !!options?.quiet]);
    current = current.map(x => x.id === d.id ? { ...x, status } : x);
    tree.update(React.createElement(DishesPage, { ...dishProps, dishes: current, onQuickStatus }));
    return true;
  };
  store.set('fd_dishTab', 'planner');
  store.set('fd_dishPlannedOnly', '1');
  render(React.createElement(DishesPage, { ...dishProps, onQuickStatus }));
  assert.ok(button('Planned ▾'), 'status menu is offered on the Plan tab');
  await click('⏸️ Unplan');
  assert.deepEqual(statusCalls.at(-1), ['pud', 'Not planned', true]);
  assert.ok(text().includes('No planned dishes') && text().includes('unplanned'), 'list is empty and Undo is offered');
  await click('Undo');
  assert.deepEqual(statusCalls.at(-1), ['pud', 'Planned', false]);
  assert.ok(button('⏸️ Unplan'), 'Undo brings the dish back');
  act(() => tree.unmount());

  // ─── A dish that cannot be cooked says what is missing ───
  const cooked = [];
  const short = { id: 'palak', name: 'Palak paneer', status: 'In Progress', priority: 3, _availability: { canCook: false, completeness: 0,
    missingIngredients: [{ name: 'Spinach', required: 200, available: 50, unit: 'g' }, { name: 'Paneer', required: 100, available: 0, unit: 'g' }], missingIntermediates: [] } };
  store.set('fd_dishTab', 'progress');
  render(React.createElement(DishesPage, { ...dishProps, dishes: [short], onCook: d => cooked.push(d.id) }));
  assert.ok(!button('Need 2 more').props.disabled, 'greyed Cook button stays tappable');
  await click('Need 2 more');
  assert.ok(text().includes('Spinach: need 200 g, have 50 g') && text().includes('Paneer: none in stock'));
  assert.deepEqual(cooked, [], 'nothing is cooked');
  await click('Close');
  assert.ok(!text().includes('Paneer: none in stock'));
  act(() => tree.unmount());

  // ─── Saving buttons are disabled ───
  const { BusyContext } = await server.ssrLoadModule('/src/components/ui/Busy.jsx');
  const BuyDialog = await load('/src/components/forms/BuyDialog.jsx');
  render(React.createElement(BusyContext.Provider, { value: key => key === 'buy:milk' },
    React.createElement(BuyDialog, { ingredient: ingredients[0], onBuy() {}, onCancel() {} })));
  assert.equal(button('Saving…').props.disabled, true, 'Buy is disabled while saving');
  act(() => tree.unmount());
  tree = null;

  console.log('Today layout checks passed: Today sections, actions, undo and empty states; More rows; Shop without the expiry tab and In Stock link; 4 Dishes tabs, Planned/Cooked chips and saved-tab migration; Unplan with Undo, the Need N more sheet and the busy Buy button.');
} catch (error) { console.error(error); process.exitCode = 1; }
finally { if (tree) act(() => tree.unmount()); await server.close(); }
