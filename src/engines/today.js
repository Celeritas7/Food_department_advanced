/**
 * today.js — pure helpers for the Today screen and the saved-state migration.
 *
 * The "use soon" and "dishes that use them" rules are the ones the old
 * Expiry page used, moved here so the Today screen owns the single expiry
 * list and the rules can be unit tested.
 */

const DAY_MS = 86400000;

/** Whole days between an ISO timestamp and `now` (floored, never negative). */
export function daysSince(iso, now = Date.now()) {
  if (!iso) return null;
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return null;
  return ms < 0 ? 0 : Math.floor(ms / DAY_MS);
}

/**
 * In-stock ingredients that are expired or expiring soon, most urgent first.
 * Non-perishables (shelf_life_days null) are skipped so salt/oil never show.
 */
export function getUseSoonItems(ingredients = []) {
  return ingredients
    .filter(i =>
      i.shelf_life_days != null &&
      i.stock_qty > 0 &&
      (i._spoilage?.status === 'Expired' || i._spoilage?.status === 'NearExpiry'))
    .sort((a, b) => (a._spoilage?.daysRemaining ?? 999) - (b._spoilage?.daysRemaining ?? 999));
}

/**
 * Dishes that use at least one of the use-soon ingredients. Readiness comes
 * from the shared availability engine (d._availability). Ready dishes that use
 * only still-fresh items first; dishes using an expired item need a check.
 */
export function getExpirySuggestions(dishes = [], dishIngs = [], useSoonItems = []) {
  if (!useSoonItems.length) return [];
  const urgentIds = new Set(useSoonItems.map(i => i.id));
  const byId = new Map(useSoonItems.map(i => [i.id, i]));
  return dishes
    .filter(d => d.status !== 'Cooked' && d.status !== 'In Fridge')
    .map(d => {
      const uses = dishIngs.filter(di => di.dish_id === d.id && urgentIds.has(di.ingredient_id));
      if (!uses.length) return null;
      const av = d._availability || {};
      return {
        dish: d,
        usesNames: uses.map(di => byId.get(di.ingredient_id)?.name).filter(Boolean),
        usesExpired: uses.some(di => (byId.get(di.ingredient_id)?._spoilage?.daysRemaining ?? 0) < 0),
        canCook: !!av.canCook,
        missingCount: (av.missing?.length || 0) + (av.missingInts?.length || 0),
        urgentCount: uses.length,
        completeness: av.completeness || 0,
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const rank = s => (s.canCook ? 0 : 2) + (s.usesExpired ? 1 : 0);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (a.urgentCount !== b.urgentCount) return b.urgentCount - a.urgentCount;
      return b.completeness - a.completeness;
    });
}

/** Dishes stored in the fridge, oldest first, with whole days stored. */
export function getFridgeDishes(dishes = [], now = Date.now()) {
  return dishes
    .filter(d => d.status === 'In Fridge')
    .sort((a, b) => (a.stored_at || '').localeCompare(b.stored_at || ''))
    .map(d => ({ dish: d, days: daysSince(d.stored_at, now) }));
}

const READY_STATUS_RANK = { 'In Progress': 0, 'Planned': 1 };

/**
 * Dishes that can be cooked now with current stock (shared availability
 * engine). Cooked / In Fridge dishes are excluded. In Progress first, then
 * Planned, then the rest; within a group dishes raised by a soon-expiring
 * ingredient lead (Phase D), then by priority.
 */
export function getReadyDishes(dishes = []) {
  const boostDays = d => d._priorityBoost?.length ? d._priorityBoost[0].daysRemaining : Infinity;
  return dishes
    .filter(d => d.status !== 'Cooked' && d.status !== 'In Fridge' && d._availability?.canCook)
    .sort((a, b) =>
      (READY_STATUS_RANK[a.status] ?? 2) - (READY_STATUS_RANK[b.status] ?? 2) ||
      boostDays(a) - boostDays(b) ||
      (a.priority ?? 3) - (b.priority ?? 3) ||
      a.name.localeCompare(b.name));
}

// ─── Saved-state migration (sessionStorage) ─────────────────

export const PAGE_KEYS = ['today', 'dish', 'shop', 'ing', 'more', 'int', 'data', 'cat', 'fermentation'];
/** Pages opened from More; More stays highlighted in the bottom bar. */
export const MORE_PAGES = ['more', 'int', 'data', 'cat', 'fermentation'];

/** Old `fd_page` values map to a page that still exists. */
export function migratePage(saved) {
  if (saved === 'alert') return 'today';
  return PAGE_KEYS.includes(saved) ? saved : 'today';
}

/**
 * Old `fd_dishTab` values (6 tabs) map to the 4 tabs plus a filter chip:
 * planner/planned → Plan, progress → Cooking, cooked → All + Cooked chip.
 */
export function migrateDishTab(saved, plannedOnlySaved = false, cookedOnlySaved = false) {
  switch (saved) {
    case 'planned': return { tab: 'planner', plannedOnly: true, cookedOnly: false };
    case 'cooked': return { tab: 'all', plannedOnly: false, cookedOnly: true };
    case 'progress':
    case 'fridge': return { tab: saved, plannedOnly: false, cookedOnly: false };
    case 'all': return { tab: 'all', plannedOnly: false, cookedOnly: !!cookedOnlySaved };
    default: return { tab: 'planner', plannedOnly: !!plannedOnlySaved, cookedOnly: false };
  }
}
