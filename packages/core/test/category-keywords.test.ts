import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_CATEGORY_KEYWORDS,
  SYSTEM_CATEGORY_CATALOG,
  categoryKeywordsFor,
  categoryOptions,
  matchCategoryByText,
  parseCategoryKeywords,
  scoreCategoryMatch,
} from '../src/index.js';

describe('category keywords and text matching', () => {
  it('maps every built-in keyword entry to an existing system catalog category id', () => {
    const validIds = new Set(SYSTEM_CATEGORY_CATALOG.map((item) => item.id));
    const unknown = Object.keys(BUILT_IN_CATEGORY_KEYWORDS).filter((id) => !validIds.has(id));
    expect(unknown).toEqual([]);
  });
  it('parses custom keywords separated by spaces, commas, slashes, or Chinese punctuation', () => {
    expect(parseCategoryKeywords('A4, 打印纸、墨盒；硒鼓 / a4')).toEqual(['A4', '打印纸', '墨盒', '硒鼓']);
  });

  it('merges custom keywords ahead of built-in keywords without duplicates', () => {
    const merged = categoryKeywordsFor({ id: 'stationery', note: '自定义纸张，A4' });
    expect(merged[0]).toBe('自定义纸张');
    expect(merged.filter((item) => item.toLowerCase() === 'a4')).toHaveLength(1);
    expect(merged).toContain('打印纸');
  });

  it('ranks A4 high for stationery/office categories in picker search', () => {
    const options = categoryOptions([], 'expense', { leafOnly: true, includeHidden: true });
    const stationery = options.find((row) => row.value === 'stationery')!;
    const food = options.find((row) => row.value === 'food')!;
    const hit = scoreCategoryMatch(stationery, 'A4');
    expect(hit.score).toBeGreaterThanOrEqual(80);
    expect(hit.matchedKeyword?.toLowerCase()).toBe('a4');
    expect(scoreCategoryMatch(food, 'A4').score).toBe(0);
  });

  it('matches transaction description/note text against custom and built-in keywords', () => {
    const options = [
      { value: 'food', label: '食品餐饮 / 堂食餐饮', name: '堂食餐饮', keywords: categoryKeywordsFor({ id: 'food' }) },
      { value: 'stationery', label: '学习成长 / 文具耗材', name: '文具耗材', keywords: categoryKeywordsFor({ id: 'stationery', note: 'A4 装订机' }) },
    ];
    const hit = matchCategoryByText('京东买了一包A4打印纸', options);
    expect(hit?.option.value).toBe('stationery');
    expect(hit?.matchedKeyword).toBe('打印纸');

    const customHit = matchCategoryByText('办公室采购装订机', options);
    expect(customHit?.option.value).toBe('stationery');
    expect(customHit?.matchedKeyword).toBe('装订机');
  });
});
