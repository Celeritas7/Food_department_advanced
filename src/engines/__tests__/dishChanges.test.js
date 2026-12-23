import { describe, expect, test } from '@jest/globals';
import { omitUnchangedLinks } from '../dishChanges.js';

const initial = {
  recipeIngredients: [{ ingredientId: 'a', qty: 2, unitOverride: '' }, { ingredientId: 'b', qty: 1, unitOverride: 'tbsp' }],
  recipeIntermediates: [{ intermediateId: 'p', qty: 1 }],
};
const data = (over = {}) => ({ status: 'Not planned', ...structuredClone(initial), ...over });

describe('omitUnchangedLinks', () => {
  test('a status-only save sends no links', () => {
    expect(omitUnchangedLinks(data(), initial)).toEqual({ status: 'Not planned' });
  });
  test.each([
    ['qty', [{ ingredientId: 'a', qty: 3, unitOverride: '' }, initial.recipeIngredients[1]]],
    ['unit', [{ ingredientId: 'a', qty: 2, unitOverride: 'g' }, initial.recipeIngredients[1]]],
    ['order', [...initial.recipeIngredients].reverse()],
    ['removal', []],
  ])('keeps ingredients when the %s changed', (_, recipeIngredients) => {
    const out = omitUnchangedLinks(data({ recipeIngredients }), initial);
    expect(out.recipeIngredients).toEqual(recipeIngredients);
    expect(out).not.toHaveProperty('recipeIntermediates');
  });
  test('keeps preparations when their qty changed', () => {
    const out = omitUnchangedLinks(data({ recipeIntermediates: [{ intermediateId: 'p', qty: 2 }] }), initial);
    expect(out.recipeIntermediates).toHaveLength(1);
    expect(out).not.toHaveProperty('recipeIngredients');
  });
  test('a new dish keeps everything', () => {
    expect(omitUnchangedLinks(data(), null)).toEqual(data());
  });
});
