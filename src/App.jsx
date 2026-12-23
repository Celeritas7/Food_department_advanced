/**
 * App.jsx — Main Application Component
 * Orchestrates state, engines, and page routing
 */
import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import * as db from './services/db.js';
import supabase from './config/supabase.js';
import { computeSpoilage } from './engines/spoilage.js';
import { checkDishAvailability, checkIntermediateAvailability } from './engines/availability.js';
import { aggregateRequirements } from './engines/quantity.js';
import { computePriorityPropagation } from './engines/priorityPropagation.js';
import { computeDynamicPriority } from './engines/dynamicPriority.js';
import { runAtomicPrepare, runAtomicBuy, runAtomicStoreInFridge, runAtomicMarkEaten } from './engines/storageAtomicity.js';
import { migratePage, MORE_PAGES, getUseSoonItems } from './engines/today.js';
import { createActionLock } from './engines/actionLock.js';
import { createTableRefresher } from './engines/tableRefresh.js';
import { createPendingDeletes, createDeleteJournal } from './engines/pendingDeletes.js';
import UndoToast from './components/ui/UndoToast';
import { BusyContext } from './components/ui/Busy.jsx';

// UI Components
import Toast from './components/ui/Toast';
import Modal from './components/ui/Modal';
import { PkgIcon, DishIcon, CartIcon, TodayIcon, MoreIcon } from './components/ui/Icons';

// Pages
import IngredientsPage from './components/pages/IngredientsPage';
import PrepsPage from './components/pages/PrepsPage';
import DishesPage from './components/pages/DishesPage';
import ShopPage from './components/pages/ShopPage';
import TodayPage from './components/pages/TodayPage';
import MorePage from './components/pages/MorePage';

// Forms
import IngredientForm from './components/forms/IngredientForm';
import BuyDialog from './components/forms/BuyDialog';
import IntermediateForm from './components/forms/IntermediateForm';
import PrepareDialog from './components/forms/PrepareDialog';

// Opened occasionally — loaded on first use so the first page load is smaller
const RecipePage = lazy(() => import('./components/pages/RecipePage'));
const FermentationTracker = lazy(() => import('./components/fermentation/FermentationTracker'));
const DataPage = lazy(() => import('./components/pages/DataPage'));
const CategoryManagerPage = lazy(() => import('./components/pages/CategoryManagerPage'));
const DishManagerPanel = lazy(() => import('./components/pages/DishManagerPanel'));
const DishForm = lazy(() => import('./components/forms/DishForm'));
const CookDialog = lazy(() => import('./components/forms/CookDialog'));

// The delete manager owns the 5 s timer; the toast only goes away with it.
const noop = () => {};

const PageLoading = () => (
  <div className="min-h-[40vh] flex items-center justify-center text-sm text-warm-gray">Loading…</div>
);

export default function App() {
  // ─── State (persisted in sessionStorage) ───────────────
  // Today is the home page. Old saved values (e.g. the removed 'alert'
  // Expiry tab) are mapped to a page that still exists.
  const [page, setPageRaw] = useState(() => {
    const p = migratePage(sessionStorage.getItem('fd_page'));
    sessionStorage.setItem('fd_page', p);
    return p;
  });
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);
  const [modal, setModal] = useState({});
  const [recipeDish, setRecipeDishRaw] = useState(null);
  // Recipe open before a page reload — restored once on the first load, then
  // cleared so later reloads (after cooking, editing…) never reopen it.
  const pendingRecipeDishIdRef = useRef(sessionStorage.getItem('fd_recipeDishId') || null);

  // Wrap setters to persist
  const setPage = (p) => { setPageRaw(p); sessionStorage.setItem('fd_page', p); };
  const setRecipeDish = (dOrFn) => {
    if (typeof dOrFn === 'function') {
      setRecipeDishRaw(prev => {
        const next = dOrFn(prev);
        sessionStorage.setItem('fd_recipeDishId', next?.id || '');
        return next;
      });
    } else {
      setRecipeDishRaw(dOrFn);
      sessionStorage.setItem('fd_recipeDishId', dOrFn?.id || '');
    }
  };

  // Raw data from Supabase
  const [allIngredients, setIngredients] = useState([]);
  const [allIntermediates, setIntermediates] = useState([]);
  const [allDishes, setDishes] = useState([]);
  const [allDishIngs, setDishIngs] = useState([]);
  const [allDishInts, setDishInts] = useState([]);
  const [allIntIngs, setIntIngs] = useState([]);
  const [allGeneralItems, setGeneralShoppingItems] = useState([]);

  // Deletes waiting out their Undo window. Everything below reads the lists
  // without them, so a refresh cannot bring a hidden item back.
  const [deletes, setDeletes] = useState({ hidden: [], toast: null });
  const [pending] = useState(() => createPendingDeletes({ onChange: setDeletes, journal: createDeleteJournal(localStorage) }));
  const visible = useMemo(() => {
    const ids = kind => new Set(deletes.hidden.filter(h => h.kind === kind).flatMap(h => h.ids));
    const gone = { dish: ids('dish'), ingredient: ids('ingredient'), intermediate: ids('intermediate'), general: ids('general') };
    const without = (rows, ...rules) => rules.every(([, set]) => !set.size) ? rows
      : rows.filter(r => rules.every(([column, set]) => !set.has(r[column])));
    return {
      ingredients: without(allIngredients, ['id', gone.ingredient]),
      intermediates: without(allIntermediates, ['id', gone.intermediate]),
      dishes: without(allDishes, ['id', gone.dish]),
      dishIngs: without(allDishIngs, ['dish_id', gone.dish], ['ingredient_id', gone.ingredient]),
      dishInts: without(allDishInts, ['dish_id', gone.dish], ['intermediate_id', gone.intermediate]),
      intIngs: without(allIntIngs, ['intermediate_id', gone.intermediate], ['ingredient_id', gone.ingredient]),
      general: without(allGeneralItems, ['id', gone.general]),
    };
  }, [deletes.hidden, allIngredients, allIntermediates, allDishes, allDishIngs, allDishInts, allIntIngs, allGeneralItems]);
  const { ingredients, intermediates, dishes, dishIngs, dishInts, intIngs } = visible;
  const generalShoppingItems = visible.general;

  // Leaving or hiding the page ends the Undo window.
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') pending.flush(); };
    const onLeave = () => { pending.leave(); };
    const onBack = () => { pending.back(); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('pageshow', onBack);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('pageshow', onBack);
    };
  }, [pending]);

  const notify = useCallback((msg, type = 'error') => setToast({ msg, type, key: Date.now() }), []);

  // ─── Data Loading ────────────────────────────────────
  // Each table can be re-read on its own, so an action refreshes only what it
  // changed. patch* are local edits: they stop a read that is already running
  // from putting old rows back.
  const [data] = useState(() => {
    const refresher = createTableRefresher({
      ingredients: { fetch: db.fetchIngredients, apply: setIngredients },
      intermediates: { fetch: db.fetchIntermediates, apply: setIntermediates },
      dishes: { fetch: db.fetchDishes, apply: setDishes },
      dishIngs: { fetch: db.fetchDishIngredients, apply: setDishIngs },
      dishInts: { fetch: db.fetchDishIntermediates, apply: setDishInts },
      intIngs: { fetch: db.fetchIntermediateIngredients, apply: setIntIngs },
      general: { fetch: db.getGeneralShoppingItems, apply: setGeneralShoppingItems },
    });
    const patch = (name, set) => update => { refresher.touch(name); set(update); };
    return {
      refresher,
      patchIngredients: patch('ingredients', setIngredients),
      patchIntermediates: patch('intermediates', setIntermediates),
      patchDishes: patch('dishes', setDishes),
      patchDishIngs: patch('dishIngs', setDishIngs),
      patchDishInts: patch('dishInts', setDishInts),
      patchIntIngs: patch('intIngs', setIntIngs),
      patchGeneral: patch('general', setGeneralShoppingItems),
    };
  });
  const { refresher, patchIngredients, patchIntermediates, patchDishes, patchDishIngs, patchDishInts, patchIntIngs, patchGeneral } = data;
  const patchDish = (id, changes) => patchDishes(prev => prev.map(d => d.id === id ? { ...d, ...changes } : d));

  // Used after a save: the save already succeeded, so a failed re-read is
  // reported on its own and never as a failed action.
  const refresh = useCallback(async (...names) => {
    try { await refresher.refresh(names); }
    catch (err) { notify('Could not refresh data: ' + err.message); }
  }, [refresher, notify]);
  const refreshDishes = () => refresh('dishes');
  const refreshLinks = () => refresh('dishes', 'dishIngs', 'dishInts');
  const refreshStock = () => refresh('ingredients', 'intermediates');

  const loadAll = useCallback(async () => {
    try {
      const loaded = await refresher.refresh(['ingredients', 'intermediates', 'dishes', 'dishIngs', 'dishInts', 'intIngs', 'general']);

      // Restore recipeDish from saved ID after the first load only
      const pendingId = pendingRecipeDishIdRef.current;
      if (pendingId && loaded.dishes) {
        pendingRecipeDishIdRef.current = null;
        const found = loaded.dishes.find(d => d.id === pendingId);
        if (found) setRecipeDishRaw(found);
      }
    } catch (err) {
      notify('Failed to load data: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, [refresher, notify]);

  useEffect(() => { loadAll(); }, [loadAll]);

  // ─── Busy state ──────────────────────────────────────
  const [busyKeys, setBusyKeys] = useState(() => new Set());
  const [lock] = useState(() => createActionLock(keys => setBusyKeys(new Set(keys))));
  const isBusy = useCallback(key => busyKeys.has(key), [busyKeys]);
  // Close only the modal the save came from, not one opened while it ran.
  const closeModal = opened => setModal(current => current === opened ? {} : current);

  // ─── Enriched Data (engines) ─────────────────────────
  const ingredientsWithSpoilage = useMemo(() =>
    ingredients.map(i => ({ ...i, _spoilage: computeSpoilage(i) })),
    [ingredients]
  );

  // Phase D: dynamic priority. `priority` below is the EFFECTIVE priority
  // (raised by soon-expiring ingredients) so colours, sorting, the shopping
  // list and inherited priority all follow it. The stored value stays in
  // `_manualPriority` — the only one forms read and save.
  const prioritizedDishes = useMemo(() => {
    const dyn = computeDynamicPriority(dishes, dishIngs, ingredientsWithSpoilage);
    return dishes.map(d => {
      const p = dyn.get(d.id);
      return { ...d, priority: p.priority, _manualPriority: p.manualPriority, _priorityBoost: p.boostedBy, _expiredIngredients: p.expired };
    });
  }, [dishes, dishIngs, ingredientsWithSpoilage]);

  // Inherited priority — propagated from planned dishes via intermediates.
  // Each intermediate carries its inputs as `input_ingredients` (snake_case
  // shape the engine accepts) so the propagation can reach raw ingredients.
  const inheritedPriorities = useMemo(() => {
    const intermediatesWithInputs = intermediates.map(i => ({
      ...i,
      input_ingredients: intIngs.filter(ii => ii.intermediate_id === i.id),
    }));
    return computePriorityPropagation(prioritizedDishes, dishIngs, dishInts, intermediatesWithInputs).ingredientPriorities;
  }, [prioritizedDishes, dishIngs, dishInts, intermediates, intIngs]);

  const enrichedIngredients = useMemo(() =>
    ingredientsWithSpoilage.map(i => ({
      ...i,
      _inheritedPriority: inheritedPriorities.get(i.id) ?? null,
    })),
    [ingredientsWithSpoilage, inheritedPriorities]
  );

  const enrichedIntermediates = useMemo(() =>
    intermediates.map(t => ({
      ...t,
      _availability: checkIntermediateAvailability(t, intIngs, ingredients),
    })),
    [intermediates, intIngs, ingredients]
  );

  const enrichedDishes = useMemo(() =>
    prioritizedDishes.map(d => ({
      ...d,
      _availability: checkDishAvailability(d, dishIngs, dishInts, ingredients, intermediates),
    })),
    [prioritizedDishes, dishIngs, dishInts, ingredients, intermediates]
  );

  const shoppingList = useMemo(() =>
    aggregateRequirements(prioritizedDishes, dishIngs, dishInts, intIngs, ingredients, intermediates),
    [prioritizedDishes, dishIngs, dishInts, intIngs, ingredients, intermediates]
  );

  // Same rule as Today's "Use soon" list so the badge matches the list
  const urgentCount = useMemo(() => getUseSoonItems(enrichedIngredients).length, [enrichedIngredients]);

  // ─── Actions: Ingredients ────────────────────────────
  const handleAddIngredient = (data) => lock.run('ing:new', async () => {
    const opened = modal;
    try {
      const created = await db.addIngredient(data);
      patchIngredients(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      closeModal(opened);
      notify(`Added ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  });

  const handleEditIngredient = (data) => {
    const opened = modal;
    const { id } = opened.data;
    return lock.run(`ing:${id}`, async () => {
      try {
        const updated = await db.updateIngredient(id, data);
        patchIngredients(prev => prev.map(i => i.id === id ? updated : i));
        closeModal(opened);
        notify(`Updated ${data.name}`, 'success');
      } catch (err) { notify('Failed: ' + err.message); }
    });
  };

  const handleBuyIngredient = (qty, purchasedAt, remindInDays) => {
    const opened = modal;
    const { id } = opened.data;
    return lock.run(`buy:${id}`, async () => {
      const apply = row => patchIngredients(prev => prev.map(i => i.id === id ? row : i));
      try {
        const { updatedIngredient } = await runAtomicBuy(supabase, id, qty, purchasedAt);
        apply(updatedIngredient);
      } catch (err) { return notify(err.message); }
      // Optional: a "Remind me in N days" entry on the Buy dialog sets the
      // reminder's next due date relative to this purchase. Blank → untouched.
      // The stock is already saved here, so a failure must not invite a second Buy.
      let reminderError = null;
      if (remindInDays > 0) {
        try {
          const due = new Date();
          due.setDate(due.getDate() + remindInDays);
          const nextDue = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
          apply(await db.updateIngredient(id, { hasReminder: true, reminderNextDue: nextDue }));
        } catch (err) { reminderError = err; }
      }
      closeModal(opened);
      if (reminderError) notify('Stock updated, but the reminder was not saved: ' + reminderError.message);
      else notify(purchasedAt ? 'Stock updated (backdated)' : 'Stock updated', 'success');
    });
  };

  const handleToggleReminder = async (ing, hasReminder) => {
    try {
      const days = hasReminder ? (ing.restock_reminder_days || 7) : undefined;
      const updated = await db.updateIngredientReminder(ing.id, hasReminder, days);
      patchIngredients(prev => prev.map(i => i.id === ing.id ? updated : i));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleChangeReminderDays = async (ing, days) => {
    try {
      const updated = await db.updateIngredientReminder(ing.id, true, days);
      patchIngredients(prev => prev.map(i => i.id === ing.id ? updated : i));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleMarkReminderChecked = async (ing) => {
    try {
      const updated = await db.updateIngredient(ing.id, { lastReminderChecked: new Date().toISOString() });
      patchIngredients(prev => prev.map(i => i.id === ing.id ? updated : i));
      notify(`${ing.name} checked`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // ─── Delete with Undo ────────────────────────────────
  // The rows leave the screen at once; the database delete runs when the Undo
  // window ends. `forget` drops them (and rows the database cascades) locally.
  const without = (column, id) => rows => rows.filter(r => r[column] !== id);
  const deleteKinds = {
    ingredient: { lockKey: 'delete-ing', remove: db.deleteIngredient, forget: id => {
      patchIngredients(without('id', id));
      patchDishIngs(without('ingredient_id', id));
      patchIntIngs(without('ingredient_id', id));
    } },
    intermediate: { lockKey: 'delete-int', remove: db.deleteIntermediate, forget: id => {
      patchIntermediates(without('id', id));
      patchIntIngs(without('intermediate_id', id));
      patchDishInts(without('intermediate_id', id));
    } },
    dish: { lockKey: 'delete-dish', remove: db.deleteDish, forget: id => {
      patchDishes(without('id', id));
      patchDishIngs(without('dish_id', id));
      patchDishInts(without('dish_id', id));
    } },
    general: { lockKey: 'delete-gen', remove: db.deleteGeneralShoppingItem, forget: id => patchGeneral(without('id', id)) },
  };
  const commitDelete = ({ kind, ids }) => Promise.all(ids.map(id => {
    const { lockKey, remove, forget } = deleteKinds[kind];
    return lock.run(`${lockKey}:${id}`, async () => {
      try {
        await remove(id);
        forget(id);
      } catch (err) { notify('Delete failed: ' + err.message); }
    });
  }));
  const deleteLater = (kind, ids, name) => {
    setEatenUndo(null);
    pending.schedule({
      key: `${kind}:${ids.join(',')}`, kind, ids, label: `${name} deleted`,
      commit: () => commitDelete({ kind, ids }),
    });
  };
  // Only one app-level Undo is offered at a time: the newest replaces the last.
  const [eatenUndo, setEatenUndo] = useState(null); // { historyId, dish, message }
  const dismissEatenUndo = useCallback(() => setEatenUndo(null), []);

  // Finish deletes left waiting when the page was last closed.
  useEffect(() => { pending.resume(commitDelete); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Forms that load recipe links open only once waiting deletes have finished.
  // Otherwise the form is filled without the hidden item and, after an Undo or
  // a failed delete, saving it would drop that item from the recipe.
  const openWithLinks = async next => { await pending.flush(); setModal(next); };

  const handleDeleteIngredient = ing => deleteLater('ingredient', [ing.id], ing.name);

  // ─── Actions: Used Up (Phase C2) ─────────────────────
  // Zeroes an expiring ingredient's stock and logs the reason. Returns the
  // undo payload (logId + prevStockQty) so the calling page can offer a
  // 5-second Undo before the action becomes permanent.
  const handleClearIngredient = useCallback((ingredient, reason) => lock.run(`used:${ingredient.id}`, async () => {
    try {
      const log = await db.logUsage(ingredient.id, ingredient.stock_qty, ingredient.unit, reason);
      const updated = await db.updateIngredient(ingredient.id, { stockQty: 0 });
      patchIngredients(prev => prev.map(i => i.id === ingredient.id ? updated : i));
      return { logId: log.id, prevStockQty: ingredient.stock_qty };
    } catch (err) {
      notify('Failed: ' + err.message);
      return null;
    }
  }), [lock, patchIngredients, notify]);

  const handleUndoClearIngredient = useCallback((ingredient, logId, prevStockQty) => lock.run(`used:${ingredient.id}`, async () => {
    try {
      const updated = await db.updateIngredient(ingredient.id, { stockQty: prevStockQty, stockStatus: ingredient.stock_status || (ingredient.in_stock && !prevStockQty ? 'have_unknown' : 'known') });
      await db.deleteUsageLog(logId);
      patchIngredients(prev => prev.map(i => i.id === ingredient.id ? updated : i));
    } catch (err) {
      notify('Undo failed: ' + err.message);
    }
  }), [lock, patchIngredients, notify]);

  // ─── Actions: Intermediates ──────────────────────────
  const handleAddIntermediate = (data) => lock.run('int:new', async () => {
    const opened = modal;
    try {
      const created = await db.addIntermediate(data);
      patchIntermediates(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      closeModal(opened);
      notify(`Added ${data.name}`, 'success');
      await refresh('intermediates', 'intIngs');
    } catch (err) { notify('Failed: ' + err.message); }
  });

  const handleEditIntermediate = (data) => {
    const opened = modal;
    const { id } = opened.data;
    return lock.run(`int:${id}`, async () => {
      try {
        await pending.flush();
        const updated = await db.updateIntermediate(id, data);
        patchIntermediates(prev => prev.map(t => t.id === id ? updated : t));
        closeModal(opened);
        notify(`Updated ${data.name}`, 'success');
      } catch (err) { notify('Failed: ' + err.message); }
      // Also after an error: the row or some links may already be written.
      await refresh('intermediates', 'intIngs');
    });
  };

  const handlePrepareIntermediate = (units) => {
    const opened = modal;
    const inter = opened.data;
    return lock.run(`prep:${inter.id}`, async () => {
      try {
        await pending.flush();
        await runAtomicPrepare(supabase, inter.id, units);
        closeModal(opened);
        notify(`Prepared ${units} ${inter.unit} of ${inter.name}`, 'success');
        await refreshStock();
      } catch (err) { notify(err.message); }
    });
  };

  const handleDeleteIntermediate = inter => deleteLater('intermediate', [inter.id], inter.name);

  // ─── Actions: Dishes ─────────────────────────────────
  const handleAddDish = (data) => lock.run('save-dish:new', async () => {
    const opened = modal;
    try {
      const created = await db.addDish(data);
      patchDishes(prev => [...prev, created]);
      closeModal(opened);
      notify(`Added ${data.name}`, 'success');
      await refreshLinks();
    } catch (err) { notify('Failed: ' + err.message); }
  });

  // `data` carries recipeIngredients / recipeIntermediates only when the form
  // changed them (see DishForm).
  const handleEditDish = (data) => {
    const opened = modal;
    const { id } = opened.data;
    return lock.run(`save-dish:${id}`, async () => {
      const linksChanged = data.recipeIngredients !== undefined || data.recipeIntermediates !== undefined;
      try {
        if (linksChanged) await pending.flush();
        const updated = await db.updateDish(id, data);
        patchDish(id, updated);
        // Show the new links at once; the re-read below is authoritative.
        const replace = rows => prev => [...prev.filter(r => r.dish_id !== id), ...rows];
        if (data.recipeIngredients) patchDishIngs(replace(data.recipeIngredients.map(e => ({ dish_id: id, ingredient_id: e.ingredientId, qty: e.qty || 1, recipe_unit: e.unitOverride || null }))));
        if (data.recipeIntermediates) patchDishInts(replace(data.recipeIntermediates.map(e => ({ dish_id: id, intermediate_id: e.intermediateId, qty: e.qty || 1 }))));
        closeModal(opened);
        notify(`Updated ${data.name}`, 'success');
      } catch (err) { notify('Failed: ' + err.message); }
      // Also after an error: the dish row or some links may already be written.
      if (linksChanged) await refreshLinks();
    });
  };

  // Phase E1 — route Cook taps through the override dialog so the user
  // can correct "recipe says 200g, I used 400g" at the source instead of
  // leaving phantom stock behind.
  const handleCookDish = (dish) => {
    if (lock.isBusy(`status:${dish.id}`)) return notify('Still saving — try again in a moment', 'warn');
    if (dish.status === 'Cooked') return notify('Dish is already cooked');
    if (dish._availability && !dish._availability.canCook) {
      const missing = [
        ...(dish._availability.missingIngredients || []).map(m => `${m.name}: ${m.reason || `${m.deficit} ${m.unit}`}`),
        ...(dish._availability.missingIntermediates || []).map(m => `${m.name} ${m.required - m.available}`),
      ].join(', ');
      return notify(missing ? `Missing: ${missing}` : `Cannot cook ${dish.name}`);
    }
    openWithLinks({ type: 'cookDish', data: dish });
  };

  const handleConfirmCook = (ingredientOverrides, intermediateOverrides) => {
    const opened = modal;
    const dish = opened.data;
    if (!dish) return;
    return lock.run(`cook:${dish.id}`, async () => {
      try {
        await pending.flush();
        await db.cookDishWithOverrides(dish.id, ingredientOverrides, intermediateOverrides);
        patchDish(dish.id, { status: 'Cooked' });
        closeModal(opened);
        notify(`${dish.name} cooked!`, 'success');
        await refresh('dishes', 'ingredients', 'intermediates');
      } catch (err) { notify(err.message || 'Cook failed'); }
    });
  };

  const handleStoreInFridge = (dish) => lock.run(`fridge:${dish.id}`, async () => {
    try {
      await runAtomicStoreInFridge(supabase, dish.id);
      patchDish(dish.id, { status: 'In Fridge', stored_at: new Date().toISOString() });
      notify(`${dish.name} stored in fridge`, 'success');
      await refreshDishes();
    } catch (err) { notify(err.message); }
  });

  // Eaten and Wasted are the same database action, so they share one key.
  const markEaten = (dish, notes, message) => lock.run(`eaten:${dish.id}`, async () => {
    try {
      const logged = await runAtomicMarkEaten(supabase, dish.id, notes);
      patchDish(dish.id, { status: 'Not planned', stored_at: null });
      if (logged?.history_id) {
        pending.flush(); // this Undo takes the place of a waiting delete's
        setEatenUndo({ historyId: logged.history_id, dish, message });
      } else notify(message, 'success');
      await refreshDishes();
    } catch (err) { notify(err.message); }
  });
  const handleMarkEaten = (dish, notes) => markEaten(dish, notes, `${dish.name} marked eaten`);
  const handleMarkWasted = (dish) => markEaten(dish, 'wasted', `${dish.name} logged as wasted`);
  // Its own key: markEaten may still be re-reading when Undo is tapped.
  const handleUndoEaten = ({ historyId, dish }) => {
    setEatenUndo(null);
    return lock.run(`undo-eaten:${historyId}`, async () => {
      try {
        await db.undoEaten(historyId);
        // With the amounts, so marking it eaten again before the re-read
        // finishes still has them for the next Undo.
        patchDish(dish.id, { status: 'In Fridge', stored_at: dish.stored_at, last_cook_deductions: dish.last_cook_deductions });
      } catch (err) { return notify('Undo failed: ' + err.message); }
      // The undo itself is saved by now, so a failure here is only a warning.
      let amountsKept = true;
      if (dish.last_cook_deductions) {
        try { amountsKept = await db.restoreCookedAmounts(dish); } catch { amountsKept = false; }
      }
      if (amountsKept) notify(`${dish.name} is back in the fridge`, 'success');
      else notify(`${dish.name} is back in the fridge, but restoring its stock later will use the recipe's amounts`, 'warn');
      await refreshDishes();
    });
  };

  // Phase C1 — one-step revert: Eaten → In Fridge → Cooked → Planned.
  // The atomic work (status flip, optional stock restore, times_cooked
  // decrement, cook_history cleanup) lives in fd_revert_dish.
  const handleRevertDish = (dish, restoreStock) => lock.run(`revert:${dish.id}`, async () => {
    try {
      const result = await db.revertDish(dish.id, restoreStock);
      if (result?.to_status) patchDish(dish.id, { status: result.to_status });
      notify(`${dish.name}: ${result?.from_status} → ${result?.to_status}`, 'success');
      await (restoreStock ? refresh('dishes', 'ingredients', 'intermediates') : refreshDishes());
    } catch (err) { notify('Revert failed: ' + err.message); }
  });

  // Optimistic: the card moves at once and goes back if the save fails.
  // Resolves to true when saved. `quiet` leaves the message to the caller.
  const handleQuickStatus = (dish, newStatus, { quiet = false } = {}) => lock.run(`status:${dish.id}`, async () => {
    const previous = dish.status;
    patchDish(dish.id, { status: newStatus });
    try {
      patchDish(dish.id, await db.updateDish(dish.id, { status: newStatus }));
      if (!quiet) notify(`${dish.name} → ${newStatus}`, 'success');
      return true;
    } catch (err) {
      patchDishes(prev => prev.map(d => d.id === dish.id && d.status === newStatus ? { ...d, status: previous } : d));
      notify('Failed: ' + err.message);
      return false;
    }
  });

  const handleBulkStatus = (ids, status) => lock.run('bulk-status', async () => {
    try {
      await db.updateDishStatuses(ids, status);
      patchDishes(prev => prev.map(d => ids.includes(d.id) ? { ...d, status } : d));
      notify(`${ids.length} dish${ids.length === 1 ? '' : 'es'} → ${status}`, 'success');
      refreshDishes();
      return true;
    } catch (err) {
      notify('Failed: ' + err.message);
      return false;
    }
  });

  const handleDeleteDish = dish => {
    setModal({});
    deleteLater('dish', [dish.id], dish.name);
  };

  // ─── Actions: Recipe ─────────────────────────────────  ▶ NEW
  const handleSaveRecipe = async (dishId, recipeData) => {
    const updated = await db.saveRecipeData(dishId, recipeData);
    // Update local dishes state so RecipePage sees the saved data
    patchDish(dishId, { recipe_data: updated.recipe_data });
    // Also update the recipeDish ref so the page reflects the save
    setRecipeDish(prev => prev && prev.id === dishId ? { ...prev, recipe_data: updated.recipe_data } : prev);
  };

  // ─── Actions: Link dish ingredients from recipe AI import ─── ▶ NEW
  const handleLinkIngredients = async (dishId, links) => {
    await pending.flush();
    await db.linkDishIngredientsFromRecipe(dishId, links);
    await refresh('dishIngs'); // so availability % updates
  };

  // ─── Actions: General Shopping List ──────────────────
  const handleAddGeneralItem = async (name, category, quantity) => {
    try {
      await lock.run(`general:${category}:${name}`, async () => {
        const created = await db.addGeneralShoppingItem(name, category, quantity);
        patchGeneral(prev => [created, ...prev]);
      });
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleToggleGeneralItem = async (id, checked) => {
    try {
      const updated = await db.toggleGeneralShoppingItem(id, checked);
      patchGeneral(prev => prev.map(it => it.id === id ? updated : it));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // One entry for the whole batch, so "Clear checked" can be undone in one tap.
  const handleDeleteGeneralItems = ids => {
    if (!ids.length) return;
    deleteLater('general', ids, ids.length === 1 ? allGeneralItems.find(it => it.id === ids[0])?.name || 'Item' : `${ids.length} items`);
  };

  // ─── Actions: Categories ───────────────────────────────
  const handleBulkRename = async (oldCat, newCat) => {
    try {
      await db.bulkRenameCategory(oldCat, newCat);
      await refresh('ingredients');
    } catch (err) { notify('Rename failed: ' + err.message); }
  };

  const handleMoveItems = async (ids, newCat) => {
    try {
      await db.updateIngredientCategoriesByIds(ids, newCat);
      await refresh('ingredients');
    } catch (err) { notify('Move failed: ' + err.message); }
  };

  const handleBulkRenameDishCountry = async (oldVal, newVal) => {
    try {
      await db.bulkRenameDishCountry(oldVal, newVal);
      await refresh('dishes');
    } catch (err) { notify('Rename failed: ' + err.message); }
  };

  const handleMoveDishCountries = async (ids, newVal) => {
    try {
      await db.updateDishCountriesByIds(ids, newVal);
      await refresh('dishes');
    } catch (err) { notify('Move failed: ' + err.message); }
  };

  const handleBulkRenameDishType = async (oldVal, newVal) => {
    try {
      await db.bulkRenameDishType(oldVal, newVal);
      await refresh('dishes');
    } catch (err) { notify('Rename failed: ' + err.message); }
  };

  const handleMoveDishTypes = async (ids, newVal) => {
    try {
      await db.updateDishTypesByIds(ids, newVal);
      await refresh('dishes');
    } catch (err) { notify('Move failed: ' + err.message); }
  };

  // ─── Data Management ─────────────────────────────────
  const handleExport = async () => {
    try {
      const data = await db.exportAllData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cooking-app-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify('Data exported', 'success');
    } catch (err) { notify('Export failed: ' + err.message); }
  };

  // ─── Helpers for forms (map Supabase → form format) ──
  const getIntermediateFormData = (inter) => {
    if (!inter) return null;
    const inputs = intIngs.filter(ii => ii.intermediate_id === inter.id);
    return {
      ...inter,
      inputIngredients: inputs.map(ii => ({
        ingredientId: ii.ingredient_id,
        qtyPerUnit: ii.qty_per_unit,
        recipeUnit: ii.recipe_unit || ingredients.find(i => i.id === ii.ingredient_id)?.unit,
      })),
    };
  };

  const getDishFormData = (dish) => {
    if (!dish) return null;
    const myIngs = dishIngs.filter(di => di.dish_id === dish.id);
    const myInts = dishInts.filter(di => di.dish_id === dish.id);
    return {
      ...dish,
      priority: dish._manualPriority ?? dish.priority,  // never save a temporary boost
      recipeIngredients: myIngs.map(di => ({ ingredientId: di.ingredient_id, qty: di.qty, unitOverride: di.recipe_unit || '' })),
      recipeIntermediates: myInts.map(di => ({ intermediateId: di.intermediate_id, qty: di.qty })),
    };
  };

  const undoToast = deletes.toast ? (
    <UndoToast key={deletes.toast.key} dock="app" message={deletes.toast.label}
      onUndo={() => pending.undo(deletes.toast.key)} onDismiss={noop} />
  ) : eatenUndo && (
    <UndoToast key={eatenUndo.historyId} dock="app" message={eatenUndo.message}
      onUndo={() => handleUndoEaten(eatenUndo)} onDismiss={dismissEatenUndo} />
  );

  // ─── Loading State ───────────────────────────────────
  if (loading) {
    return (
      <div className="min-h-screen bg-cream flex items-center justify-center">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-terracotta border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm text-warm-gray mt-3">Connecting to database...</p>
        </div>
      </div>
    );
  }

  // ─── Recipe Page (full-screen overlay, above everything) ─── ▶ NEW
  if (recipeDish) {
    return (
      <div>
        {toast && <Toast key={toast.key} message={toast.msg} type={toast.type} onDone={() => setToast(null)} />}
        {undoToast}
        <Suspense fallback={<PageLoading />}>
        <RecipePage
          dish={recipeDish}
          ingredients={enrichedIngredients}
          dishIngs={dishIngs.filter(di => di.dish_id === recipeDish.id)}
          onSave={handleSaveRecipe}
          onLinkIngredients={handleLinkIngredients}
          onUpdateStock={async (ingredientId, newQty, newUnit) => {
            try {
              const ing = ingredients.find(i => i.id === ingredientId);
              if (!ing) return;
              const updates = { stockQty: newQty };
              if (newUnit && newUnit !== ing.unit) updates.unit = newUnit;
              const row = await db.updateIngredient(ingredientId, updates);
              patchIngredients(prev => prev.map(i => i.id === ingredientId ? row : i));
              notify(`${ing.name} → ${newQty} ${newUnit || ing.unit}`, 'success');
            } catch (err) { notify('Update failed: ' + err.message); }
          }}
          onCreateIngredient={async (name) => {
            try {
              const created = await db.addIngredient({ name, unit: 'g', stockQty: 0, shelfLifeDays: 30, category: '', country: '' });
              patchIngredients(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
              notify(`Created "${created.name}"`, 'success');
              return created;
            } catch (err) { notify('Create failed: ' + err.message); return null; }
          }}
          onBatchCreateIngredients={async (rows) => {
            const created = await db.batchCreateIngredients(rows);
            if (created?.length) {
              patchIngredients(prev => [...prev, ...created].sort((a, b) => a.name.localeCompare(b.name)));
            }
            return created;
          }}
          onUpdateDishLink={async (ingredientId, qty, unit) => {
            try {
              await db.updateDishIngredientLink(recipeDish.id, ingredientId, qty, unit);
              patchDishIngs(prev => {
                const idx = prev.findIndex(di => di.dish_id === recipeDish.id && di.ingredient_id === ingredientId);
                if (idx >= 0) {
                  const updated = [...prev];
                  updated[idx] = { ...updated[idx], qty, recipe_unit: unit || null };
                  return updated;
                }
                return [...prev, { dish_id: recipeDish.id, ingredient_id: ingredientId, qty, recipe_unit: unit || null }];
              });
            } catch (err) { notify('Update failed: ' + err.message); }
          }}
          onSubstitute={async replacement => {
            const result = await db.substituteDishIngredient(recipeDish.id, replacement);
            // The atomic response is authoritative; no second network read is
            // required before reflecting a successfully committed replacement.
            patchDishIngs(prev => prev.map(di => di.dish_id === recipeDish.id && di.ingredient_id === replacement.originalId ? result.link : di));
            patchDishes(prev => prev.map(d => d.id === result.dish.id ? { ...d, ...result.dish } : d));
            setRecipeDish(prev => prev?.id === result.dish.id ? { ...prev, ...result.dish } : prev);
            notify('Recipe substitution saved', 'success');
            return result;
          }}
          onBack={() => setRecipeDish(null)}
          notify={notify}
        />
        </Suspense>
      </div>
    );
  }

  // Today's "See all" links open the Dishes Plan tab (no Planned-only filter)
  const openDishesPlan = () => {
    sessionStorage.setItem('fd_dishTab', 'planner');
    sessionStorage.setItem('fd_dishPlannedOnly', '0');
    setPage('dish');
  };

  // ─── Render ──────────────────────────────────────────
  return (
    <BusyContext.Provider value={isBusy}>
    <div>
      {toast && <Toast key={toast.key} message={toast.msg} type={toast.type} onDone={() => setToast(null)} />}
      {undoToast}

      {/* Pages */}
      {page === 'today' && (
        <TodayPage
          ingredients={enrichedIngredients}
          dishes={enrichedDishes}
          dishIngs={dishIngs}
          toBuyCount={shoppingList.toBuy}
          onMarkEaten={handleMarkEaten}
          onClearIngredient={handleClearIngredient}
          onUndoClearIngredient={handleUndoClearIngredient}
          onBuy={(ig) => setModal({ type: 'buyIng', data: ig })}
          onCook={(d) => handleCookDish(d)}
          onRecipe={(d) => setRecipeDish(d)}
          onOpenDishes={openDishesPlan}
          onOpenShop={() => setPage('shop')}
        />
      )}
      {page === 'more' && <MorePage onOpen={setPage} />}
      {page === 'ing' && (
        <IngredientsPage
          ingredients={enrichedIngredients}
          onAdd={() => setModal({ type: 'addIng' })}
          onEdit={(i) => setModal({ type: 'editIng', data: i })}
          onBuy={(i) => setModal({ type: 'buyIng', data: i })}
          onDelete={handleDeleteIngredient}
          onToggleReminder={handleToggleReminder}
          onChangeReminderDays={handleChangeReminderDays}
          onMarkReminderChecked={handleMarkReminderChecked}
        />
      )}
      {page === 'int' && (
        <PrepsPage
          intermediates={enrichedIntermediates}
          ingredients={ingredients}
          intIngredients={intIngs}
          onAdd={() => setModal({ type: 'addInt' })}
          onEdit={(t) => openWithLinks({ type: 'editInt', data: t })}
          onPrepare={(t) => openWithLinks({ type: 'prepInt', data: t })}
          onDelete={handleDeleteIntermediate}
        />
      )}
      {page === 'dish' && (
        <DishesPage
          dishes={enrichedDishes}
          dishIngs={dishIngs}
          dishInts={dishInts}
          ingredients={enrichedIngredients}
          intermediates={intermediates}
          onAdd={() => setModal({ type: 'addDish' })}
          onEdit={(d) => openWithLinks({ type: 'editDish', data: d })}
          onCook={(d) => handleCookDish(d)}
          onQuickStatus={handleQuickStatus}
          onManage={() => setModal({ type: 'manageDishes' })}
          onRecipe={(d) => setRecipeDish(d)}  /* ▶ NEW */
          onStoreInFridge={handleStoreInFridge}
          onMarkEaten={handleMarkEaten}
          onMarkWasted={handleMarkWasted}
          onRevert={handleRevertDish}
        />
      )}
      {page === 'shop' && (
        <ShopPage
          onOpenRecipe={dish => dish && setRecipeDish(dish)}
          onCheckStock={(i) => setModal({ type: 'editIng', data: i })}
          shoppingList={shoppingList}
          ingredients={enrichedIngredients}
          dishes={enrichedDishes}
          dishIngs={dishIngs}
          dishInts={dishInts}
          intermediates={enrichedIntermediates}
          onBuy={(ig, sugQty) => setModal({ type: 'buyIng', data: ig, suggestedQty: sugQty })}
          onCook={(dish) => handleCookDish(dish)}
          generalShoppingItems={generalShoppingItems}
          onAddGeneral={handleAddGeneralItem}
          onToggleGeneral={handleToggleGeneralItem}
          onDeleteGeneral={handleDeleteGeneralItems}
        />
      )}
      {page === 'data' && (
        <Suspense fallback={<PageLoading />}>
        <DataPage
          counts={{ ingredients: ingredients.length, intermediates: intermediates.length, dishes: dishes.length }}
          onExport={handleExport}
          onImport={async () => { await loadAll(); notify('Data reloaded', 'success'); }}
          onClearAll={async () => { setLoading(true); await loadAll(); }}
          onCategoryManager={() => setPage('cat')}
          onFermentation={() => setPage('fermentation')}
        />
        </Suspense>
      )}
      {page === 'cat' && (
        <Suspense fallback={<PageLoading />}>
        <CategoryManagerPage
          ingredients={enrichedIngredients}
          dishes={enrichedDishes}
          onBulkRename={handleBulkRename}
          onMoveItems={handleMoveItems}
          onBulkRenameDishCountry={handleBulkRenameDishCountry}
          onMoveDishCountries={handleMoveDishCountries}
          onBulkRenameDishType={handleBulkRenameDishType}
          onMoveDishTypes={handleMoveDishTypes}
          onBack={() => setPage('more')}
          notify={notify}
        />
        </Suspense>
      )}
      {page === 'fermentation' && <main className="max-w-3xl mx-auto p-4 pb-24 space-y-4"><button className="underline" onClick={() => setPage('more')}>← More</button><Suspense fallback={<p>Loading…</p>}><FermentationTracker initiallyOpen /></Suspense></main>}
      {/* Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 bg-white border-t z-20" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="max-w-4xl mx-auto flex justify-around gap-2">
          {[
            { key: 'today', icon: TodayIcon, label: 'Today', color: 'terracotta', badge: urgentCount, badgeLabel: 'to use soon' },
            { key: 'dish', icon: DishIcon, label: 'Dishes', color: 'terracotta' },
            { key: 'shop', icon: CartIcon, label: 'Shop', color: 'terracotta', badge: shoppingList.toBuy, badgeLabel: 'to buy' },
            { key: 'ing', icon: PkgIcon, label: 'Ingredients', color: 'terracotta' },
            { key: 'more', icon: MoreIcon, label: 'More', color: 'charcoal' },
          ].map(tab => {
            const active = page === tab.key || (tab.key === 'more' && MORE_PAGES.includes(page));
            return (
            <button key={tab.key} onClick={() => setPage(tab.key)} aria-current={active ? 'page' : undefined}
              aria-label={tab.badge > 0 ? `${tab.label}, ${tab.badge} ${tab.badgeLabel}` : tab.label}
              className={`flex-1 min-w-0 flex flex-col items-center gap-0.5 py-2 px-1 relative ${active ? `text-${tab.color}` : 'text-warm-gray'}`}>
              <tab.icon />
              <span className="text-xs whitespace-nowrap">{tab.label}</span>
              {tab.badge > 0 && <span className="absolute top-1 left-1/2 ml-2 min-w-[16px] h-4 px-1 bg-tomato text-white text-xs rounded-full flex items-center justify-center">{tab.badge}</span>}
            </button>
            );
          })}
        </div>
      </nav>

      {/* Modals */}
      <Modal open={modal.type === 'addIng'} onClose={() => setModal({})} title="Add Ingredient">
        <IngredientForm onSave={handleAddIngredient} onCancel={() => setModal({})} />
      </Modal>
      <Modal open={modal.type === 'editIng'} onClose={() => setModal({})} title="Edit Ingredient">
        {modal.data && <IngredientForm initial={modal.data} onSave={handleEditIngredient} onCancel={() => setModal({})} />}
      </Modal>
      <Modal open={modal.type === 'buyIng'} onClose={() => setModal({})} title="Buy">
        {modal.data && <BuyDialog ingredient={modal.data} suggestedQty={modal.suggestedQty} onBuy={handleBuyIngredient} onCancel={() => setModal({})} />}
      </Modal>
      <Modal open={modal.type === 'addInt'} onClose={() => setModal({})} title="Add Preparation">
        <IntermediateForm ingredients={enrichedIngredients} onSave={handleAddIntermediate} onCancel={() => setModal({})} />
      </Modal>
      <Modal open={modal.type === 'editInt'} onClose={() => setModal({})} title="Edit Preparation">
        {modal.data && <IntermediateForm initial={getIntermediateFormData(modal.data)} ingredients={enrichedIngredients} onSave={handleEditIntermediate} onCancel={() => setModal({})} />}
      </Modal>
      <Modal open={modal.type === 'prepInt'} onClose={() => setModal({})} title="Prepare">
        {modal.data && <PrepareDialog intermediate={modal.data} intIngredients={intIngs.filter(ii => ii.intermediate_id === modal.data.id)} ingredients={ingredients} onPrepare={handlePrepareIntermediate} onCancel={() => setModal({})} />}
      </Modal>
      <Modal open={modal.type === 'addDish'} onClose={() => setModal({})} title="Add Dish">
        <Suspense fallback={<PageLoading />}>
        <DishForm ingredients={enrichedIngredients} intermediates={enrichedIntermediates} onSave={handleAddDish} onCancel={() => setModal({})}
          onCreateIngredient={async (data) => { const created = await db.addIngredient(data); patchIngredients(prev => [...prev, created].sort((a,b) => a.name.localeCompare(b.name))); return created; }} />
        </Suspense>
      </Modal>
      <Modal open={modal.type === 'editDish'} onClose={() => setModal({})} title="Edit Dish">
        <Suspense fallback={<PageLoading />}>
        {modal.data && <DishForm initial={getDishFormData(modal.data)} ingredients={enrichedIngredients} intermediates={enrichedIntermediates} onSave={handleEditDish} onCancel={() => setModal({})}
          onDelete={handleDeleteDish}
          onCreateIngredient={async (data) => { const created = await db.addIngredient(data); patchIngredients(prev => [...prev, created].sort((a,b) => a.name.localeCompare(b.name))); return created; }} />}
        </Suspense>
      </Modal>

      {modal.type === 'manageDishes' && (
        <Suspense fallback={null}>
        <DishManagerPanel
          dishes={enrichedDishes}
          onQuickStatus={handleQuickStatus}
          onBulkStatus={handleBulkStatus}
          onClose={() => setModal({})}
        />
        </Suspense>
      )}

      {/* ▶ Phase E1: cook-with-overrides confirmation dialog */}
      {modal.type === 'cookDish' && modal.data && (
        <Suspense fallback={null}>
        <CookDialog
          dish={modal.data}
          recipeIngs={dishIngs.filter(di => di.dish_id === modal.data.id)}
          recipeInts={dishInts.filter(di => di.dish_id === modal.data.id)}
          ingredients={ingredients}
          intermediates={intermediates}
          onConfirm={handleConfirmCook}
          onCancel={() => setModal({})}
        />
        </Suspense>
      )}
    </div>
    </BusyContext.Provider>
  );
}
