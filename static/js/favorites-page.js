/**
 * favorites-page.js
 * お気に入り一覧ページ（/favorites/）のUI制御・フィルタ・ソート・並び替え・一括操作・バックアップロジック。
 */
(function () {
    'use strict';

    const DEFAULT_LIST_ID = 'all';
    const UNCATEGORIZED_LIST_ID = 'uncategorized';

    // ---- 純粋ロジック（テスト可能） ----

    function parsePrice(str) {
        if (!str) return 0;
        const m = String(str).replace(/,/g, '').match(/\d+/);
        return m ? Number(m[0]) : 0;
    }

    function normalizeQuery(text) {
        if (!text) return '';
        return String(text)
            .toLowerCase()
            .replace(/[Ａ-Ｚａ-ｚ０-９]/g, function (s) {
                return String.fromCodePoint(s.codePointAt(0) - 0xFEE0);
            })
            .replace(/[\u30a1-\u30f6]/g, function (s) {
                return String.fromCodePoint(s.codePointAt(0) - 0x60);
            })
            .replace(/　/g, ' ')
            .trim();
    }

    function splitKeywords(query) {
        const normalized = normalizeQuery(query);
        if (!normalized) return [];
        return normalized.split(/\s+/).filter(Boolean);
    }

    function extractLatestPrice(product, fallbackRaw, fallbackStr) {
        if (!product) {
            return { priceRaw: fallbackRaw, priceStr: fallbackStr, hasLatest: false };
        }
        const priceRaw = (product.price_value > 0) ? product.price_value : parsePrice(product.price);
        const priceStr = product.price || (priceRaw > 0 ? `¥${priceRaw.toLocaleString('ja-JP')}` : fallbackStr);
        return { priceRaw: priceRaw, priceStr: priceStr, hasLatest: true };
    }

    function calculateDiff(savedPrice, currentPrice, hasLatest) {
        if (!hasLatest || savedPrice <= 0 || currentPrice <= 0) {
            return { diff: 0, diffRate: 0 };
        }
        const diff = currentPrice - savedPrice;
        const diffRate = diff < 0 ? Math.round((Math.abs(diff) / savedPrice) * 100) : 0;
        return { diff: diff, diffRate: diffRate };
    }

    function sanitizeSafeUrl(rawUrl, allowRelative) {
        if (globalThis.Favorites && typeof globalThis.Favorites.sanitizeSafeUrl === 'function') {
            return globalThis.Favorites.sanitizeSafeUrl(rawUrl, allowRelative);
        }
        if (typeof rawUrl !== 'string') return '';
        const trimmed = rawUrl.trim();
        if (!trimmed) return '';
        if (allowRelative && /^\/(?!\/)/.test(trimmed)) return trimmed;
        try {
            const parsed = new URL(trimmed);
            return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? trimmed : '';
        } catch {
            return '';
        }
    }

    function getItemViewData(item, indexMap, fallbackIndex) {
        const savedPriceStr = item.savedPrice || item.price || '';
        const savedPriceRaw = item.savedPriceRaw || parsePrice(savedPriceStr);
        const product = indexMap ? indexMap.get(item.asin) : null;
        const latestPrice = extractLatestPrice(product, savedPriceRaw, savedPriceStr);
        const diffInfo = calculateDiff(savedPriceRaw, latestPrice.priceRaw, latestPrice.hasLatest);
        const categoryName = (product && Array.isArray(product.categories) && product.categories.length > 0)
            ? product.categories[0]
            : (item.category || '');
        const categoryParent = product?.category_parent || item.categoryParent || '';
        const listIds = Array.isArray(item.listIds) ? item.listIds : [];
        const order = (typeof item.order === 'number' && Number.isFinite(item.order))
            ? item.order
            : (typeof fallbackIndex === 'number' ? fallbackIndex : 0);

        return {
            rawItem: item,
            asin: item.asin,
            title: product?.title || item.title || '',
            url: sanitizeSafeUrl(product?.permalink || item.url || '', true),
            affiliateUrl: sanitizeSafeUrl(product?.affiliate_url || item.affiliateUrl || '', false),
            image: sanitizeSafeUrl(product?.image || item.image || '', true),
            category: categoryName,
            categoryParent: categoryParent,
            savedAt: item.savedAt || 0,
            savedPriceStr: savedPriceStr,
            savedPriceRaw: savedPriceRaw,
            currentPriceStr: latestPrice.priceStr,
            currentPriceRaw: latestPrice.priceRaw,
            score: product?.score ? Number(product.score) : (Number(item.score) || 0),
            savings: product?.savings_percentage ? Number(product.savings_percentage) : 0,
            specs: product?.specs_json || '',
            isFurusato: Boolean(product?.is_furusato || item.isFurusato),
            hasLatest: latestPrice.hasLatest,
            diff: diffInfo.diff,
            diffRate: diffInfo.diffRate,
            isDiscounted: diffInfo.diff < 0,
            isPriceUp: diffInfo.diff > 0,
            listIds: listIds,
            pinned: item.pinned === true,
            order: order,
            memo: typeof item.memo === 'string' ? item.memo : ''
        };
    }

    function matchesListFilter(item, activeListId) {
        if (!activeListId || activeListId === DEFAULT_LIST_ID) return true;
        if (activeListId === UNCATEGORIZED_LIST_ID) {
            return !Array.isArray(item.listIds) || item.listIds.length === 0;
        }
        return Array.isArray(item.listIds) && item.listIds.includes(activeListId);
    }

    function filterItems(items, state) {
        const activeListId = state?.activeListId || DEFAULT_LIST_ID;
        const parentCategory = state?.parentCategory || '';
        const discountedOnly = Boolean(state?.discountedOnly);
        const pinnedOnly = Boolean(state?.pinnedOnly);
        const keywords = splitKeywords(state?.query || '');

        return items.filter(function (item) {
            if (!matchesListFilter(item, activeListId)) return false;
            if (parentCategory && item.categoryParent !== parentCategory) return false;
            if (discountedOnly && !item.isDiscounted) return false;
            if (pinnedOnly && !item.pinned) return false;
            if (keywords.length > 0) {
                const haystack = normalizeQuery([
                    item.title,
                    item.category,
                    item.categoryParent,
                    item.memo
                ].filter(Boolean).join(' '));
                if (!keywords.every(function (kw) { return haystack.includes(kw); })) {
                    return false;
                }
            }
            return true;
        });
    }

    function compareByMode(a, b, mode) {
        switch (mode) {
            case 'saved-asc':
                return (a.savedAt || 0) - (b.savedAt || 0);
            case 'custom':
                if (a.order !== b.order) return a.order - b.order;
                return (b.savedAt || 0) - (a.savedAt || 0);
            case 'discount-desc': {
                const diffA = a.diff < 0 ? Math.abs(a.diff) : -1;
                const diffB = b.diff < 0 ? Math.abs(b.diff) : -1;
                if (diffB !== diffA) return diffB - diffA;
                return (b.savedAt || 0) - (a.savedAt || 0);
            }
            case 'discount-rate-desc':
                if ((b.diffRate || 0) !== (a.diffRate || 0)) return (b.diffRate || 0) - (a.diffRate || 0);
                return (b.savedAt || 0) - (a.savedAt || 0);
            case 'score-desc':
                return (b.score || 0) - (a.score || 0);
            case 'price-asc':
                return (a.currentPriceRaw || 0) - (b.currentPriceRaw || 0);
            case 'price-desc':
                return (b.currentPriceRaw || 0) - (a.currentPriceRaw || 0);
            default:
                return (b.savedAt || 0) - (a.savedAt || 0);
        }
    }

    function sortItems(items, mode) {
        return items.slice().sort(function (a, b) {
            // どのソート順でもピン留め商品を先頭に固定する
            if (a.pinned !== b.pinned) {
                return a.pinned ? -1 : 1;
            }
            return compareByMode(a, b, mode);
        });
    }

    function collectParentCategories(items) {
        const counts = new Map();
        items.forEach(function (item) {
            if (!item.categoryParent) return;
            counts.set(item.categoryParent, (counts.get(item.categoryParent) || 0) + 1);
        });
        return Array.from(counts.entries())
            .sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0], 'ja'); })
            .map(function (entry) { return { name: entry[0], count: entry[1] }; });
    }

    function summarizeItems(items) {
        let discountCount = 0;
        let totalPrice = 0;
        let pricedCount = 0;
        items.forEach(function (item) {
            if (item.isDiscounted) discountCount += 1;
            const effectivePrice = item.currentPriceRaw > 0 ? item.currentPriceRaw : item.savedPriceRaw;
            if (effectivePrice > 0) {
                totalPrice += effectivePrice;
                pricedCount += 1;
            }
        });
        return {
            count: items.length,
            discountCount: discountCount,
            totalPrice: totalPrice,
            pricedCount: pricedCount
        };
    }

    function escapeHTML(str) {
        return String(str || '').replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function formatDate(ts) {
        if (!ts) return '不明';
        const d = new Date(ts);
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${d.getFullYear()}年${month}月${day}日`;
    }

    function scoreClass(score) {
        if (score >= 80) return 'score-excellent';
        if (score >= 70) return 'score-good';
        if (score >= 50) return 'score-fair';
        return 'score-caution';
    }

    // ---- ブラウザ UI コントローラ ----

    function initPage() {
        const root = document.getElementById('fav-page-root');
        if (!root || !globalThis.Favorites) return;

        const INDEX_URL = root.dataset.indexUrl || '/index.json';
        const CATEGORIES_BASE_URL = root.dataset.categoriesBaseUrl || '/categories/';
        const Favorites = globalThis.Favorites;

        const metaInit = Favorites.loadMeta();
        const state = {
            activeListId: metaInit.activeListId || DEFAULT_LIST_ID,
            sortMode: metaInit.sortMode || 'saved-desc',
            parentCategory: '',
            discountedOnly: false,
            pinnedOnly: false,
            query: '',
            reorderMode: false,
            bulkMode: false,
            selectedAsins: new Set(),
            editingMemoAsin: null,
            memoDrafts: new Map(),
            draggingAsin: null
        };

        let latestIndexMap = null;
        let isIndexLoading = false;
        let categoryUrlMap = null;
        let lastAllItems = [];
        let lastVisibleItems = [];
        let activeModalId = null;
        const modalTriggerMap = new Map();
        let listFormMode = 'create'; // 'create' | 'rename'
        let listFormTargetId = null;

        function getCategoryUrl(categoryName) {
            if (!categoryName) return '';
            if (!categoryUrlMap) {
                const script = document.getElementById('category-url-data');
                try {
                    categoryUrlMap = script ? JSON.parse(script.textContent) : {};
                } catch {
                    categoryUrlMap = {};
                }
            }
            if (categoryUrlMap?.[categoryName]) return categoryUrlMap[categoryName];
            return `${CATEGORIES_BASE_URL}${encodeURIComponent(categoryName)}/`;
        }

        function fetchLatestIndex() {
            if (latestIndexMap || isIndexLoading) return Promise.resolve(latestIndexMap);
            isIndexLoading = true;
            return fetch(INDEX_URL)
                .then(function (res) {
                    if (!res.ok) throw new Error('Network error');
                    return res.json();
                })
                .then(function (data) {
                    const map = new Map();
                    if (Array.isArray(data)) {
                        data.forEach(function (p) {
                            if (p?.asin) map.set(p.asin, p);
                        });
                    }
                    latestIndexMap = map;
                    isIndexLoading = false;
                    return map;
                })
                .catch(function () {
                    isIndexLoading = false;
                    return null;
                });
        }

        function getAllViewItems() {
            return Favorites.load().map(function (item, idx) {
                return getItemViewData(item, latestIndexMap, idx);
            });
        }

        function buildListNameMap(lists) {
            const map = new Map();
            lists.forEach(function (l) { map.set(l.id, l.name); });
            return map;
        }

        // ---- HTML レンダラ ----

        function renderPriceBlock(item) {
            if (!item.currentPriceStr && !item.savedPriceStr) return '';
            const priceText = item.currentPriceStr || item.savedPriceStr;
            const priceMainHTML = `<span class="card-price"><span class="material-symbols-outlined icon-price" aria-hidden="true">payments</span> ${escapeHTML(priceText)}</span>`;
            let badgeHTML = '';
            let subHTML = '';

            if (item.hasLatest && item.savedPriceRaw > 0 && item.currentPriceRaw > 0) {
                if (item.diff < 0) {
                    const diffAbs = Math.abs(item.diff);
                    const rateText = item.diffRate > 0 ? ` (${item.diffRate}% OFF)` : '';
                    badgeHTML = `<span class="m3-badge m3-badge-price-diff m3-badge-price-down" title="登録時より ¥${diffAbs.toLocaleString('ja-JP')} 値下げ"><span class="material-symbols-outlined icon-diff" aria-hidden="true">trending_down</span> -¥${diffAbs.toLocaleString('ja-JP')}${rateText}</span>`;
                    subHTML = `<div class="card-saved-price">登録時: <span class="card-saved-price-del">${escapeHTML(item.savedPriceStr)}</span></div>`;
                } else if (item.diff > 0) {
                    badgeHTML = `<span class="m3-badge m3-badge-price-diff m3-badge-price-up" title="登録時より ¥${item.diff.toLocaleString('ja-JP')} 値上げ"><span class="material-symbols-outlined icon-diff" aria-hidden="true">trending_up</span> +¥${item.diff.toLocaleString('ja-JP')}</span>`;
                    subHTML = `<div class="card-saved-price">登録時: ${escapeHTML(item.savedPriceStr)}</div>`;
                }
            } else if (item.savedPriceStr) {
                subHTML = '<div class="card-saved-price">(登録時価格)</div>';
            }

            return `
                <div class="meta-price-block">
                    <div class="meta-price-main">
                        ${priceMainHTML}
                        ${badgeHTML}
                    </div>
                    ${subHTML}
                </div>
            `;
        }

        function renderCategoryTag(category) {
            if (!category) return '';
            const categoryUrl = getCategoryUrl(category);
            if (categoryUrl) {
                return `<a href="${escapeHTML(categoryUrl)}" class="card-tag">${escapeHTML(category)}</a>`;
            }
            return `<span class="card-tag">${escapeHTML(category)}</span>`;
        }

        function renderListBadges(item, listNameMap) {
            if (!Array.isArray(item.listIds) || item.listIds.length === 0) return '';
            return item.listIds
                .map(function (id) {
                    const name = listNameMap.get(id);
                    if (!name) return '';
                    return `<button type="button" class="fav-list-pill" data-switch-list="${escapeHTML(id)}" title="リスト「${escapeHTML(name)}」を表示"><span class="material-symbols-outlined" aria-hidden="true">folder</span>${escapeHTML(name)}</button>`;
                })
                .filter(Boolean)
                .join('');
        }

        function renderMemoSection(item) {
            const asinEsc = escapeHTML(item.asin);
            if (state.editingMemoAsin === item.asin) {
                const draftValue = state.memoDrafts.has(item.asin) ? state.memoDrafts.get(item.asin) : item.memo;
                return `
                    <form class="fav-memo-form" data-memo-form="${asinEsc}">
                        <input type="text" class="fav-memo-input" name="memo" maxlength="200" value="${escapeHTML(draftValue)}" placeholder="例: 黒のMサイズ / 1万円切ったら買う" aria-label="メモを編集">
                        <div class="fav-memo-form-actions">
                            <button type="submit" class="fav-memo-save-btn">保存</button>
                            <button type="button" class="fav-memo-cancel-btn" data-memo-cancel="1">キャンセル</button>
                        </div>
                    </form>
                `;
            }
            if (item.memo) {
                return `
                    <button type="button" class="fav-memo-display" data-memo-edit="${asinEsc}" title="メモを編集">
                        <span class="material-symbols-outlined" aria-hidden="true">sticky_note_2</span>
                        <span class="fav-memo-text">${escapeHTML(item.memo)}</span>
                    </button>
                `;
            }
            return `
                <button type="button" class="fav-memo-add-btn" data-memo-edit="${asinEsc}">
                    <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
                    <span>メモを追加</span>
                </button>
            `;
        }

        function renderReorderControls(item, idx, total) {
            if (!state.reorderMode) return '';
            const asinEsc = escapeHTML(item.asin);
            return `
                <div class="fav-reorder-controls" aria-label="並び替え操作">
                    <span class="fav-drag-handle" title="ドラッグして並び替え" aria-hidden="true">
                        <span class="material-symbols-outlined">drag_indicator</span>
                    </span>
                    <button type="button" class="fav-order-btn" data-move-asin="${asinEsc}" data-move-dir="up" ${idx === 0 ? 'disabled' : ''} aria-label="前へ移動">
                        <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
                    </button>
                    <button type="button" class="fav-order-btn" data-move-asin="${asinEsc}" data-move-dir="down" ${idx === total - 1 ? 'disabled' : ''} aria-label="後ろへ移動">
                        <span class="material-symbols-outlined" aria-hidden="true">arrow_downward</span>
                    </button>
                </div>
            `;
        }

        function renderCard(item, idx, total, listNameMap) {
            const asinEsc = escapeHTML(item.asin);
            const titleEsc = escapeHTML(item.title);
            const img = item.image
                ? `<img src="${escapeHTML(item.image)}" alt="${titleEsc}" loading="lazy" decoding="async">`
                : '<div class="card-image-noimage" aria-hidden="true">画像なし</div>';
            const priceBlockHTML = renderPriceBlock(item);
            const scoreHTML = item.score
                ? `<div class="meta-score-block"><span class="card-score m3-badge m3-badge-score ${scoreClass(item.score)}"><span class="material-symbols-outlined icon-score" aria-hidden="true">trophy</span> ${item.score}点</span></div>`
                : '';
            const categoryHTML = renderCategoryTag(item.category);
            const listBadgesHTML = renderListBadges(item, listNameMap);
            const isSelected = state.selectedAsins.has(item.asin);
            const cardClasses = [
                'card',
                'fav-card',
                item.pinned ? 'is-pinned' : '',
                state.bulkMode ? 'is-bulk-mode' : '',
                isSelected ? 'is-selected' : '',
                state.reorderMode ? 'is-reorder-mode' : ''
            ].filter(Boolean).join(' ');

            return `
        <article class="${cardClasses}" data-asin="${asinEsc}" ${state.reorderMode ? 'draggable="true"' : ''}>
            ${state.bulkMode ? `
            <label class="fav-card-checkbox" aria-label="${titleEsc}を選択">
                <input type="checkbox" data-select-asin="${asinEsc}" ${isSelected ? 'checked' : ''}>
                <span class="fav-card-checkbox-mark" aria-hidden="true"></span>
            </label>` : ''}
            ${item.pinned ? '<span class="fav-pin-ribbon" aria-label="ピン留め済み"><span class="material-symbols-outlined" aria-hidden="true">push_pin</span>固定</span>' : ''}
            ${renderReorderControls(item, idx, total)}
            <div class="card-image">
                <a href="${escapeHTML(item.url)}">${img}</a>
            </div>
            <div class="card-content">
                <div class="card-header">
                    ${(item.category || listBadgesHTML) ? `<div class="card-tags-row">${categoryHTML}${listBadgesHTML}</div>` : ''}
                    <h3 class="card-title">
                        <a href="${escapeHTML(item.url)}">${titleEsc}</a>
                    </h3>
                </div>
                <div class="card-meta-ext">
                    <div class="meta-main-row">
                        ${priceBlockHTML}
                        ${scoreHTML}
                    </div>
                    ${item.isFurusato ? `
                    <div class="meta-details-row">
                        <span class="badge-furusato m3-badge m3-badge-furusato">ふるさと納税</span>
                    </div>` : ''}
                </div>
                <div class="fav-memo-area">
                    ${renderMemoSection(item)}
                </div>
                <div class="card-footer fav-card-footer">
                    <div class="card-footer-row fav-card-quick-actions">
                        <button type="button" class="btn-fav-action ${item.pinned ? 'is-active' : ''}" data-pin-asin="${asinEsc}" aria-pressed="${item.pinned}" title="${item.pinned ? 'ピン留めを解除' : '先頭に固定'}">
                            <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
                            <span>${item.pinned ? '固定中' : '固定'}</span>
                        </button>
                        <button type="button" class="btn-fav-action" data-assign-list-asin="${asinEsc}" title="リストに追加・整理">
                            <span class="material-symbols-outlined" aria-hidden="true">folder_open</span>
                            <span>リスト</span>
                        </button>
                        <button type="button" class="btn-fav-remove" data-remove-asin="${asinEsc}" aria-label="${titleEsc}をお気に入りから削除">
                            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                            <span>削除</span>
                        </button>
                    </div>
                    <div class="card-footer-row card-footer-row-main">
                        <span class="article-meta"><span class="material-symbols-outlined icon-date" aria-hidden="true">calendar_today</span> 登録日: ${formatDate(item.savedAt)}</span>
                        ${item.affiliateUrl
                    ? `<a href="${escapeHTML(item.affiliateUrl)}" class="btn-amazon-small" target="_blank" rel="noopener noreferrer" data-track-product="1" data-mall="amazon" data-position="favorites" data-asin="${asinEsc}" data-title="${titleEsc}" data-category="${escapeHTML(item.category)}" data-price="${escapeHTML(item.currentPriceStr || item.savedPriceStr)}" data-score="${escapeHTML(item.score || 0)}" aria-label="${titleEsc}をAmazonで見る"><span class="material-symbols-outlined icon-cart" aria-hidden="true">shopping_cart</span> Amazonで見る</a>`
                    : `<a href="${escapeHTML(item.url)}" class="btn-amazon-small" aria-label="${titleEsc}の詳細を見る"><span class="material-symbols-outlined" aria-hidden="true">auto_stories</span> 詳細を見る</a>`}
                    </div>
                    <div class="card-footer-row card-footer-row-shops">
                        <a href="https://af.moshimo.com/af/c/click?a_id=5756223&p_id=54&pc_id=54&pl_id=27059&url=${encodeURIComponent(`https://search.rakuten.co.jp/search/mall/${encodeURIComponent(item.title || '')}/`)}" class="btn-shop btn-shop-rakuten btn-shop--card" target="_blank" rel="noopener noreferrer" aria-label="${titleEsc}を楽天市場で見る">
                            <span class="btn-shop-icon-wrapper"><span class="btn-shop-badge-icon">R</span></span>
                            <span class="btn-shop-label">楽天市場</span>
                        </a>
                        <a href="https://af.moshimo.com/af/c/click?a_id=5756224&p_id=1225&pc_id=1925&pl_id=27061&url=${encodeURIComponent(`https://shopping.yahoo.co.jp/search?first=1&p=${encodeURIComponent(item.title || '')}`)}" class="btn-shop btn-shop-yahoo btn-shop--card" target="_blank" rel="noopener noreferrer" aria-label="${titleEsc}をYahoo!ショッピングで見る">
                            <span class="btn-shop-icon-wrapper"><span class="btn-shop-badge-icon">Y!</span></span>
                            <span class="btn-shop-label">Yahoo!</span>
                        </a>
                    </div>
                </div>
            </div>
        </article>`;
        }

        function renderListTabs(allItems, lists) {
            const tabsEl = document.getElementById('fav-list-tabs');
            if (!tabsEl) return;

            const uncategorizedCount = allItems.filter(function (i) { return i.listIds.length === 0; }).length;
            const tabItems = [
                { id: DEFAULT_LIST_ID, name: 'すべて', count: allItems.length, custom: false },
                { id: UNCATEGORIZED_LIST_ID, name: '未分類', count: uncategorizedCount, custom: false }
            ];
            lists.forEach(function (list) {
                const count = allItems.filter(function (i) { return i.listIds.includes(list.id); }).length;
                tabItems.push({ id: list.id, name: list.name, count: count, custom: true });
            });

            tabsEl.innerHTML = tabItems.map(function (tab) {
                const active = state.activeListId === tab.id;
                return `
                    <div class="fav-tab-wrap ${active ? 'is-active' : ''}">
                        <button type="button" class="fav-tab-btn ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-list-tab="${escapeHTML(tab.id)}">
                            <span class="fav-tab-label">${escapeHTML(tab.name)}</span>
                            <span class="fav-tab-count">${tab.count}</span>
                        </button>
                    </div>
                `;
            }).join('');

            const manageActions = document.getElementById('fav-active-list-actions');
            if (manageActions) {
                const isCustomActive = state.activeListId !== DEFAULT_LIST_ID && state.activeListId !== UNCATEGORIZED_LIST_ID;
                manageActions.style.display = isCustomActive ? 'inline-flex' : 'none';
            }
        }

        function renderParentCategoryOptions(allItems) {
            const select = document.getElementById('fav-parent-filter');
            if (!select) return;
            const categories = collectParentCategories(allItems);
            const currentVal = state.parentCategory;
            const options = ['<option value="">すべてのカテゴリ</option>'];
            categories.forEach(function (cat) {
                const selected = currentVal === cat.name ? ' selected' : '';
                options.push(`<option value="${escapeHTML(cat.name)}"${selected}>${escapeHTML(cat.name)} (${cat.count})</option>`);
            });
            select.innerHTML = options.join('');
            if (currentVal && !categories.some(function (c) { return c.name === currentVal; })) {
                state.parentCategory = '';
                select.value = '';
            }
        }

        function renderActiveFilterChips(lists) {
            const container = document.getElementById('fav-active-chips');
            if (!container) return;
            const chips = [];

            if (state.activeListId === UNCATEGORIZED_LIST_ID) {
                chips.push({ key: 'list', label: 'リスト: 未分類' });
            } else if (state.activeListId !== DEFAULT_LIST_ID) {
                const list = lists.find(function (l) { return l.id === state.activeListId; });
                if (list) chips.push({ key: 'list', label: `リスト: ${list.name}` });
            }
            if (state.parentCategory) {
                chips.push({ key: 'parent', label: `カテゴリ: ${state.parentCategory}` });
            }
            if (state.discountedOnly) {
                chips.push({ key: 'discount', label: '値下げ中のみ' });
            }
            if (state.pinnedOnly) {
                chips.push({ key: 'pinned', label: 'ピン留めのみ' });
            }
            if (state.query.trim()) {
                chips.push({ key: 'query', label: `検索: ${state.query.trim()}` });
            }

            if (chips.length === 0) {
                container.innerHTML = '';
                container.style.display = 'none';
                return;
            }

            container.style.display = 'flex';
            container.innerHTML = `
                <span class="m3-active-chips-label">適用中:</span>
                ${chips.map(function (chip) {
                return `<span class="m3-active-chip">${escapeHTML(chip.label)} <button type="button" class="m3-active-chip-remove" data-clear-filter="${escapeHTML(chip.key)}" aria-label="${escapeHTML(chip.label)}を解除">×</button></span>`;
            }).join('')}
                <button type="button" class="m3-active-chips-clear-all" data-clear-filter="all">すべて解除</button>
            `;
        }

        function renderBulkBar() {
            const bar = document.getElementById('fav-bulk-bar');
            const countEl = document.getElementById('fav-bulk-count');
            const compareBtn = document.getElementById('fav-bulk-compare-btn');
            const moveBtn = document.getElementById('fav-bulk-move-btn');
            const deleteBtn = document.getElementById('fav-bulk-delete-btn');
            const selectAllBtn = document.getElementById('fav-bulk-select-all-btn');
            if (!bar) return;

            if (!state.bulkMode) {
                bar.style.display = 'none';
                return;
            }

            bar.style.display = 'flex';
            const selectedCount = state.selectedAsins.size;
            if (countEl) countEl.textContent = `${selectedCount}件選択中`;
            if (moveBtn) moveBtn.disabled = selectedCount === 0;
            if (deleteBtn) deleteBtn.disabled = selectedCount === 0;
            if (compareBtn) {
                const canCompare = selectedCount >= 2 && selectedCount <= 3 && Boolean(globalThis.Compare);
                compareBtn.disabled = !canCompare;
                compareBtn.title = selectedCount > 3 ? '比較は最大3件まで選択できます' : '選択した商品を横並び比較';
            }
            if (selectAllBtn) {
                const allSelected = lastVisibleItems.length > 0 && lastVisibleItems.every(function (i) {
                    return state.selectedAsins.has(i.asin);
                });
                selectAllBtn.textContent = allSelected ? '選択を解除' : '表示中を全選択';
            }
        }

        function renderSummary(allItems, visibleItems) {
            const countLabel = document.getElementById('fav-count-label');
            const discountBadge = document.getElementById('fav-discount-badge');
            const totalLabel = document.getElementById('fav-total-price-label');
            const summary = summarizeItems(visibleItems);

            if (countLabel) {
                countLabel.textContent = visibleItems.length === allItems.length
                    ? `${allItems.length}件のお気に入り`
                    : `全${allItems.length}件中 ${visibleItems.length}件表示`;
            }
            if (totalLabel) {
                if (summary.totalPrice > 0) {
                    totalLabel.textContent = `合計 ¥${summary.totalPrice.toLocaleString('ja-JP')}`;
                    totalLabel.style.display = 'inline-flex';
                } else {
                    totalLabel.style.display = 'none';
                }
            }
            if (discountBadge) {
                if (summary.discountCount > 0) {
                    discountBadge.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">trending_down</span> ${summary.discountCount}件 値下げ中！`;
                    discountBadge.style.display = 'inline-flex';
                    discountBadge.classList.toggle('is-active', state.discountedOnly);
                } else {
                    discountBadge.style.display = 'none';
                }
            }
        }

        function syncToggleButtons() {
            const discountBtn = document.getElementById('fav-discount-toggle');
            const pinnedBtn = document.getElementById('fav-pinned-toggle');
            const reorderBtn = document.getElementById('fav-reorder-toggle');
            const bulkBtn = document.getElementById('fav-bulk-toggle');
            const sortSel = document.getElementById('fav-sort');

            if (discountBtn) {
                discountBtn.classList.toggle('is-active', state.discountedOnly);
                discountBtn.setAttribute('aria-pressed', String(state.discountedOnly));
            }
            if (pinnedBtn) {
                pinnedBtn.classList.toggle('is-active', state.pinnedOnly);
                pinnedBtn.setAttribute('aria-pressed', String(state.pinnedOnly));
            }
            if (reorderBtn) {
                reorderBtn.classList.toggle('is-active', state.reorderMode);
                reorderBtn.setAttribute('aria-pressed', String(state.reorderMode));
            }
            if (bulkBtn) {
                bulkBtn.classList.toggle('is-active', state.bulkMode);
                bulkBtn.setAttribute('aria-pressed', String(state.bulkMode));
            }
            if (sortSel) sortSel.value = state.sortMode;
        }

        function render() {
            const grid = document.getElementById('fav-grid');
            const empty = document.getElementById('fav-empty');
            const filteredEmpty = document.getElementById('fav-filtered-empty');
            const toolbar = document.getElementById('fav-toolbar');
            const tabsBar = document.getElementById('fav-list-tabs-bar');
            const reorderBanner = document.getElementById('fav-reorder-banner');
            if (!grid || !empty) return;

            const meta = Favorites.loadMeta();
            const lists = meta.lists;
            const validListIds = new Set(lists.map(function (l) { return l.id; }));
            if (state.activeListId !== DEFAULT_LIST_ID &&
                state.activeListId !== UNCATEGORIZED_LIST_ID &&
                !validListIds.has(state.activeListId)) {
                state.activeListId = DEFAULT_LIST_ID;
            }

            const allItems = getAllViewItems();
            // 存在しない ASIN を選択集合から掃除
            const existingAsins = new Set(allItems.map(function (i) { return i.asin; }));
            Array.from(state.selectedAsins).forEach(function (asin) {
                if (!existingAsins.has(asin)) state.selectedAsins.delete(asin);
            });

            if (allItems.length === 0) {
                grid.innerHTML = '';
                empty.style.display = 'block';
                if (filteredEmpty) filteredEmpty.style.display = 'none';
                if (toolbar) toolbar.style.display = 'none';
                if (tabsBar) tabsBar.style.display = 'none';
                if (reorderBanner) reorderBanner.style.display = 'none';
                state.bulkMode = false;
                state.reorderMode = false;
                renderBulkBar();
                return;
            }

            empty.style.display = 'none';
            if (toolbar) toolbar.style.display = 'flex';
            if (tabsBar) tabsBar.style.display = 'flex';
            if (reorderBanner) reorderBanner.style.display = state.reorderMode ? 'flex' : 'none';

            renderListTabs(allItems, lists);
            renderParentCategoryOptions(allItems);
            syncToggleButtons();
            renderActiveFilterChips(lists);

            lastAllItems = allItems;
            const filtered = filterItems(allItems, state);
            const sorted = sortItems(filtered, state.sortMode);
            lastVisibleItems = sorted;

            renderSummary(allItems, sorted);
            renderBulkBar();

            if (sorted.length === 0) {
                grid.innerHTML = '';
                if (filteredEmpty) filteredEmpty.style.display = 'block';
                return;
            }

            let memoSelection = null;
            if (state.editingMemoAsin && document.activeElement?.classList?.contains('fav-memo-input')) {
                const start = document.activeElement.selectionStart;
                const end = document.activeElement.selectionEnd;
                if (typeof start === 'number' && typeof end === 'number') {
                    memoSelection = { start: start, end: end };
                }
            }

            if (filteredEmpty) filteredEmpty.style.display = 'none';
            const listNameMap = buildListNameMap(lists);
            grid.innerHTML = sorted.map(function (item, idx) {
                return renderCard(item, idx, sorted.length, listNameMap);
            }).join('');

            if (state.editingMemoAsin) {
                const activeInput = grid.querySelector('.fav-memo-input');
                if (activeInput) {
                    activeInput.focus();
                    const len = activeInput.value.length;
                    if (typeof activeInput.setSelectionRange === 'function') {
                        const start = memoSelection ? Math.min(memoSelection.start, len) : len;
                        const end = memoSelection ? Math.min(memoSelection.end, len) : len;
                        activeInput.setSelectionRange(start, end);
                    }
                }
            }
        }

        // ---- モーダル操作 ----

        function openModal(id, trigger, initialFocusEl) {
            const modal = document.getElementById(id);
            if (!modal) return;
            modalTriggerMap.set(id, trigger);
            activeModalId = id;
            modal.classList.add('is-open');
            modal.setAttribute('aria-hidden', 'false');
            (initialFocusEl || Favorites.getFocusableElements(modal)[0])?.focus();
        }

        function closeModal(id) {
            const modal = document.getElementById(id);
            if (!modal || activeModalId !== id) return;
            modal.classList.remove('is-open');
            modal.setAttribute('aria-hidden', 'true');
            activeModalId = null;
            const trigger = modalTriggerMap.get(id);
            modalTriggerMap.delete(id);
            Favorites.restoreModalFocus(trigger, function () {
                if (id === 'fav-bulk-move-modal') return document.getElementById('fav-bulk-toggle');
                if (id === 'fav-backup-modal') {
                    const otherId = trigger?.id === 'fav-empty-backup-btn' ? 'fav-backup-btn' : 'fav-empty-backup-btn';
                    return document.getElementById(otherId);
                }
                return document.getElementById('fav-create-list-btn');
            });
        }

        function openListFormModal(mode, trigger, targetListId) {
            listFormMode = mode;
            listFormTargetId = targetListId || null;
            const titleEl = document.getElementById('fav-list-modal-title');
            const inputEl = document.getElementById('fav-list-name-input');
            const submitEl = document.getElementById('fav-list-modal-submit');
            const errorEl = document.getElementById('fav-list-modal-error');
            if (errorEl) errorEl.textContent = '';

            if (mode === 'rename' && targetListId) {
                const list = Favorites.getLists().find(function (l) { return l.id === targetListId; });
                if (!list) return;
                if (titleEl) titleEl.textContent = 'リスト名を変更';
                if (submitEl) submitEl.textContent = '変更する';
                if (inputEl) inputEl.value = list.name;
            } else {
                if (titleEl) titleEl.textContent = '新しいリストを作成';
                if (submitEl) submitEl.textContent = '作成する';
                if (inputEl) inputEl.value = '';
            }
            openModal('fav-list-modal', trigger, inputEl);
        }

        function openBulkMoveModal(event) {
            const optionsEl = document.getElementById('fav-bulk-move-options');
            const errorEl = document.getElementById('fav-bulk-move-error');
            if (!optionsEl) return;
            if (errorEl) errorEl.textContent = '';
            const lists = Favorites.getLists();
            optionsEl.innerHTML = [
                `<button type="button" class="fav-move-option" data-bulk-move-target="${UNCATEGORIZED_LIST_ID}"><span class="material-symbols-outlined" aria-hidden="true">inbox</span> 未分類へ移動</button>`
            ].concat(lists.map(function (list) {
                return `<button type="button" class="fav-move-option" data-bulk-move-target="${escapeHTML(list.id)}"><span class="material-symbols-outlined" aria-hidden="true">folder</span> ${escapeHTML(list.name)}</button>`;
            })).join('');
            openModal('fav-bulk-move-modal', event.currentTarget);
        }

        function openBackupModal(event) {
            const errorEl = document.getElementById('fav-backup-status');
            if (errorEl) errorEl.textContent = '';
            openModal('fav-backup-modal', event.currentTarget);
        }

        function setBackupStatus(message, isError) {
            const statusEl = document.getElementById('fav-backup-status');
            if (!statusEl) return;
            statusEl.textContent = message;
            statusEl.classList.toggle('is-error', Boolean(isError));
        }

        function selectList(listId) {
            const savedListId = Favorites.setActiveList(listId);
            if (savedListId === null) {
                Favorites.showToast('表示するリストの保存に失敗しました', 'error');
                return false;
            }
            state.activeListId = savedListId;
            return true;
        }

        function clearAllFilters() {
            selectList(DEFAULT_LIST_ID);
            state.parentCategory = '';
            state.discountedOnly = false;
            state.pinnedOnly = false;
            state.query = '';
            const searchInput = document.getElementById('fav-search-input');
            if (searchInput) searchInput.value = '';
            render();
        }

        function handleCompareSelected() {
            if (!globalThis.Compare) return;
            const selected = lastAllItems.filter(function (item) {
                return state.selectedAsins.has(item.asin);
            });
            if (selected.length < 2 || selected.length > 3) return;
            globalThis.Compare.clear();
            selected.forEach(function (item) {
                globalThis.Compare.add({
                    asin: item.asin,
                    title: item.title,
                    url: item.url,
                    affiliateUrl: item.affiliateUrl,
                    image: item.image,
                    price: item.currentPriceStr || item.savedPriceStr,
                    score: item.score,
                    savings: item.savings || (item.diffRate > 0 ? item.diffRate : 0),
                    category: item.category,
                    specs: item.specs
                });
            });
            globalThis.Compare.sync();
            globalThis.Compare.openModal();
        }

        // ---- イベントバインド ----

        function bindToolbarEvents() {
            const sortSel = document.getElementById('fav-sort');
            if (sortSel) {
                sortSel.addEventListener('change', function () {
                    const sortMode = Favorites.setSortMode(sortSel.value);
                    if (sortMode === null) {
                        sortSel.value = state.sortMode;
                        Favorites.showToast('並び順の設定を保存できませんでした', 'error');
                        return;
                    }
                    state.sortMode = sortMode;
                    if (state.sortMode !== 'custom' && state.reorderMode) {
                        state.reorderMode = false;
                    }
                    render();
                });
            }

            const parentSel = document.getElementById('fav-parent-filter');
            if (parentSel) {
                parentSel.addEventListener('change', function () {
                    state.parentCategory = parentSel.value;
                    render();
                });
            }

            const searchInput = document.getElementById('fav-search-input');
            if (searchInput) {
                searchInput.addEventListener('input', function () {
                    state.query = searchInput.value;
                    render();
                });
            }

            const discountToggle = document.getElementById('fav-discount-toggle');
            if (discountToggle) {
                discountToggle.addEventListener('click', function () {
                    state.discountedOnly = !state.discountedOnly;
                    render();
                });
            }

            const discountBadge = document.getElementById('fav-discount-badge');
            if (discountBadge) {
                discountBadge.addEventListener('click', function () {
                    state.discountedOnly = !state.discountedOnly;
                    render();
                });
            }

            const pinnedToggle = document.getElementById('fav-pinned-toggle');
            if (pinnedToggle) {
                pinnedToggle.addEventListener('click', function () {
                    state.pinnedOnly = !state.pinnedOnly;
                    render();
                });
            }

            const reorderToggle = document.getElementById('fav-reorder-toggle');
            if (reorderToggle) {
                reorderToggle.addEventListener('click', function () {
                    if (!state.reorderMode) {
                        const sortMode = Favorites.setSortMode('custom');
                        if (sortMode === null) {
                            Favorites.showToast('並び順の設定を保存できませんでした', 'error');
                            return;
                        }
                        state.sortMode = sortMode;
                        state.bulkMode = false;
                    }
                    state.reorderMode = !state.reorderMode;
                    render();
                });
            }

            const bulkToggle = document.getElementById('fav-bulk-toggle');
            if (bulkToggle) {
                bulkToggle.addEventListener('click', function () {
                    state.bulkMode = !state.bulkMode;
                    if (state.bulkMode) {
                        state.reorderMode = false;
                    } else {
                        state.selectedAsins.clear();
                    }
                    render();
                });
            }

            const createListBtn = document.getElementById('fav-create-list-btn');
            if (createListBtn) {
                createListBtn.addEventListener('click', function (event) { openListFormModal('create', event.currentTarget); });
            }

            const renameListBtn = document.getElementById('fav-rename-list-btn');
            if (renameListBtn) {
                renameListBtn.addEventListener('click', function (event) {
                    if (state.activeListId !== DEFAULT_LIST_ID && state.activeListId !== UNCATEGORIZED_LIST_ID) {
                        openListFormModal('rename', event.currentTarget, state.activeListId);
                    }
                });
            }

            const deleteListBtn = document.getElementById('fav-delete-list-btn');
            if (deleteListBtn) {
                deleteListBtn.addEventListener('click', function () {
                    const list = Favorites.getLists().find(function (l) { return l.id === state.activeListId; });
                    if (!list) return;
                    if (!confirm(`リスト「${list.name}」を削除しますか？\n（中の商品は「すべて／未分類」に残ります）`)) return;
                    if (!Favorites.deleteList(list.id)) {
                        Favorites.showToast('リストを削除できませんでした', 'error');
                        return;
                    }
                    state.activeListId = DEFAULT_LIST_ID;
                    Favorites.showToast(`リスト「${list.name}」を削除しました`, 'remove');
                    render();
                });
            }

            const backupBtn = document.getElementById('fav-backup-btn');
            if (backupBtn) backupBtn.addEventListener('click', openBackupModal);

            const emptyBackupBtn = document.getElementById('fav-empty-backup-btn');
            if (emptyBackupBtn) emptyBackupBtn.addEventListener('click', openBackupModal);

            const filteredResetBtn = document.getElementById('fav-filtered-reset-btn');
            if (filteredResetBtn) filteredResetBtn.addEventListener('click', clearAllFilters);
        }

        function bindBulkBarEvents() {
            const selectAllBtn = document.getElementById('fav-bulk-select-all-btn');
            if (selectAllBtn) {
                selectAllBtn.addEventListener('click', function () {
                    const allSelected = lastVisibleItems.length > 0 && lastVisibleItems.every(function (i) {
                        return state.selectedAsins.has(i.asin);
                    });
                    if (allSelected) {
                        lastVisibleItems.forEach(function (i) { state.selectedAsins.delete(i.asin); });
                    } else {
                        lastVisibleItems.forEach(function (i) { state.selectedAsins.add(i.asin); });
                    }
                    render();
                });
            }

            const moveBtn = document.getElementById('fav-bulk-move-btn');
            if (moveBtn) moveBtn.addEventListener('click', openBulkMoveModal);

            const compareBtn = document.getElementById('fav-bulk-compare-btn');
            if (compareBtn) compareBtn.addEventListener('click', handleCompareSelected);

            const deleteBtn = document.getElementById('fav-bulk-delete-btn');
            if (deleteBtn) {
                deleteBtn.addEventListener('click', function () {
                    const asins = Array.from(state.selectedAsins);
                    if (asins.length === 0) return;
                    if (!confirm(`選択中の${asins.length}件をお気に入りから削除しますか？`)) return;
                    const removed = Favorites.removeItems(asins);
                    if (removed === 0) {
                        Favorites.showToast('削除の保存に失敗しました', 'error');
                        return;
                    }
                    state.selectedAsins.clear();
                    Favorites.showToast(`${removed}件を削除しました`, 'remove');
                    render();
                });
            }
        }

        function bindModalEvents() {
            document.addEventListener('click', function (event) {
                const closeTarget = event.target.closest('[data-fav-modal-close]');
                if (closeTarget) {
                    closeModal(closeTarget.dataset.favModalClose);
                    return;
                }
                if (event.target.classList?.contains('fav-modal-backdrop')) {
                    closeModal(event.target.id);
                    return;
                }
                const moveTarget = event.target.closest('[data-bulk-move-target]');
                if (moveTarget) {
                    const targetListId = moveTarget.dataset.bulkMoveTarget;
                    const asins = Array.from(state.selectedAsins);
                    const moved = Favorites.moveItemsToList(asins, targetListId);
                    if (moved === 0) {
                        const errorEl = document.getElementById('fav-bulk-move-error');
                        if (errorEl) errorEl.textContent = '移動の保存に失敗しました。ブラウザの保存容量を確認してください。';
                        return;
                    }
                    state.selectedAsins.clear();
                    Favorites.showToast(`${moved}件を移動しました`, 'update');
                    render();
                    closeModal('fav-bulk-move-modal');
                }
            });

            document.addEventListener('keydown', function (event) {
                if (!activeModalId) return;
                const modal = document.getElementById(activeModalId);
                if (!modal || !modal.classList.contains('is-open')) {
                    activeModalId = null;
                    return;
                }
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    closeModal(activeModalId);
                    return;
                }
                Favorites.trapModalTab(event, modal);
            }, true);

            const listForm = document.getElementById('fav-list-form');
            if (listForm) {
                listForm.addEventListener('submit', function (event) {
                    event.preventDefault();
                    const inputEl = document.getElementById('fav-list-name-input');
                    const errorEl = document.getElementById('fav-list-modal-error');
                    const res = listFormMode === 'rename'
                        ? Favorites.renameList(listFormTargetId, inputEl?.value || '')
                        : Favorites.createList(inputEl?.value || '');
                    if (!res.ok) {
                        if (errorEl) errorEl.textContent = res.error;
                        return;
                    }
                    if (listFormMode === 'create') {
                        selectList(res.list.id);
                    }
                    closeModal('fav-list-modal');
                    render();
                });
            }

            const exportJsonBtn = document.getElementById('fav-export-json-btn');
            if (exportJsonBtn) {
                exportJsonBtn.addEventListener('click', function () {
                    const json = JSON.stringify(Favorites.exportData(), null, 2);
                    const blob = new Blob([json], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    const dateStr = new Date().toISOString().slice(0, 10);
                    a.href = url;
                    a.download = `amazon-hikaku-favorites-${dateStr}.json`;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    URL.revokeObjectURL(url);
                    setBackupStatus('JSONファイルをダウンロードしました。', false);
                });
            }

            const copyJsonBtn = document.getElementById('fav-copy-json-btn');
            if (copyJsonBtn) {
                copyJsonBtn.addEventListener('click', function () {
                    const json = JSON.stringify(Favorites.exportData(), null, 2);
                    if (navigator.clipboard?.writeText) {
                        navigator.clipboard.writeText(json)
                            .then(function () { setBackupStatus('クリップボードにコピーしました。', false); })
                            .catch(function () { setBackupStatus('コピーに失敗しました。ファイル出力をご利用ください。', true); });
                    } else {
                        const textarea = document.getElementById('fav-import-textarea');
                        if (textarea) textarea.value = json;
                        setBackupStatus('下のテキスト欄にエクスポート内容を出力しました。', false);
                    }
                });
            }

            const importFileInput = document.getElementById('fav-import-file');
            if (importFileInput) {
                importFileInput.addEventListener('change', function () {
                    const file = importFileInput.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = function () {
                        const textarea = document.getElementById('fav-import-textarea');
                        if (textarea) textarea.value = String(reader.result || '');
                        setBackupStatus(`「${file.name}」を読み込みました。「インポートを実行」を押してください。`, false);
                    };
                    reader.readAsText(file);
                });
            }

            const importBtn = document.getElementById('fav-import-run-btn');
            if (importBtn) {
                importBtn.addEventListener('click', function () {
                    const textarea = document.getElementById('fav-import-textarea');
                    const modeRadio = document.querySelector('input[name="fav-import-mode"]:checked');
                    const mode = modeRadio ? modeRadio.value : 'merge';
                    const raw = textarea?.value?.trim() || '';
                    if (!raw) {
                        setBackupStatus('インポートするJSONを貼り付けるか、ファイルを選択してください。', true);
                        return;
                    }
                    if (mode === 'replace' && !confirm('現在のお気に入りとリストをすべて上書きしますか？')) return;
                    const res = Favorites.importData(raw, mode);
                    if (!res.ok) {
                        setBackupStatus(res.error, true);
                        return;
                    }
                    setBackupStatus(`完了: 追加${res.addedCount}件 / 更新${res.updatedCount}件（合計${res.totalCount}件）`, false);
                    render();
                });
            }
        }

        function bindGridAndFilterDelegation() {
            root.addEventListener('click', function (event) {
                const target = event.target;
                if (!(target instanceof Element)) return;

                const tabBtn = target.closest('[data-list-tab]');
                if (tabBtn) {
                    if (!selectList(tabBtn.dataset.listTab)) return;
                    render();
                    return;
                }

                const switchBtn = target.closest('[data-switch-list]');
                if (switchBtn) {
                    if (!selectList(switchBtn.dataset.switchList)) return;
                    render();
                    return;
                }

                const clearChip = target.closest('[data-clear-filter]');
                if (clearChip) {
                    const key = clearChip.dataset.clearFilter;
                    if (key === 'all') {
                        clearAllFilters();
                    } else if (key === 'list') {
                        if (!selectList(DEFAULT_LIST_ID)) return;
                    } else if (key === 'parent') {
                        state.parentCategory = '';
                    } else if (key === 'discount') {
                        state.discountedOnly = false;
                    } else if (key === 'pinned') {
                        state.pinnedOnly = false;
                    } else if (key === 'query') {
                        state.query = '';
                        const searchInput = document.getElementById('fav-search-input');
                        if (searchInput) searchInput.value = '';
                    }
                    render();
                    return;
                }

                const pinBtn = target.closest('[data-pin-asin]');
                if (pinBtn) {
                    if (Favorites.togglePin(pinBtn.dataset.pinAsin) === null) {
                        Favorites.showToast('固定状態の保存に失敗しました', 'error');
                        return;
                    }
                    render();
                    return;
                }

                const assignBtn = target.closest('[data-assign-list-asin]');
                if (assignBtn) {
                    const asin = assignBtn.dataset.assignListAsin;
                    Favorites.openQuickListModal(asin, assignBtn, function () {
                        return Array.from(root.querySelectorAll('[data-assign-list-asin]')).find(function (btn) {
                            return btn.dataset.assignListAsin === asin;
                        }) || document.getElementById('fav-create-list-btn');
                    });
                    return;
                }

                const removeBtn = target.closest('[data-remove-asin]');
                if (removeBtn) {
                    event.preventDefault();
                    const asin = removeBtn.dataset.removeAsin;
                    if (!Favorites.remove(asin)) {
                        Favorites.showToast('削除の保存に失敗しました', 'error');
                        return;
                    }
                    state.selectedAsins.delete(asin);
                    state.memoDrafts.delete(asin);
                    render();
                    return;
                }

                const moveBtn = target.closest('[data-move-asin]');
                if (moveBtn && !moveBtn.disabled) {
                    const movedAsin = moveBtn.dataset.moveAsin;
                    const moveDir = moveBtn.dataset.moveDir;
                    const visibleAsins = lastVisibleItems.map(function (i) { return i.asin; });
                    if (!Favorites.moveItemOrder(movedAsin, moveDir, visibleAsins)) {
                        Favorites.showToast('並び替えの保存に失敗しました', 'error');
                        return;
                    }
                    render();
                    const oppositeDir = moveDir === 'up' ? 'down' : 'up';
                    const sameBtn = Array.from(root.querySelectorAll('[data-move-asin]')).find(function (btn) {
                        return btn.dataset.moveAsin === movedAsin && btn.dataset.moveDir === moveDir && !btn.disabled;
                    });
                    const fallbackBtn = Array.from(root.querySelectorAll('[data-move-asin]')).find(function (btn) {
                        return btn.dataset.moveAsin === movedAsin && btn.dataset.moveDir === oppositeDir && !btn.disabled;
                    });
                    (sameBtn || fallbackBtn)?.focus();
                    return;
                }

                const memoEditBtn = target.closest('[data-memo-edit]');
                if (memoEditBtn) {
                    const asin = memoEditBtn.dataset.memoEdit;
                    state.editingMemoAsin = asin;
                    render();
                    return;
                }

                const memoCancelBtn = target.closest('[data-memo-cancel]');
                if (memoCancelBtn) {
                    if (state.editingMemoAsin) state.memoDrafts.delete(state.editingMemoAsin);
                    state.editingMemoAsin = null;
                    render();
                }
            });

            root.addEventListener('input', function (event) {
                const input = event.target.closest?.('.fav-memo-input');
                if (!input) return;
                const form = input.closest('[data-memo-form]');
                const asin = form?.dataset.memoForm;
                if (asin) state.memoDrafts.set(asin, input.value);
            });

            root.addEventListener('change', function (event) {
                const checkbox = event.target.closest?.('[data-select-asin]');
                if (!checkbox) return;
                const asin = checkbox.dataset.selectAsin;
                if (checkbox.checked) {
                    state.selectedAsins.add(asin);
                } else {
                    state.selectedAsins.delete(asin);
                }
                const card = checkbox.closest('.fav-card');
                if (card) card.classList.toggle('is-selected', checkbox.checked);
                renderBulkBar();
            });

            root.addEventListener('submit', function (event) {
                const form = event.target.closest?.('[data-memo-form]');
                if (!form) return;
                event.preventDefault();
                const asin = form.dataset.memoForm;
                const input = form.querySelector('input[name="memo"]');
                if (!Favorites.setMemo(asin, input?.value || '')) {
                    Favorites.showToast('メモの保存に失敗しました', 'error');
                    return;
                }
                state.memoDrafts.delete(asin);
                state.editingMemoAsin = null;
                render();
            });

            root.addEventListener('keydown', function (event) {
                if (event.key === 'Escape' && state.editingMemoAsin) {
                    state.memoDrafts.delete(state.editingMemoAsin);
                    state.editingMemoAsin = null;
                    render();
                }
            });
        }

        function bindDragAndDrop() {
            const grid = document.getElementById('fav-grid');
            if (!grid) return;

            grid.addEventListener('dragstart', function (event) {
                if (!state.reorderMode) return;
                const card = event.target.closest?.('.fav-card');
                if (!card) return;
                state.draggingAsin = card.dataset.asin;
                card.classList.add('is-dragging');
                if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', state.draggingAsin);
                }
            });

            grid.addEventListener('dragover', function (event) {
                if (!state.reorderMode || !state.draggingAsin) return;
                const card = event.target.closest?.('.fav-card');
                if (!card || card.dataset.asin === state.draggingAsin) return;
                event.preventDefault();
                grid.querySelectorAll('.fav-card.is-drop-target').forEach(function (el) {
                    el.classList.remove('is-drop-target');
                });
                card.classList.add('is-drop-target');
            });

            grid.addEventListener('drop', function (event) {
                if (!state.reorderMode || !state.draggingAsin) return;
                const targetCard = event.target.closest?.('.fav-card');
                if (!targetCard) return;
                event.preventDefault();
                const targetAsin = targetCard.dataset.asin;
                const visibleAsins = lastVisibleItems.map(function (i) { return i.asin; });
                const fromIdx = visibleAsins.indexOf(state.draggingAsin);
                const toIdx = visibleAsins.indexOf(targetAsin);
                if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
                    const [moved] = visibleAsins.splice(fromIdx, 1);
                    visibleAsins.splice(toIdx, 0, moved);
                    if (Favorites.reorderItems(visibleAsins)) {
                        render();
                    } else {
                        Favorites.showToast('並び替えの保存に失敗しました', 'error');
                    }
                }
                state.draggingAsin = null;
            });

            grid.addEventListener('dragend', function () {
                state.draggingAsin = null;
                grid.querySelectorAll('.fav-card').forEach(function (el) {
                    el.classList.remove('is-dragging', 'is-drop-target');
                });
            });
        }

        // ---- 初期化 ----

        bindToolbarEvents();
        bindBulkBarEvents();
        bindModalEvents();
        bindGridAndFilterDelegation();
        bindDragAndDrop();

        globalThis.FavoritesPage = { render: render };

        render();
        fetchLatestIndex().then(function () {
            render();
        });
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initPage);
        } else {
            initPage();
        }
    }

    const FavoritesPageLogic = {
        parsePrice: parsePrice,
        normalizeQuery: normalizeQuery,
        splitKeywords: splitKeywords,
        getItemViewData: getItemViewData,
        filterItems: filterItems,
        sortItems: sortItems,
        collectParentCategories: collectParentCategories,
        summarizeItems: summarizeItems
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = FavoritesPageLogic;
    }
})();
