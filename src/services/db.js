import fermentationApi from './fermentation.js';
import { validateSupplies } from '../engines/supplies.js';
import { recipeScale } from '../engines/scaling.js';
import { normalizeUnit } from '../engines/pantry.js';
import { normalizeDish } from '../engines/dishStatus.js';
/**
 * Database Service — Supabase backend
 * Replaces Dexie (IndexedDB) with Supabase (PostgreSQL)
 * All CRUD operations for ingredients, intermediates, dishes, and junctions
 */
import supabase from '../config/supabase.js';
import { fetchAllRows } from './paged.js';

// Every list read goes through fetchAllRows so tables past 1,000 rows load
// completely. Each query ends in .order('id') for stable paging.
const readAll = (table, order) => fetchAllRows(opts => {
  let q = supabase.from(table).select('*', opts);
  if (order) q = order(q);
  return q.order('id');
});

// ─── LINK REPLACEMENT ───────────────────────────────────
// Replace all junction rows of one parent: upsert the new set first (on the
// table's UNIQUE pair), then delete only the rows no longer in it. The two
// requests are not one transaction — if the delete fails, the old rows stay
// alongside the new ones (the caller reports the error and reloads) — but
// the recipe is never left empty, which the old delete-then-insert allowed.
// Duplicate child ids are summed, matching linkDishIngredientsFromRecipe.
async function replaceLinks(table, parentCol, parentId, childCol, rows) {
  const qtyCol = table === 'food_department_intermediate_ingredients' ? 'qty_per_unit' : 'qty';
  const byChild = new Map();
  for (const r of rows) {
    const prev = byChild.get(r[childCol]);
    if (prev) {
      if (normalizeUnit(prev.recipe_unit) !== normalizeUnit(r.recipe_unit)) throw new Error('The same ingredient has different recipe units. Convert these rows to one unit before saving.');
      prev[qtyCol] = Number(prev[qtyCol] || 0) + Number(r[qtyCol] || 0);
    }
    else byChild.set(r[childCol], { ...r, [parentCol]: parentId });
  }
  const keep = [...byChild.keys()];
  if (keep.length) {
    const { error } = await supabase
      .from(table)
      .upsert([...byChild.values()], { onConflict: `${parentCol},${childCol}` });
    if (error) throw error;
  }
  let del = supabase.from(table).delete().eq(parentCol, parentId);
  if (keep.length) del = del.not(childCol, 'in', `(${keep.join(',')})`);
  const { error: delErr } = await del;
  if (delErr) throw delErr;
}

// ─── INGREDIENTS ─────────────────────────────────────────

export async function fetchIngredients() {
  return readAll('food_department_ingredients', q => q.order('name'));
}

export async function addIngredient(ing) {
  const { data, error } = await supabase
    .from('food_department_ingredients')
    .insert([{
      name: ing.name,
      aliases: ing.aliases || [],
      unit: ing.unit || 'g',
      stock_qty: ing.stockQty || 0,
      stock_status: ing.stockStatus || 'known',
      unit_conversions: ing.unitConversions || [],
      shelf_life_days: ing.shelfLifeDays || 7,
      category: ing.category || '',
      country: ing.country || '',
      purchased_at: ing.purchasedAt || null,
      emoji: ing.emoji || null,
    }])
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateIngredient(id, updates) {
  const mapped = {};
  if (updates.name !== undefined) mapped.name = updates.name;
  if (updates.aliases !== undefined) mapped.aliases = updates.aliases;
  if (updates.unit !== undefined) mapped.unit = updates.unit;
  if (updates.stockQty !== undefined) {
    mapped.stock_qty = updates.stockQty;
    mapped.stock_status = updates.stockStatus || 'known';
  }
  if (updates.stockStatus !== undefined) mapped.stock_status = updates.stockStatus;
  if (updates.unitConversions !== undefined) mapped.unit_conversions = updates.unitConversions;
  if (updates.shelfLifeDays !== undefined) mapped.shelf_life_days = updates.shelfLifeDays;
  if (updates.category !== undefined) mapped.category = updates.category;
  if (updates.country !== undefined) mapped.country = updates.country;
  if (updates.purchasedAt !== undefined) mapped.purchased_at = updates.purchasedAt;
  if (updates.restockReminderDays !== undefined) mapped.restock_reminder_days = updates.restockReminderDays;
  if (updates.lastReminderChecked !== undefined) mapped.last_reminder_checked = updates.lastReminderChecked;
  if (updates.reminderNextDue !== undefined) mapped.reminder_next_due = updates.reminderNextDue;
  if (updates.hasReminder !== undefined) mapped.has_reminder = updates.hasReminder;
  if (updates.emoji !== undefined) mapped.emoji = updates.emoji || null;
  mapped.last_updated = new Date().toISOString();

  try {
    const { data, error } = await supabase
      .from('food_department_ingredients')
      .update(mapped)
      .eq('id', id)
      .select()
      .single();
    if (error) {
      console.error('Update ingredient error:', error);
      console.error('Update payload:', mapped);
      console.error('Update id:', id);
      throw error;
    }
    return data;
  } catch (err) {
    console.error('Update ingredient threw:', err);
    console.error('Update payload:', mapped);
    console.error('Update id:', id);
    throw err;
  }
}

export async function deleteIngredient(id) {
  const { error } = await supabase.from('food_department_ingredients').delete().eq('id', id);
  if (error) throw error;
}

export async function updateIngredientReminder(id, hasReminder, reminderDays, nextDue) {
  const mapped = {
    has_reminder: !!hasReminder,
    last_updated: new Date().toISOString(),
  };
  if (reminderDays !== undefined && reminderDays !== null) {
    mapped.restock_reminder_days = reminderDays;
  }
  if (nextDue) mapped.reminder_next_due = nextDue;
  const { data, error } = await supabase
    .from('food_department_ingredients')
    .update(mapped)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// ─── INGREDIENT USAGE LOG (Phase C2) ─────────────────────
// Records a "✓ Used Up" action from the Expiry / Use It Up surfaces.
// The frontend zeroes stock_qty regardless of reason; this table preserves
// the qty cleared and whether it was used vs wasted for later analytics.
// Returns the inserted row so callers can `deleteUsageLog(row.id)` on undo.

export async function logUsage(ingredientId, qtyCleared, unit, reason) {
  const { data, error } = await supabase
    .from('food_department_ingredient_usage_log')
    .insert([{
      ingredient_id: ingredientId,
      qty_cleared: qtyCleared,
      unit: unit || null,
      reason, // 'used' | 'wasted' — DB CHECK constraint enforces this
    }])
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteUsageLog(id) {
  const { error } = await supabase
    .from('food_department_ingredient_usage_log')
    .delete()
    .eq('id', id);
  if (error) throw error;
}

export async function buyIngredient(id, qty) {
  // Fetch current, increment atomically via RPC or read+write
  const { data: current, error: fetchErr } = await supabase
    .from('food_department_ingredients')
    .select('stock_qty')
    .eq('id', id)
    .single();
  if (fetchErr) throw fetchErr;

  const { data, error } = await supabase
    .from('food_department_ingredients')
    .update({
      stock_qty: current.stock_qty + qty,
      purchased_at: new Date().toISOString(),
      last_updated: new Date().toISOString(),
    })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// ─── DISH LIFECYCLE: Cook with overrides (Phase E1) ──────
// Replaces the UI's call path to fd_cook_dish. Accepts per-row qty
// overrides supplied by the Cook dialog so what the user actually used
// is what gets deducted.
//   ingredientOverrides:   [{ ingredient_id, qty }]
//   intermediateOverrides: [{ intermediate_id, qty }]

export async function cookDishWithOverrides(dishId, ingredientOverrides, intermediateOverrides) {
  const { data, error } = await supabase.rpc('fd_cook_dish_with_overrides', {
    p_dish_id: dishId,
    p_ingredient_overrides: ingredientOverrides || [],
    p_intermediate_overrides: intermediateOverrides || [],
  });
  if (error) throw error;
  return data;
}

// ─── DISH LIFECYCLE: Revert (Phase C1) ───────────────────
// Walks a dish one step backwards through the cook lifecycle
// (Eaten → In Fridge → Cooked → Planned). Stock restoration is opt-in
// per call. The atomic work happens in fd_revert_dish (013_fd_revert_dish.sql).

export async function revertDish(dishId, restoreStock) {
  const { data, error } = await supabase.rpc('fd_revert_dish', {
    p_dish_id: dishId,
    p_restore_stock: !!restoreStock,
  });
  if (error) throw error;
  return data;
}

// Reverses one Eaten / Wasted log: the dish goes back to In Fridge with its
// original stored date, and the log entry is removed. `historyId` is the
// history_id fd_mark_eaten returned.
export async function undoEaten(historyId) {
  const { data, error } = await supabase.rpc('fd_undo_eaten', { p_history_id: historyId });
  if (error) throw error;
  return data;
}

// fd_mark_eaten clears the exact amounts used in the last cook, and
// fd_undo_eaten cannot bring them back, so a later "restore stock" would fall
// back to the recipe's amounts. Writes back the amounts read before the dish
// was marked eaten. The stored date ties them to that cook: a dish cooked
// again since (e.g. on another device) does not match and is left alone.
// Returns whether they were written.
export async function restoreCookedAmounts(dish) {
  const { data, error } = await supabase
    .from('food_department_dishes')
    .update({ last_cook_deductions: dish.last_cook_deductions })
    .eq('id', dish.id)
    .eq('status', 'In Fridge')
    .eq('stored_at', dish.stored_at)
    .select('id');
  if (error) throw error;
  return data.length > 0;
}

// ─── INTERMEDIATES ───────────────────────────────────────

export async function fetchIntermediates() {
  return readAll('food_department_intermediates', q => q.order('name'));
}

export async function addIntermediate(inter) {
  const { data, error } = await supabase
    .from('food_department_intermediates')
    .insert([{
      name: inter.name,
      unit: inter.unit || 'portions',
      stock_qty: inter.stockQty || 0,
      category: inter.category || '',
      country: inter.country || '',
    }])
    .select()
    .single();
  if (error) throw error;

  // Link input ingredients
  if (inter.inputIngredients?.length) {
    const links = inter.inputIngredients.map(inp => ({
      intermediate_id: data.id,
      ingredient_id: inp.ingredientId,
      qty_per_unit: inp.qtyPerUnit || 1,
      recipe_unit: inp.recipeUnit || null,
    }));
    const { error: linkErr } = await supabase
      .from('food_department_intermediate_ingredients')
      .insert(links);
    if (linkErr) throw linkErr;
  }

  return data;
}

export async function updateIntermediate(id, updates) {
  const mapped = {};
  if (updates.name !== undefined) mapped.name = updates.name;
  if (updates.unit !== undefined) mapped.unit = updates.unit;
  if (updates.stockQty !== undefined) mapped.stock_qty = updates.stockQty;
  if (updates.category !== undefined) mapped.category = updates.category;

  const { data, error } = await supabase
    .from('food_department_intermediates')
    .update(mapped)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;

  // Re-link inputs if provided
  if (updates.inputIngredients !== undefined) {
    await replaceLinks('food_department_intermediate_ingredients', 'intermediate_id', id, 'ingredient_id',
      updates.inputIngredients.map(inp => ({
        ingredient_id: inp.ingredientId,
        qty_per_unit: inp.qtyPerUnit || 1,
        recipe_unit: inp.recipeUnit || null,
      })));
  }

  return data;
}

export async function deleteIntermediate(id) {
  const { error } = await supabase.from('food_department_intermediates').delete().eq('id', id);
  if (error) throw error;
}

// ─── DISHES ──────────────────────────────────────────────

export async function fetchDishes() {
  const rows = await readAll('food_department_dishes', q => q.order('priority', { ascending: true }));
  return rows.map(normalizeDish);
}

export async function addDish(dish) {
  const { data, error } = await supabase
    .from('food_department_dishes')
    .insert([{
      name: dish.name,
      status: dish.status || 'Not planned',
      priority: dish.priority || 3,
      country: dish.country || '',
      difficulty: dish.difficulty || '',
      dish_type: dish.type || '',
      notes: dish.notes || '',
      url: dish.url || '',
    }])
    .select()
    .single();
  if (error) throw error;

  // Link ingredients + intermediates. If either fails, remove the dish row
  // again so a retry does not create a duplicate, unlinked dish.
  try {
    if (dish.recipeIngredients?.length) {
      await replaceLinks('food_department_dish_ingredients', 'dish_id', data.id, 'ingredient_id',
        dish.recipeIngredients.map(e => ({
          ingredient_id: e.ingredientId,
          qty: e.qty || 1,
          recipe_unit: e.unitOverride || null,
        })));
    }
    if (dish.recipeIntermediates?.length) {
      await replaceLinks('food_department_dish_intermediates', 'dish_id', data.id, 'intermediate_id',
        dish.recipeIntermediates.map(e => ({
          intermediate_id: e.intermediateId,
          qty: e.qty || 1,
        })));
    }
  } catch (linkErr) {
    await supabase.from('food_department_dishes').delete().eq('id', data.id);
    throw linkErr;
  }

  return data;
}

export async function updateDish(id, updates) {
  const mapped = {};
  if (updates.name !== undefined) mapped.name = updates.name;
  if (updates.status !== undefined) mapped.status = updates.status;
  if (updates.priority !== undefined) mapped.priority = updates.priority;
  if (updates.country !== undefined) mapped.country = updates.country;
  if (updates.notes !== undefined) mapped.notes = updates.notes;
  if (updates.url !== undefined) mapped.url = updates.url;
  if (updates.type !== undefined) mapped.dish_type = updates.type;

  const { data, error } = await supabase
    .from('food_department_dishes')
    .update(mapped)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;

  // Re-link ingredients if provided
  if (updates.recipeIngredients !== undefined) {
    await replaceLinks('food_department_dish_ingredients', 'dish_id', id, 'ingredient_id',
      updates.recipeIngredients.map(e => ({
        ingredient_id: e.ingredientId,
        qty: e.qty || 1,
        recipe_unit: e.unitOverride || null,
      })));
  }

  // Re-link intermediates if provided
  if (updates.recipeIntermediates !== undefined) {
    await replaceLinks('food_department_dish_intermediates', 'dish_id', id, 'intermediate_id',
      updates.recipeIntermediates.map(e => ({
        intermediate_id: e.intermediateId,
        qty: e.qty || 1,
      })));
  }

  return normalizeDish(data);
}

// One request for any number of dishes (Manage dishes → bulk Apply).
export async function updateDishStatuses(ids, status) {
  const { error } = await supabase.from('food_department_dishes').update({ status }).in('id', ids);
  if (error) throw error;
}

export async function deleteDish(id) {
  const { error } = await supabase.from('food_department_dishes').delete().eq('id', id);
  if (error) throw error;
}

// ─── RECIPE DATA (JSONB on dishes table) ────────────────
// ▶ NEW: Save/load the Notion-style recipe_data JSON blob

export async function saveRecipeData(dishId, recipeData) {
  if (recipeData?.supplies != null) recipeData = { ...recipeData, supplies: validateSupplies(recipeData.supplies) };
  if (recipeScale({ recipe_data: recipeData }) == null) throw new Error('Batch multiplier must be greater than 0 and at most 1000');
  const { data, error } = await supabase
    .from('food_department_dishes')
    .update({ recipe_data: recipeData })
    .eq('id', dishId)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// ─── LINK DISH INGREDIENTS FROM RECIPE (AI import) ──────
// Replaces existing dish_ingredients with AI-matched ones

export async function linkDishIngredientsFromRecipe(dishId, links) {
  // links: [{ ingredientId, qty, unit }]
  if (!links || links.length === 0) return;

  // Deduplicate by ingredient_id — sum quantities if same ingredient appears multiple times
  const deduped = new Map();
  for (const l of links) {
    const existing = deduped.get(l.ingredientId);
    if (existing) {
      if (normalizeUnit(existing.unit) !== normalizeUnit(l.unit)) throw new Error('The same ingredient has different recipe units. Convert these rows to one unit before saving.');
      existing.qty = Number(existing.qty) + Number(l.qty || 1);
    } else {
      deduped.set(l.ingredientId, { ingredientId: l.ingredientId, qty: l.qty || 1, unit: l.unit || null });
    }
  }

  await replaceLinks('food_department_dish_ingredients', 'dish_id', dishId, 'ingredient_id',
    [...deduped.values()].map(l => ({
      ingredient_id: l.ingredientId,
      qty: l.qty,
      recipe_unit: l.unit,
    })));
}

// ─── UPDATE SINGLE DISH-INGREDIENT LINK ─────────────────

export async function updateDishIngredientLink(dishId, ingredientId, qty, recipeUnit) {
  // Try update first
  const { data, error: updateErr } = await supabase
    .from('food_department_dish_ingredients')
    .update({ qty, recipe_unit: recipeUnit || null })
    .eq('dish_id', dishId)
    .eq('ingredient_id', ingredientId)
    .select();

  if (updateErr) throw updateErr;

  // If no row existed, insert
  if (!data || data.length === 0) {
    const { error: insertErr } = await supabase
      .from('food_department_dish_ingredients')
      .insert({ dish_id: dishId, ingredient_id: ingredientId, qty, recipe_unit: recipeUnit || null });
    if (insertErr) throw insertErr;
  }
}

// ─── JUNCTION FETCHERS ───────────────────────────────────

export async function fetchDishIngredients() {
  return readAll('food_department_dish_ingredients');
}

export async function fetchDishIntermediates() {
  return readAll('food_department_dish_intermediates');
}

export async function fetchIntermediateIngredients() {
  return readAll('food_department_intermediate_ingredients');
}

export async function fetchIngredientShops() {
  return readAll('food_department_ingredient_shops');
}

export async function fetchShops() {
  return readAll('food_department_shops', q => q.order('name'));
}

// ─── WORKFLOW: Cook Dish (atomic) ────────────────────────

// Compatibility exports also delegate to the transactional server path.
export async function cookDish(dishId) {
  const { data, error } = await supabase.rpc('fd_cook_dish', { p_dish_id: dishId });
  if (error) throw error;
  return data;
}

export async function prepareIntermediate(intermediateId, units) {
  const { data, error } = await supabase.rpc('fd_prepare_intermediate', { p_intermediate_id: intermediateId, p_units: units });
  if (error) throw error;
  return data;
}

// ─── GENERAL SHOPPING LIST (non-food items) ──────────────

export async function getGeneralShoppingItems() {
  return readAll('food_department_general_shopping', q => q.order('created_at', { ascending: false }));
}

export async function addGeneralShoppingItem(name, category, quantity) {
  const { data, error } = await supabase
    .from('food_department_general_shopping')
    .insert([{ name, category: category || 'Other', quantity: quantity || '', checked: false }])
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function toggleGeneralShoppingItem(id, checked) {
  const { data, error } = await supabase
    .from('food_department_general_shopping')
    .update({ checked, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteGeneralShoppingItem(id) {
  const { error } = await supabase
    .from('food_department_general_shopping')
    .delete()
    .eq('id', id);
  if (error) throw error;
}

// ─── EXPORT / IMPORT ─────────────────────────────────────

// ─── CATEGORY MANAGEMENT ─────────────────────────────────

export async function bulkRenameCategory(oldCategory, newCategory) {
  const { error } = await supabase
    .from('food_department_ingredients')
    .update({ category: newCategory, last_updated: new Date().toISOString() })
    .eq('category', oldCategory);
  if (error) throw error;
}

export async function updateIngredientCategoriesByIds(ids, newCategory) {
  const { error } = await supabase
    .from('food_department_ingredients')
    .update({ category: newCategory, last_updated: new Date().toISOString() })
    .in('id', ids);
  if (error) throw error;
}

// ─── DISH CATEGORY MANAGEMENT ───────────────────────────

export async function bulkRenameDishCountry(oldCountry, newCountry) {
  const { error } = await supabase
    .from('food_department_dishes')
    .update({ country: newCountry })
    .eq('country', oldCountry);
  if (error) throw error;
}

export async function updateDishCountriesByIds(ids, newCountry) {
  const { error } = await supabase
    .from('food_department_dishes')
    .update({ country: newCountry })
    .in('id', ids);
  if (error) throw error;
}

export async function bulkRenameDishType(oldType, newType) {
  const { error } = await supabase
    .from('food_department_dishes')
    .update({ dish_type: newType })
    .eq('dish_type', oldType);
  if (error) throw error;
}

export async function updateDishTypesByIds(ids, newType) {
  const { error } = await supabase
    .from('food_department_dishes')
    .update({ dish_type: newType })
    .in('id', ids);
  if (error) throw error;
}

// ─── EXPORT / IMPORT (continued) ─────────────────────────

// Batch-create ingredients during recipe import. Accepts the camelCase
// shape used elsewhere in this file (shelfLifeDays/stockQty) and returns
// the inserted rows so callers can map ids back to the recipe links.
export async function batchCreateIngredients(rows) {
  if (!rows || !rows.length) return [];
  const now = new Date().toISOString();
  const mapped = rows
    .filter(r => r?.name && r.name.trim())
    .map(r => ({
      name: r.name.trim(),
      aliases: r.aliases || [],
      unit: r.unit || 'g',
      stock_qty: r.stockQty || 0,
      stock_status: r.stockStatus || 'known',
      unit_conversions: r.unitConversions || [],
      shelf_life_days: r.shelfLifeDays || 7,
      category: r.category || '',
      country: r.country || '',
      last_updated: now,
    }));
  if (!mapped.length) return [];
  const { data, error } = await supabase
    .from('food_department_ingredients')
    .insert(mapped)
    .select();
  if (error) throw error;
  return data;
}

export async function bulkInsertIngredients(rows) {
  // rows: array of { name, unit, stock_qty, shelf_life_days, category, country }
  const now = new Date().toISOString();
  const mapped = rows.map(r => ({
    name: r.name?.trim(),
    aliases: r.aliases || [],
    unit: r.unit?.trim() || 'g',
    stock_qty: parseFloat(r.stock_qty) || 0,
    stock_status: r.stock_status || 'known',
    unit_conversions: r.unit_conversions || [],
    shelf_life_days: parseInt(r.shelf_life_days) || 7,
    category: r.category?.trim() || '',
    country: r.country?.trim() || '',
    purchased_at: r.purchased_at || null,
    last_updated: now,
  }));

  // Validate
  const invalid = mapped.filter(m => !m.name);
  if (invalid.length) throw new Error(`${invalid.length} rows missing name`);

  // Insert in batches of 50
  let inserted = 0;
  for (let i = 0; i < mapped.length; i += 50) {
    const batch = mapped.slice(i, i + 50);
    const { error } = await supabase
      .from('food_department_ingredients')
      .insert(batch);
    if (error) throw error;
    inserted += batch.length;
  }
  return inserted;
}

export async function exportAllData() {
  const [ings, ints, dishes, di, dint, ii, ishops, shops, fermentation] = await Promise.all([
    fetchIngredients(),
    fetchIntermediates(),
    fetchDishes(),
    fetchDishIngredients(),
    fetchDishIntermediates(),
    fetchIntermediateIngredients(),
    fetchIngredientShops(),
    fetchShops(),
    fermentationApi.list(),
  ]);

  return {
    version: 3,
    fermentation,
    exportedAt: new Date().toISOString(),
    ingredients: ings,
    intermediates: ints,
    dishes,
    dish_ingredients: di,
    dish_intermediates: dint,
    intermediate_ingredients: ii,
    ingredient_shops: ishops,
    shops,
  };
}

// Recipe-specific replacement: link, display metadata and history change together.
export async function substituteDishIngredient(dishId, replacement) {
  const { data, error } = await supabase.rpc('fd_substitute_dish_ingredient', {
    p_dish_id: dishId,
    p_original_id: replacement.originalId,
    p_replacement_id: replacement.replacementId,
    p_qty: replacement.qty,
    p_unit: replacement.unit,
    p_note: replacement.note || null,
  });
  if (error) throw new Error(error.message || 'Substitution failed');
  return data?.dish ? { ...data, dish: normalizeDish(data.dish) } : data;
}
