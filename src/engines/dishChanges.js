/**
 * Decides what the Edit Dish form actually changed: a save must not rewrite
 * recipe links it did not touch, nor put back the status the form opened with
 * after the dish moved on (Undo of Eaten / Wasted, another device).
 */
const ingredientKey = row => [row.ingredientId, Number(row.qty), row.unitOverride || ''];
const intermediateKey = row => [row.intermediateId, Number(row.qty)];

const same = (a = [], b = [], key) => JSON.stringify(a.map(key)) === JSON.stringify(b.map(key));

/** Returns `data` without the status and link lists that match `initial`. New dishes keep all. */
export function omitUnchanged(data, initial) {
  if (!initial) return data;
  const out = { ...data };
  if (out.status === initial.status) delete out.status;
  if (same(out.recipeIngredients, initial.recipeIngredients, ingredientKey)) delete out.recipeIngredients;
  if (same(out.recipeIntermediates, initial.recipeIntermediates, intermediateKey)) delete out.recipeIntermediates;
  return out;
}
