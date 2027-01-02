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
});
