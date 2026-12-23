import { normalizeDish } from '../dishStatus.js';

describe('normalizeDish', () => {
  test('reads the old "Not Planned" spelling as "Not planned" and keeps the other fields', () => {
    const row = { id: 'd1', name: 'Zucchini stir-fry', status: 'Not Planned', priority: 2 };
    expect(normalizeDish(row)).toEqual({ ...row, status: 'Not planned' });
    expect(row.status).toBe('Not Planned');
  });

  test.each(['Not planned', 'Planned', 'In Progress', 'Cooked', 'In Fridge', null])('leaves %s alone', status => {
    const row = { id: 'd1', status };
    expect(normalizeDish(row)).toBe(row);
  });

  test('passes a missing row through', () => {
    expect(normalizeDish(null)).toBeNull();
  });
});
