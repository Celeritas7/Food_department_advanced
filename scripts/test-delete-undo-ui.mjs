// The real App against an in-memory backend (global fetch): an edit form
// opened during the Undo window must not drop the hidden ingredient, and a
// delete cut off by closing the page is finished on the next open. Also Undo
// after Eaten and Wasted, and dishes stored with the old 'Not Planned' spelling. And reminders: set on
// Ingredients, shown in Shop, restarted by a purchase. And Revert from the fridge back to Planned.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createServer } from 'vite';
import assert from 'node:assert/strict';

const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
const events = new EventTarget();
globalThis.window = Object.assign(events, { location: { href: 'http://localhost/', origin: 'http://localhost' }, scrollTo() {} });
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible', body: {}, createElement: () => ({}), head: { appendChild() {} } });

let db, requests, reverts, failDeletes, dropDeletes, failPatches, holdDishReads;
const reset = () => {
  requests = []; reverts = []; failDeletes = dropDeletes = failPatches = holdDishReads = false;
  const now = new Date().toISOString();
  const ing = (id, name) => ({ id, name, unit: 'g', stock_qty: 500, stock_status: 'known', shelf_life_days: 300, category: 'Vegetables', aliases: [], unit_conversions: [], purchased_at: now, last_updated: now });
  db = {
    ingredients: [ing('gar', 'Garlic'), ing('oni', 'Onion')],
    dishes: [{ id: 'rice', name: 'Fried rice', status: 'Planned', priority: 3 }],
    intermediates: [{ id: 'dashi', name: 'Dashi', unit: 'portions', stock_qty: 1, category: '' }],
    dish_ingredients: ['gar', 'oni'].map(id => ({ id: 'd' + id, dish_id: 'rice', ingredient_id: id, qty: 10, recipe_unit: 'g' })),
    intermediate_ingredients: ['gar', 'oni'].map(id => ({ id: 'i' + id, intermediate_id: 'dashi', ingredient_id: id, qty_per_unit: 10, recipe_unit: 'g' })),
    cook_history: [], dish_intermediates: [], general_shopping: [],
  };
};
const has = (table, id) => db[table].some(r => r.ingredient_id === id);

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url), method = init.method || 'GET';
  const table = url.pathname.split('/').pop().replace('food_department_', '');
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'content-range': `0-${body.length || 0}/${body.length || 0}` } });
  if (method !== 'GET') requests.push(`${method} ${table}`);
  if (holdDishReads && method === 'GET' && table === 'dishes') return new Promise(() => {});
  const match = row => [...url.searchParams].every(([k, v]) => {
    if (v.startsWith('eq.')) return String(row[k]) === v.slice(3);
    if (v.startsWith('not.in.(')) return !v.slice(8, -1).split(',').includes(String(row[k]));
    return true;
  });
  const body = init.body ? JSON.parse(init.body) : null;
  if (table === 'fd_mark_eaten') {
    const dish = db.dishes.find(d => d.id === body.p_dish_id), id = 'h' + requests.length;
    db.cook_history.push({ id, dish_id: dish.id, stored_at: dish.stored_at, notes: body.p_notes });
    Object.assign(dish, { status: 'Not planned', stored_at: null, last_cook_deductions: null });
    return reply({ success: true, history_id: id });
  }
  if (table === 'fd_undo_eaten') {
    const log = db.cook_history.find(h => h.id === body.p_history_id), dish = db.dishes.find(d => d.id === log?.dish_id);
    if (dish?.status !== 'Not planned') return reply({ message: 'Dish has moved on since it was marked eaten; cannot undo' }, 400);
    Object.assign(dish, { status: 'In Fridge', stored_at: log.stored_at });
    db.cook_history = db.cook_history.filter(h => h !== log);
    return reply({ success: true });
  }
  if (table === 'fd_revert_dish') {
    const dish = db.dishes.find(d => d.id === body.p_dish_id), from = dish.status;
    reverts.push([from, body.p_restore_stock]);
    if (from === 'In Fridge') Object.assign(dish, { status: 'Cooked', stored_at: null });
    else {
      if (body.p_restore_stock) for (const e of dish.last_cook_deductions.ingredients) db.ingredients.find(i => i.id === e.ingredient_id).stock_qty += e.qty_deducted;
      Object.assign(dish, { status: 'Planned', last_cook_deductions: null });
    }
    return reply({ from_status: from, to_status: dish.status });
  }
  if (table === 'fd_buy_ingredient') {
    const ing = db.ingredients.find(i => i.id === body.p_ingredient_id);
    Object.assign(ing, { stock_qty: ing.stock_qty + body.p_qty, purchased_at: body.p_purchased_at || new Date().toISOString() });
    return reply({ success: true, updatedIngredient: { ...ing } });
  }
  if (method === 'DELETE') {
    if (dropDeletes) return new Promise(() => {});
    if (failDeletes) return reply({ message: 'network down' }, 400);
    const gone = db[table].filter(match);
    db[table] = db[table].filter(r => !match(r));
    if (table === 'ingredients') for (const t of ['dish_ingredients', 'intermediate_ingredients']) db[t] = db[t].filter(l => !gone.some(g => g.id === l.ingredient_id));
    return reply([]);
  }
  if (method === 'PATCH') {
    if (failPatches) return reply({ message: 'network down' }, 400);
    const hit = db[table].filter(match);
    hit.forEach(r => Object.assign(r, body));
    return reply((new Headers(init.headers).get('accept') || '').includes('pgrst.object') ? hit[0] : hit);
  }
  if (method === 'POST') {
    const parent = table === 'dish_ingredients' ? 'dish_id' : 'intermediate_id';
    for (const row of body) {
      const old = db[table].find(r => r[parent] === row[parent] && r.ingredient_id === row.ingredient_id);
      if (old) Object.assign(old, row); else db[table].push({ id: 'n' + db[table].length, ...row });
    }
    return reply([]);
  }
  return reply(db[table]);
};

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
let tree;
const textOf = n => (typeof n === 'string' ? n : (n.children || []).map(textOf).join(''));
const label = b => b.props['aria-label'] || textOf(b).replace(/\s+/g, ' ').trim();
const nodes = () => tree.root.findAll(n => typeof n.type === 'string' && (n.type === 'button' || n.props.role === 'button'));
const find = name => nodes().find(b => label(b) === name) || nodes().find(b => label(b).includes(name));
const text = () => textOf(tree.root);
const until = async (check, what) => {
  for (let i = 0; i < 300; i++) { if (check()) return; await act(() => new Promise(r => setTimeout(r, 10))); }
  assert.fail('Timed out waiting for ' + what);
};
const event = { stopPropagation() {}, preventDefault() {} };
const click = async name => { await until(() => find(name), 'button ' + name); await act(async () => { await find(name).props.onClick(event); }); };
// Like a real tap: does not wait for the action to finish.
const tap = async name => { await until(() => find(name), 'button ' + name); await act(async () => { find(name).props.onClick(event); }); };
const submit = () => act(async () => { await tree.root.findByType('form').props.onSubmit(event); });
const openApp = async page => {
  sessionStorage.setItem('fd_page', page);
  sessionStorage.setItem('fd_dishTab', 'planner');
  await act(async () => { tree = TestRenderer.create(React.createElement(App)); });
  await until(() => !text().includes('Connecting to database'), 'the first load');
};
const closeApp = () => { act(() => tree.unmount()); tree = null; };
const deleteGarlic = async () => { await click('Garlic'); await click('Delete'); await until(() => text().includes('Garlic deleted'), 'the Undo toast'); };
const formOpen = () => tree.root.findAllByType('form').length > 0;

let App;
try {
  App = (await server.ssrLoadModule('/src/App.jsx')).default;

  // Undo while no form is open: nothing is sent, the recipes are untouched.
  reset(); await openApp('ing'); await deleteGarlic(); await click('Undo');
  assert.deepEqual(requests, []);
  await until(() => find('Garlic'), 'Garlic to come back');
  closeApp();

  for (const [name, page, edit, table] of [
    ['dish', 'dish', 'Edit dish', 'dish_ingredients'],
    ['preparation', 'int', 'Edit', 'intermediate_ingredients'],
  ]) {
    // Opening the form ends the Undo window: delete first, then fill the form.
    reset(); await openApp('ing'); await deleteGarlic();
    await click(page === 'dish' ? 'Dishes' : 'More'); if (page === 'int') await click('Preps');
    await click(edit); await until(formOpen, `the ${name} form`);
    assert.ok(!find('Undo'), `${name}: no Undo behind an open form`);
    assert.ok(requests.includes('DELETE ingredients'), `${name}: the delete ran before the form opened`);
    closeApp();

    // The delete fails: the form must include the ingredient, and saving keeps it.
    reset(); await openApp('ing'); await deleteGarlic(); failDeletes = true;
    await click(page === 'dish' ? 'Dishes' : 'More'); if (page === 'int') await click('Preps');
    await click(edit); await until(formOpen, `the ${name} form`); failDeletes = false;
    assert.ok(textOf(tree.root.findByType('form')).includes('Garlic'), `${name}: the form shows the restored ingredient`);
    const qty = tree.root.findByType('form').findAllByType('input').filter(i => i.props.type === 'number').at(-1);
    await act(async () => { qty.props.onChange({ target: { value: '25' } }); });
    await submit(); await until(() => !formOpen(), `the ${name} to save`);
    assert.ok(has(table, 'gar'), `${name}: saving must not drop the restored ingredient`);
    assert.ok(requests.some(r => r === `POST ${table}`), `${name}: the edit was saved`);
    closeApp();
  }

  // Page closed during the Undo window: the request is lost, the next open sends it.
  reset(); await openApp('ing'); await deleteGarlic(); dropDeletes = true;
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  closeApp();
  assert.ok(db.ingredients.some(i => i.id === 'gar'), 'the closed page did not delete it');
  dropDeletes = false; requests.length = 0;
  await openApp('ing');
  await until(() => !db.ingredients.some(i => i.id === 'gar'), 'the left-over delete');
  assert.ok(!find('Garlic') && find('Onion'));
  assert.deepEqual(requests, ['DELETE ingredients']);
  closeApp(); requests.length = 0;
  await openApp('ing');
  assert.deepEqual(requests, [], 'it is sent only once');
  closeApp();

  // Wasted and Eaten: Undo puts the dish back in the fridge and removes the log.
  const storedAt = new Date(Date.now() - 2 * 86400000).toISOString();
  const amounts = { ingredients: [{ ingredient_id: 'gar', qty_deducted: 37 }], intermediates: [] };
  const inFridge = () => { reset(); Object.assign(db.dishes[0], { status: 'In Fridge', stored_at: storedAt, last_cook_deductions: amounts }); };
  const openFridge = async () => { await openApp('dish'); await click('Fridge'); };
  for (const [name, act1, message] of [
    ['Wasted', () => click('Wasted'), 'Fried rice logged as wasted'],
    ['Eaten', async () => { await click('Eaten'); await click('Confirm'); }, 'Fried rice marked eaten'],
  ]) {
    inFridge(); await openFridge(); await act1();
    await until(() => text().includes(message) && find('Undo'), `${name}: the Undo toast`);
    assert.equal(db.cook_history.length, 1);
    await click('Undo'); await until(() => find('Wasted'), `${name}: the dish to come back`);
    assert.deepEqual([db.dishes[0].status, db.dishes[0].stored_at, db.cook_history.length], ['In Fridge', storedAt, 0]);
    await until(() => text().includes('is back in the fridge'), 'the confirmation');
    assert.deepEqual(db.dishes[0].last_cook_deductions, amounts, `${name}: the cooked amounts are kept for restoring stock`);
    assert.ok(!find('Undo'));
    closeApp();
  }
  // Cooked again on another device: this device's old amounts are not written.
  // And if writing them back fails, the undo still stands and says so.
  for (const recooked of [true, false]) {
    inFridge(); await openFridge();
    if (recooked) db.dishes[0].stored_at = new Date().toISOString();
    await click('Wasted'); await until(() => find('Undo'), 'the Undo toast');
    if (!recooked) failPatches = true;
    await click('Undo'); await until(() => text().includes("will use the recipe's amounts"), 'the warning');
    assert.equal(db.dishes[0].status, 'In Fridge');
    assert.notDeepEqual(db.dishes[0].last_cook_deductions, amounts);
    closeApp();
  }
  // Wasted and undone twice, the second time before the list is read again.
  inFridge(); await openFridge(); await click('Wasted'); await until(() => find('Undo'), 'the first Undo');
  holdDishReads = true;
  await tap('Undo'); await until(() => text().includes('is back in the fridge'), 'the first undo');
  await tap('Wasted'); await until(() => find('Undo'), 'the second Undo');
  assert.equal(db.dishes[0].last_cook_deductions, null);
  await tap('Undo'); await until(() => !find('Undo') && db.dishes[0].status === 'In Fridge', 'the second undo');
  await until(() => db.dishes[0].last_cook_deductions, 'the cooked amounts after a quick second Undo');
  assert.deepEqual(db.dishes[0].last_cook_deductions, amounts);
  closeApp();
  // From Today, then the dish is changed elsewhere: Undo says why it cannot run.
  inFridge(); await openApp('today'); await click('✅ Eaten'); await until(() => find('Undo'), 'Undo on Today');
  db.dishes[0].status = 'Planned';
  await click('Undo'); await until(() => text().includes('Undo failed: Dish has moved on'), 'the reason');
  closeApp();
  // Undo while Edit Dish is open: saving the form must not put the old status
  // back, but a status picked in the form is still saved.
  for (const picked of [null, 'Planned']) {
    inFridge(); await openFridge(); await click('Wasted'); await until(() => find('Undo'), 'the Wasted Undo');
    await click('Plan'); await click('Edit dish'); await until(formOpen, 'the dish form');
    await click('Undo'); await until(() => db.dishes[0].status === 'In Fridge', 'the undo');
    const form = tree.root.findByType('form');
    if (picked) {
      const select = form.findAllByType('select').find(s => s.props.value === 'Not planned');
      await act(async () => { select.props.onChange({ target: { value: picked } }); });
    } else {
      await act(async () => { form.findAllByType('input')[0].props.onChange({ target: { value: 'Egg fried rice' } }); });
    }
    await submit(); await until(() => !formOpen(), 'the dish to save');
    assert.equal(db.dishes[0].status, picked || 'In Fridge');
    if (!picked) assert.equal(db.dishes[0].name, 'Egg fried rice');
    closeApp();
  }
  // One Undo at a time, whichever came last.
  inFridge(); await openApp('ing'); await deleteGarlic(); await click('Dishes'); await click('Fridge'); await click('Wasted');
  await until(() => text().includes('logged as wasted') && !text().includes('Garlic deleted'), 'Wasted to replace the delete Undo');
  assert.ok(requests.includes('DELETE ingredients'));
  await click('Ingredients'); await click('Onion'); await click('Delete');
  await until(() => text().includes('Onion deleted') && !text().includes('logged as wasted'), 'the delete to replace the Wasted Undo');
  await click('Undo');
  assert.ok(!find('Undo') && db.cook_history.length === 1, 'undoing the delete does not bring the older Undo back');
  closeApp();

  // Rows with the old 'Not Planned' spelling sort, count and select like
  // 'Not planned' ones, and looking at them writes nothing.
  reset();
  db.dishes = [['Miso rolls', 'Not Planned', 2], ['Toast', 'Not planned', 3], ['Egg fry', 'Not Planned', 4], ['Old curry', 'Cooked', 1], ['Soup', 'Planned', 5]]
    .map(([name, status, priority]) => ({ id: name, name, status, priority }));
  await openApp('dish'); await click('🗂️');
  const order = tree.root.findAllByType('h3').map(textOf).map(t => t.replace(/^\S+ /, ''));
  assert.deepEqual(order, ['Soup', 'Miso rolls', 'Toast', 'Egg fry', 'Old curry']);
  assert.ok(!text().includes('Not Planned'));
  await click('Manage'); await until(() => text().includes('Manage Dish Status'), 'Manage dishes');
  await until(() => text().includes('Not planned: 3'), 'all three in the Not planned count');
  assert.deepEqual(requests, []);
  assert.equal(db.dishes.filter(d => d.status === 'Not Planned').length, 2, 'the stored rows are untouched');
  // The saved row comes back with the old spelling after an unrelated edit.
  closeApp(); await openApp('dish'); await click('Edit dish'); await until(formOpen, 'the dish form');
  await act(async () => { tree.root.findByType('form').findAllByType('input')[0].props.onChange({ target: { value: 'Miso pork rolls' } }); });
  await submit(); await until(() => !formOpen(), 'the dish to save');
  assert.ok(db.dishes.some(d => d.name === 'Miso pork rolls' && d.status === 'Not Planned'));
  assert.ok(text().includes('Miso pork rolls') && !text().includes('Not Planned'));
  closeApp();

  // Reminders. `day` is a local date n days from today, like the app's.
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(v => String(v).padStart(2, '0')).join('-'); };
  const garlic = () => db.ingredients[0];
  const due = () => garlic().reminder_next_due;
  // "Remind me" and the days picker save a due date; once reached, Shop shows it.
  reset(); await openApp('ing'); await click('Garlic'); await click('Remind me');
  await until(() => due(), 'the due date');
  assert.deepEqual([garlic().has_reminder, garlic().restock_reminder_days, due()], [true, 7, day(7)]);
  await until(() => tree.root.findAll(n => n.props['aria-label'] === 'Reminder interval').length, 'the days picker');
  await act(async () => { tree.root.find(n => n.type === 'select' && n.props['aria-label'] === 'Reminder interval').props.onChange({ target: { value: '14' } }); });
  await until(() => due() === day(14), 'the due date for the new days');
  await click('Reminder on'); await until(() => garlic().has_reminder === false, 'the reminder to go off');
  await until(() => find('Remind me'), 'Remind me');
  await click('Remind me'); await until(() => garlic().has_reminder, 'the reminder to come back');
  assert.deepEqual([garlic().restock_reminder_days, due()], [14, day(14)]);
  closeApp();
  garlic().reminder_next_due = day(0); // the day has come
  await openApp('shop'); await until(() => text().includes('Reminders Due (1)'), 'the reminder in Shop');
  closeApp();

  // Buying an overdue item from Shop, with the days filled in or blank.
  for (const [name, days, fill, savedDays, expected] of [
    ['blank', 7, {}, 7, day(7)],
    ['blank, bought 2 days ago', 7, { date: day(-2) }, 7, day(5)],
    ['blank, no days saved', null, {}, null, null],
    ['10 days', 7, { number: '10' }, 10, day(10)],
  ]) {
    reset(); Object.assign(garlic(), { has_reminder: true, restock_reminder_days: days, reminder_next_due: day(-5) });
    await openApp('shop'); await until(() => text().includes('Reminders Due (1)'), `${name}: the overdue reminder`);
    await click('Buy'); await until(() => find('Cancel'), 'the Buy dialog');
    for (const [type, value] of Object.entries(fill)) {
      const input = tree.root.findAll(n => n.type === 'input' && n.props.type === type).at(-1);
      await act(async () => { input.props.onChange({ target: { value } }); });
    }
    await act(async () => { await nodes().filter(b => label(b) === 'Buy').at(-1).props.onClick(event); });
    await until(() => !text().includes('Reminders Due'), `${name}: the reminder to leave Shop`);
    assert.equal(garlic().stock_qty, 501, name);
    assert.deepEqual([garlic().restock_reminder_days, due()], [savedDays, expected], name);
    closeApp();
  }

  // An item without a reminder does not get one from a blank purchase.
  reset(); await openApp('ing'); await click('Garlic'); await click('Buy'); await until(() => find('Cancel'), 'the Buy dialog');
  await act(async () => { await nodes().filter(b => label(b) === 'Buy').at(-1).props.onClick(event); });
  await until(() => garlic().stock_qty === 501 && !find('Cancel'), 'the purchase');
  assert.deepEqual([garlic().has_reminder, due(), requests.includes('PATCH ingredients')], [undefined, undefined, false]);
  closeApp();

  // Revert: Fridge → Cooked moves the dish at once; only Cooked → Planned asks
  // about stock, and the answer decides whether the cooked amounts come back.
  for (const [answer, restored, stock] of [['Yes, restore stock', true, 537], ['No, just change status', false, 500]]) {
    inFridge(); await openFridge(); await click('Revert');
    await until(() => db.dishes[0].status === 'Cooked' && text().includes('In Fridge → Cooked'), 'the move to Cooked');
    assert.ok(!text().includes('Restore ingredient stock?'), 'no stock question from the fridge');
    assert.deepEqual([reverts, garlic().stock_qty], [[['In Fridge', false]], 500]);
    await click('🗂️'); await click('Revert');
    await until(() => text().includes('Restore ingredient stock?'), 'the stock question');
    assert.equal(db.dishes[0].status, 'Cooked', 'nothing moves before the answer');
    await click('Cancel'); assert.equal(reverts.length, 1, 'Cancel changes nothing');
    await click('Revert'); await click(answer);
    await until(() => db.dishes[0].status === 'Planned', 'the move to Planned');
    assert.deepEqual([reverts[1], garlic().stock_qty], [['Cooked', restored], stock], answer);
    closeApp();
  }

  console.log('Delete/Undo app checks passed: Undo returns an eaten or wasted dish to the fridge with its cooked amounts, even twice in a row, and also when an edit form is then saved; Undo sends nothing; dish and preparation forms wait for a pending delete and keep an ingredient whose delete failed; a delete cut off by closing the page is finished once on the next open; the old Not Planned spelling is read as Not planned; reminders set on Ingredients reach Shop and restart after a purchase; Revert asks about stock only from Cooked to Planned.');
} catch (error) { console.error(error); process.exitCode = 1; }
finally { if (tree) act(() => tree.unmount()); await server.close(); }
process.exit();
