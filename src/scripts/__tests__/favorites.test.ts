/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Unit tests for favorites.js data layer and favorites-page.js pure logic.
 */

const createMockStorage = () => {
  const store: Record<string, string> = {};
  return {
    getItem: (key: string): string | null => store[key] ?? null,
    setItem: (key: string, value: string): void => {
      store[key] = value;
    },
    removeItem: (key: string): void => {
      delete store[key];
    },
    clear: (): void => {
      for (const k of Object.keys(store)) delete store[k];
    },
    length: 0,
    key: (): string | null => null,
  };
};

if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMockStorage(),
    writable: true,
  });
}

const Favorites = require('../../../static/js/favorites.js');
const FavoritesPageLogic = require('../../../static/js/favorites-page.js');

describe('Favorites data layer & page logic', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  describe('backward compatibility', () => {
    it('loads legacy apa-favorites-v1 records without optional fields', () => {
      globalThis.localStorage.setItem(
        Favorites.STORAGE_KEY,
        JSON.stringify([
          {
            asin: 'B0LEGACY01',
            title: 'レガシー商品',
            price: '¥5,000',
            savedPrice: '¥5,000',
            savedPriceRaw: 5000,
            score: 82,
            category: 'イヤホン',
            savedAt: 1700000000000,
          },
        ]),
      );

      const items = Favorites.load();
      expect(items).toHaveLength(1);
      const view = FavoritesPageLogic.getItemViewData(items[0], null, 0);
      expect(view.listIds).toEqual([]);
      expect(view.pinned).toBe(false);
      expect(view.memo).toBe('');
      expect(view.order).toBe(0);
    });
  });

  describe('custom list CRUD', () => {
    it('creates, renames, rejects duplicates, and deletes lists without deleting products', () => {
      const created = Favorites.createList('今月買う');
      expect(created.ok).toBe(true);
      expect(Favorites.createList('今月買う').ok).toBe(false);
      expect(Favorites.createList('   ').ok).toBe(false);

      const listId = created.list.id;
      Favorites.add({ asin: 'B0ITEM0001', title: '商品1', price: '¥3,000' });
      Favorites.toggleItemList('B0ITEM0001', listId);
      expect(Favorites.load()[0].listIds).toEqual([listId]);

      const renamed = Favorites.renameList(listId, 'すぐ買う');
      expect(renamed.ok).toBe(true);
      expect(Favorites.getLists()[0].name).toBe('すぐ買う');

      Favorites.setActiveList(listId);
      expect(Favorites.loadMeta().activeListId).toBe(listId);

      expect(Favorites.deleteList(listId)).toBe(true);
      expect(Favorites.getLists()).toEqual([]);
      expect(Favorites.loadMeta().activeListId).toBe('all');
      expect(Favorites.load()).toHaveLength(1);
      expect(Favorites.load()[0].listIds).toBeUndefined();
    });

    it('supports moving multiple items to a target list or uncategorized', () => {
      const listA = Favorites.createList('A').list.id;
      const listB = Favorites.createList('B').list.id;
      Favorites.add({ asin: 'B0M1', title: '1', price: '¥1,000' });
      Favorites.add({ asin: 'B0M2', title: '2', price: '¥2,000' });
      Favorites.addItemsToList(['B0M1', 'B0M2'], listA);
      Favorites.addItemsToList(['B0M1'], listB);

      expect(Favorites.load().find((i: any) => i.asin === 'B0M1').listIds).toEqual([listA, listB]);

      Favorites.moveItemsToList(['B0M1'], listB);
      expect(Favorites.load().find((i: any) => i.asin === 'B0M1').listIds).toEqual([listB]);

      Favorites.moveItemsToList(['B0M1'], 'uncategorized');
      expect(Favorites.load().find((i: any) => i.asin === 'B0M1').listIds).toBeUndefined();
    });
  });

  describe('pinning, memo, and custom ordering', () => {
    it('always sorts pinned items before unpinned items regardless of sort mode', () => {
      const items = [
        { asin: 'A', score: 95, savedAt: 300, currentPriceRaw: 1000, pinned: false, order: 0 },
        { asin: 'B', score: 60, savedAt: 100, currentPriceRaw: 9000, pinned: true, order: 1 },
        { asin: 'C', score: 80, savedAt: 200, currentPriceRaw: 5000, pinned: false, order: 2 },
      ];

      expect(FavoritesPageLogic.sortItems(items, 'score-desc').map((i: any) => i.asin)).toEqual(['B', 'A', 'C']);
      expect(FavoritesPageLogic.sortItems(items, 'price-asc').map((i: any) => i.asin)).toEqual(['B', 'A', 'C']);
      expect(FavoritesPageLogic.sortItems(items, 'saved-desc').map((i: any) => i.asin)).toEqual(['B', 'A', 'C']);
    });

    it('reorders a visible subset without disturbing hidden items relative order', () => {
      Favorites.add({ asin: 'A', title: 'A' });
      Favorites.add({ asin: 'B', title: 'B' });
      Favorites.add({ asin: 'C', title: 'C' });
      Favorites.add({ asin: 'D', title: 'D' });

      // A(0), B(1), C(2), D(3) -> reorder subset [B, D] into [D, B]
      expect(Favorites.reorderItems(['D', 'B'])).toBe(true);
      const ordered = Favorites.load()
        .slice()
        .sort((x: any, y: any) => x.order - y.order)
        .map((i: any) => i.asin);
      expect(ordered).toEqual(['A', 'D', 'C', 'B']);

      // moveItemOrder within visible subset
      expect(Favorites.moveItemOrder('B', 'up', ['D', 'B'])).toBe(true);
      const afterMove = Favorites.load()
        .slice()
        .sort((x: any, y: any) => x.order - y.order)
        .map((i: any) => i.asin);
      expect(afterMove).toEqual(['A', 'B', 'C', 'D']);
    });

    it('toggles pin and saves/clears memo', () => {
      Favorites.add({ asin: 'B0PIN1', title: 'ピン商品' });
      expect(Favorites.togglePin('B0PIN1')).toBe(true);
      expect(Favorites.load()[0].pinned).toBe(true);
      expect(Favorites.togglePin('B0PIN1')).toBe(false);
      expect(Favorites.load()[0].pinned).toBeUndefined();

      expect(Favorites.setMemo('B0PIN1', '  黒のMサイズ  ')).toBe(true);
      expect(Favorites.load()[0].memo).toBe('黒のMサイズ');
      expect(Favorites.setMemo('B0PIN1', '   ')).toBe(true);
      expect(Favorites.load()[0].memo).toBeUndefined();
    });
  });

  describe('filtering, search, and summary', () => {
    it('filters by list, parent category, discounted flag, pinned flag, and normalized keywords', () => {
      const items = [
        {
          asin: '1',
          title: 'ＳＯＮＹ ワイヤレスイヤホン',
          category: 'イヤホン',
          categoryParent: 'オーディオ',
          memo: 'セール待ち',
          listIds: ['l1'],
          isDiscounted: true,
          pinned: true,
          currentPriceRaw: 20000,
          savedPriceRaw: 25000,
        },
        {
          asin: '2',
          title: 'コーヒーメーカー',
          category: '調理家電',
          categoryParent: 'キッチン',
          memo: '',
          listIds: [],
          isDiscounted: false,
          pinned: false,
          currentPriceRaw: 8000,
          savedPriceRaw: 8000,
        },
      ];

      expect(
        FavoritesPageLogic.filterItems(items, { activeListId: 'l1', query: 'sony いやほん せーる' }).map(
          (i: any) => i.asin,
        ),
      ).toEqual(['1']);
      expect(FavoritesPageLogic.filterItems(items, { activeListId: 'uncategorized' }).map((i: any) => i.asin)).toEqual([
        '2',
      ]);
      expect(
        FavoritesPageLogic.filterItems(items, {
          parentCategory: 'オーディオ',
          discountedOnly: true,
          pinnedOnly: true,
        }).map((i: any) => i.asin),
      ).toEqual(['1']);

      const summary = FavoritesPageLogic.summarizeItems(items);
      expect(summary).toEqual({
        count: 2,
        discountCount: 1,
        totalPrice: 28000,
        pricedCount: 2,
      });

      const parents = FavoritesPageLogic.collectParentCategories(items);
      expect(parents).toEqual([
        { name: 'オーディオ', count: 1 },
        { name: 'キッチン', count: 1 },
      ]);
    });
  });

  describe('export and import', () => {
    it('exports and imports in merge and replace modes while rejecting invalid payloads', () => {
      const list = Favorites.createList('プレゼント').list;
      Favorites.add({ asin: 'B0EXP1', title: 'Exported 1', price: '¥4,000' });
      Favorites.toggleItemList('B0EXP1', list.id);
      Favorites.setMemo('B0EXP1', '誕生日用');

      const exported = Favorites.exportData();
      expect(exported.items).toHaveLength(1);
      expect(exported.meta.lists).toHaveLength(1);

      expect(Favorites.importData('{broken json', 'merge').ok).toBe(false);
      expect(Favorites.importData({ foo: 'bar' }, 'merge').ok).toBe(false);

      // Merge mode with new item sharing list name
      const incoming = {
        version: 1,
        meta: { lists: [{ id: 'other_id', name: 'プレゼント', createdAt: 1 }] },
        items: [
          { asin: 'B0EXP1', title: 'Exported 1', listIds: ['other_id'], pinned: true },
          { asin: 'B0EXP2', title: 'Exported 2', listIds: ['other_id'] },
        ],
      };
      const mergedRes = Favorites.importData(incoming, 'merge');
      expect(mergedRes.ok).toBe(true);
      expect(mergedRes.addedCount).toBe(1);
      expect(mergedRes.updatedCount).toBe(1);
      expect(Favorites.getLists()).toHaveLength(1);
      expect(Favorites.load()).toHaveLength(2);
      expect(Favorites.load().find((i: any) => i.asin === 'B0EXP1').pinned).toBe(true);

      // Replace mode
      const replacedRes = Favorites.importData(exported, 'replace');
      expect(replacedRes.ok).toBe(true);
      expect(replacedRes.totalCount).toBe(1);
      expect(Favorites.load()[0].asin).toBe('B0EXP1');
      expect(Favorites.load()[0].memo).toBe('誕生日用');
    });
  });

  describe('URL sanitization (XSS prevention)', () => {
    it('blocks unsafe schemes and protocol-relative URLs while allowing http/https and site-relative paths', () => {
      expect(Favorites.sanitizeSafeUrl('javascript:alert(1)', true)).toBe('');
      expect(Favorites.sanitizeSafeUrl('data:text/html,<script>alert(1)</script>', true)).toBe('');
      expect(Favorites.sanitizeSafeUrl('//evil.example/path', true)).toBe('');
      expect(Favorites.sanitizeSafeUrl('/articles/test/', false)).toBe('');
      expect(Favorites.sanitizeSafeUrl('/articles/test/', true)).toBe('/articles/test/');
      expect(Favorites.sanitizeSafeUrl('https://www.amazon-hikaku.com/articles/test/', true)).toBe(
        'https://www.amazon-hikaku.com/articles/test/',
      );

      const imported = Favorites.importData(
        {
          version: 1,
          meta: { lists: [] },
          items: [
            {
              asin: 'B0XSS1',
              title: 'XSS test',
              url: 'javascript:alert(1)',
              affiliateUrl: 'data:text/html,evil',
              image: '//evil.example/img.png',
            },
          ],
        },
        'replace',
      );
      expect(imported.ok).toBe(true);
      const saved = Favorites.load()[0];
      expect(saved.url).toBe('');
      expect(saved.affiliateUrl).toBe('');
      expect(saved.image).toBe('');
    });
  });

  describe('storage save failure handling and rollback', () => {
    it('returns failure responses when localStorage.setItem throws', () => {
      const list = Favorites.createList('既存リスト').list;
      Favorites.add({ asin: 'B0FAIL1', title: 'Item 1', price: '¥1,000' });
      Favorites.add({ asin: 'B0FAIL2', title: 'Item 2', price: '¥2,000' });

      const originalSetItem = globalThis.localStorage.setItem;
      globalThis.localStorage.setItem = () => {
        throw new Error('QuotaExceededError');
      };
      try {
        expect(Favorites.createList('失敗リスト').ok).toBe(false);
        expect(Favorites.renameList(list.id, '失敗名').ok).toBe(false);
        expect(Favorites.setActiveList(list.id)).toBeNull();
        expect(Favorites.setSortMode('custom')).toBeNull();
        expect(Favorites.loadMeta()).toMatchObject({ activeListId: 'all', sortMode: 'saved-desc' });
        expect(Favorites.togglePin('B0FAIL1')).toBeNull();
        expect(Favorites.setMemo('B0FAIL1', '失敗メモ')).toBe(false);
        expect(Favorites.toggleItemList('B0FAIL1', list.id)).toBe(false);
        expect(Favorites.moveItemsToList(['B0FAIL1'], list.id)).toBe(0);
        expect(Favorites.reorderItems(['B0FAIL2', 'B0FAIL1'])).toBe(false);
        expect(Favorites.removeItems(['B0FAIL1'])).toBe(0);
        expect(Favorites.getLists().map((l: any) => l.name)).toEqual(['既存リスト']);
      } finally {
        globalThis.localStorage.setItem = originalSetItem;
      }
    });

    it('leaves metadata and items untouched when the first write fails', () => {
      const list = Favorites.createList('既存リスト').list;
      Favorites.add({ asin: 'B0RB1', title: 'Original item' });
      Favorites.toggleItemList('B0RB1', list.id);
      const previous = Favorites.exportData();
      const originalSetItem = globalThis.localStorage.setItem;
      const spy = jest.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key, value) => {
        if (key === Favorites.STORAGE_KEY) throw new Error('QuotaExceededError');
        originalSetItem.call(globalThis.localStorage, key, value);
      });
      try {
        expect(Favorites.importData({ items: [] }, 'replace').ok).toBe(false);
        expect(Favorites.deleteList(list.id)).toBe(false);
        expect(Favorites.loadMeta().lists).toEqual(previous.meta.lists);
        expect(Favorites.load()).toEqual(previous.items);
      } finally {
        spy.mockRestore();
      }
    });

    it('restores an absent products key and reports when rollback itself fails', () => {
      const originalSetItem = globalThis.localStorage.setItem;
      const spy = jest.spyOn(globalThis.localStorage, 'setItem');
      spy.mockImplementation((key, value) => {
        if (key === Favorites.META_STORAGE_KEY) throw new Error('QuotaExceededError');
        originalSetItem.call(globalThis.localStorage, key, value);
      });
      try {
        const payload = { items: [{ asin: 'B0RB2', title: 'New item' }] };
        expect(Favorites.importData(payload, 'replace').ok).toBe(false);
        expect(globalThis.localStorage.getItem(Favorites.STORAGE_KEY)).toBeNull();

        const removeSpy = jest.spyOn(globalThis.localStorage, 'removeItem').mockImplementation(() => {
          throw new Error('Storage unavailable');
        });
        try {
          expect(Favorites.importData(payload, 'replace')).toEqual({
            ok: false,
            error: 'リスト設定の保存に失敗し、元の状態にも戻せませんでした。',
          });
        } finally {
          removeSpy.mockRestore();
        }
      } finally {
        spy.mockRestore();
      }
    });

    it('rolls back items when meta save fails during importData and deleteList', () => {
      const list = Favorites.createList('元リスト').list;
      Favorites.add({ asin: 'B0RB1', title: 'Rollback 1', price: '¥1,500' });
      Favorites.toggleItemList('B0RB1', list.id);

      const originalSetItem = globalThis.localStorage.setItem;
      const failOnMeta = (key: string, value: string): void => {
        if (key === Favorites.META_STORAGE_KEY) {
          throw new Error('QuotaExceededError');
        }
        originalSetItem.call(globalThis.localStorage, key, value);
      };

      globalThis.localStorage.setItem = failOnMeta;
      try {
        const importRes = Favorites.importData(
          {
            version: 1,
            meta: { lists: [{ id: 'new_l', name: '新リスト', createdAt: 1 }] },
            items: [{ asin: 'B0RB2', title: 'New Item', listIds: ['new_l'] }],
          },
          'replace',
        );
        expect(importRes.ok).toBe(false);
        expect(Favorites.load().map((i: any) => i.asin)).toEqual(['B0RB1']);
        expect(Favorites.load()[0].listIds).toEqual([list.id]);

        expect(Favorites.deleteList(list.id)).toBe(false);
        expect(Favorites.getLists().map((l: any) => l.id)).toEqual([list.id]);
        expect(Favorites.load()[0].listIds).toEqual([list.id]);
      } finally {
        globalThis.localStorage.setItem = originalSetItem;
      }
    });
  });
});
