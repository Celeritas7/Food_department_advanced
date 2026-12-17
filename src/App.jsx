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
  const [ingredients, setIngredients] = useState([]);
  const [intermediates, setIntermediates] = useState([]);
  const [dishes, setDishes] = useState([]);
  const [dishIngs, setDishIngs] = useState([]);
  const [dishInts, setDishInts] = useState([]);
  const [intIngs, setIntIngs] = useState([]);
  const [generalShoppingItems, setGeneralShoppingItems] = useState([]);

  const notify = useCallback((msg, type = 'error') => setToast({ msg, type, key: Date.now() }), []);

  // ─── Data Loading ────────────────────────────────────
  const loadAll = useCallback(async () => {
    try {
      const [ings, ints, dsh, di, dint, ii, gen] = await Promise.all([
        db.fetchIngredients(),
        db.fetchIntermediates(),
        db.fetchDishes(),
        db.fetchDishIngredients(),
        db.fetchDishIntermediates(),
        db.fetchIntermediateIngredients(),
        db.getGeneralShoppingItems(),
      ]);
      setIngredients(ings);
      setIntermediates(ints);
      setDishes(dsh);
      setDishIngs(di);
      setDishInts(dint);
      setIntIngs(ii);
      setGeneralShoppingItems(gen);

      // Restore recipeDish from saved ID after the first load only
      const pendingId = pendingRecipeDishIdRef.current;
      if (pendingId) {
        pendingRecipeDishIdRef.current = null;
        const found = dsh.find(d => d.id === pendingId);
        if (found) setRecipeDishRaw(found);
      }
    } catch (err) {
      notify('Failed to load data: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { loadAll(); }, [loadAll]);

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
  const handleAddIngredient = async (data) => {
    try {
      const created = await db.addIngredient(data);
      setIngredients(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      setModal({});
      notify(`Added ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleEditIngredient = async (data) => {
    try {
      const updated = await db.updateIngredient(modal.data.id, data);
      setIngredients(prev => prev.map(i => i.id === modal.data.id ? updated : i));
      setModal({});
      notify(`Updated ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleBuyIngredient = async (qty, purchasedAt, remindInDays) => {
    try {
      const { updatedIngredient } = await runAtomicBuy(supabase, modal.data.id, qty, purchasedAt);
      let finalIng = updatedIngredient;
      // Optional: a "Remind me in N days" entry on the Buy dialog sets the
      // reminder's next due date relative to this purchase. Blank → untouched.
      if (remindInDays > 0) {
        const due = new Date();
        due.setDate(due.getDate() + remindInDays);
        const nextDue = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
        finalIng = await db.updateIngredient(modal.data.id, { hasReminder: true, reminderNextDue: nextDue });
      }
      setIngredients(prev => prev.map(i => i.id === modal.data.id ? finalIng : i));
      setModal({});
      notify(purchasedAt ? 'Stock updated (backdated)' : 'Stock updated', 'success');
    } catch (err) { notify(err.message); }
  };

  const handleToggleReminder = async (ing, hasReminder) => {
    try {
      const days = hasReminder ? (ing.restock_reminder_days || 7) : undefined;
      const updated = await db.updateIngredientReminder(ing.id, hasReminder, days);
      setIngredients(prev => prev.map(i => i.id === ing.id ? updated : i));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleChangeReminderDays = async (ing, days) => {
    try {
      const updated = await db.updateIngredientReminder(ing.id, true, days);
      setIngredients(prev => prev.map(i => i.id === ing.id ? updated : i));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleMarkReminderChecked = async (ing) => {
    try {
      const updated = await db.updateIngredient(ing.id, { lastReminderChecked: new Date().toISOString() });
      setIngredients(prev => prev.map(i => i.id === ing.id ? updated : i));
      notify(`${ing.name} checked`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleDeleteIngredient = async (ing) => {
    if (!confirm(`Delete ${ing.name}?`)) return;
    try {
      await db.deleteIngredient(ing.id);
      setIngredients(prev => prev.filter(i => i.id !== ing.id));
      notify(`Deleted ${ing.name}`, 'warn');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // ─── Actions: Used Up (Phase C2) ─────────────────────
  // Zeroes an expiring ingredient's stock and logs the reason. Returns the
  // undo payload (logId + prevStockQty) so the calling page can offer a
  // 5-second Undo before the action becomes permanent.
  const handleClearIngredient = useCallback(async (ingredient, reason) => {
    try {
      const log = await db.logUsage(ingredient.id, ingredient.stock_qty, ingredient.unit, reason);
      const updated = await db.updateIngredient(ingredient.id, { stockQty: 0 });
      setIngredients(prev => prev.map(i => i.id === ingredient.id ? updated : i));
      return { logId: log.id, prevStockQty: ingredient.stock_qty };
    } catch (err) {
      notify('Failed: ' + err.message);
      return null;
    }
  }, [notify]);

  const handleUndoClearIngredient = useCallback(async (ingredient, logId, prevStockQty) => {
    try {
      const updated = await db.updateIngredient(ingredient.id, { stockQty: prevStockQty, stockStatus: ingredient.stock_status || (ingredient.in_stock && !prevStockQty ? 'have_unknown' : 'known') });
      await db.deleteUsageLog(logId);
      setIngredients(prev => prev.map(i => i.id === ingredient.id ? updated : i));
    } catch (err) {
      notify('Undo failed: ' + err.message);
    }
  }, [notify]);

  // ─── Actions: Intermediates ──────────────────────────
  const handleAddIntermediate = async (data) => {
    try {
      const created = await db.addIntermediate(data);
      await loadAll(); // Reload to get junction updates
      setModal({});
      notify(`Added ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleEditIntermediate = async (data) => {
    try {
      await db.updateIntermediate(modal.data.id, data);
      await loadAll();
      setModal({});
      notify(`Updated ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handlePrepareIntermediate = async (units) => {
    const inter = modal.data;
    try {
      await runAtomicPrepare(supabase, inter.id, units);
      await loadAll();
      setModal({});
      notify(`Prepared ${units} ${inter.unit} of ${inter.name}`, 'success');
    } catch (err) { notify(err.message); }
  };

  const handleDeleteIntermediate = async (inter) => {
    if (!confirm(`Delete ${inter.name}?`)) return;
    try {
      await db.deleteIntermediate(inter.id);
      await loadAll();
      notify(`Deleted ${inter.name}`, 'warn');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // ─── Actions: Dishes ─────────────────────────────────
  const handleAddDish = async (data) => {
    try {
      await db.addDish(data);
      await loadAll();
      setModal({});
      notify(`Added ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleEditDish = async (data) => {
    try {
      await db.updateDish(modal.data.id, data);
      await loadAll();
      setModal({});
      notify(`Updated ${data.name}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // Phase E1 — route Cook taps through the override dialog so the user
  // can correct "recipe says 200g, I used 400g" at the source instead of
  // leaving phantom stock behind.
  const handleCookDish = (dish) => {
    if (dish.status === 'Cooked') return notify('Dish is already cooked');
    if (dish._availability && !dish._availability.canCook) {
      const missing = [
        ...(dish._availability.missingIngredients || []).map(m => `${m.name}: ${m.reason || `${m.deficit} ${m.unit}`}`),
        ...(dish._availability.missingIntermediates || []).map(m => `${m.name} ${m.required - m.available}`),
      ].join(', ');
      return notify(missing ? `Missing: ${missing}` : `Cannot cook ${dish.name}`);
    }
    setModal({ type: 'cookDish', data: dish });
  };

  const handleConfirmCook = async (ingredientOverrides, intermediateOverrides) => {
    const dish = modal.data;
    if (!dish) return;
    try {
      await db.cookDishWithOverrides(dish.id, ingredientOverrides, intermediateOverrides);
      await loadAll();
      setModal({});
      notify(`${dish.name} cooked!`, 'success');
    } catch (err) { notify(err.message || 'Cook failed'); }
  };

  const handleStoreInFridge = async (dish) => {
    try {
      await runAtomicStoreInFridge(supabase, dish.id);
      await loadAll();
      notify(`${dish.name} stored in fridge`, 'success');
    } catch (err) { notify(err.message); }
  };

  const handleMarkEaten = async (dish, notes) => {
    try {
      await runAtomicMarkEaten(supabase, dish.id, notes);
      await loadAll();
      notify(`${dish.name} marked eaten`, 'success');
    } catch (err) { notify(err.message); }
  };

  const handleMarkWasted = async (dish) => {
    try {
      await runAtomicMarkEaten(supabase, dish.id, 'wasted');
      await loadAll();
      notify(`${dish.name} logged as wasted`, 'warn');
    } catch (err) { notify(err.message); }
  };

  // Phase C1 — one-step revert: Eaten → In Fridge → Cooked → Planned.
  // The atomic work (status flip, optional stock restore, times_cooked
  // decrement, cook_history cleanup) lives in fd_revert_dish.
  const handleRevertDish = async (dish, restoreStock) => {
    try {
      const result = await db.revertDish(dish.id, restoreStock);
      await loadAll();
      notify(`${dish.name}: ${result?.from_status} → ${result?.to_status}`, 'success');
    } catch (err) { notify('Revert failed: ' + err.message); }
  };

  const handleQuickStatus = async (dish, newStatus) => {
    try {
      await db.updateDish(dish.id, { status: newStatus });
      await loadAll();
      notify(`${dish.name} → ${newStatus}`, 'success');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleDeleteDish = async (dish) => {
    if (!confirm(`Delete ${dish.name}?`)) return;
    try {
      await db.deleteDish(dish.id);
      await loadAll();
      notify(`Deleted ${dish.name}`, 'warn');
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // ─── Actions: Recipe ─────────────────────────────────  ▶ NEW
  const handleSaveRecipe = async (dishId, recipeData) => {
    const updated = await db.saveRecipeData(dishId, recipeData);
    // Update local dishes state so RecipePage sees the saved data
    setDishes(prev => prev.map(d => d.id === dishId ? { ...d, recipe_data: updated.recipe_data } : d));
    // Also update the recipeDish ref so the page reflects the save
    setRecipeDish(prev => prev && prev.id === dishId ? { ...prev, recipe_data: updated.recipe_data } : prev);
  };

  // ─── Actions: Link dish ingredients from recipe AI import ─── ▶ NEW
  const handleLinkIngredients = async (dishId, links) => {
    await db.linkDishIngredientsFromRecipe(dishId, links);
    await loadAll(); // Reload so availability % updates
  };

  // ─── Actions: General Shopping List ──────────────────
  const handleAddGeneralItem = async (name, category, quantity) => {
    try {
      const created = await db.addGeneralShoppingItem(name, category, quantity);
      setGeneralShoppingItems(prev => [created, ...prev]);
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleToggleGeneralItem = async (id, checked) => {
    try {
      const updated = await db.toggleGeneralShoppingItem(id, checked);
      setGeneralShoppingItems(prev => prev.map(it => it.id === id ? updated : it));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  const handleDeleteGeneralItem = async (id) => {
    try {
      await db.deleteGeneralShoppingItem(id);
      setGeneralShoppingItems(prev => prev.filter(it => it.id !== id));
    } catch (err) { notify('Failed: ' + err.message); }
  };

  // ─── Actions: Categories ───────────────────────────────
  const handleBulkRename = async (oldCat, newCat) => {
    try {
      await db.bulkRenameCategory(oldCat, newCat);
      await loadAll();
    } catch (err) { notify('Rename failed: ' + err.message); }
  };

  const handleMoveItems = async (ids, newCat) => {
    try {
      await db.updateIngredientCategoriesByIds(ids, newCat);
      await loadAll();
    } catch (err) { notify('Move failed: ' + err.message); }
  };

  const handleBulkRenameDishCountry = async (oldVal, newVal) => {
    try {
      await db.bulkRenameDishCountry(oldVal, newVal);
      await loadAll();
    } catch (err) { notify('Rename failed: ' + err.message); }
  };

  const handleMoveDishCountries = async (ids, newVal) => {
    try {
      await db.updateDishCountriesByIds(ids, newVal);
      await loadAll();
    } catch (err) { notify('Move failed: ' + err.message); }
  };

  const handleBulkRenameDishType = async (oldVal, newVal) => {
    try {
      await db.bulkRenameDishType(oldVal, newVal);
      await loadAll();
    } catch (err) { notify('Rename failed: ' + err.message); }
  };

  const handleMoveDishTypes = async (ids, newVal) => {
    try {
      await db.updateDishTypesByIds(ids, newVal);
      await loadAll();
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
              await db.updateIngredient(ingredientId, updates);
              await loadAll();
              notify(`${ing.name} → ${newQty} ${newUnit || ing.unit}`, 'success');
            } catch (err) { notify('Update failed: ' + err.message); }
          }}
          onCreateIngredient={async (name) => {
            try {
              const created = await db.addIngredient({ name, unit: 'g', stockQty: 0, shelfLifeDays: 30, category: '', country: '' });
              setIngredients(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
              notify(`Created "${created.name}"`, 'success');
              return created;
            } catch (err) { notify('Create failed: ' + err.message); return null; }
          }}
          onBatchCreateIngredients={async (rows) => {
            const created = await db.batchCreateIngredients(rows);
            if (created?.length) {
              setIngredients(prev => [...prev, ...created].sort((a, b) => a.name.localeCompare(b.name)));
            }
            return created;
          }}
          onUpdateDishLink={async (ingredientId, qty, unit) => {
            try {
              await db.updateDishIngredientLink(recipeDish.id, ingredientId, qty, unit);
              setDishIngs(prev => {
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
            setDishIngs(prev => prev.map(di => di.dish_id === recipeDish.id && di.ingredient_id === replacement.originalId ? result.link : di));
            setDishes(prev => prev.map(d => d.id === result.dish.id ? { ...d, ...result.dish } : d));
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
    <div>
      {toast && <Toast key={toast.key} message={toast.msg} type={toast.type} onDone={() => setToast(null)} />}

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
          onEdit={(t) => setModal({ type: 'editInt', data: t })}
          onPrepare={(t) => setModal({ type: 'prepInt', data: t })}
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
          onEdit={(d) => setModal({ type: 'editDish', data: d })}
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
          onDeleteGeneral={handleDeleteGeneralItem}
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
      <nav className="fixed bottom-0 left-0 right-0 bg-white border-t z-20">
        <div className="max-w-4xl mx-auto flex justify-around">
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
          onCreateIngredient={async (data) => { const created = await db.addIngredient(data); setIngredients(prev => [...prev, created].sort((a,b) => a.name.localeCompare(b.name))); return created; }} />
        </Suspense>
      </Modal>
      <Modal open={modal.type === 'editDish'} onClose={() => setModal({})} title="Edit Dish">
        <Suspense fallback={<PageLoading />}>
        {modal.data && <DishForm initial={getDishFormData(modal.data)} ingredients={enrichedIngredients} intermediates={enrichedIntermediates} onSave={handleEditDish} onCancel={() => setModal({})}
          onDelete={async (d) => {
            try {
              await db.deleteDish(d.id);
              await loadAll();
              notify(`Deleted ${d.name}`, 'warn');
              setModal({});
            } catch (err) { notify('Failed: ' + err.message); }
          }}
          onCreateIngredient={async (data) => { const created = await db.addIngredient(data); setIngredients(prev => [...prev, created].sort((a,b) => a.name.localeCompare(b.name))); return created; }} />}
        </Suspense>
      </Modal>

      {modal.type === 'manageDishes' && (
        <Suspense fallback={null}>
        <DishManagerPanel
          dishes={enrichedDishes}
          onQuickStatus={handleQuickStatus}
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
  );
}
