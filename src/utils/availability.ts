/**
 * Amazon の在庫状況文字列・商品ページHTMLに対する共通の在庫切れ（購入不可）判定ユーティリティ
 *
 * Hugo (layouts/partials/utils-in-stock.html) および
 * フロントエンド JS (static/js/filter-common.js 等) と判定パターンを揃えている。
 */

export const OUT_OF_STOCK_AVAILABILITY_PATTERNS = [
  '在庫切れ',
  '取り扱いできません',
  'ご注文を承っておりません',
  'ご購入いただけません',
  'Out of Stock',
  'Currently unavailable',
] as const;

/**
 * Amazon 商品ページHTML本文全体に対する在庫切れ（購入不可）判定パターン。
 * 関連商品カルーセルやUI文言への誤爆を避けるため、商品本体のステータス文言に限定する。
 */
export const OUT_OF_STOCK_PAGE_PATTERNS = [
  '現在在庫切れです',
  '一時的に在庫切れ',
  '現在お取り扱いできません',
  '現在ご注文を承っておりません',
  'お住まいの国ではご購入いただけません',
  'Currently unavailable',
  'Out of Stock',
] as const;

/**
 * availability 文字列が在庫切れ・購入不可を示すかどうかを判定する
 */
export function isOutOfStockAvailability(availability?: string): boolean {
  if (!availability) return false;
  return OUT_OF_STOCK_AVAILABILITY_PATTERNS.some((pattern) => availability.includes(pattern));
}

/**
 * availability 文字列および明示的な inStock フラグから在庫ありかどうかを判定する
 */
export function isAvailableInStock(availability?: string, inStock?: boolean): boolean {
  if (inStock === false) return false;
  return !isOutOfStockAvailability(availability);
}

/**
 * Amazon 商品ページのHTML本文から在庫切れ・購入不可状態かどうかを判定する
 */
export function isOutOfStockPageBody(body: string): boolean {
  return OUT_OF_STOCK_PAGE_PATTERNS.some((pattern) => body.includes(pattern));
}
