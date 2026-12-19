import { isAvailableInStock, isOutOfStockAvailability, isOutOfStockPageBody } from '../availability';

describe('availability utilities', () => {
  describe('isOutOfStockAvailability', () => {
    it('returns true for out-of-stock and unavailable Japanese/English strings', () => {
      expect(isOutOfStockAvailability('現在在庫切れです。')).toBe(true);
      expect(isOutOfStockAvailability('一時的に在庫切れ')).toBe(true);
      expect(isOutOfStockAvailability('一時的に在庫切れ; 入荷時期は未定です。')).toBe(true);
      expect(isOutOfStockAvailability('この商品は現在お取り扱いできません。')).toBe(true);
      expect(isOutOfStockAvailability('この本は現在お取り扱いできません。')).toBe(true);
      expect(isOutOfStockAvailability('再入荷見込みが立っていないため、現在ご注文を承っておりません。')).toBe(true);
      expect(isOutOfStockAvailability('このタイトルのこのエディションは、お住まいの国ではご購入いただけません。')).toBe(
        true,
      );
      expect(isOutOfStockAvailability('Currently unavailable.')).toBe(true);
      expect(isOutOfStockAvailability('Out of Stock')).toBe(true);
    });

    it('returns false for in-stock or empty strings', () => {
      expect(isOutOfStockAvailability('在庫あり。')).toBe(false);
      expect(isOutOfStockAvailability('残り3点 ご注文はお早めに')).toBe(false);
      expect(isOutOfStockAvailability('通常2〜3日以内に発送します。')).toBe(false);
      expect(isOutOfStockAvailability('今すぐダウンロードできます。')).toBe(false);
      expect(isOutOfStockAvailability('ただいま予約受付中です。')).toBe(false);
      expect(isOutOfStockAvailability('')).toBe(false);
      expect(isOutOfStockAvailability(undefined)).toBe(false);
    });
  });

  describe('isAvailableInStock', () => {
    it('respects explicit inStock=false even when availability looks in-stock', () => {
      expect(isAvailableInStock('在庫あり。', false)).toBe(false);
      expect(isAvailableInStock(undefined, false)).toBe(false);
    });

    it('returns false for unavailable availability strings', () => {
      expect(isAvailableInStock('この商品は現在お取り扱いできません。')).toBe(false);
      expect(isAvailableInStock('この本は現在お取り扱いできません。')).toBe(false);
      expect(isAvailableInStock('現在在庫切れです。', true)).toBe(false);
    });

    it('returns true for in-stock strings', () => {
      expect(isAvailableInStock('在庫あり。')).toBe(true);
      expect(isAvailableInStock('在庫あり。', true)).toBe(true);
      expect(isAvailableInStock(undefined)).toBe(true);
    });
  });

  describe('isOutOfStockPageBody', () => {
    it('detects out-of-stock and unavailable phrases on Amazon product pages', () => {
      expect(isOutOfStockPageBody('<div id="availability"><span>現在在庫切れです。</span></div>')).toBe(true);
      expect(isOutOfStockPageBody('<div id="availability"><span>一時的に在庫切れ</span></div>')).toBe(true);
      expect(isOutOfStockPageBody('<div id="outOfStock"><span>この商品は現在お取り扱いできません。</span></div>')).toBe(
        true,
      );
      expect(isOutOfStockPageBody('<div>この本は現在お取り扱いできません。</div>')).toBe(true);
      expect(isOutOfStockPageBody('<div>再入荷見込みが立っていないため、現在ご注文を承っておりません。</div>')).toBe(
        true,
      );
      expect(isOutOfStockPageBody('<div>Currently unavailable.</div>')).toBe(true);
      expect(isOutOfStockPageBody('<div>Out of Stock</div>')).toBe(true);
    });

    it('ignores unavailable text outside primary availability blocks or inside script tags', () => {
      const inStockWithRelatedOutOfStock = `
        <div id="availability"><span>在庫あり。</span></div>
        <div id="related-items"><span>この商品は現在お取り扱いできません。</span></div>
        <script>var msg = "現在お取り扱いできません";</script>
      `;
      expect(isOutOfStockPageBody(inStockWithRelatedOutOfStock)).toBe(false);
      expect(isOutOfStockPageBody('<script>var msg = "現在お取り扱いできません";</script><div>在庫あり。</div>')).toBe(
        false,
      );
    });

    it('does not treat region-restriction text as a deletion trigger on page body', () => {
      expect(
        isOutOfStockPageBody(
          '<div id="availability">このタイトルのこのエディションは、お住まいの国ではご購入いただけません。</div>',
        ),
      ).toBe(false);
    });

    it('returns false for normal in-stock product page body', () => {
      expect(isOutOfStockPageBody('<div>在庫あり。通常配送無料</div>')).toBe(false);
    });
  });
});
