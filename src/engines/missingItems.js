/** Wording for a dish that cannot be cooked yet, from the availability engine's result. */
const round = n => Math.round(Number(n) * 100) / 100;

export function missingCount(availability) {
  return (availability?.missingIngredients?.length || 0) + (availability?.missingIntermediates?.length || 0);
}

function amounts(required, available, unit) {
  if (!available) return 'none in stock';
  const u = unit ? ` ${unit}` : '';
  return `need ${round(required)}${u}, have ${round(available)}${u}`;
}

export function missingLines(availability) {
  return [
    ...(availability?.missingIngredients || []).map(m =>
      `${m.name}: ${m.reason || amounts(m.required, m.available, m.unit)}`),
    ...(availability?.missingIntermediates || []).map(m =>
      `${m.name}: ${m.required == null ? 'set a valid recipe batch size' : amounts(m.required, m.available, '')}`),
  ];
}
