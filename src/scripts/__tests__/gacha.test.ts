import { createRequire } from 'node:module';

interface GachaItem {
  asin: string;
  title: string;
  category?: string;
  price: number;
  score: number;
}

type Rarity = 'UR' | 'SSR' | 'SR' | 'R' | 'CURSED';

interface GachaDrawResult {
  item: GachaItem;
  rarity: Rarity;
  promoted?: boolean;
}

interface GachaApi {
  classifyRarity: (item: Partial<GachaItem>, dealAsins: Set<string>) => Rarity;
  filterPool: (items: GachaItem[], dealAsins: Set<string>, filters: { budget?: string; mode?: string }) => GachaItem[];
  drawGacha: (
    pool: GachaItem[],
    dealAsins: Set<string>,
    count: number,
    options?: { mode?: string; rng?: () => number },
  ) => GachaDrawResult[];
  getTapeTier: (entry: { rarity: Rarity; promoted?: boolean }) => Rarity;
  orderForReveal: <T extends { item: Partial<GachaItem>; rarity: Rarity }>(results: T[]) => T[];
  computePeelProgress: (startProgress: number, startX: number, currentX: number, width: number) => number;
}

const nodeRequire = createRequire(__filename);
const gacha = nodeRequire('../../../static/js/gacha.js') as GachaApi;

describe('gacha.js', () => {
  const sampleItems = [
    { asin: 'B0UR000001', title: '神セールイヤホン', category: 'イヤホン', price: 2980, score: 94 },
    { asin: 'B0SSR00002', title: '殿堂入り充電器', category: '充電器', price: 4980, score: 91 },
    { asin: 'B0SR000003', title: '優良モバイルバッテリー', category: 'バッテリー', price: 6500, score: 84 },
    { asin: 'B0R0000004', title: '定番USBケーブル', category: 'ケーブル', price: 1200, score: 72 },
    { asin: 'B0R0000005', title: '標準スタンド', category: 'スタンド', price: 2200, score: 65 },
    { asin: 'B0R0000006', title: '高級モニター', category: 'モニター', price: 42000, score: 78 },
    { asin: 'B0CURSED07', title: '謎の激安イヤホン', category: 'イヤホン', price: 980, score: 42 },
    { asin: 'B0CURSED08', title: '訳ありケーブル', category: 'ケーブル', price: 500, score: 35 },
    { asin: 'B0R0000009', title: '普通マウス', category: 'マウス', price: 2500, score: 68 },
    { asin: 'B0R0000010', title: '普通キーボード', category: 'キーボード', price: 5800, score: 70 },
    { asin: 'B0R0000011', title: '普通ハブ', category: 'ハブ', price: 3200, score: 66 },
    { asin: 'B0R0000012', title: '普通ポーチ', category: 'ポーチ', price: 1800, score: 62 },
  ];
  const dealAsins = new Set(['B0UR000001']);

  test('classifyRarity maps score and deal status accurately and does not treat unrated (score <= 0) as CURSED', () => {
    expect(gacha.classifyRarity(sampleItems[0]!, dealAsins)).toBe('UR');
    expect(gacha.classifyRarity({ asin: 'B0UR000001', score: 90 }, dealAsins)).toBe('UR');
    expect(gacha.classifyRarity(sampleItems[1]!, dealAsins)).toBe('SSR');
    expect(gacha.classifyRarity(sampleItems[2]!, dealAsins)).toBe('SR');
    expect(gacha.classifyRarity(sampleItems[3]!, dealAsins)).toBe('R');
    expect(gacha.classifyRarity(sampleItems[6]!, dealAsins)).toBe('CURSED');
    expect(gacha.classifyRarity({ asin: 'B0UNRATED1', score: 0 }, dealAsins)).toBe('R');
    expect(gacha.classifyRarity({ asin: 'B0UNRATED2' }, dealAsins)).toBe('R');
  });

  test('filterPool applies budget, mode, and excludes unrated (score <= 0) items', () => {
    const withUnrated = [
      ...sampleItems,
      { asin: 'B0UNRATED0', title: '未採点商品', category: 'その他', price: 1500, score: 0 },
    ];

    const under3000 = gacha.filterPool(withUnrated, dealAsins, { budget: 'under3000', mode: 'all' });
    expect(under3000.map((item) => item.asin)).toEqual([
      'B0UR000001',
      'B0R0000004',
      'B0R0000005',
      'B0CURSED07',
      'B0CURSED08',
      'B0R0000009',
      'B0R0000012',
    ]);

    const over30000 = gacha.filterPool(withUnrated, dealAsins, { budget: 'over30000', mode: 'all' });
    expect(over30000.map((item) => item.asin)).toEqual(['B0R0000006']);

    const dealsOnly = gacha.filterPool(withUnrated, dealAsins, { budget: 'all', mode: 'deals' });
    expect(dealsOnly.map((item) => item.asin)).toEqual(['B0UR000001']);

    const highScoreOnly = gacha.filterPool(withUnrated, dealAsins, { budget: 'all', mode: 'high_score' });
    expect(highScoreOnly.map((item) => item.asin)).toEqual(['B0UR000001', 'B0SSR00002', 'B0SR000003']);
  });

  test('drawGacha 10-pull replaces the last slot with SR+ when normal draw picks only R items', () => {
    const guaranteePool: GachaItem[] = [
      { asin: 'B0SRONLY01', title: '唯一のSR', category: '家電', price: 5000, score: 85 },
      ...Array.from({ length: 10 }, (_, idx) => ({
        asin: `B0RONLY0${String(idx).padStart(2, '0')}`,
        title: `標準商品${idx}`,
        category: '家電',
        price: 2000,
        score: 70,
      })),
    ];

    // rng=0.99 always picks from the tail (R items), so without the SR+ guarantee no SR would appear
    const results = gacha.drawGacha(guaranteePool, new Set(), 10, { mode: 'all', rng: () => 0.99 });
    expect(results).toHaveLength(10);
    const uniqueAsins = new Set(results.map((r) => r.item.asin));
    expect(uniqueAsins.size).toBe(10);
    expect(results.some((r) => r.item.asin === 'B0SRONLY01' && r.rarity === 'SR')).toBe(true);
  });

  test('getTapeTier disguises promoted UR/SSR boxes with a lower-tier tape color', () => {
    expect(gacha.getTapeTier({ rarity: 'UR', promoted: true })).toBe('SR');
    expect(gacha.getTapeTier({ rarity: 'SSR', promoted: true })).toBe('R');
    expect(gacha.getTapeTier({ rarity: 'UR', promoted: false })).toBe('UR');
    expect(gacha.getTapeTier({ rarity: 'CURSED', promoted: false })).toBe('CURSED');
    expect(gacha.getTapeTier({ rarity: 'SR', promoted: true })).toBe('SR');
  });

  test('orderForReveal moves the best box to the end and keeps the rest in draw order', () => {
    const entries: Array<{ item: Partial<GachaItem>; rarity: Rarity }> = [
      { item: sampleItems[3]!, rarity: 'R' },
      { item: sampleItems[1]!, rarity: 'SSR' },
      { item: sampleItems[6]!, rarity: 'CURSED' },
      { item: sampleItems[0]!, rarity: 'UR' },
      { item: sampleItems[2]!, rarity: 'SR' },
    ];
    const ordered = gacha.orderForReveal(entries);
    expect(ordered.map((e: { rarity: string }) => e.rarity)).toEqual(['R', 'SSR', 'CURSED', 'SR', 'UR']);
    expect(entries[3]?.rarity).toBe('UR'); // 元配列は破壊しない
    expect(gacha.orderForReveal([])).toEqual([]);
  });

  test('orderForReveal breaks rarity ties by higher score', () => {
    const ordered = gacha.orderForReveal([
      { item: { asin: 'A', score: 92 }, rarity: 'SSR' },
      { item: { asin: 'B', score: 97 }, rarity: 'SSR' },
      { item: { asin: 'C', score: 70 }, rarity: 'R' },
    ]);
    expect(ordered.map((e: { item: { asin: string } }) => e.item.asin)).toEqual(['A', 'C', 'B']);
  });

  test('computePeelProgress only peels forward and clamps to 0..1', () => {
    expect(gacha.computePeelProgress(0, 100, 100, 200)).toBe(0);
    expect(gacha.computePeelProgress(0, 100, 200, 200)).toBeCloseTo(0.575);
    expect(gacha.computePeelProgress(0.3, 100, 20, 200)).toBe(0.3); // 左方向には戻らない
    expect(gacha.computePeelProgress(0.5, 0, 1000, 200)).toBe(1);
    expect(gacha.computePeelProgress(0.4, 0, 50, 0)).toBe(0.4); // 幅0は現状維持
  });
});
