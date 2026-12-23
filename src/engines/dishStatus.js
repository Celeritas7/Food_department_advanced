/**
 * Older rows hold 'Not Planned' (capital P), written by an early version of
 * fd_mark_eaten; the app uses 'Not planned'. Dish rows pass through here when
 * they are read, so the rest of the app sees one spelling. Stored rows are
 * not rewritten.
 */
export function normalizeDish(dish) {
  return dish?.status === 'Not Planned' ? { ...dish, status: 'Not planned' } : dish;
}
