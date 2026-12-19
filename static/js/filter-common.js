/**
 * filter-common.js
 * 特設ページのフィルタリング処理における共通ヘルパー関数およびDOM描画ロジック。
 */

// --- Product Dataset Loader ---
/**
 * 特集ページ（bargain / deals / low-scores）用データセットの読み込み。
 * インライン JSON（script 要素の本文）があればそれをパースし（後方互換）、
 * 無ければ data-src が指す外部 JSON（Hugo の JSON 出力）を fetch する。
 * 取得に失敗した場合は null を返し、noResultsId の要素へエラー表示を出す。
 *
 * @param {HTMLElement} dataEl - id が "<section>-data" の script 要素
 * @param {string} [noResultsId] - 失敗時に表示する「結果なし」要素の id
 * @returns {Promise<Array|null>} 商品データ配列。失敗時は null。
 */
async function loadProductDataset(dataEl, noResultsId) {
  try {
    const inlineData = dataEl.textContent.trim();
    if (inlineData) return JSON.parse(inlineData);
    if (dataEl.dataset.src) {
      const response = await fetch(dataEl.dataset.src);
      if (response.ok) return await response.json();
    }
  } catch {
    // 取得失敗時はフォールバック表示に進む
  }
  showDatasetLoadError(noResultsId);
  return null;
}

/**
 * データセット取得失敗時のフォールバック表示。
 * 「結果なし」要素の文案を読み込みエラー用に差し替えて表示する。
 *
 * @param {string} [noResultsId] - 「結果なし」要素の id
 */
function showDatasetLoadError(noResultsId) {
  if (!noResultsId) return;
  const el = document.getElementById(noResultsId);
  if (!el) return;
  const textEl = el.querySelector('.bargain-no-results-text');
  if (textEl) {
    textEl.textContent =
      '商品データを読み込めませんでした。通信環境をご確認のうえ、ページを再読み込みしてください。';
  }
  el.style.display = 'flex';
}

// --- Price Slider Mapping Helpers ---
function valueToPrice(v) {
  if (v <= 250) {
    const t = v / 250;
    return Math.round(t * 20) * 100;
  } else if (v <= 500) {
    const t = (v - 250) / 250;
    return 2000 + Math.round(t * 8) * 1000;
  } else if (v <= 750) {
    const t = (v - 500) / 250;
    return 10000 + Math.round(t * 8) * 5000;
  } else {
    const t = (v - 750) / 250;
    return 50000 + Math.round(t * 15) * 10000;
  }
}

function priceToValue(price) {
  if (price <= 2000) {
    return (price / 2000) * 250;
  } else if (price <= 10000) {
    return 250 + ((price - 2000) / (10000 - 2000)) * 250;
  } else if (price <= 50000) {
    return 500 + ((price - 10000) / (50000 - 10000)) * 250;
  } else {
    const clampedPrice = Math.min(200000, price);
    return 750 + ((clampedPrice - 50000) / (200000 - 50000)) * 250;
  }
}

// --- Price Bucket Helper ---
function getPriceBucket(priceRaw) {
  if (!priceRaw || priceRaw <= 0) return 'unknown';
  if (priceRaw < 3000) return 'under-3000';
  if (priceRaw < 7000) return '3000-6999';
  if (priceRaw < 15000) return '7000-14999';
  if (priceRaw < 30000) return '15000-29999';
  return '30000-plus';
}

// --- Normalize text for fuzzy search ---
function normalizeText(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (s) => String.fromCodePoint(s.codePointAt(0) - 0xFEE0))
    .replace(/[\u30a1-\u30f6]/g, (s) => String.fromCodePoint(s.codePointAt(0) - 0x60))
    .replaceAll('　', ' ')
    .trim();
}

function matchesKeywords(p, keywords) {
  if (keywords.length === 0) return true;
  const specsText = p.specsHtml ? p.specsHtml.replace(/<[^>]{1,1024}>/g, ' ') : '';
  const searchableText = normalizeText(
    [p.title, p.category, p.categoryParent, p.subcategory, p.amazonCategory, p.brand, p.description, specsText].filter(Boolean).join(' ')
  );
  return keywords.every(keyword => searchableText.includes(keyword));
}

// --- Format price ---
function formatPrice(raw) {
  if (!raw && raw !== 0) return '';
  return '¥' + Number(raw).toLocaleString('ja-JP');
}

// --- Score class ---
function scoreClass(score) {
  if (score >= 80) return 'score-excellent';
  if (score >= 70) return 'score-good';
  if (score >= 50) return 'score-fair';
  return 'score-caution';
}

// --- In-stock Helper ---
function isAvailableInStock(availability, inStock) {
  if (inStock === false) return false;
  if (!availability) return true;
  const outOfStockPatterns = [
    '在庫切れ',
    '取り扱いできません',
    'ご注文を承っておりません',
    'ご購入いただけません',
    'Out of Stock',
    'Currently unavailable',
  ];
  return !outOfStockPatterns.some((pattern) => availability.includes(pattern));
}

function safeUrl(url) {
  if (!url) return '#';
  try {
    const u = new URL(String(url), globalThis.location.origin);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.href;
    }
  } catch {
    // ignore invalid URL
  }
  return '#';
}

function safeImageUrl(url) {
  if (!url) return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  try {
    const u = new URL(String(url), globalThis.location.origin);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'data:') {
      return u.href;
    }
  } catch {
    // ignore invalid URL
  }
  return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
}

function formatInvestigatedDate(lastInvestigated) {
  if (!lastInvestigated) return '';
  try {
    const d = new Date(lastInvestigated);
    if (!Number.isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}年${month}月${day}日`;
    }
  } catch {
    // ignore
  }
  return lastInvestigated;
}

// --- Card Helper Functions for Compare / Favorite / Shop URLs ---
function setupCompareButton(compareBtn, p) {
  const titlePrefix = p.title ? `${p.title}を` : '';
  compareBtn.dataset.compareBtn = '1';
  compareBtn.dataset.asin = p.asin || '';
  compareBtn.dataset.title = p.title || '';
  compareBtn.dataset.url = p.url || '';
  compareBtn.dataset.affiliateUrl = p.affiliateUrl || '';
  compareBtn.dataset.image = p.image || '';
  compareBtn.dataset.price = p.price || '';
  compareBtn.dataset.score = String(p.score || 0);
  compareBtn.dataset.savings = String(p.savingsPercentage || 0);
  compareBtn.dataset.category = p.category || '';
  let specsValue = '';
  if (p.specsJson) {
    specsValue = p.specsJson;
  } else if (typeof p.specs === 'string') {
    specsValue = p.specs;
  } else if (p.specs) {
    specsValue = JSON.stringify(p.specs);
  }
  compareBtn.dataset.specs = specsValue;

  const isCompared = globalThis.Compare && typeof globalThis.Compare.isCompared === 'function' && globalThis.Compare.isCompared(p.asin);
  if (isCompared) {
    compareBtn.classList.add('is-compared');
    compareBtn.setAttribute('aria-pressed', 'true');
    compareBtn.setAttribute('aria-label', `${titlePrefix}比較から削除`);
  } else {
    compareBtn.classList.remove('is-compared');
    compareBtn.setAttribute('aria-pressed', 'false');
    compareBtn.setAttribute('aria-label', `${titlePrefix}比較に追加`);
  }

  const compareIcon = compareBtn.querySelector('.compare-icon');
  if (compareIcon) {
    compareIcon.textContent = isCompared ? 'check_circle' : 'balance';
  }
  const compareLabel = compareBtn.querySelector('.compare-label');
  if (compareLabel) {
    compareLabel.textContent = isCompared ? '比較中' : '比較';
  }
}

function setupFavoriteButton(favBtn, p) {
  const titlePrefix = p.title ? `${p.title}を` : '';
  favBtn.dataset.favoriteBtn = '1';
  favBtn.dataset.asin = p.asin || '';
  favBtn.dataset.title = p.title || '';
  favBtn.dataset.url = p.url || '';
  favBtn.dataset.affiliateUrl = p.affiliateUrl || '';
  favBtn.dataset.image = p.image || '';
  favBtn.dataset.price = p.price || '';
  favBtn.dataset.score = String(p.score || 0);
  favBtn.dataset.category = p.category || '';

  const isFav = globalThis.Favorites && typeof globalThis.Favorites.isFavorite === 'function' && globalThis.Favorites.isFavorite(p.asin);
  if (isFav) {
    favBtn.classList.add('is-favorited');
    favBtn.setAttribute('aria-pressed', 'true');
    favBtn.setAttribute('aria-label', `${titlePrefix}お気に入りから削除`);
  } else {
    favBtn.classList.remove('is-favorited');
    favBtn.setAttribute('aria-pressed', 'false');
    favBtn.setAttribute('aria-label', `${titlePrefix}お気に入りに追加`);
  }

  const favIcon = favBtn.querySelector('.fav-icon');
  if (favIcon) {
    favIcon.textContent = isFav ? 'favorite' : 'favorite_border';
  }
  const favLabel = favBtn.querySelector('.fav-label');
  if (favLabel) {
    favLabel.textContent = isFav ? '保存済み' : '保存';
  }
}

function getShopUrls(p) {
  const moshimoRakutenAId = '5756223';
  const moshimoYahooAId = '5756224';

  const query = p.ean || (p.brand && p.model ? `${p.brand} ${p.model}` : (p.model || p.title || ''));
  const encodedQuery = encodeURIComponent(query);

  const rakutenTarget = `https://search.rakuten.co.jp/search/mall/${encodedQuery}/`;
  const rakutenUrl = `https://af.moshimo.com/af/c/click?a_id=${moshimoRakutenAId}&p_id=54&pc_id=54&pl_id=27059&url=${encodeURIComponent(rakutenTarget)}`;

  const yahooTarget = `https://shopping.yahoo.co.jp/search?first=1&p=${encodedQuery}`;
  const yahooUrl = `https://af.moshimo.com/af/c/click?a_id=${moshimoYahooAId}&p_id=1225&pc_id=1925&pl_id=27061&url=${encodeURIComponent(yahooTarget)}`;

  return { rakutenUrl, yahooUrl };
}

// --- Render Card Template Binding Helpers (Decomposed for low cognitive complexity) ---
function bindCardDataset(article, p) {
  if (p.priceRaw !== undefined) article.dataset.price = String(p.priceRaw);
  if (p.score !== undefined) article.dataset.score = String(p.score || 0);
  if (p.lastInvestigated) {
    const d = new Date(p.lastInvestigated);
    article.dataset.date = String(Number.isNaN(d.getTime()) ? 0 : Math.floor(d.getTime() / 1000));
  }
  if (p.pointsRate !== undefined) article.dataset.pointsRate = String(p.pointsRate);
  const inStock = p.inStock !== undefined ? Boolean(p.inStock) : isAvailableInStock(p.availability);
  article.dataset.inStock = String(inStock);
  article.classList.toggle('is-out-of-stock', !inStock);
  const stockLabel = article.querySelector('[data-slot="image-stock-label"]');
  if (stockLabel) stockLabel.style.display = inStock ? 'none' : '';
}

function bindCardImage(article, p) {
  const imageLink = article.querySelector('[data-slot="image-link"]');
  if (imageLink) {
    imageLink.href = safeUrl(p.url);
  }
  const img = article.querySelector('[data-slot="image"]');
  const noImage = article.querySelector('[data-slot="no-image"]');
  if (p.image && img) {
    img.src = safeImageUrl(p.image);
    img.alt = String(p.title || '');
    if (noImage) noImage.style.display = 'none';
  } else {
    if (img) img.remove();
    if (noImage) noImage.style.display = '';
  }
}

function getCategoryUrlFromName(name) {
  if (!name) return '';
  if (!getCategoryUrlFromName.cachedCategoryUrls) {
    const el = document.getElementById('category-url-data');
    if (el) {
      try {
        getCategoryUrlFromName.cachedCategoryUrls = JSON.parse(el.textContent || '{}');
      } catch {
        getCategoryUrlFromName.cachedCategoryUrls = {};
      }
    } else {
      getCategoryUrlFromName.cachedCategoryUrls = {};
    }
  }
  return getCategoryUrlFromName.cachedCategoryUrls?.[name] || `/categories/${encodeURIComponent(name)}/`;
}

function bindCardHeader(article, p) {
  const tagsRow = article.querySelector('[data-slot="tags-row"]');
  if (tagsRow && p.isUninvestigated) {
    const uninvBadge = document.createElement('span');
    uninvBadge.className = 'm3-badge m3-badge-secondary';
    uninvBadge.textContent = '未調査';
    tagsRow.prepend(uninvBadge);
  }
  const tagCat = article.querySelector('[data-slot="tag-category"]');
  if (tagCat) {
    if (p.category && !p.isUninvestigated) {
      tagCat.textContent = String(p.category);
      tagCat.setAttribute('aria-label', `${p.category}カテゴリを見る`);
      tagCat.classList.add('bargain-card-category');
      const catUrl = p.categoryUrl || getCategoryUrlFromName(p.category);
      if (catUrl && tagCat.tagName.toLowerCase() === 'a') {
        tagCat.href = safeUrl(catUrl);
      } else if (!catUrl && tagCat.tagName.toLowerCase() === 'a') {
        const spanTag = document.createElement('span');
        spanTag.className = tagCat.className;
        spanTag.textContent = tagCat.textContent;
        tagCat.replaceWith(spanTag);
      }
    } else if (p.category && p.isUninvestigated) {
      // 未調査商品はカテゴリページを持たないため、クリックで一覧内フィルターとして機能するボタンにする
      const btnTag = document.createElement('button');
      btnTag.type = 'button';
      btnTag.className = 'card-tag bargain-card-category';
      btnTag.textContent = String(p.category);
      btnTag.setAttribute('aria-label', `${p.category}で絞り込む`);
      tagCat.replaceWith(btnTag);
    } else {
      tagCat.remove();
    }
  }
  const titleLink = article.querySelector('[data-slot="title-link"]');
  if (titleLink) {
    titleLink.href = safeUrl(p.url);
    titleLink.textContent = String(p.title || '');
    titleLink.setAttribute('aria-label', p.isUninvestigated ? `${p.title || ''}（未調査カタログ）を見る` : `${p.title || ''}の詳細を見る`);
  }
}

function bindCardBody(article, p) {
  const excerpt = article.querySelector('[data-slot="excerpt"]');
  if (excerpt) {
    if (p.description) {
      excerpt.textContent = String(p.description);
      excerpt.style.display = '';
    } else {
      excerpt.remove();
    }
  }
  const specs = article.querySelector('[data-slot="specs"]');
  if (specs) {
    if (p.specsHtml) {
      specs.innerHTML = p.specsHtml;
      specs.style.display = '';
    } else {
      specs.remove();
    }
  }
}

function parsePriceNumeric(priceStr) {
  if (!priceStr) return 0;
  const cleaned = String(priceStr).replaceAll(',', '');
  const match = /\d+/.exec(cleaned);
  return match ? Number.parseInt(match[0], 10) : 0;
}

function createPriceDiffBadgeContent(iconName, labelText) {
  const icon = document.createElement('span');
  icon.className = 'material-symbols-outlined icon-diff';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = iconName;
  const text = document.createTextNode(` ${labelText}`);
  return [icon, text];
}

function bindCardPriceDiff(article, p) {
  const diffBadge = article.querySelector('[data-slot="price-diff"]');
  const invPriceEl = article.querySelector('[data-slot="investigated-price"]');

  const currentRaw = Number(p.priceRaw) || parsePriceNumeric(p.price);
  const invRaw = Number(p.investigatedPriceRaw) || parsePriceNumeric(p.investigatedPrice);

  if (!p.price || currentRaw <= 0 || invRaw <= 0 || currentRaw === invRaw) {
    diffBadge?.remove();
    invPriceEl?.remove();
    return;
  }

  const diff = currentRaw - invRaw;
  const diffAbs = Math.abs(diff);
  const invFormatted = p.investigatedPrice || `￥${invRaw.toLocaleString()}`;

  if (diff < 0) {
    const rate = Math.round((diffAbs / invRaw) * 100);
    const rateText = rate > 0 ? ` (${rate}% OFF)` : '';
    if (diffBadge) {
      diffBadge.className = 'm3-badge m3-badge-price-diff m3-badge-price-down';
      diffBadge.title = `調査時より ¥${diffAbs.toLocaleString()} 値下げ`;
      diffBadge.replaceChildren(...createPriceDiffBadgeContent('trending_down', `-¥${diffAbs.toLocaleString()}${rateText}`));
      diffBadge.style.display = '';
    }
    if (invPriceEl) {
      const delSpan = document.createElement('span');
      delSpan.className = 'card-investigated-price-del';
      delSpan.textContent = invFormatted;
      invPriceEl.replaceChildren(document.createTextNode('調査時: '), delSpan);
      invPriceEl.style.display = '';
    }
  } else {
    if (diffBadge) {
      diffBadge.className = 'm3-badge m3-badge-price-diff m3-badge-price-up';
      diffBadge.title = `調査時より ¥${diffAbs.toLocaleString()} 値上げ`;
      diffBadge.replaceChildren(...createPriceDiffBadgeContent('trending_up', `+¥${diffAbs.toLocaleString()}`));
      diffBadge.style.display = '';
    }
    if (invPriceEl) {
      invPriceEl.textContent = `調査時: ${invFormatted}`;
      invPriceEl.style.display = '';
    }
  }
}

function bindCardPrices(article, p) {
  const priceText = article.querySelector('[data-slot="price-text"]');
  const priceSlot = article.querySelector('[data-slot="price"]');
  if (priceText && p.price) {
    priceText.textContent = p.price;
  } else if (priceSlot) {
    priceSlot.remove();
  }

  bindCardPriceDiff(article, p);

  const pointsSlot = article.querySelector('[data-slot="points"]');
  const pointsText = article.querySelector('[data-slot="points-text"]');
  if (pointsSlot && pointsText && p.loyaltyPoints) {
    pointsText.textContent = `${p.loyaltyPoints}pt`;
    pointsSlot.style.display = '';
  } else if (pointsSlot) {
    pointsSlot.remove();
  }
}

function bindCardScore(article, p) {
  const scoreBlock = article.querySelector('[data-slot="score-block"]');
  const scoreBadge = article.querySelector('[data-slot="score"]');
  const scoreText = article.querySelector('[data-slot="score-text"]');
  if (scoreBlock && scoreBadge && scoreText && p.score) {
    scoreText.textContent = `${p.score}点`;
    scoreBadge.className = `card-score m3-badge m3-badge-score ${scoreClass(p.score)}`;
    scoreBlock.style.display = '';
  } else if (scoreBlock) {
    scoreBlock.remove();
  }
}

function toggleBadge(article, slot, isVisible, text = null, className = null) {
  const el = article.querySelector(`[data-slot="${slot}"]`);
  if (!el) return;
  if (isVisible) {
    if (text !== null) el.textContent = text;
    if (className !== null) el.className = className;
    el.style.display = '';
  } else {
    el.remove();
  }
}

function bindCardDetailsRow(article, p) {
  toggleBadge(article, 'badge-direct', Boolean(p.isAmazonDirect));
  toggleBadge(article, 'badge-haul', Boolean(p.isAmazonHaul));
  toggleBadge(article, 'badge-furusato', Boolean(p.isFurusato));

  const isPrime = p.dealAccessType === 'PRIME_EXCLUSIVE' || p.dealAccessType === 'PRIME_EARLY_ACCESS';
  const dealClass = `badge-deal m3-badge m3-badge-deal ${isPrime ? 'deal-prime' : 'deal-standard'}`;
  toggleBadge(article, 'badge-deal', Boolean(p.dealBadge), p.dealBadge, dealClass);

  const savingsText = p.savingsPercentage ? `${p.savingsPercentage}% OFF` : null;
  toggleBadge(article, 'badge-savings', Boolean(p.savingsPercentage), savingsText);

  const isHighPoints = Boolean(p.pointsRate && p.pointsRate >= 10.0);
  const pointsText = isHighPoints ? `ポイント還元率${Math.round(p.pointsRate)}%` : null;
  toggleBadge(article, 'badge-points-rate', isHighPoints, pointsText);

  const inStock = p.inStock !== undefined ? Boolean(p.inStock) : isAvailableInStock(p.availability);
  const availClass = inStock
    ? 'badge-availability m3-badge m3-badge-tertiary'
    : 'badge-availability m3-badge m3-badge-error badge-out-of-stock';
  toggleBadge(article, 'badge-availability', Boolean(p.availability), p.availability, availClass);
}

function bindCardActionLink(article, p) {
  const btnAmazon = article.querySelector('[data-slot="btn-amazon"]');
  const linkReadMore = article.querySelector('[data-slot="link-readmore"]');
  if (p.affiliateUrl) {
    if (btnAmazon) {
      btnAmazon.href = safeUrl(p.affiliateUrl);
      btnAmazon.dataset.trackProduct = '1';
      btnAmazon.dataset.mall = 'amazon';
      btnAmazon.dataset.position = 'card';
      btnAmazon.dataset.asin = p.asin || '';
      btnAmazon.dataset.title = p.title || '';
      btnAmazon.dataset.category = p.category || '';
      btnAmazon.dataset.priceBucket = getPriceBucket(p.priceRaw);
      btnAmazon.dataset.price = p.price || '';
      btnAmazon.dataset.score = String(p.score || 0);
      btnAmazon.setAttribute('aria-label', `${p.title || ''}をAmazonで見る`);
      btnAmazon.style.display = '';
    }
    if (linkReadMore) linkReadMore.remove();
  } else {
    if (btnAmazon) btnAmazon.remove();
    if (linkReadMore) {
      linkReadMore.href = safeUrl(p.url);
      if (p.isUninvestigated) {
        linkReadMore.textContent = '価格・詳細を見る →';
      }
      linkReadMore.style.display = '';
    }
  }
}

function bindCardShopButtons(article, p) {
  const { rakutenUrl, yahooUrl } = getShopUrls(p);
  const btnRakuten = article.querySelector('[data-slot="btn-rakuten"]');
  if (btnRakuten) {
    btnRakuten.href = safeUrl(rakutenUrl);
    btnRakuten.dataset.trackProduct = '1';
    btnRakuten.dataset.asin = p.asin || '';
    btnRakuten.dataset.title = p.title || '';
    btnRakuten.dataset.mall = 'rakuten';
    btnRakuten.dataset.position = 'card';
    btnRakuten.dataset.category = p.category || '';
    btnRakuten.dataset.priceBucket = getPriceBucket(p.priceRaw);
    btnRakuten.dataset.price = p.price || '';
    btnRakuten.dataset.score = String(p.score || 0);
    btnRakuten.setAttribute('aria-label', `${p.title || ''}を楽天市場で見る`);
  }
  const btnYahoo = article.querySelector('[data-slot="btn-yahoo"]');
  if (btnYahoo) {
    btnYahoo.href = safeUrl(yahooUrl);
    btnYahoo.dataset.trackProduct = '1';
    btnYahoo.dataset.asin = p.asin || '';
    btnYahoo.dataset.title = p.title || '';
    btnYahoo.dataset.mall = 'yahoo';
    btnYahoo.dataset.position = 'card';
    btnYahoo.dataset.category = p.category || '';
    btnYahoo.dataset.priceBucket = getPriceBucket(p.priceRaw);
    btnYahoo.dataset.price = p.price || '';
    btnYahoo.dataset.score = String(p.score || 0);
    btnYahoo.setAttribute('aria-label', `${p.title || ''}をYahoo!ショッピングで見る`);
  }
}

function bindCardFooter(article, p) {
  const compareBtn = article.querySelector('[data-slot="btn-compare"]');
  const favBtn = article.querySelector('[data-slot="btn-favorite"]');
  if (p.isUninvestigated) {
    article.querySelector('.card-footer-row-sub')?.remove();
  } else {
    if (compareBtn) setupCompareButton(compareBtn, p);
    if (favBtn) setupFavoriteButton(favBtn, p);
  }

  const dateText = article.querySelector('[data-slot="date-text"]');
  if (dateText) {
    if (p.isUninvestigated && p.priceAsOf) {
      const dateStr = String(p.priceAsOf).slice(0, 10).replaceAll('-', '/');
      dateText.textContent = `取得: ${dateStr}`;
    } else {
      dateText.textContent = formatInvestigatedDate(p.lastInvestigated);
    }
  }

  bindCardActionLink(article, p);
  bindCardShopButtons(article, p);
}

// --- Render Card via Template (Unified Architecture) ---
function renderCardFromTemplate(p, template) {
  const fragment = template.content.cloneNode(true);
  const article = fragment.querySelector('.card') || fragment.firstElementChild;

  bindCardDataset(article, p);
  bindCardImage(article, p);
  bindCardHeader(article, p);
  bindCardBody(article, p);
  bindCardPrices(article, p);
  bindCardScore(article, p);
  bindCardDetailsRow(article, p);
  bindCardFooter(article, p);

  return article;
}

// --- Render Card (Template Based) ---
function renderCard(p) {
  const template = document.getElementById('product-card-template');
  if (!template || !('content' in template)) {
    console.error('Missing #product-card-template element');
    return document.createElement('article');
  }
  return renderCardFromTemplate(p, template);
}

// --- URL Params Helper ---
function setSliderFromParam(params, key, slider, transformFn, minVal = null, maxVal = null) {
  if (!params.has(key)) return;
  const v = Number.parseInt(params.get(key), 10);
  if (Number.isNaN(v)) return;
  let val = transformFn ? transformFn(v) : v;
  if (minVal !== null) val = Math.max(minVal, val);
  if (maxVal !== null) val = Math.min(maxVal, val);
  slider.value = String(val);
}

// --- Debounce Helper ---
function debounce(func, wait) {
  let timeout;
  return function (...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

/**
 * キーワード検索の共通イベントセットアップ
 * @param {HTMLInputElement} keywordInput
 * @param {HTMLElement} keywordClearBtn
 * @param {Function} onSearchInput
 * @param {Function} onSearchClear
 */
function initKeywordSearch(keywordInput, keywordClearBtn, onSearchInput, onSearchClear) {
  if (!keywordInput) return;

  keywordInput.addEventListener('input', (e) => {
    if (keywordClearBtn) {
      keywordClearBtn.style.display = keywordInput.value ? 'block' : 'none';
    }
    if (e.isComposing) return;
    onSearchInput();
  });

  keywordInput.addEventListener('compositionend', () => {
    if (keywordClearBtn) {
      keywordClearBtn.style.display = keywordInput.value ? 'block' : 'none';
    }
    onSearchInput();
  });

  if (keywordClearBtn) {
    keywordClearBtn.addEventListener('click', () => {
      keywordInput.value = '';
      keywordClearBtn.style.display = 'none';
      keywordInput.focus();
      onSearchClear();
    });
  }
}

/**
 * モバイル端末でのスライダーの誤操作（スクロール時の意図しない値変化）を防止する
 * @param {HTMLInputElement} slider 
 */
function setupSliderTouchPrevention(slider) {
  if (!slider) return;

  let startX = 0;
  let startY = 0;
  let startVal = slider.value;
  let isScrolling = false;
  let isSliding = false;
  let isTouchActive = false;
  let hasDispatched = false;

  slider.addEventListener('touchstart', (e) => {
    const touch = e.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    startVal = slider.value;
    isScrolling = false;
    isSliding = false;
    isTouchActive = true;
    hasDispatched = false;
  }, { passive: true });

  slider.addEventListener('touchmove', (e) => {
    if (!isTouchActive) return;

    const touch = e.touches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;

    if (!isScrolling && !isSliding) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
        isScrolling = true;
      } else if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) {
        isSliding = true;
        if (!hasDispatched) {
          hasDispatched = true;
          const customEvent = new CustomEvent('input', {
            bubbles: true,
            cancelable: true,
            detail: { sentBySystem: true }
          });
          slider.dispatchEvent(customEvent);
        }
      }
    }

    if (isScrolling) {
      slider.value = startVal;
    }
  }, { passive: true });

  slider.addEventListener('touchend', () => {
    isTouchActive = false;
    if (isScrolling) {
      slider.value = startVal;
    } else if (!isSliding && !isScrolling) {
      hasDispatched = true;
      const customEvent = new CustomEvent('input', {
        bubbles: true,
        cancelable: true,
        detail: { sentBySystem: true }
      });
      slider.dispatchEvent(customEvent);
    }
  }, { passive: true });

  slider.addEventListener('input', (e) => {
    if (e.detail?.sentBySystem) {
      return;
    }

    if (isTouchActive) {
      if (isScrolling || !isSliding) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }
  }, true);
}

// --- Render Skeleton Card ---
function renderSkeletonCard() {
  const article = document.createElement('article');
  article.className = 'card skeleton-card';

  const img = document.createElement('div');
  img.className = 'skeleton-element skeleton-image';
  article.appendChild(img);

  const body = document.createElement('div');
  body.className = 'skeleton-content';

  const header = document.createElement('div');
  header.className = 'skeleton-header';
  const badge = document.createElement('div');
  badge.className = 'skeleton-element skeleton-badge';
  header.appendChild(badge);
  body.appendChild(header);

  const title1 = document.createElement('div');
  title1.className = 'skeleton-element skeleton-title';
  body.appendChild(title1);

  const title2 = document.createElement('div');
  title2.className = 'skeleton-element skeleton-title-short';
  body.appendChild(title2);

  const text = document.createElement('div');
  text.className = 'skeleton-element skeleton-text';
  body.appendChild(text);

  const meta = document.createElement('div');
  meta.className = 'skeleton-meta';
  const price = document.createElement('div');
  price.className = 'skeleton-element skeleton-price';
  meta.appendChild(price);
  body.appendChild(meta);

  const btn = document.createElement('div');
  btn.className = 'skeleton-element skeleton-button';
  body.appendChild(btn);

  article.appendChild(body);
  return article;
}

function renderSkeletonGrid(count = 6) {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    fragment.appendChild(renderSkeletonCard());
  }
  return fragment;
}

/**
 * Material Design 3 アクティブフィルターチップ群を動的描画する共通関数
 * @param {HTMLElement} containerEl - チップを表示するコンテナ要素
 * @param {Array<{id: string, label: string, icon: string, onRemove: Function}>} chips - 適用中のフィルターチップ情報
 * @param {Function} [onClearAll] - すべての条件を解除するコールバック関数
 */
function renderActiveFilterChips(containerEl, chips, onClearAll) {
  if (!containerEl) return;

  if (!chips || chips.length === 0) {
    containerEl.innerHTML = '';
    containerEl.style.display = 'none';
    return;
  }

  containerEl.innerHTML = '';
  containerEl.style.display = 'flex';

  const labelEl = document.createElement('span');
  labelEl.className = 'm3-active-chips-label';
  labelEl.innerHTML = '<span class="material-symbols-outlined icon-chip-label" aria-hidden="true" style="font-size:1.1rem; vertical-align:middle;">tune</span> 適用中:';
  containerEl.appendChild(labelEl);

  const emojiToSymbol = {
    '🏆': 'trophy',
    '💰': 'payments',
    '📉': 'percent',
    '🏷️': 'sell',
    '📂': 'folder',
    '🔍': 'search',
    '⚙️': 'tune',
    '🏷': 'sell'
  };

  chips.forEach((chip) => {
    const chipEl = document.createElement('span');
    chipEl.className = 'm3-active-chip';

    if (chip.icon) {
      const iconEl = document.createElement('span');
      const symbolName = emojiToSymbol[chip.icon] || chip.icon;
      iconEl.className = 'material-symbols-outlined m3-active-chip-icon';
      iconEl.setAttribute('aria-hidden', 'true');
      iconEl.textContent = symbolName;
      chipEl.appendChild(iconEl);
    }

    const textEl = document.createElement('span');
    textEl.textContent = chip.label;
    chipEl.appendChild(textEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'm3-active-chip-close';
    closeBtn.title = `${chip.label}の条件を解除`;
    closeBtn.setAttribute('aria-label', `${chip.label}の条件を解除`);
    closeBtn.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">close</span>';

    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof chip.onRemove === 'function') {
        chip.onRemove();
      }
    });

    chipEl.appendChild(closeBtn);
    containerEl.appendChild(chipEl);
  });

  if (chips.length >= 2 && typeof onClearAll === 'function') {
    const clearAllBtn = document.createElement('button');
    clearAllBtn.type = 'button';
    clearAllBtn.className = 'm3-active-chips-clear-all';
    clearAllBtn.innerHTML = 'すべて解除 <span class="material-symbols-outlined" aria-hidden="true" style="font-size:0.875rem; vertical-align:middle;">close</span>';
    clearAllBtn.title = 'すべてのフィルタ条件を解除';
    clearAllBtn.setAttribute('aria-label', 'すべてのフィルタ条件を解除');
    clearAllBtn.addEventListener('click', () => {
      onClearAll();
    });
    containerEl.appendChild(clearAllBtn);
  }
}

/**
 * 絞り込み結果0件（Empty State）用の個別クイック復帰アクションを描画する共通関数
 * @param {HTMLElement} containerEl - クイックアクション用コンテナ要素
 * @param {Array<{id: string, label: string, icon: string, onRemove: Function}>} chips - 適用中のフィルターチップ情報
 */
function renderNoResultsQuickActions(containerEl, chips) {
  if (!containerEl) return;

  if (!chips || chips.length === 0) {
    containerEl.innerHTML = '';
    containerEl.style.display = 'none';
    return;
  }

  containerEl.innerHTML = '';
  containerEl.style.display = 'flex';

  const labelEl = document.createElement('span');
  labelEl.className = 'no-results-quick-label';
  labelEl.textContent = '条件を個別に解除:';
  containerEl.appendChild(labelEl);

  const btnsContainer = document.createElement('div');
  btnsContainer.className = 'no-results-quick-btns';

  const emojiToSymbol = {
    '🏆': 'trophy',
    '💰': 'payments',
    '📉': 'percent',
    '🏷️': 'sell',
    '📂': 'folder',
    '🔍': 'search',
    '⚙️': 'tune',
    '🏷': 'sell',
    '⚠️': 'warning'
  };

  chips.forEach((chip) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'no-results-quick-btn';
    btn.title = `${chip.label}の条件を解除`;
    btn.setAttribute('aria-label', `${chip.label}の条件を解除`);

    if (chip.icon) {
      const iconEl = document.createElement('span');
      const symbolName = emojiToSymbol[chip.icon] || chip.icon;
      iconEl.className = 'material-symbols-outlined no-results-quick-icon';
      iconEl.setAttribute('aria-hidden', 'true');
      iconEl.textContent = symbolName;
      btn.appendChild(iconEl);
    }

    const textEl = document.createElement('span');
    textEl.textContent = `${chip.label} を解除`;
    btn.appendChild(textEl);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof chip.onRemove === 'function') {
        chip.onRemove();
      }
    });

    btnsContainer.appendChild(btn);
  });

  containerEl.appendChild(btnsContainer);
}

/**
 * 画面幅に応じて検索入力欄のプレースホルダーをレスポンシブに切り替える
 */
function setupResponsivePlaceholders() {
  if (typeof document === 'undefined') return;
  const inputs = document.querySelectorAll('input[data-placeholder-mobile]');
  if (!inputs || inputs.length === 0) return;

  const mql = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 640px)') : null;
  function updatePlaceholders(e) {
    let isMobile = false;
    if (e && typeof e.matches === 'boolean') {
      isMobile = e.matches;
    } else if (mql) {
      isMobile = Boolean(mql.matches);
    }

    inputs.forEach((input) => {
      const fullText = input.dataset.placeholderFull || input.getAttribute('placeholder') || '';
      const mobileText = input.dataset.placeholderMobile || '';
      input.placeholder = isMobile ? mobileText : fullText;
    });
  }

  if (mql && typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', updatePlaceholders);
  }

  updatePlaceholders();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupResponsivePlaceholders);
  } else {
    setupResponsivePlaceholders();
  }
}

/**
 * 分割グリッドレンダラーを作成する（初期表示の軽量化と無限スクロール・手動追加）
 * @param {Object} options
 * @param {HTMLElement} options.gridEl - カードを追加するコンテナ要素
 * @param {HTMLElement} [options.loadMoreContainer] - 「さらに読み込む」ボタンを含むコンテナ要素
 * @param {HTMLButtonElement} [options.loadMoreBtn] - 「さらに読み込む」ボタン要素
 * @param {number} [options.batchSize=30] - 1回あたりにレンダリングするカード数
 * @param {(item: any) => HTMLElement} [options.renderItem] - アイテム描画関数 (デフォルト: renderCard)
 * @param {(state: { renderedCount: number, totalCount: number }) => void} [options.onRenderChange] - 描画状態更新コールバック
 * @returns {{ setItems: (items: any[]) => void, loadMore: () => boolean, getRenderedCount: () => number, getTotalCount: () => number, destroy: () => void }}
 */
function createPaginatedGridRenderer(options) {
  const {
    gridEl,
    loadMoreContainer,
    loadMoreBtn,
    batchSize = 30,
    renderItem = (item) => (typeof renderCard === 'function' ? renderCard(item) : document.createElement('div')),
    onRenderChange,
  } = options || {};

  if (!gridEl) {
    throw new Error('createPaginatedGridRenderer requires gridEl');
  }

  let allItems = [];
  let renderedCount = 0;
  let observer = null;
  let sentinelEl = null;

  function updateButtonAndSentinel() {
    const totalCount = allItems.length;
    const hasMore = renderedCount < totalCount;

    if (loadMoreContainer) {
      loadMoreContainer.style.display = hasMore ? 'flex' : 'none';
    }

    if (loadMoreBtn) {
      loadMoreBtn.disabled = !hasMore;
      loadMoreBtn.textContent = hasMore
        ? `さらに読み込む (${renderedCount} / ${totalCount}件)`
        : 'すべて表示済み';
    }

    if (observer && sentinelEl) {
      if (hasMore) {
        observer.observe(sentinelEl);
      } else {
        observer.unobserve(sentinelEl);
      }
    }

    if (typeof onRenderChange === 'function') {
      onRenderChange({ renderedCount, totalCount });
    }
  }

  function appendNextBatch() {
    if (renderedCount >= allItems.length) return false;

    const start = renderedCount;
    const end = Math.min(start + batchSize, allItems.length);
    const batch = allItems.slice(start, end);

    const fragment = document.createDocumentFragment();
    for (const item of batch) {
      fragment.appendChild(renderItem(item));
    }
    gridEl.appendChild(fragment);
    renderedCount = end;

    updateButtonAndSentinel();
    return true;
  }

  function setupIntersectionObserver() {
    if (typeof IntersectionObserver === 'undefined' || typeof document === 'undefined') return;

    sentinelEl = document.createElement('div');
    sentinelEl.className = 'grid-sentinel';
    sentinelEl.style.cssText = 'width: 100%; height: 1px; pointer-events: none; opacity: 0;';

    if (loadMoreContainer?.parentNode) {
      loadMoreContainer.parentNode.insertBefore(sentinelEl, loadMoreContainer);
    } else if (gridEl.parentNode) {
      gridEl.parentNode.insertBefore(sentinelEl, gridEl.nextSibling);
    }

    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            appendNextBatch();
          }
        }
      },
      {
        rootMargin: '400px 0px',
        threshold: 0,
      }
    );
  }

  function setItems(items) {
    allItems = Array.isArray(items) ? items : [];
    renderedCount = 0;

    gridEl.replaceChildren();

    if (allItems.length > 0) {
      appendNextBatch();
    } else {
      updateButtonAndSentinel();
    }
  }

  function loadMore() {
    return appendNextBatch();
  }

  function destroy() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (sentinelEl) {
      sentinelEl.remove();
      sentinelEl = null;
    }
  }

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', () => {
      appendNextBatch();
    });
  }

  setupIntersectionObserver();

  return {
    setItems,
    loadMore,
    getRenderedCount: () => renderedCount,
    getTotalCount: () => allItems.length,
    destroy,
  };
}
