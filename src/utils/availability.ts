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
 * Amazon 商品ページHTMLに対する在庫切れ（購入不可）判定パターン。
 * CIランナーの地域差で誤爆し得る地域制限文言は含めず、在庫切れ・取扱不可ステータスに限定する。
 */
export const OUT_OF_STOCK_PAGE_PATTERNS = [
  '現在在庫切れです',
  '一時的に在庫切れ',
  '現在お取り扱いできません',
  '現在ご注文を承っておりません',
  'Currently unavailable',
  'Out of Stock',
] as const;

const PRIMARY_AVAILABILITY_BLOCK_REGEX =
  /<div\b[^>]*\bid=["'](?:availability|outOfStock|availabilityInsideBuyBox_feature_div)["'][^>]*>[\s\S]*?<\/div>/gi;

/**
 * 指定タグ（script / style 等）のブロックを線形走査で除外する
 */
function stripTagBlocks(html: string, tagName: string): string {
  const lower = html.toLowerCase();
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  let result = '';
  let cursor = 0;

  while (cursor < html.length) {
    const start = lower.indexOf(openToken, cursor);
    if (start === -1) {
      result += html.slice(cursor);
      break;
    }
    result += html.slice(cursor, start);
    const closeStart = lower.indexOf(closeToken, start + openToken.length);
    if (closeStart === -1) {
      break;
    }
    const closeEnd = lower.indexOf('>', closeStart + closeToken.length);
    if (closeEnd === -1) {
      break;
    }
    cursor = closeEnd + 1;
  }

  return result;
}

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
 * Amazon 商品ページのHTML本文から主商品が在庫切れ・購入不可状態かどうかを判定する。
 * 主商品の在庫表示ブロックが存在する場合はその領域のみを検査し、関連商品や script 内への誤爆を防ぐ。
 */
export function isOutOfStockPageBody(body: string): boolean {
  const primaryBlocks = body.match(PRIMARY_AVAILABILITY_BLOCK_REGEX);
  const targetText = primaryBlocks ? primaryBlocks.join('\n') : stripTagBlocks(stripTagBlocks(body, 'script'), 'style');
  return OUT_OF_STOCK_PAGE_PATTERNS.some((pattern) => targetText.includes(pattern));
}
