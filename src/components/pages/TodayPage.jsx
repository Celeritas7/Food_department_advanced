/**
 * TodayPage.jsx — the phone-first home screen.
 *   Header: date + summary chips
 *   1. Eat first from the fridge (In Fridge dishes, oldest first)
 *   2. Use soon — the ONE expiry list (Used up + undo, Buy for expired items)
 *      plus the dishes that use those ingredients
 *   3. Ready to cook (shared availability engine)
 *   4. To buy — count + link to the shopping list
 */
import { useMemo, useState } from 'react';
import { getDishTypeEmoji, getIngredientEmoji } from '../../config/emoji.js';
import UsedUpPopup from '../ui/UsedUpPopup.jsx';
import UndoToast from '../ui/UndoToast.jsx';
import { useBusy } from '../ui/Busy.jsx';
import { getUseSoonItems, getExpirySuggestions, getFridgeDishes, getReadyDishes } from '../../engines/today.js';

const READY_LIMIT = 4;
const SUGGESTION_LIMIT = 3;

function Section({ title, count, action, children }) {
  return (
    <section className="bg-white rounded-xl border p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-bold text-charcoal">
          {title}
          {count > 0 && <span className="ml-1.5 text-xs font-semibold text-warm-gray">({count})</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }) {
  return <p className="text-sm text-warm-gray py-2">{children}</p>;
}

function daysLeftLabel(days) {
  if (days == null) return '';
  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `${days}d left`;
}

export default function TodayPage({
  ingredients = [], dishes = [], dishIngs = [], toBuyCount = 0,
  onMarkEaten, onClearIngredient, onUndoClearIngredient, onBuy, onCook, onRecipe,
  onOpenDishes, onOpenShop,
}) {
  const isBusy = useBusy();
  const [confirming, setConfirming] = useState(null); // ingredient pending Used-up confirmation
  const [undoState, setUndoState] = useState(null);   // { ingredient, logId, prevStockQty, reason }

  const fridge = useMemo(() => getFridgeDishes(dishes), [dishes]);
  const useSoon = useMemo(() => getUseSoonItems(ingredients), [ingredients]);
  const suggestions = useMemo(() => getExpirySuggestions(dishes, dishIngs, useSoon), [dishes, dishIngs, useSoon]);
  const ready = useMemo(() => getReadyDishes(dishes), [dishes]);

  const handleConfirm = async (reason) => {
    const ing = confirming;
    setConfirming(null);
    if (!ing || !onClearIngredient) return;
    const result = await onClearIngredient(ing, reason);
    if (result) setUndoState({ ingredient: ing, logId: result.logId, prevStockQty: result.prevStockQty, reason });
  };

  const handleUndo = async () => {
    const s = undoState;
    setUndoState(null);
    if (s && onUndoClearIngredient) await onUndoClearIngredient(s.ingredient, s.logId, s.prevStockQty);
  };

  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const chips = [
    { key: 'soon', label: `${useSoon.length} to use soon`, tone: useSoon.length ? 'bg-tomato/10 text-tomato' : 'bg-cream text-warm-gray' },
    { key: 'fridge', label: `${fridge.length} in the fridge`, tone: fridge.length ? 'bg-cyan-100 text-cyan-700' : 'bg-cream text-warm-gray' },
    { key: 'buy', label: `${toBuyCount} to buy`, tone: toBuyCount ? 'bg-terracotta/10 text-terracotta' : 'bg-cream text-warm-gray' },
  ];

  return (
    <div className="min-h-screen bg-cream pb-24">
      <header className="bg-white border-b sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 py-4">
          <h1 className="font-semibold text-xl">Today</h1>
          <p className="text-sm text-warm-gray">{today}</p>
          <div className="flex flex-wrap gap-1.5 mt-2" aria-label="Today summary">
            {chips.map(c => (
              <span key={c.key} className={`text-xs font-semibold px-2.5 py-1 rounded-full ${c.tone}`}>{c.label}</span>
            ))}
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-4 space-y-4">
        {/* 1. Eat first from the fridge */}
        <Section title="🧊 Eat first from the fridge" count={fridge.length}>
          {!fridge.length ? (
            <Empty>Nothing in the fridge right now.</Empty>
          ) : (
            <ul className="space-y-2">
              {fridge.map(({ dish, days }) => {
                const stale = days != null && days > 3;
                return (
                  <li key={dish.id} className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{dish.dish_type ? getDishTypeEmoji(dish.dish_type) : '🍽️'} {dish.name}</p>
                      <p className={`text-xs ${stale ? 'text-tomato font-semibold' : 'text-warm-gray'}`}>
                        {days == null ? 'In the fridge' : days === 0 ? 'Stored today' : `${days} day${days === 1 ? '' : 's'} in the fridge`}
                        {stale ? ' — eat soon' : ''}
                      </p>
                    </div>
                    <button onClick={() => onMarkEaten?.(dish, null)} disabled={isBusy(`eaten:${dish.id}`)}
                      className="disabled:opacity-60 shrink-0 min-h-[40px] px-3.5 py-2 rounded-xl bg-terracotta text-white text-xs font-semibold">{isBusy(`eaten:${dish.id}`) ? 'Saving…' : '✅ Eaten'}</button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        {/* 2. Use soon — the one expiry list */}
        <Section title="⏰ Use soon" count={useSoon.length}>
          {!useSoon.length ? (
            <Empty>🎉 Nothing is about to expire.</Empty>
          ) : (
            <>
              <ul className="space-y-2">
                {useSoon.map(item => {
                  const days = item._spoilage?.daysRemaining;
                  const expired = days < 0;
                  return (
                    <li key={item.id} className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold truncate">{getIngredientEmoji(item)} {item.name}</p>
                        <p className="text-xs text-warm-gray">
                          <span className={expired || days === 0 ? 'text-tomato font-semibold' : 'text-amber-700 font-semibold'}>{daysLeftLabel(days)}</span>
                          {' · '}{item.stock_qty} {item.unit}
                        </p>
                      </div>
                      <button onClick={() => setConfirming(item)} disabled={isBusy(`used:${item.id}`)}
                        className="disabled:opacity-60 shrink-0 min-h-[40px] px-3 py-2 rounded-xl border text-xs font-semibold text-charcoal bg-white">{isBusy(`used:${item.id}`) ? 'Saving…' : '✓ Used up'}</button>
                      {expired && onBuy && (
                        <button onClick={() => onBuy(item)}
                          className="shrink-0 min-h-[40px] px-3 py-2 rounded-xl bg-terracotta text-white text-xs font-semibold">Buy</button>
                      )}
                    </li>
                  );
                })}
              </ul>

              {suggestions.length > 0 && (
                <div className="mt-4 pt-3 border-t">
                  <p className="text-xs font-bold text-warm-gray uppercase tracking-wide mb-2">Dishes that use them</p>
                  <ul className="space-y-2">
                    {suggestions.slice(0, SUGGESTION_LIMIT).map(s => (
                      <li key={s.dish.id} className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                          <button onClick={() => onRecipe?.(s.dish)} className="text-sm font-semibold truncate text-left max-w-full">
                            {s.dish.name}
                          </button>
                          <p className="text-xs text-warm-gray truncate">
                            Uses {s.usesNames.join(', ')}
                            {s.usesExpired && <span className="text-tomato font-semibold"> · check expired item</span>}
                          </p>
                        </div>
                        {s.canCook ? (
                          <button onClick={() => onCook?.(s.dish)}
                            className="shrink-0 min-h-[40px] px-3 py-2 rounded-xl bg-sage text-white text-xs font-semibold">Cook</button>
                        ) : (
                          <span className="shrink-0 text-xs text-terracotta font-semibold">Need {s.missingCount} more</span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {suggestions.length > SUGGESTION_LIMIT && (
                    <button onClick={onOpenDishes} className="mt-2 text-xs font-semibold text-terracotta">
                      See all {suggestions.length} in Dishes →
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </Section>

        {/* 3. Ready to cook */}
        <Section title="🍳 Ready to cook" count={ready.length}
          action={ready.length > 0 && <button onClick={onOpenDishes} className="text-xs font-semibold text-terracotta">See all</button>}>
          {!ready.length ? (
            <Empty>Nothing can be cooked with what's in stock yet.</Empty>
          ) : (
            <ul className="space-y-2">
              {ready.slice(0, READY_LIMIT).map(d => (
                <li key={d.id} className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <button onClick={() => onRecipe?.(d)} className="text-sm font-semibold truncate text-left max-w-full">
                      {d.dish_type ? getDishTypeEmoji(d.dish_type) : '🍽️'} {d.name}
                    </button>
                    <p className="text-xs text-warm-gray">{d.status}{d.country ? ` · ${d.country}` : ''}</p>
                  </div>
                  <button onClick={() => onCook?.(d)}
                    className="shrink-0 min-h-[40px] px-3.5 py-2 rounded-xl bg-sage text-white text-xs font-semibold">Cook</button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* 4. To buy */}
        <Section title="🛒 To buy" count={toBuyCount}>
          {toBuyCount > 0
            ? <p className="text-sm text-charcoal mb-3">{toBuyCount} item{toBuyCount === 1 ? '' : 's'} needed for your In Progress dishes.</p>
            : <Empty>Nothing to buy for your In Progress dishes.</Empty>}
          <button onClick={onOpenShop}
            className="w-full min-h-[44px] py-2.5 rounded-xl bg-terracotta text-white text-sm font-semibold">Open the shopping list</button>
        </Section>
      </main>

      {confirming && (
        <UsedUpPopup ingredient={confirming} onConfirm={handleConfirm} onCancel={() => setConfirming(null)} />
      )}
      {undoState && (
        <UndoToast
          key={undoState.logId}
          message={`${undoState.ingredient.name} marked as ${undoState.reason === 'used' ? 'used up' : 'wasted'}`}
          onUndo={handleUndo}
          onDismiss={() => setUndoState(null)}
        />
      )}
    </div>
  );
}
