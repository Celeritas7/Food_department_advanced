/**
 * RevertPopup — "Restore ingredient stock?", asked by "↩ Revert" on a Cooked
 * dish. Stock only comes back on Cooked → Planned (see fd_revert_dish in
 * 015_revert_cook_fix.sql), so the earlier steps move the dish without it.
 */

// One-step-back mapping.
export const REVERT_TARGET = {
  'Eaten':     'In Fridge',
  'In Fridge': 'Cooked',
  'Cooked':    'Planned',
};

export function canRevert(status) {
  return REVERT_TARGET[status] !== undefined;
}

export const revertAsksForStock = status => status === 'Cooked';

export default function RevertPopup({ dish, onConfirm, onCancel }) {
  if (!dish) return null;
  const from = dish.status;
  const to = REVERT_TARGET[from];

  return (
    <div className="sheet-wrap">
      <div className="absolute inset-0 bg-charcoal/50" onClick={onCancel} />
      <div className="sheet-panel relative sm:max-w-sm overflow-y-auto bg-white shadow-lg fade px-5 pt-5 sheet-pad">
        <h3 className="text-base font-semibold text-charcoal text-center">
          Revert {dish.name}?
        </h3>
        <p className="text-sm text-warm-gray text-center mt-1.5">
          Move from <span className="font-semibold text-charcoal">{from}</span> → <span className="font-semibold text-charcoal">{to}</span>.
        </p>

        <p className="text-sm font-semibold text-charcoal text-center mt-4">
          Restore ingredient stock?
        </p>
        <div className="flex flex-col gap-2 mt-3">
          <button
            onClick={() => onConfirm(true)}
            className="w-full py-2.5 rounded-xl bg-sage text-white text-sm font-bold"
          >Yes, restore stock</button>
          <button
            onClick={() => onConfirm(false)}
            className="w-full py-2.5 rounded-xl bg-cream text-charcoal text-sm font-bold border border-charcoal/10"
          >No, just change status</button>
        </div>

        <button
          onClick={onCancel}
          className="block mx-auto mt-3 text-xs text-warm-gray hover:text-charcoal underline"
        >Cancel</button>
      </div>
    </div>
  );
}
