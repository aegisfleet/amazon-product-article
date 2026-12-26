import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { CompareHelper, type CompareItem } from '../CompareHelper';

describe('CompareHelper', () => {
  const sampleItems: CompareItem[] = [
    {
      asin: 'ASIN001',
      title: '商品A',
      url: '/articles/asin001/',
      affiliateUrl: 'https://amazon.co.jp/dp/ASIN001',
      image: 'https://example.com/a.jpg',
      price: '￥3,555',
      priceNum: 3555,
      score: 85,
      savingsPercentage: 20,
      category: 'PC',
      specs: { 重量: '120g', 素材: 'ABS' },
      addedAt: 1000,
    },
    {
      asin: 'ASIN002',
      title: '商品B',
      url: '/articles/asin002/',
      affiliateUrl: 'https://amazon.co.jp/dp/ASIN002',
      image: 'https://example.com/b.jpg',
      price: '￥2,980',
      priceNum: 2980,
      score: 90,
      savingsPercentage: 10,
      category: 'PC',
      specs: { 重量: '150g', サイズ: '10x5cm' },
      addedAt: 2000,
    },
    {
      asin: 'ASIN003',
      title: '商品C',
      url: '/articles/asin003/',
      affiliateUrl: 'https://amazon.co.jp/dp/ASIN003',
      image: 'https://example.com/c.jpg',
      price: '￥5,000',
      priceNum: 5000,
      score: 90,
      savingsPercentage: 0,
      category: 'PC',
      specs: { 素材: 'アルミ', サイズ: '12x6cm' },
      addedAt: 3000,
    },
  ];

  describe('parsePrice', () => {
    it('正しい価格数値を取り出すこと', () => {
      expect(CompareHelper.parsePrice('￥3,555')).toBe(3555);
      expect(CompareHelper.parsePrice('3,555円')).toBe(3555);
      expect(CompareHelper.parsePrice('オープン価格')).toBe(0);
      expect(CompareHelper.parsePrice('')).toBe(0);
    });
  });

  describe('findBestScoreAsins', () => {
    it('最高スコアのASINリストを返すこと', () => {
      const best = CompareHelper.findBestScoreAsins(sampleItems);
      expect(best).toEqual(['ASIN002', 'ASIN003']);
    });

    it('アイテムが空の場合は空配列を返すこと', () => {
      expect(CompareHelper.findBestScoreAsins([])).toEqual([]);
    });

    it('スコアが全件0の場合は空配列を返すこと', () => {
      const zeroItems = sampleItems.map((item) => ({ ...item, score: 0 }));
      expect(CompareHelper.findBestScoreAsins(zeroItems)).toEqual([]);
    });
  });

  describe('findLowestPriceAsins', () => {
    it('最安価格のASINリストを返すこと', () => {
      const lowest = CompareHelper.findLowestPriceAsins(sampleItems);
      expect(lowest).toEqual(['ASIN002']);
    });

    it('アイテムが空の場合は空配列を返すこと', () => {
      expect(CompareHelper.findLowestPriceAsins([])).toEqual([]);
    });

    it('価格がすべて0（不明）の場合は空配列を返すこと', () => {
      const zeroPriceItems = sampleItems.map((item) => ({ ...item, priceNum: 0 }));
      expect(CompareHelper.findLowestPriceAsins(zeroPriceItems)).toEqual([]);
    });
  });

  describe('getAllSpecKeys', () => {
    it('全アイテムのスペックキーを重複なく収集すること', () => {
      const keys = CompareHelper.getAllSpecKeys(sampleItems);
      expect(keys).toEqual(['重量', '素材', 'サイズ']);
    });
  });

  describe('compare.js client-side behavior', () => {
    let compareJsContent: string;

    beforeAll(() => {
      const compareJsPath = path.join(__dirname, '../../../static/js/compare.js');
      compareJsContent = fs.readFileSync(compareJsPath, 'utf8');
    });

    function MockElement() {}

    const createMockElement = (tagName: string, className = '', dataset: Record<string, string> = {}) => {
      const children: any[] = [];
      const attrs: Record<string, string> = {};
      const el: any = Object.create(MockElement.prototype);
      el.tagName = tagName.toUpperCase();
      el.className = className;
      el.dataset = dataset;
      el.style = {
        setProperty: jest.fn(),
        removeProperty: jest.fn(),
      };
      el.classList = {
        add: jest.fn((c: string) => {
          if (!el.className.includes(c)) el.className += ` ${c}`;
        }),
        remove: jest.fn((c: string) => {
          el.className = el.className.replace(c, '').trim();
        }),
        toggle: jest.fn((c: string, force?: boolean) => {
          const has = el.className.includes(c);
          const next = force !== undefined ? force : !has;
          if (next && !has) el.className += ` ${c}`;
          if (!next && has) el.className = el.className.replace(c, '').trim();
          return next;
        }),
        contains: jest.fn((c: string) => el.className.includes(c)),
      };
      el.setAttribute = jest.fn((k: string, v: string) => {
        attrs[k] = v;
      });
      el.getAttribute = jest.fn((k: string) => attrs[k] || null);
      el.appendChild = jest.fn((child: any) => {
        children.push(child);
      });
      el.querySelector = jest.fn(() => null);
      el.querySelectorAll = jest.fn(() => []);
      el.focus = jest.fn();
      el.addEventListener = jest.fn();
      el.closest = jest.fn((selector: string) => {
        if (selector === '[data-compare-btn]' && el.dataset.compareBtn) return el;
        return null;
      });
      el.click = () => {
        if (clickListener) {
          clickListener({
            target: el,
            preventDefault: jest.fn(),
            stopPropagation: jest.fn(),
          });
        }
      };
      return el;
    };

    let clickListener: ((e: any) => void) | null = null;
    let mockStorage: Record<string, string> = {};
    let mockElements: any[] = [];

    const runScriptWithDOM = (
      initialStorage: Record<string, string> = {},
      fetchMock?: (...args: any[]) => Promise<any>,
    ) => {
      mockStorage = { ...initialStorage };
      mockElements = [];
      clickListener = null;

      const elementRegistry: Record<string, any> = {};

      const mockDocument: any = {
        activeElement: null,
        documentElement: createMockElement('html'),
        addEventListener: jest.fn((event: string, handler: (e: any) => void) => {
          if (event === 'click') {
            clickListener = handler;
          }
        }),
        body: {
          appendChild: jest.fn((el: any) => {
            mockElements.push(el);
            if (el.id) elementRegistry[el.id] = el;
          }),
          classList: createMockElement('body').classList,
          style: {},
        },
        getElementById: jest.fn((id: string) => {
          if (elementRegistry[id]) return elementRegistry[id];
          const found = mockElements.find((e) => e.id === id);
          if (found) return found;
          const placeholder = createMockElement('div');
          placeholder.id = id;
          elementRegistry[id] = placeholder;
          return placeholder;
        }),
        querySelector: jest.fn((sel: string) => {
          if (sel.includes('.btn-compare-hero')) {
            return mockElements.find((e) => e.className.includes('btn-compare-hero')) || null;
          }
          return null;
        }),
        querySelectorAll: jest.fn((sel: string) => {
          if (sel === '[data-compare-btn]') {
            return mockElements.filter((e) => e.dataset.compareBtn);
          }
          return [];
        }),
        createElement: jest.fn((tag: string) => {
          const el = createMockElement(tag);
          return el;
        }),
      };

      const localStorageMock = {
        getItem: jest.fn((key: string) => mockStorage[key] || null),
        setItem: jest.fn((key: string, value: string) => {
          mockStorage[key] = value;
        }),
        removeItem: jest.fn((key: string) => {
          delete mockStorage[key];
        }),
      };

      const sandbox: any = {
        document: mockDocument,
        window: {
          addEventListener: jest.fn(),
        },
        localStorage: localStorageMock,
        console: console,
        setTimeout: jest.fn((cb: () => void) => cb()),
        CustomEvent: class CustomEvent {},
        Element: MockElement,
      };
      if (fetchMock) {
        sandbox.fetch = fetchMock;
      }
      sandbox.globalThis = sandbox;

      vm.runInNewContext(compareJsContent, sandbox);
      return { mockDocument, sandbox };
    };

    it('比較リストが空の状態で競合商品の比較ボタンを押すと、メイン商品（Hero）と競合商品の両方が登録されること', () => {
      runScriptWithDOM();

      const heroBtn = createMockElement('button', 'btn-compare-hero', {
        compareBtn: '1',
        asin: 'HERO_ASIN_001',
        title: 'メイン商品A',
        price: '￥5,000',
        score: '85',
        category: 'イヤホン',
      });
      mockElements.push(heroBtn);

      const competitorBtn = createMockElement('button', 'btn-compare-card', {
        compareBtn: '1',
        asin: 'COMP_ASIN_002',
        title: '競合商品B',
        price: '￥4,500',
        score: '90',
        category: 'イヤホン',
      });
      mockElements.push(competitorBtn);

      competitorBtn.click();

      const list = JSON.parse(mockStorage['apa-compare-v1'] || '[]');
      expect(list).toHaveLength(2);
      expect(list[0].asin).toBe('HERO_ASIN_001');
      expect(list[0].title).toBe('メイン商品A');
      expect(list[1].asin).toBe('COMP_ASIN_002');
      expect(list[1].title).toBe('競合商品B');
    });

    it('メイン商品（Hero）の比較ボタンを押した場合はメイン商品のみが1件追加されること', () => {
      runScriptWithDOM();

      const heroBtn = createMockElement('button', 'btn-compare-hero', {
        compareBtn: '1',
        asin: 'HERO_ASIN_001',
        title: 'メイン商品A',
      });
      mockElements.push(heroBtn);

      heroBtn.click();

      const list = JSON.parse(mockStorage['apa-compare-v1'] || '[]');
      expect(list).toHaveLength(1);
      expect(list[0].asin).toBe('HERO_ASIN_001');
    });

    it('既に商品が1件登録されている場合は、競合商品のみが追加されること', () => {
      const initial = {
        'apa-compare-v1': JSON.stringify([
          {
            asin: 'OTHER_ASIN_999',
            title: '別商品X',
            price: '￥1,000',
            priceNum: 1000,
            score: 70,
            savingsPercentage: 0,
            category: 'イヤホン',
            specs: {},
            addedAt: 1,
          },
        ]),
      };
      runScriptWithDOM(initial);

      const heroBtn = createMockElement('button', 'btn-compare-hero', {
        compareBtn: '1',
        asin: 'HERO_ASIN_001',
        title: 'メイン商品A',
      });
      mockElements.push(heroBtn);

      const competitorBtn = createMockElement('button', 'btn-compare-card', {
        compareBtn: '1',
        asin: 'COMP_ASIN_002',
        title: '競合商品B',
      });
      mockElements.push(competitorBtn);

      competitorBtn.click();

      const list = JSON.parse(mockStorage['apa-compare-v1'] || '[]');
      expect(list).toHaveLength(2);
      expect(list[0].asin).toBe('OTHER_ASIN_999');
      expect(list[1].asin).toBe('COMP_ASIN_002');
    });

    it('Compare.minimize() と Compare.restore() で最小化状態が正しく切り替わること', () => {
      const initial = {
        'apa-compare-v1': JSON.stringify([
          {
            asin: 'ITEM_001',
            title: '商品1',
            price: '￥1,000',
            priceNum: 1000,
            score: 80,
            savingsPercentage: 0,
            category: 'PC',
            specs: {},
            addedAt: 1,
          },
        ]),
      };
      const context = runScriptWithDOM(initial);
      const compareApi = context.sandbox.Compare;

      expect(compareApi.isMinimized()).toBe(false);

      // 最小化を実行
      compareApi.minimize();
      expect(compareApi.isMinimized()).toBe(true);

      // 復帰を実行
      compareApi.restore();
      expect(compareApi.isMinimized()).toBe(false);
    });

    it('モバイル表示時に autoMinimize が正しく動作すること', () => {
      const initial = {
        'apa-compare-v1': JSON.stringify([
          {
            asin: 'ITEM_001',
            title: '商品1',
            price: '￥1,000',
            priceNum: 1000,
            score: 80,
            savingsPercentage: 0,
            category: 'PC',
            specs: {},
            addedAt: 1,
          },
        ]),
      };
      const context = runScriptWithDOM(initial);
      const compareApi = context.sandbox.Compare;

      // デスクトップ幅（1024px）では autoMinimize(true) しても最小化されない
      context.sandbox.innerWidth = 1024;
      compareApi.autoMinimize(true);
      expect(compareApi.isMinimized()).toBe(false);

      // モバイル幅（375px）では autoMinimize(true) で最小化される
      context.sandbox.innerWidth = 375;
      compareApi.autoMinimize(true);
      expect(compareApi.isMinimized()).toBe(true);

      // autoMinimize(false) で自動復帰する
      compareApi.autoMinimize(false);
      expect(compareApi.isMinimized()).toBe(false);
    });

    it('シャードJSONが取得できた場合、モーダルに良い点・気になる点が表示されること', async () => {
      const initial = {
        'apa-compare-v1': JSON.stringify([
          {
            asin: 'B0000000AA',
            title: '商品A',
            price: '￥1,000',
            priceNum: 1000,
            score: 85,
            savingsPercentage: 0,
            category: '家電',
            specs: {},
            addedAt: 1,
          },
          {
            asin: 'B0000000BB',
            title: '商品B',
            price: '￥2,000',
            priceNum: 2000,
            score: 80,
            savingsPercentage: 0,
            category: '家電',
            specs: {},
            addedAt: 2,
          },
        ]),
      };

      const fetchMock = jest.fn(async (url: string) => {
        if (url === '/data/compare-highlights/AA.json') {
          return {
            ok: true,
            json: async () => ({
              B0000000AA: {
                pros: ['軽量で持ち運びやすい'],
                cons: ['電池持ちがやや短い'],
              },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            B0000000BB: {
              pros: ['バッテリー長持ち'],
            },
          }),
        };
      });

      const context = runScriptWithDOM(initial, fetchMock);
      context.sandbox.Compare.openModal();

      await new Promise((resolve) => setImmediate(resolve));

      const body = context.mockDocument.getElementById('compare-modal-body');
      expect(fetchMock).toHaveBeenCalledWith('/data/compare-highlights/AA.json');
      expect(fetchMock).toHaveBeenCalledWith('/data/compare-highlights/BB.json');
      expect(body.innerHTML).toContain('良い点');
      expect(body.innerHTML).toContain('気になる点');
      expect(body.innerHTML).toContain('軽量で持ち運びやすい');
      expect(body.innerHTML).toContain('バッテリー長持ち');
      expect(body.innerHTML).toContain('電池持ちがやや短い');
      expect(body.innerHTML).toContain('compare-pros-list');
      expect(body.innerHTML).toContain('compare-cons-list');
    });

    it('シャードJSONの取得に失敗しても例外にならず通常の比較表を描画すること', async () => {
      const initial = {
        'apa-compare-v1': JSON.stringify([
          {
            asin: 'B0000000CC',
            title: '商品C',
            price: '￥3,000',
            priceNum: 3000,
            score: 75,
            savingsPercentage: 0,
            category: '家電',
            specs: { 重量: '200g' },
            addedAt: 1,
          },
        ]),
      };

      const fetchMock = jest.fn(async () => ({ ok: false, status: 404 }));
      const context = runScriptWithDOM(initial, fetchMock);
      context.sandbox.Compare.openModal();

      await new Promise((resolve) => setImmediate(resolve));

      const body = context.mockDocument.getElementById('compare-modal-body');
      expect(body.innerHTML).toContain('総合スコア');
      expect(body.innerHTML).toContain('現在価格');
      expect(body.innerHTML).toContain('200g');
      expect(body.innerHTML).not.toContain('compare-pros-list');
      expect(body.innerHTML).not.toContain('compare-cons-list');
    });

    it('ブランド・型番・発売日と家電スペックの優先順・その他折りたたみが描画されること', async () => {
      const initial = {
        'apa-compare-v1': JSON.stringify([
          {
            asin: 'B0000000DD',
            title: '加湿器 旧モデル',
            price: '￥15,000',
            priceNum: 15000,
            score: 80,
            savingsPercentage: 0,
            category: '加湿器',
            specs: {},
            addedAt: 1,
          },
          {
            asin: 'B0000000EE',
            title: '加湿器 新モデル',
            price: '￥18,000',
            priceNum: 18000,
            score: 84,
            savingsPercentage: 0,
            category: '加湿器',
            specs: {},
            addedAt: 2,
          },
        ]),
      };

      const fetchMock = jest.fn(async (url: string) => {
        if (url === '/data/compare-highlights/DD.json') {
          return {
            ok: true,
            json: async () => ({
              B0000000DD: {
                brand: '象印マホービン',
                model: 'EE-DD50',
                releaseDate: '2024年9月1日',
                specs: {
                  サイズ: '365mm × 240mm × 275mm',
                  消費電力: '985W',
                  その他: 'チャイルドロック / ふた開閉ロック / 転倒湯もれ防止 / フィルター不要',
                },
              },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            B0000000EE: {
              brand: '象印マホービン',
              model: 'EE-DE50',
              releaseDate: '2026年9月1日',
              specs: {
                サイズ: '365mm × 240mm × 275mm',
                消費電力: '985W',
              },
            },
          }),
        };
      });

      const context = runScriptWithDOM(initial, fetchMock);
      context.sandbox.Compare.openModal();

      await new Promise((resolve) => setImmediate(resolve));

      const html = context.mockDocument.getElementById('compare-modal-body').innerHTML;
      expect(html).toContain('ブランド');
      expect(html).toContain('象印マホービン');
      expect(html).toContain('型番');
      expect(html).toContain('EE-DD50');
      expect(html).toContain('EE-DE50');
      expect(html).toContain('発売日');
      expect(html).toContain('2024年9月1日');
      expect(html).toContain('2026年9月1日');
      expect(html).toContain('✨ 最新');
      expect(html).toContain('<details class="compare-other-details">');
      expect(html.indexOf('>消費電力<')).toBeLessThan(html.indexOf('>その他<'));
    });
  });
});
