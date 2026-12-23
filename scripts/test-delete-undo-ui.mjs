// The real App against an in-memory backend (global fetch): an edit form
// opened during the Undo window must not drop the hidden ingredient, and a
// delete cut off by closing the page is finished on the next open.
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

let db, requests, failDeletes, dropDeletes;
const reset = () => {
  requests = []; failDeletes = dropDeletes = false;
  const now = new Date().toISOString();
  const ing = (id, name) => ({ id, name, unit: 'g', stock_qty: 500, stock_status: 'known', shelf_life_days: 300, category: 'Vegetables', aliases: [], unit_conversions: [], purchased_at: now, last_updated: now });
  db = {
    ingredients: [ing('gar', 'Garlic'), ing('oni', 'Onion')],
    dishes: [{ id: 'rice', name: 'Fried rice', status: 'Planned', priority: 3 }],
    intermediates: [{ id: 'dashi', name: 'Dashi', unit: 'portions', stock_qty: 1, category: '' }],
    dish_ingredients: ['gar', 'oni'].map(id => ({ id: 'd' + id, dish_id: 'rice', ingredient_id: id, qty: 10, recipe_unit: 'g' })),
    intermediate_ingredients: ['gar', 'oni'].map(id => ({ id: 'i' + id, intermediate_id: 'dashi', ingredient_id: id, qty_per_unit: 10, recipe_unit: 'g' })),
    dish_intermediates: [], general_shopping: [],
  };
};
const has = (table, id) => db[table].some(r => r.ingredient_id === id);

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url), method = init.method || 'GET';
  const table = url.pathname.split('/').pop().replace('food_department_', '');
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'content-range': `0-${body.length || 0}/${body.length || 0}` } });
  if (method !== 'GET') requests.push(`${method} ${table}`);
  const match = row => [...url.searchParams].every(([k, v]) => {
    if (v.startsWith('eq.')) return String(row[k]) === v.slice(3);
    if (v.startsWith('not.in.(')) return !v.slice(8, -1).split(',').includes(String(row[k]));
    return true;
  });
  const body = init.body ? JSON.parse(init.body) : null;
  if (method === 'DELETE') {
    if (dropDeletes) return new Promise(() => {});
    if (failDeletes) return reply({ message: 'network down' }, 400);
    const gone = db[table].filter(match);
    db[table] = db[table].filter(r => !match(r));
    if (table === 'ingredients') for (const t of ['dish_ingredients', 'intermediate_ingredients']) db[t] = db[t].filter(l => !gone.some(g => g.id === l.ingredient_id));
    return reply([]);
  }
  if (method === 'PATCH') { const hit = db[table].filter(match); hit.forEach(r => Object.assign(r, body)); return reply(hit[0]); }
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

  console.log('Delete/Undo app checks passed: Undo sends nothing; dish and preparation forms wait for a pending delete and keep an ingredient whose delete failed; a delete cut off by closing the page is finished once on the next open.');
} catch (error) { console.error(error); process.exitCode = 1; }
finally { if (tree) act(() => tree.unmount()); await server.close(); }
process.exit();
