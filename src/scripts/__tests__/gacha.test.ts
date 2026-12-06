const gacha = require('../../../static/js/gacha.js');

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

  test('classifyRarity maps score and deal status accurately', () => {
    expect(gacha.classifyRarity(sampleItems[0], dealAsins)).toBe('UR');
    expect(gacha.classifyRarity(sampleItems[1], dealAsins)).toBe('SSR');
    expect(gacha.classifyRarity(sampleItems[2], dealAsins)).toBe('SR');
    expect(gacha.classifyRarity(sampleItems[3], dealAsins)).toBe('R');
    expect(gacha.classifyRarity(sampleItems[6], dealAsins)).toBe('CURSED');
  });

  test('filterPool applies budget and mode filters', () => {
    const under3000 = gacha.filterPool(sampleItems, dealAsins, { budget: 'under3000', mode: 'all' });
    expect(under3000.every((item: { price: number }) => item.price > 0 && item.price <= 3000)).toBe(true);

    const over30000 = gacha.filterPool(sampleItems, dealAsins, { budget: 'over30000', mode: 'all' });
    expect(over30000.map((item: { asin: string }) => item.asin)).toEqual(['B0R0000006']);

    const dealsOnly = gacha.filterPool(sampleItems, dealAsins, { budget: 'all', mode: 'deals' });
    expect(dealsOnly.map((item: { asin: string }) => item.asin)).toEqual(['B0UR000001']);

    const highScoreOnly = gacha.filterPool(sampleItems, dealAsins, { budget: 'all', mode: 'high_score' });
    expect(highScoreOnly.every((item: { score: number }) => item.score >= 80)).toBe(true);
  });

  test('drawGacha 10-pull returns 10 unique items and guarantees at least one SR+', () => {
    const results = gacha.drawGacha(sampleItems, dealAsins, 10, { mode: 'all', rng: () => 0.99 });
    expect(results).toHaveLength(10);
    const uniqueAsins = new Set(results.map((r: { item: { asin: string } }) => r.item.asin));
    expect(uniqueAsins.size).toBe(10);
    const hasSrOrHigher = results.some((r: { rarity: string }) => ['UR', 'SSR', 'SR'].includes(r.rarity));
    expect(hasSrOrHigher).toBe(true);
  });

  test('buildShareText formats summary counts, total price, and highlight', () => {
    const text = gacha.buildShareText(
      [
        { item: sampleItems[0], rarity: 'UR' },
        { item: sampleItems[6], rarity: 'CURSED' },
      ],
      '闇鍋・¥3,000以下',
    );
    expect(text).toContain('🌈UR×1');
    expect(text).toContain('💀地雷×1');
    expect(text).toContain('神セールイヤホン');
    expect(text).toContain('#Amazon商品ガチャ');
    expect(text).toContain('https://www.amazon-hikaku.com/gacha/');
  });
});
