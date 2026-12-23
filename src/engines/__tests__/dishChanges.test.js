import { describe, expect, test } from '@jest/globals';
import { omitUnchanged } from '../dishChanges.js';

const initial = {
  status: 'Planned',
  recipeIngredients: [{ ingredientId: 'a', qty: 2, unitOverride: '' }, { ingredientId: 'b', qty: 1, unitOverride: 'tbsp' }],
  recipeIntermediates: [{ intermediateId: 'p', qty: 1 }],
};
const data = (over = {}) => ({ ...structuredClone(initial), status: 'Not planned', ...over });

describe('omitUnchanged', () => {
  test('a status-only save sends no links', () => {
    expect(omitUnchanged(data(), initial)).toEqual({ status: 'Not planned' });
  });
  test.each([
    ['qty', [{ ingredientId: 'a', qty: 3, unitOverride: '' }, initial.recipeIngredients[1]]],
    ['unit', [{ ingredientId: 'a', qty: 2, unitOverride: 'g' }, initial.recipeIngredients[1]]],
    ['order', [...initial.recipeIngredients].reverse()],
    ['removal', []],
  ])('keeps ingredients when the %s changed', (_, recipeIngredients) => {
    const out = omitUnchanged(data({ recipeIngredients }), initial);
    expect(out.recipeIngredients).toEqual(recipeIngredients);
    expect(out).not.toHaveProperty('recipeIntermediates');
  });
  test('keeps preparations when their qty changed', () => {
    const out = omitUnchanged(data({ recipeIntermediates: [{ intermediateId: 'p', qty: 2 }] }), initial);
    expect(out.recipeIntermediates).toHaveLength(1);
    expect(out).not.toHaveProperty('recipeIngredients');
  });
  test('a status that was not changed in the form is not sent', () => {
    expect(omitUnchanged(data({ name: 'New name', status: 'Planned' }), initial)).toEqual({ name: 'New name' });
  });
  test('a new dish keeps everything', () => {
    expect(omitUnchanged(data(), null)).toEqual(data());
  });
});
