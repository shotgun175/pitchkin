import { describe, expect, it } from 'vitest';
import {
  CATEGORIES,
  CATEGORY_CODES,
  DEFAULT_CATEGORY,
  isCategory,
  parentCategory,
  shownCategory,
} from '../../src/schemas/categories';

describe('the category table (spec 7.6; 18.5 settled here)', () => {
  it('has ten parents and 44 subcategory codes of the form parent.sub', () => {
    expect(Object.keys(CATEGORIES)).toEqual([
      'food',
      'home',
      'bills',
      'travel',
      'fun',
      'health',
      'shopping',
      'family',
      'money',
      'other',
    ]);
    expect(CATEGORY_CODES.size).toBe(44);
    for (const code of CATEGORY_CODES) expect(code).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('shows other.general for a code this version does not know', () => {
    expect(DEFAULT_CATEGORY).toBe('other.general');
    expect(isCategory('food.groceries')).toBe(true);
    expect(isCategory('food.unknown')).toBe(false);
    expect(shownCategory('food.groceries')).toBe('food.groceries');
    expect(shownCategory('garden.seeds')).toBe('other.general');
  });

  it('derives the parent', () => {
    expect(parentCategory('travel.fuel')).toBe('travel');
    expect(parentCategory('garden.seeds')).toBe('other');
  });
});
