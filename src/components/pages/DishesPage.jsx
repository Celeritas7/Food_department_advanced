import { scaleQuantity, formatQuantity } from '../../engines/scaling.js';
import { stockStatus, stockLabel } from '../../engines/pantry.js';
/**
 * DishesPage.jsx — 4 sub-tabs:
 *   📖 Plan     (Menu Planner ranked by % completeness; "Planned only" chip)
 *   🔥 Cooking  (In Progress)
 *   🧊 Fridge   (In Fridge, oldest first)
 *   🗂️ All      (everything; "Cooked" chip)
 * Internally the chips map back to the old Planned / Cooked views, so every
 * filter, sort and card action behaves as before.
 */
import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { migrateDishTab } from '../../engines/today.js';
import { DishIcon, PlusIcon, EditIcon } from '../ui/Icons';
import FilterBar from '../ui/FilterBar';
import { getDishTypeEmoji, getCountryFlag, getIngredientEmoji } from '../../config/emoji.js';
import RevertPopup, { canRevert, revertAsksForStock } from '../ui/RevertPopup.jsx';
import UndoToast from '../ui/UndoToast.jsx';
import { useBusy, Spinner } from '../ui/Busy.jsx';
import Sheet from '../ui/Sheet.jsx';
import { missingCount, missingLines } from '../../engines/missingItems.js';

const STATUSES = ['Not planned', 'Planned', 'In Progress'];
const STATUS_STYLES = {
  'Not planned': 'bg-gray-100 text-gray-500',
  'Planned': 'bg-blue-100 text-blue-700',
  'In Progress': 'bg-amber-100 text-amber-700',
  'Cooked': 'bg-emerald-100 text-emerald-700',
  'In Fridge': 'bg-cyan-100 text-cyan-700',
};

// Priority-as-color tokens (priority 1/2 = high, 3 = normal, 4/5 = low).
const PRIORITY_COLORS = {
  high:   { bg: '#FFF1EA', border: '#D97757', text: '#B05A38', label: 'High' },
  normal: { bg: '#FAF4E8', border: '#C4B697', text: '#8A7A53', label: 'Normal' },
  low:    { bg: '#F0F7F1', border: '#7AAD89', text: '#4A7C58', label: 'Low' },
};
function priorityVariant(p) {
  if (p == null) return 'normal';
  if (p <= 2) return 'high';
  if (p === 3) return 'normal';
  return 'low';
}

// Days between an ISO timestamp and now, floored.
function daysSince(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms) || ms < 0) return 0;
  return Math.floor(ms / 86400000);
}

// "400 / 200 g" when units match, else "400 g / 2 cups" (no conversion is done)
function formatHaveNeed(have, haveUnit, need, needUnit) {
  const h = Number.isFinite(+have) ? +have : 0;
  if (!needUnit || needUnit === haveUnit) return `${h} / ${need} ${haveUnit || ''}`.trim();
  return `${h} ${haveUnit || ''} / ${need} ${needUnit}`;
}

// ─── Stock list (C3): what each dish needs vs what is in stock ───
function StockList({ rows, compact }) {
  if (!rows.length) return <p className="mt-2 text-xs text-warm-gray">No ingredients linked</p>;
  return (
    <ul className={`mt-2 space-y-0.5 ${compact ? 'text-xs' : 'text-xs'}`} aria-label="Stock for this dish">
      {rows.map(r => (
        <li key={r.key} className={`flex items-center gap-1.5 ${r.missing ? 'text-tomato' : 'text-charcoal/80'}`}>
          <span className="shrink-0" aria-label={r.missing ? 'Not enough' : 'Enough'}>{r.missing ? '❌' : '✅'}</span>
          <span className="flex-1 min-w-0 truncate">{r.emoji} {r.name}{r.isPrep && <span className="text-warm-gray"> (prep)</span>}</span>
          <span className={`shrink-0 whitespace-nowrap ${r.missing ? 'font-semibold' : 'text-warm-gray'}`}>
            {r.haveLabel ? `${r.haveLabel} / ${r.need} ${r.needUnit}` : formatHaveNeed(r.have, r.haveUnit, r.need, r.needUnit)}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ─── Completeness Ring SVG ───
function CompletenessRing({ percent, size = 40, stroke = 4 }) {
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (percent / 100) * circ;
  const color = percent === 100 ? '#4ade80' : percent >= 70 ? '#fbbf24' : percent >= 40 ? '#fb923c' : '#f87171';
  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="#f3f4f6" strokeWidth={stroke} />
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth={stroke}
          strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round" className="transition-all duration-500" />
      </svg>
      <span className="absolute text-xs font-bold" style={{ color }}>{percent}%</span>
    </div>
  );
}

// ─── Cook button: says what is missing instead of being dead ───
function CookButton({ dish, grid, saving, onCook, onShowMissing }) {
  const av = dish._availability || {};
  const count = missingCount(av);
  const label = saving ? 'Saving…' : av.canCook ? '✅ Cook' : count ? `Need ${count} more` : 'Cook';
  return (
    <button onClick={() => (av.canCook ? onCook(dish) : onShowMissing(dish))} disabled={saving}
      className={`${grid ? 'basis-full px-2 py-1 rounded-full bg-white/70 font-semibold' : 'flex-1 py-1.5 rounded font-medium'} text-sm whitespace-nowrap disabled:opacity-60 ${av.canCook ? 'text-sage hover:bg-sage/10' : 'text-warm-gray bg-light-gray/30'}`}>
      {label}
    </button>
  );
}

function MissingSheet({ dish, onClose }) {
  const av = dish._availability || {};
  const lines = missingLines(av);
  return (
    <Sheet label={`Missing for ${dish.name}`} onClose={onClose}>
      <h3 className="font-semibold text-base text-charcoal mb-2">{dish.name}: what's missing</h3>
      {lines.length ? (
        <ul className="space-y-1.5 text-sm text-charcoal">{lines.map((line, i) => <li key={i}>❌ {line}</li>)}</ul>
      ) : (
        <p className="text-sm text-warm-gray">
          {av.invalidScale ? 'Set a valid recipe batch size.' : 'No ingredients are linked to this dish yet.'}
        </p>
      )}
      <button onClick={onClose} className="w-full mt-4 py-2 rounded-lg border text-sm font-medium">Close</button>
    </Sheet>
  );
}

// ─── Dish Card (shared across tabs) ───
function DishCard({ d, tab, layout = 'grid', stockRows, showRing, showStatusChip, showStatusDropdown, hideCountryChip, showCook, showStoreInFridge, showMarkEaten, showUnplan, onShowMissing, onCook, onQuickStatus, onEdit, onRecipe, onStoreInFridge, onMarkEaten, onMarkWasted, onRevert }) {
  const [dropOpen, setDropOpen] = useState(false);
  const [eatenOpen, setEatenOpen] = useState(false);
  const [eatenNotes, setEatenNotes] = useState('');
  const dropRef = useRef(null);
  const isBusy = useBusy();
  const statusSaving = isBusy(`status:${d.id}`);
  const cookSaving = statusSaving || isBusy(`cook:${d.id}`);
  const fridgeSaving = isBusy(`fridge:${d.id}`);
  const eatenSaving = isBusy(`eaten:${d.id}`);
  const revertSaving = isBusy(`revert:${d.id}`);
  const av = d._availability || {};
  const isCooked = d.status === 'Cooked';
  const isInFridge = d.status === 'In Fridge';
  const fridgeDays = isInFridge ? daysSince(d.stored_at) : null;
  const fridgeStale = fridgeDays != null && fridgeDays > 3;
  const isGrid = layout === 'grid';
  const pc = PRIORITY_COLORS[priorityVariant(d.priority)];
  const cardStyle = { backgroundColor: pc.bg, borderLeft: `4px solid ${pc.border}` };

  useEffect(() => {
    if (!dropOpen) return;
    const handler = (e) => { if (dropRef.current && !dropRef.current.contains(e.target)) setDropOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [dropOpen]);

  // ▶ NEW: Check if dish has recipe data
  const hasRecipe = d.recipe_data && (
    (d.recipe_data.ingredientGroups?.length > 0) ||
    (d.recipe_data.preparation?.length > 0) ||
    (d.recipe_data.cookingSteps?.length > 0) ||
    d.recipe_data.serve
  );

  return (
    <div
      style={cardStyle}
      className={`rounded-xl border border-l-0 ${isGrid ? 'p-3' : 'p-4'} fade ${isCooked ? 'opacity-60' : ''} ${isInFridge && fridgeStale ? 'ring-1 ring-tomato/40' : ''}`}
    >
      <div className={`flex ${isGrid ? 'gap-2' : 'gap-3'}`}>
        {showRing && !isCooked && !isInFridge && !av.unlinked && (
          <div className="shrink-0 pt-0.5">
            <CompletenessRing percent={av.completeness || 0} size={isGrid ? 34 : 40} stroke={isGrid ? 3 : 4} />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <h3
            className={`font-semibold leading-tight ${isGrid ? 'text-[14px] line-clamp-2' : 'text-sm'}`}
            title={d.name}
          >
            {d.dish_type ? getDishTypeEmoji(d.dish_type) : '🍽️'} {d.name}
          </h3>
          {/* Fridge-tab specific: days stored + stale warning */}
          {isInFridge && fridgeDays != null && (
            <div className="mt-1.5">
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${fridgeStale ? 'bg-tomato/15 text-tomato' : 'bg-cyan-100 text-cyan-700'}`}>
                {fridgeStale ? '⚠️ ' : '🧊 '}
                {fridgeDays === 0 ? 'Stored today' : `${fridgeDays} day${fridgeDays === 1 ? '' : 's'} in fridge`}
                {fridgeStale ? ' — eat soon' : ''}
              </span>
            </div>
          )}
          <div className={`flex flex-wrap items-center ${isGrid ? 'gap-1 mt-1' : 'gap-1.5 mt-1.5'}`}>
            {/* Status badge (clickable dropdown) — hidden on tabs where the tab itself signals status */}
            {showStatusChip && showStatusDropdown && !isCooked && !isInFridge ? (
              <div className="relative" ref={dropOpen ? dropRef : null}>
                <button onClick={() => setDropOpen(!dropOpen)} disabled={statusSaving}
                  className={`disabled:opacity-60 ${isGrid ? 'text-xs px-1.5 py-0.5' : 'text-xs px-2 py-0.5'} rounded-full font-medium cursor-pointer hover:ring-2 hover:ring-terracotta/30 ${STATUS_STYLES[d.status] || 'bg-gray-100 text-gray-500'}`}>
                  {d.status} ▾
                </button>
                {dropOpen && (
                  <div className="absolute top-full left-0 mt-1 bg-white rounded-lg shadow-lg border z-20 py-1 min-w-[130px]">
                    {STATUSES.map(s => (
                      <button key={s} onClick={() => { if (s !== d.status) onQuickStatus(d, s); setDropOpen(false); }}
                        className={`w-full text-left px-3 py-1.5 text-xs hover:bg-cream ${d.status === s ? 'font-bold text-terracotta' : 'text-charcoal'}`}>
                        {s === 'Not planned' && '⏸️ '}{s === 'Planned' && '📋 '}{s === 'In Progress' && '🔥 '}{s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : showStatusChip ? (
              <span className={`${isGrid ? 'text-xs px-1.5 py-0.5' : 'text-xs px-2 py-0.5'} rounded-full font-medium ${STATUS_STYLES[d.status] || 'bg-gray-100 text-gray-500'}`}>{d.status}</span>
            ) : null}
            {d.country && !hideCountryChip && <span className={`${isGrid ? 'text-xs px-1.5 py-0.5' : 'text-xs px-2 py-0.5'} rounded-full bg-light-gray/30`}>{getCountryFlag(d.country)} {d.country}</span>}
            {/* Phase D: why this dish was raised, and expired items to check */}
            {!isCooked && !isInFridge && d._priorityBoost?.length > 0 && (() => {
              const b = d._priorityBoost[0];
              const more = d._priorityBoost.length - 1;
              return (
                <span
                  className={`${isGrid ? 'text-xs px-1.5 py-0.5' : 'text-xs px-2 py-0.5'} rounded-full bg-tomato/10 text-tomato font-medium max-w-full truncate`}
                  title={`Priority raised from ${PRIORITY_COLORS[priorityVariant(d._manualPriority)].label} — ${d._priorityBoost.map(x => `${x.name}: ${x.daysRemaining === 0 ? 'today' : x.daysRemaining + 'd left'}`).join(', ')}`}
                >⬆ {b.name} · {b.daysRemaining === 0 ? 'today' : b.daysRemaining === 1 ? '1 day left' : `${b.daysRemaining} days left`}{more > 0 ? ` +${more}` : ''}</span>
              );
            })()}
            {!isCooked && !isInFridge && d._expiredIngredients?.length > 0 && (
              <span
                className={`${isGrid ? 'text-xs px-1.5 py-0.5' : 'text-xs px-2 py-0.5'} rounded-full bg-butter/40 text-yellow-800 font-medium max-w-full truncate`}
                title={`Expired: ${d._expiredIngredients.map(x => x.name).join(', ')} — check before cooking`}
              >⚠️ {d._expiredIngredients[0].name} expired{d._expiredIngredients.length > 1 ? ` +${d._expiredIngredients.length - 1}` : ''}</span>
            )}
          </div>
        </div>
      </div>

      {stockRows && <StockList rows={stockRows} compact={isGrid} />}

      {/* Mark-as-eaten notes input (Fridge tab) */}
      {showMarkEaten && isInFridge && eatenOpen && (
        <div className="mt-3 pt-3 border-t space-y-2">
          <textarea value={eatenNotes} onChange={e => setEatenNotes(e.target.value)} rows={2}
            placeholder="Notes (optional)... How was it? Any tweaks for next time?"
            className="w-full px-3 py-2 rounded-lg border text-sm resize-none focus:border-terracotta/50 outline-none" />
          <div className="flex gap-2">
            <button onClick={() => { setEatenOpen(false); setEatenNotes(''); }}
              className="flex-1 py-1.5 rounded border text-sm text-warm-gray hover:bg-cream">Cancel</button>
            <button disabled={eatenSaving} onClick={() => { onMarkEaten(d, eatenNotes.trim() || null); setEatenOpen(false); setEatenNotes(''); }}
              className="flex-1 py-1.5 rounded bg-terracotta text-white text-sm font-medium">🍴 Confirm Eaten</button>
          </div>
        </div>
      )}

      {/* Actions — grid: labelled main action + icon pills; list: labelled buttons */}
      <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-charcoal/10 items-center">
        {showCook && !isCooked && !isInFridge && (
          <CookButton dish={d} grid={isGrid} saving={cookSaving} onCook={onCook} onShowMissing={onShowMissing} />
        )}
        {/* Cooked tab: Store in Fridge */}
        {showStoreInFridge && isCooked && (
          isGrid
            ? <button onClick={() => onStoreInFridge(d)} disabled={fridgeSaving} title="Store in fridge"
                className="basis-full px-2 py-1 rounded-full text-sm font-semibold bg-white/70 whitespace-nowrap text-cyan-700 hover:bg-cyan-50">{fridgeSaving ? 'Saving…' : '🧊 Fridge'}</button>
            : <button onClick={() => onStoreInFridge(d)} disabled={fridgeSaving}
                className="flex-1 py-1.5 rounded text-sm font-medium text-cyan-700 hover:bg-cyan-50">
                {fridgeSaving ? 'Saving…' : '🧊 Store in Fridge'}
              </button>
        )}
        {/* Fridge tab: Mark as Eaten (toggles inline notes input) */}
        {showMarkEaten && isInFridge && !eatenOpen && (
          isGrid
            ? <button onClick={() => setEatenOpen(true)} disabled={eatenSaving} title="Mark as eaten"
                className="basis-full px-2 py-1 rounded-full text-sm font-semibold bg-white/70 whitespace-nowrap text-terracotta hover:bg-terracotta/10">{eatenSaving ? 'Saving…' : '✅ Eaten'}</button>
            : <button onClick={() => setEatenOpen(true)} disabled={eatenSaving}
                className="flex-1 py-1.5 rounded text-sm font-medium text-terracotta hover:bg-terracotta/10">
                {eatenSaving ? 'Saving…' : '✅ Eaten'}
              </button>
        )}
        {/* Fridge tab: Mark as Wasted (no notes, logs notes='wasted' server-side) */}
        {showMarkEaten && isInFridge && !eatenOpen && (
          isGrid
            ? <button onClick={() => onMarkWasted(d)} disabled={eatenSaving} title="Wasted" aria-label="Wasted"
                className="flex-1 min-w-[40px] px-2 py-1 rounded-full text-sm bg-white/70 text-tomato hover:bg-tomato/10">{eatenSaving ? <Spinner /> : '🗑️'}</button>
            : <button onClick={() => onMarkWasted(d)} disabled={eatenSaving}
                className="flex-1 py-1.5 rounded text-sm font-medium text-tomato hover:bg-tomato/10">
                {eatenSaving ? 'Saving…' : '🗑️ Wasted'}
              </button>
        )}
        {/* Quick action buttons for Menu Planner / All */}
        {!showCook && !showStoreInFridge && !showMarkEaten && !isCooked && !isInFridge && d.status !== 'In Progress' && (
          isGrid
            ? <button onClick={() => onQuickStatus(d, 'In Progress')} disabled={statusSaving} title="Move to In Progress"
                className="basis-full px-2 py-1 rounded-full text-sm font-semibold bg-white/70 whitespace-nowrap text-amber-700 hover:bg-amber-50">{statusSaving ? 'Saving…' : '🔥 Start'}</button>
            : <button onClick={() => onQuickStatus(d, 'In Progress')} disabled={statusSaving}
                className="flex-1 py-1.5 rounded text-sm font-medium text-amber-600 hover:bg-amber-50">
                {statusSaving ? 'Saving…' : '🔥 Start'}
              </button>
        )}
        {!showCook && !showStoreInFridge && !showMarkEaten && !isCooked && !isInFridge && d.status === 'In Progress' && (
          <CookButton dish={d} grid={isGrid} saving={cookSaving} onCook={onCook} onShowMissing={onShowMissing} />
        )}
        {/* Recipe button */}
        <button onClick={() => onRecipe(d)}
          className={`${isGrid ? 'flex-1 min-w-[40px] flex justify-center items-center px-2 py-1 rounded-full bg-white/70' : 'p-1.5 rounded'} hover:bg-terracotta/10 ${hasRecipe ? 'text-terracotta' : 'text-warm-gray'}`}
          title={hasRecipe ? 'View recipe' : 'Add recipe'} aria-label="Recipe">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
          </svg>
        </button>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onEdit(d); }}
          className={`${isGrid ? 'flex-1 min-w-[40px] flex justify-center items-center px-2 py-1 rounded-full bg-white/70' : 'px-2.5 py-1.5 rounded flex items-center'} text-sm font-medium text-charcoal/70 hover:bg-light-gray/30 hover:text-charcoal gap-1`}
          title="Edit dish"
          aria-label="Edit dish"
        ><EditIcon />{!isGrid && ' Edit'}</button>
        {/* ▶ Phase C1: one-step Revert (Cooked / In Fridge / Eaten only) */}
        {canRevert(d.status) && onRevert && (
          isGrid
            ? <button
                type="button"
                disabled={revertSaving}
                onClick={(e) => { e.stopPropagation(); onRevert(d); }}
                title="Revert one step back" aria-label="Revert"
                className="flex-1 min-w-[40px] px-2 py-1 rounded-full bg-white/70 text-sm font-semibold text-charcoal/70 hover:bg-light-gray/30 hover:text-charcoal"
              >{revertSaving ? <Spinner /> : '↩'}</button>
            : <button
                type="button"
                disabled={revertSaving}
                onClick={(e) => { e.stopPropagation(); onRevert(d); }}
                title="Revert one step back" aria-label="Revert"
                className="px-2.5 py-1.5 rounded text-sm font-semibold text-charcoal/70 hover:bg-light-gray/30 hover:text-charcoal flex items-center gap-1"
              >{revertSaving ? 'Saving…' : '↩ Revert'}</button>
        )}
      </div>
      {showUnplan && (d.status === 'Planned' || d.status === 'In Progress') && (
        <button type="button" onClick={() => onQuickStatus(d, 'Not planned')} disabled={statusSaving}
          className={`w-full mt-2 font-semibold text-charcoal/70 bg-white/70 hover:bg-light-gray/30 disabled:opacity-60 ${isGrid ? 'px-2 py-1 rounded-full text-sm' : 'py-1.5 rounded text-sm'}`}
        >{statusSaving ? 'Saving…' : '⏸️ Unplan'}</button>
      )}
    </div>
  );
}

// ─── Main Page ───
export default function DishesPage({ dishes, dishIngs = [], dishInts = [], ingredients = [], intermediates = [], onAdd, onEdit, onCook, onQuickStatus, onManage, onRecipe, onStoreInFridge, onMarkEaten, onMarkWasted, onRevert }) {
  // ▶ Phase C1: Cooked dish waiting for the restore-stock answer (or null).
  const [reverting, setReverting] = useState(null);
  const [missingFor, setMissingFor] = useState(null); // dish id whose missing list is open
  const handleConfirmRevert = (restoreStock) => {
    const d = reverting;
    setReverting(null);
    if (d && onRevert) onRevert(d, restoreStock);
  };

  // Unplan (button or status menu) can be undone for 5 seconds.
  const [unplanned, setUnplanned] = useState(null); // { id, name, previous }
  const dismissUndo = useCallback(() => setUnplanned(null), []);
  const changeStatus = async (dish, status) => {
    const unplan = status === 'Not planned' && (dish.status === 'Planned' || dish.status === 'In Progress');
    if (!unplan) return onQuickStatus(dish, status);
    const saved = await onQuickStatus(dish, status, { quiet: true });
    if (saved) setUnplanned({ id: dish.id, name: dish.name, previous: dish.status });
  };
  const undoUnplan = () => {
    const current = dishes.find(d => d.id === unplanned.id);
    setUnplanned(null);
    if (current?.status === 'Not planned') onQuickStatus(current, unplanned.previous);
  };

  // Saved state from the old 6-tab layout is migrated (planned → Plan +
  // Planned only, cooked → All + Cooked) so nobody lands on a missing tab.
  const [initialTabs] = useState(() => {
    const m = migrateDishTab(
      sessionStorage.getItem('fd_dishTab'),
      sessionStorage.getItem('fd_dishPlannedOnly') === '1',
      sessionStorage.getItem('fd_dishCookedOnly') === '1');
    sessionStorage.setItem('fd_dishTab', m.tab);
    sessionStorage.setItem('fd_dishPlannedOnly', m.plannedOnly ? '1' : '0');
    sessionStorage.setItem('fd_dishCookedOnly', m.cookedOnly ? '1' : '0');
    return m;
  });
  const [visibleTab, setVisibleTabRaw] = useState(initialTabs.tab);
  const [plannedOnly, setPlannedOnlyRaw] = useState(initialTabs.plannedOnly);
  const [cookedOnly, setCookedOnlyRaw] = useState(initialTabs.cookedOnly);
  const setPlannedOnly = (v) => { setPlannedOnlyRaw(v); sessionStorage.setItem('fd_dishPlannedOnly', v ? '1' : '0'); };
  const setCookedOnly = (v) => { setCookedOnlyRaw(v); sessionStorage.setItem('fd_dishCookedOnly', v ? '1' : '0'); };
  // `tab` is the effective view the rest of the page uses (unchanged logic).
  const tab = visibleTab === 'planner' && plannedOnly ? 'planned'
    : visibleTab === 'all' && cookedOnly ? 'cooked'
    : visibleTab;
  const [countryFilter, setCountryFilterRaw] = useState(() => { try { return JSON.parse(sessionStorage.getItem('fd_dishCountry')) || []; } catch { return []; } });
  const [typeFilter, setTypeFilterRaw] = useState(() => { try { return JSON.parse(sessionStorage.getItem('fd_dishType')) || []; } catch { return []; } });
  const [minCompleteness, setMinCompletenessRaw] = useState(() => parseInt(sessionStorage.getItem('fd_dishMin')) || 0);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [layout, setLayoutRaw] = useState(() => {
    try { return localStorage.getItem('fd_dishes_layout') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
  });
  const setLayout = (v) => { setLayoutRaw(v); try { localStorage.setItem('fd_dishes_layout', v); } catch {} };
  const [showStock, setShowStockRaw] = useState(() => {
    try { return localStorage.getItem('fd_dishes_show_stock') === '1'; } catch { return false; }
  });
  const setShowStock = (v) => { setShowStockRaw(v); try { localStorage.setItem('fd_dishes_show_stock', v ? '1' : '0'); } catch {} };
  // Stock rows need the full card width, so the Stock view shows as a list.
  // The saved grid/list choice is untouched and returns when Stock is off.
  const stockActive = showStock && tab !== 'cooked' && tab !== 'fridge';
  const viewLayout = stockActive ? 'list' : layout;

  // C3: per-dish "have / need" rows, built only while the toggle is on.
  // Missing/enough comes from the availability engine so it matches the ring.
  const stockByDish = useMemo(() => {
    if (!showStock) return null;
    const dishById = new Map(dishes.map(d => [d.id, d]));
    const ingById = new Map(ingredients.map(i => [i.id, i]));
    const intById = new Map(intermediates.map(i => [i.id, i]));
    const byDish = new Map();
    const add = (dishId, row) => { if (!byDish.has(dishId)) byDish.set(dishId, []); byDish.get(dishId).push(row); };
    const missingIng = new Map(dishes.map(d => [d.id, new Set((d._availability?.missing || []).map(m => m.ingredientId))]));
    const missingInt = new Map(dishes.map(d => [d.id, new Set((d._availability?.missingInts || []).map(m => m.intermediateId))]));
    for (const di of dishIngs) {
      const ig = ingById.get(di.ingredient_id);
      add(di.dish_id, {
        key: 'i' + di.ingredient_id, emoji: ig ? getIngredientEmoji(ig) : '❓', name: ig?.name || 'Unknown ingredient',
        haveLabel: ig && stockStatus(ig) !== 'known' ? stockLabel(ig) : null,
        have: ig?.stock_qty ?? 0, haveUnit: ig?.unit || '', need: formatQuantity(scaleQuantity(di.qty, dishById.get(di.dish_id))), needUnit: di.recipe_unit || ig?.unit || '',
        missing: !ig || !!missingIng.get(di.dish_id)?.has(di.ingredient_id),
      });
    }
    for (const di of dishInts) {
      const it = intById.get(di.intermediate_id);
      add(di.dish_id, {
        key: 'p' + di.intermediate_id, emoji: '🧑‍🍳', name: it?.name || 'Unknown prep', isPrep: true,
        have: it?.stock_qty ?? 0, haveUnit: it?.unit || 'portions', need: formatQuantity(scaleQuantity(di.qty, dishById.get(di.dish_id))), needUnit: it?.unit || 'portions',
        missing: !it || !!missingInt.get(di.dish_id)?.has(di.intermediate_id),
      });
    }
    for (const rows of byDish.values()) rows.sort((a, b) => (b.missing - a.missing) || a.name.localeCompare(b.name));
    return byDish;
  }, [showStock, dishes, dishIngs, dishInts, ingredients, intermediates]);

  const setTab = (v) => { setVisibleTabRaw(v); sessionStorage.setItem('fd_dishTab', v); };
  const setCountryFilter = (v) => { const val = typeof v === 'function' ? v(countryFilter) : v; setCountryFilterRaw(val); sessionStorage.setItem('fd_dishCountry', JSON.stringify(val)); };
  const setTypeFilter = (v) => { const val = typeof v === 'function' ? v(typeFilter) : v; setTypeFilterRaw(val); sessionStorage.setItem('fd_dishType', JSON.stringify(val)); };
  const setMinCompleteness = (v) => { setMinCompletenessRaw(v); sessionStorage.setItem('fd_dishMin', String(v)); };

  const toggleFilter = (arr, setArr) => (val) => {
    setArr(prev => prev.includes(val) ? prev.filter(v => v !== val) : [...prev, val]);
  };

  // Source for filter options. The Planned tab restricts options to
  // countries/types that actually appear among planned dishes.
  const filterSource = useMemo(() => {
    if (tab === 'planned') return dishes.filter(d => d.status === 'Planned');
    return dishes;
  }, [dishes, tab]);

  const countryOptions = useMemo(() => {
    const countries = [...new Set(filterSource.map(d => d.country).filter(Boolean))].sort();
    return countries.map(c => ({ value: c, label: c, emoji: getCountryFlag(c) }));
  }, [filterSource]);

  const typeOptions = useMemo(() => {
    const types = [...new Set(filterSource.map(d => d.dish_type).filter(Boolean))].sort();
    return types.map(t => ({ value: t, label: t, emoji: getDishTypeEmoji(t) }));
  }, [filterSource]);

  // Counts
  const counts = useMemo(() => ({
    planner: dishes.filter(d => d.status !== 'Cooked' && d.status !== 'In Fridge').length,
    planned: dishes.filter(d => d.status === 'Planned').length,
    progress: dishes.filter(d => d.status === 'In Progress').length,
    cooked: dishes.filter(d => d.status === 'Cooked').length,
    fridge: dishes.filter(d => d.status === 'In Fridge').length,
    all: dishes.length,
  }), [dishes]);

  // Filtered list per tab
  const filtered = useMemo(() => {
    let list = [...dishes];

    // Tab filter
    if (tab === 'planner') list = list.filter(d => d.status !== 'Cooked' && d.status !== 'In Fridge');
    else if (tab === 'planned') list = list.filter(d => d.status === 'Planned');
    else if (tab === 'progress') list = list.filter(d => d.status === 'In Progress');
    else if (tab === 'cooked') list = list.filter(d => d.status === 'Cooked');
    else if (tab === 'fridge') list = list.filter(d => d.status === 'In Fridge');

    // Country & Type (skip on tabs where the filter UI is hidden)
    if (tab !== 'progress' && tab !== 'cooked' && tab !== 'fridge') {
      if (countryFilter.length) list = list.filter(d => countryFilter.includes(d.country));
      if (typeFilter.length) list = list.filter(d => typeFilter.includes(d.dish_type));
    }

    // Search by name, country or type
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(d =>
        d.name.toLowerCase().includes(q) ||
        (d.country || '').toLowerCase().includes(q) ||
        (d.dish_type || '').toLowerCase().includes(q));
    }

    // Completeness threshold (Menu Planner only)
    if (tab === 'planner' && minCompleteness > 0) {
      list = list.filter(d => (d._availability?.completeness || 0) >= minCompleteness);
    }

    // Sort
    if (tab === 'planner' || tab === 'planned') {
      // Phase D: dishes raised by a soon-expiring ingredient first (soonest
      // expiry first), then completeness desc, then priority asc.
      const boostDays = d => d._priorityBoost?.length ? d._priorityBoost[0].daysRemaining : Infinity;
      return list.sort((a, b) => {
        const ba = boostDays(a), bb = boostDays(b);
        if (ba !== bb) return ba - bb;
        const ca = a._availability?.completeness || 0;
        const cb = b._availability?.completeness || 0;
        if (cb !== ca) return cb - ca;
        return a.priority - b.priority;
      });
    } else if (tab === 'progress') {
      return list.sort((a, b) => a.priority - b.priority);
    } else if (tab === 'cooked') {
      return list.sort((a, b) => (b.last_cooked_on || '').localeCompare(a.last_cooked_on || ''));
    } else if (tab === 'fridge') {
      // Oldest stored first so stale items are at the top.
      return list.sort((a, b) => (a.stored_at || '').localeCompare(b.stored_at || ''));
    }
    // All tab: status order then priority
    const order = { 'In Progress': 0, 'Planned': 1, 'Not planned': 2, 'Cooked': 3 };
    return list.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.priority - b.priority);
  }, [dishes, tab, countryFilter, typeFilter, minCompleteness, search]);

  // Summary stats for Menu Planner
  const plannerStats = useMemo(() => {
    if (tab !== 'planner') return null;
    const ready = filtered.filter(d => d._availability?.canCook).length;
    const above70 = filtered.filter(d => (d._availability?.completeness || 0) >= 70).length;
    return { ready, above70, total: filtered.length };
  }, [filtered, tab]);

  const tabs = [
    { key: 'planner', icon: '📖', label: 'Plan', count: counts.planner, title: 'Menu Planner' },
    { key: 'progress', icon: '🔥', label: 'Cooking', count: counts.progress, title: 'In Progress' },
    { key: 'fridge', icon: '🧊', label: 'Fridge', count: counts.fridge, title: 'In the fridge' },
    { key: 'all', icon: '🗂️', label: 'All', count: counts.all, title: 'All dishes' },
  ];

  return (
    <div className="min-h-screen bg-cream pb-24">
      <header className="bg-white border-b sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 py-4 flex flex-wrap justify-between items-center gap-2">
          <div className="flex items-center gap-3">
            <div className="hidden sm:flex w-10 h-10 rounded-xl bg-terracotta/10 items-center justify-center text-terracotta"><DishIcon /></div>
            <div>
              <h1 className="font-semibold text-xl">Dishes</h1>
              <p className="text-sm text-warm-gray">{filtered.length} shown</p>
            </div>
          </div>
          <div className="flex gap-2 items-center">
            <div className="flex gap-2" role="group" aria-label="Layout">
              <button
                onClick={() => setLayout('grid')}
                disabled={stockActive}
                className={`min-w-[40px] px-2.5 py-2 rounded-lg border text-sm font-medium ${viewLayout === 'grid' ? 'bg-terracotta text-white' : 'bg-white text-warm-gray hover:bg-cream'} disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white`}
                title={stockActive ? 'Grid view — turn off Stock to use it' : 'Grid view'} aria-label="Grid view" aria-pressed={viewLayout === 'grid'}
              >⊞</button>
              <button
                onClick={() => setLayout('list')}
                className={`min-w-[40px] px-2.5 py-2 rounded-lg border text-sm font-medium border-l ${viewLayout === 'list' ? 'bg-terracotta text-white' : 'bg-white text-warm-gray hover:bg-cream'}`}
                title="List view" aria-label="List view" aria-pressed={viewLayout === 'list'}
              >≡</button>
            </div>
            <button onClick={onManage} className="px-3 py-2 rounded-lg border text-sm font-medium text-warm-gray hover:bg-cream">📋 Manage</button>
            <button onClick={onAdd} aria-label="Add dish" className="min-w-[40px] p-2.5 rounded-lg bg-terracotta text-white"><PlusIcon /></button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-4">
        {/* Tab bar */}
        <div className="grid grid-cols-4 gap-2 mb-3" role="group" aria-label="Dish views">
          {tabs.map(t => (
            <button key={t.key} onClick={() => { setTab(t.key); setMinCompleteness(0); }} title={t.title}
              aria-pressed={visibleTab === t.key}
              className={`min-w-0 min-h-[44px] px-1 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap flex flex-col items-center justify-center gap-0.5 ${
                visibleTab === t.key ? 'bg-terracotta text-white' : 'bg-white text-warm-gray border'
              }`}>
              <span aria-hidden="true">{t.icon}</span>
              <span className="flex items-center gap-1">{t.label}
              <span className={`text-xs px-1.5 py-0.5 rounded-full ${visibleTab === t.key ? 'bg-white/20' : 'bg-cream'}`}>{t.count}</span></span>
            </button>
          ))}
        </div>

        {/* Filter chips that bring back the old Planned and Cooked views */}
        {visibleTab === 'planner' && (
          <div className="flex gap-1.5 mb-3">
            <button onClick={() => { setPlannedOnly(!plannedOnly); setMinCompleteness(0); }} aria-pressed={plannedOnly}
              className={`text-sm px-3 py-1.5 rounded-full font-medium border ${plannedOnly ? 'bg-terracotta text-white border-terracotta' : 'bg-white text-warm-gray'}`}>
              📋 Planned only <span className="opacity-80">({counts.planned})</span>
            </button>
          </div>
        )}
        {visibleTab === 'all' && (
          <div className="flex gap-1.5 mb-3">
            <button onClick={() => setCookedOnly(!cookedOnly)} aria-pressed={cookedOnly}
              className={`text-sm px-3 py-1.5 rounded-full font-medium border ${cookedOnly ? 'bg-terracotta text-white border-terracotta' : 'bg-white text-warm-gray'}`}>
              ✅ Cooked <span className="opacity-80">({counts.cooked})</span>
            </button>
          </div>
        )}

        {/* Search + Filters ▾ */}
        {(() => {
          const showChips = tab !== 'progress' && tab !== 'cooked' && tab !== 'fridge';
          const activeCount = (showChips ? countryFilter.length + typeFilter.length : 0) + (tab === 'planner' && minCompleteness > 0 ? 1 : 0);
          const hasFilters = showChips || tab === 'planner';
          return (
            <>
              <div className="flex items-center gap-2 mb-2">
                <div className="flex-1 min-w-0 flex items-center gap-2 bg-white rounded-xl px-3 py-2 border">
                  <span className="text-sm" aria-hidden="true">🔍</span>
                  <input
                    placeholder="Search dishes…"
                    aria-label="Search dishes"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    className="flex-1 min-w-0 text-sm bg-transparent outline-none"
                  />
                  {search && <button onClick={() => setSearch('')} className="text-warm-gray text-sm" aria-label="Clear search">✕</button>}
                </div>
                {tab !== 'cooked' && tab !== 'fridge' && (
                  <button
                    onClick={() => setShowStock(!showStock)}
                    aria-pressed={showStock}
                    title="Show what each dish needs vs. what is in stock"
                    className={`shrink-0 px-3 py-2 rounded-xl text-sm font-medium border ${
                      showStock ? 'bg-terracotta text-white border-terracotta' : 'bg-white text-charcoal'
                    }`}
                  >📦 Stock</button>
                )}
                {hasFilters && (
                  <button
                    onClick={() => setFiltersOpen(o => !o)}
                    aria-expanded={filtersOpen}
                    className={`shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium border ${
                      filtersOpen ? 'bg-terracotta text-white border-terracotta'
                        : activeCount ? 'bg-terracotta/10 text-terracotta border-terracotta/30'
                        : 'bg-white text-charcoal'
                    }`}
                  >
                    Filters
                    {activeCount > 0 && (
                      <span className={`text-xs px-1.5 rounded-full ${filtersOpen ? 'bg-white/30' : 'bg-terracotta text-white'}`}>{activeCount}</span>
                    )}
                    <span className={`text-xs transition-transform ${filtersOpen ? 'rotate-180' : ''}`} aria-hidden="true">▾</span>
                  </button>
                )}
              </div>

              {/* One-line summary + priority colour key */}
              <div className="flex items-center justify-between gap-3 mb-3 text-xs text-warm-gray">
                {tab === 'planner' && plannerStats ? (
                  <span>
                    <span className="font-semibold text-sage">{plannerStats.ready} ready</span>
                    {' · '}
                    <span className="font-semibold text-amber-600">{plannerStats.above70} almost (70%+)</span>
                  </span>
                ) : <span />}
                <span className="inline-flex items-center gap-2" aria-label="Priority colour key">
                  {(['high', 'normal', 'low']).map(v => (
                    <span key={v} className="inline-flex items-center gap-1">
                      <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: PRIORITY_COLORS[v].border }} />
                      {PRIORITY_COLORS[v].label}
                    </span>
                  ))}
                </span>
              </div>

              {filtersOpen && hasFilters && (
                <div className="bg-white rounded-xl border p-3 mb-3 space-y-1">
                  {tab === 'planner' && (
                    <div className="flex items-center gap-2 flex-wrap pb-2">
                      <span className="text-xs text-warm-gray whitespace-nowrap">Ready ≥</span>
                      {[0, 30, 50, 70, 100].map(v => (
                        <button key={v} onClick={() => setMinCompleteness(v)}
                          className={`text-xs px-2.5 py-1 rounded-full font-medium ${
                            minCompleteness === v ? 'bg-terracotta text-white' : 'bg-cream text-warm-gray border hover:border-gray-300'
                          }`}>{v === 0 ? 'All' : `${v}%`}</button>
                      ))}
                    </div>
                  )}
                  {showChips && countryOptions.length > 0 && (
                    <FilterBar label="Country" filters={countryOptions} active={countryFilter} onToggle={toggleFilter(countryFilter, setCountryFilter)} />
                  )}
                  {showChips && typeOptions.length > 0 && (
                    <FilterBar label="Type" filters={typeOptions} active={typeFilter} onToggle={toggleFilter(typeFilter, setTypeFilter)} />
                  )}
                  {activeCount > 0 && (
                    <button
                      onClick={() => { setCountryFilter([]); setTypeFilter([]); setMinCompleteness(0); }}
                      className="text-xs text-terracotta font-medium hover:underline"
                    >✕ Clear filters</button>
                  )}
                </div>
              )}
            </>
          );
        })()}

        {/* Empty state */}
        {!filtered.length ? (
          <div className="text-center py-16">
            <p className="text-warm-gray">
              {tab === 'planner' && 'No dishes yet — add some!'}
              {tab === 'planned' && 'No planned dishes. Set a dish to Planned, or turn off “Planned only”.'}
              {tab === 'progress' && 'No dishes cooking. Use 📖 Plan to start dishes.'}
              {tab === 'cooked' && 'No cooked dishes yet.'}
              {tab === 'fridge' && 'Nothing in the fridge. Cook a dish and store it here.'}
              {tab === 'all' && 'No dishes.'}
              {search && ` No match for "${search}".`}
            </p>
          </div>
        ) : (
          <div
            className={viewLayout === 'grid' ? 'grid gap-2.5' : 'flex flex-col gap-3'}
            style={viewLayout === 'grid' ? { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } : undefined}
          >
            {filtered.map(d => (
              <DishCard
                key={d.id}
                d={d}
                tab={tab}
                layout={viewLayout}
                stockRows={stockByDish && d.status !== 'Cooked' && d.status !== 'In Fridge' ? (stockByDish.get(d.id) || []) : undefined}
                showRing={tab === 'planner' || tab === 'planned' || tab === 'all'}
                showStatusChip={visibleTab === 'planner' || tab === 'all'}
                showStatusDropdown={visibleTab === 'planner' || tab === 'all'}
                showUnplan={visibleTab === 'planner'}
                hideCountryChip={countryFilter.length === 1}
                showCook={tab === 'progress'}
                showStoreInFridge={tab === 'cooked' || tab === 'all'}
                showMarkEaten={tab === 'fridge' || tab === 'all'}
                onCook={onCook}
                onShowMissing={dish => setMissingFor(dish.id)}
                onQuickStatus={changeStatus}
                onEdit={onEdit}
                onRecipe={onRecipe}
                onStoreInFridge={onStoreInFridge}
                onMarkEaten={onMarkEaten}
                onMarkWasted={onMarkWasted}
                onRevert={onRevert ? (dish) => (revertAsksForStock(dish.status) ? setReverting(dish) : onRevert(dish, false)) : undefined}
              />
            ))}
          </div>
        )}
      </main>

      {missingFor && dishes.some(d => d.id === missingFor) && (
        <MissingSheet dish={dishes.find(d => d.id === missingFor)} onClose={() => setMissingFor(null)} />
      )}
      {reverting && (
        <RevertPopup
          dish={reverting}
          onConfirm={handleConfirmRevert}
          onCancel={() => setReverting(null)}
        />
      )}
      {unplanned && (
        <UndoToast
          key={unplanned.id}
          message={`${unplanned.name} unplanned`}
          onUndo={undoUnplan}
          onDismiss={dismissUndo}
        />
      )}
    </div>
  );
}
