import { reminderDueDate, reminderAfterBuy } from '../reminders.js';

const now = new Date(2026, 11, 23, 15, 0);
const row = (over = {}) => ({ has_reminder: true, restock_reminder_days: 7, reminder_next_due: '2026-05-30', purchased_at: now.toISOString(), ...over });

describe('reminderDueDate', () => {
  test('counts local days, across a year end', () => {
    expect(reminderDueDate(3, now)).toBe('2026-12-26');
    expect(reminderDueDate(14, now)).toBe('2027-01-06');
    expect(reminderDueDate(1, new Date(2026, 11, 23, 0, 5))).toBe('2026-12-24');
    expect(reminderDueDate(1, new Date(2026, 11, 23, 23, 55))).toBe('2026-12-24');
  });
});

describe('reminderAfterBuy', () => {
  test('a filled-in number of days starts the reminder and is remembered', () => {
    expect(reminderAfterBuy(row({ has_reminder: false, restock_reminder_days: null }), 10, now))
      .toEqual({ hasReminder: true, restockReminderDays: 10, reminderNextDue: '2027-01-02' });
  });
  test('blank restarts from the purchase date with the same days', () => {
    expect(reminderAfterBuy(row(), null, now)).toEqual({ reminderNextDue: '2026-12-30' });
    expect(reminderAfterBuy(row({ purchased_at: new Date(2026, 11, 20).toISOString() }), null, now)).toEqual({ reminderNextDue: '2026-12-27' });
  });
  test('blank without a number of days clears the old due date', () => {
    expect(reminderAfterBuy(row({ restock_reminder_days: null }), null, now)).toEqual({ reminderNextDue: null });
    expect(reminderAfterBuy(row({ restock_reminder_days: null, reminder_next_due: null }), null, now)).toBeNull();
  });
  test('blank leaves an item without an active reminder alone', () => {
    expect(reminderAfterBuy(row({ has_reminder: false }), null, now)).toBeNull();
  });
});
