/**
 * Restock reminders. Shop lists a reminder once `reminder_next_due` (a local
 * YYYY-MM-DD date) is reached; `restock_reminder_days` is how often it repeats.
 */

/** The local date `days` after `from`, as YYYY-MM-DD. */
export function reminderDueDate(days, from = new Date()) {
  const due = new Date(from);
  due.setDate(due.getDate() + days);
  return `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
}

/**
 * The reminder changes to save after a purchase, or null for none.
 * `row` is the ingredient as saved by the purchase.
 *   - "Remind me in" filled in: due that many days from today, and repeat.
 *   - left blank, reminder on: restart from the purchase date with the same
 *     days; without a number of days, clear the old due date.
 */
export function reminderAfterBuy(row, remindInDays, now = new Date()) {
  if (remindInDays > 0) {
    const days = Math.ceil(remindInDays);
    return { hasReminder: true, restockReminderDays: days, reminderNextDue: reminderDueDate(days, now) };
  }
  if (!row.has_reminder) return null;
  if (row.restock_reminder_days > 0) {
    return { reminderNextDue: reminderDueDate(row.restock_reminder_days, row.purchased_at || now) };
  }
  return row.reminder_next_due ? { reminderNextDue: null } : null;
}
