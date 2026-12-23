/**
 * Decides whether the Edit Dish form actually changed the recipe links, so a
 * status-only (or name-only) save does not rewrite them.
 */
const ingredientKey = row => [row.ingredientId, Number(row.qty), row.unitOverride || ''];
const intermediateKey = row => [row.intermediateId, Number(row.qty)];

const same = (a = [], b = [], key) => JSON.stringify(a.map(key)) === JSON.stringify(b.map(key));

/** Returns `data` without the link lists that match `initial`. New dishes keep both. */
export function omitUnchangedLinks(data, initial) {
  if (!initial) return data;
  const out = { ...data };
  if (same(out.recipeIngredients, initial.recipeIngredients, ingredientKey)) delete out.recipeIngredients;
  if (same(out.recipeIntermediates, initial.recipeIntermediates, intermediateKey)) delete out.recipeIntermediates;
  return out;
}
