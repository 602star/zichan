import { describe, expect, it } from 'vitest';
import { DEFAULT_FIXED_ASSET_CATEGORIES } from '../src/fixedAssetCategories.js';
import {
  FIXED_CATEGORY_KEYWORDS,
  fixedCategoryKeywordsFor,
  formatCategoryKeywordsPreview,
} from '../src/fixed-category-keywords.js';

describe('fixed-asset category keywords', () => {
  it('maps every keyword entry to a real built-in leaf fixed-asset category ID', () => {
    const leafIds = new Set(
      DEFAULT_FIXED_ASSET_CATEGORIES
        .filter((category) => Boolean(category.parentId))
        .map((category) => category.id),
    );
    const unknown = Object.keys(FIXED_CATEGORY_KEYWORDS).filter((id) => !leafIds.has(id));
    expect(unknown).toEqual([]);
    expect(Object.keys(FIXED_CATEGORY_KEYWORDS).length).toBe(leafIds.size);
  });

  it('merges custom note keywords ahead of built-in keywords without duplicates', () => {
    const merged = fixedCategoryKeywordsFor({
      id: 'fixed-electronics-phone',
      note: '备用机, 公司手机，iPhone',
    });
    expect(merged.slice(0, 3)).toEqual(['备用机', '公司手机', 'iPhone']);
    expect(merged.filter((word) => word.toLowerCase() === 'iphone')).toHaveLength(1);
    expect(merged).toContain('华为');
  });

  it('formats keyword previews concisely with full tooltip text', () => {
    expect(formatCategoryKeywordsPreview([])).toBeNull();
    expect(formatCategoryKeywordsPreview(['A4', '打印纸'])).toEqual({
      text: 'A4、打印纸',
      title: 'A4、打印纸',
    });
    expect(formatCategoryKeywordsPreview(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 4)).toEqual({
      text: 'a、b、c、d 等 7 个',
      title: 'a、b、c、d、e、f、g',
    });
  });
});
