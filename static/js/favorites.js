/**
 * favorites.js
 * お気に入り機能 — ブラウザ localStorage で永続化する
 * キー: "apa-favorites-v1" (商品配列) / "apa-favorite-meta-v1" (リスト・表示設定)
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'apa-favorites-v1';
    const META_STORAGE_KEY = 'apa-favorite-meta-v1';
    const MAX_FAVORITES = 200;
    const MAX_LISTS = 20;
    const MAX_LIST_NAME_LENGTH = 30;
    const MAX_MEMO_LENGTH = 200;
    const DEFAULT_LIST_ID = 'all';
    const UNCATEGORIZED_LIST_ID = 'uncategorized';
    const DEFAULT_SORT_MODE = 'saved-desc';
    const VALID_SORT_MODES = new Set([
        'saved-desc',
        'saved-asc',
        'custom',
        'discount-desc',
        'discount-rate-desc',
        'score-desc',
        'price-asc',
        'price-desc'
    ]);

    let toastTimer = null;
    let quickModalAsin = null;
    let restoreQuickModalFocus = null;

    // ---- ヘルパー ----

    function parsePriceRaw(str) {
        if (!str) return 0;
        const m = String(str).replace(/,/g, '').match(/\d+/);
        return m ? Number(m[0]) : 0;
    }

    function normalizeListIds(listIds, validIdsSet) {
        if (!Array.isArray(listIds)) return [];
        const unique = [];
        listIds.forEach(function (id) {
            if (typeof id !== 'string') return;
            const trimmed = id.trim();
            if (!trimmed || trimmed === DEFAULT_LIST_ID || trimmed === UNCATEGORIZED_LIST_ID) return;
            if (validIdsSet && !validIdsSet.has(trimmed)) return;
            if (!unique.includes(trimmed)) unique.push(trimmed);
        });
        return unique;
    }

    function normalizeMemo(memo) {
        if (typeof memo !== 'string') return '';
        return memo.trim().slice(0, MAX_MEMO_LENGTH);
    }

    function normalizeOrder(order, fallbackIndex) {
        return (typeof order === 'number' && Number.isFinite(order)) ? order : fallbackIndex;
    }

    function defaultMeta() {
        return {
            version: 1,
            lists: [],
            activeListId: DEFAULT_LIST_ID,
            sortMode: DEFAULT_SORT_MODE
        };
    }

    function generateListId() {
        return `list_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }

    function normalizeListEntry(entry) {
        if (!entry || typeof entry !== 'object') return null;
        const id = typeof entry.id === 'string' ? entry.id.trim() : '';
        const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, MAX_LIST_NAME_LENGTH) : '';
        if (!id || !name || id === DEFAULT_LIST_ID || id === UNCATEGORIZED_LIST_ID) return null;
        return {
            id: id,
            name: name,
            createdAt: Number(entry.createdAt) || Date.now()
        };
    }

    function getValidListIdSet(meta) {
        const set = new Set();
        const currentMeta = meta || loadMeta();
        currentMeta.lists.forEach(function (l) { set.add(l.id); });
        return set;
    }

    function sanitizeSafeUrl(rawUrl, allowRelative) {
        if (typeof rawUrl !== 'string') return '';
        const trimmed = rawUrl.trim();
        if (!trimmed) return '';
        if (allowRelative && /^\/(?!\/)/.test(trimmed)) {
            return trimmed;
        }
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                return trimmed;
            }
            return '';
        } catch {
            return '';
        }
    }

    function getFocusableElements(container) {
        const selectors = 'a[href], button, input, select, textarea, [tabindex]';
        return Array.from(container.querySelectorAll(selectors)).filter(function (el) {
            return el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0 &&
                !el.closest('[aria-hidden="true"], [inert]');
        });
    }

    function trapModalTab(event, modal) {
        if (event.key !== 'Tab') return;
        const focusable = getFocusableElements(modal);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (!focusable.includes(active) || active === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
        }
    }

    function restoreModalFocus(trigger, fallback) {
        trigger?.focus?.();
        if (document.activeElement !== trigger) fallback?.()?.focus();
    }

    function sanitizeItem(raw, fallbackIndex, validIdsSet) {
        if (!raw || typeof raw !== 'object' || typeof raw.asin !== 'string') return null;
        const asin = raw.asin.trim();
        if (!asin) return null;
        const priceStr = typeof raw.price === 'string' ? raw.price.trim() : '';
        const savedPriceStr = typeof raw.savedPrice === 'string' ? raw.savedPrice.trim() : priceStr;
        const savedPriceRaw = (typeof raw.savedPriceRaw === 'number' && raw.savedPriceRaw > 0)
            ? raw.savedPriceRaw
            : parsePriceRaw(savedPriceStr);
        const item = {
            asin: asin,
            title: typeof raw.title === 'string' ? raw.title.trim() : '',
            url: sanitizeSafeUrl(raw.url, true),
            affiliateUrl: sanitizeSafeUrl(raw.affiliateUrl, false),
            image: sanitizeSafeUrl(raw.image, true),
            price: priceStr,
            savedPrice: savedPriceStr,
            savedPriceRaw: savedPriceRaw,
            score: Number(raw.score) || 0,
            category: typeof raw.category === 'string' ? raw.category.trim() : '',
            savedAt: Number(raw.savedAt) || Date.now()
        };
        if (typeof raw.categoryParent === 'string' && raw.categoryParent.trim()) {
            item.categoryParent = raw.categoryParent.trim();
        }
        if (raw.isFurusato) item.isFurusato = true;
        const listIds = normalizeListIds(raw.listIds, validIdsSet);
        if (listIds.length > 0) item.listIds = listIds;
        if (raw.pinned === true) item.pinned = true;
        if (typeof raw.order === 'number' && Number.isFinite(raw.order)) {
            item.order = raw.order;
        } else if (typeof fallbackIndex === 'number') {
            item.order = fallbackIndex;
        }
        const memo = normalizeMemo(raw.memo);
        if (memo) item.memo = memo;
        return item;
    }

    // ---- メタデータ操作 ----

    function loadMeta() {
        try {
            const raw = globalThis.localStorage.getItem(META_STORAGE_KEY);
            if (!raw) return defaultMeta();
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return defaultMeta();
            const lists = [];
            const seenIds = new Set();
            const seenNames = new Set();
            if (Array.isArray(parsed.lists)) {
                parsed.lists.forEach(function (entry) {
                    if (lists.length >= MAX_LISTS) return;
                    const normalized = normalizeListEntry(entry);
                    if (!normalized || seenIds.has(normalized.id) || seenNames.has(normalized.name)) return;
                    seenIds.add(normalized.id);
                    seenNames.add(normalized.name);
                    lists.push(normalized);
                });
            }
            const activeRaw = typeof parsed.activeListId === 'string' ? parsed.activeListId : DEFAULT_LIST_ID;
            const activeListId = (activeRaw === DEFAULT_LIST_ID || activeRaw === UNCATEGORIZED_LIST_ID || seenIds.has(activeRaw))
                ? activeRaw
                : DEFAULT_LIST_ID;
            const sortMode = VALID_SORT_MODES.has(parsed.sortMode) ? parsed.sortMode : DEFAULT_SORT_MODE;
            return {
                version: 1,
                lists: lists,
                activeListId: activeListId,
                sortMode: sortMode
            };
        } catch {
            return defaultMeta();
        }
    }

    function saveMeta(meta) {
        try {
            const safeMeta = meta || defaultMeta();
            globalThis.localStorage.setItem(META_STORAGE_KEY, JSON.stringify({
                version: 1,
                lists: Array.isArray(safeMeta.lists) ? safeMeta.lists.slice(0, MAX_LISTS) : [],
                activeListId: safeMeta.activeListId || DEFAULT_LIST_ID,
                sortMode: VALID_SORT_MODES.has(safeMeta.sortMode) ? safeMeta.sortMode : DEFAULT_SORT_MODE
            }));
            return true;
        } catch {
            return false;
        }
    }

    // ---- 商品データ操作 ----

    function loadFavorites() {
        try {
            const raw = globalThis.localStorage.getItem(STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            return parsed.filter(function (item) {
                return item && typeof item === 'object' && typeof item.asin === 'string';
            });
        } catch {
            return [];
        }
    }

    function saveFavorites(list) {
        try {
            const safeList = Array.isArray(list) ? list.slice(0, MAX_FAVORITES) : [];
            globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(safeList));
            return true;
        } catch {
            // quota / security エラーは無視
            return false;
        }
    }

    function saveItemsAndMeta(items, meta) {
        if (!items) return saveMeta(meta) ? null : 'meta';

        let previous;
        try {
            previous = globalThis.localStorage.getItem(STORAGE_KEY);
        } catch {
            return 'items';
        }
        if (!saveFavorites(items)) return 'items';
        if (saveMeta(meta)) return null;

        // A failed setItem leaves its key unchanged. Restore only the key that was written.
        try {
            if (previous === null) globalThis.localStorage.removeItem(STORAGE_KEY);
            else globalThis.localStorage.setItem(STORAGE_KEY, previous);
            return 'meta';
        } catch {
            return 'rollback';
        }
    }

    function isFavorite(asin) {
        if (!asin) return false;
        return loadFavorites().some(function (item) { return item.asin === asin; });
    }

    function dispatchFavoritesUpdatedEvent(action, asin, item) {
        if (typeof document === 'undefined') return;
        const count = loadFavorites().length;
        try {
            const event = new CustomEvent('favoritesUpdated', {
                detail: {
                    action: action,
                    asin: asin || null,
                    item: item || null,
                    count: count
                }
            });
            document.dispatchEvent(event);
        } catch {
            // イベント作成失敗時は無視
        }
    }

    function getNextOrder(list) {
        if (list.length === 0) return 0;
        let maxOrder = -1;
        list.forEach(function (item, index) {
            const order = normalizeOrder(item.order, index);
            if (order > maxOrder) maxOrder = order;
        });
        return maxOrder + 1;
    }

    function addFavorite(data) {
        const asin = (data?.asin || '').trim();
        if (!asin) return false;
        const list = loadFavorites();
        if (list.some(function (item) { return item.asin === asin; })) return false;
        const priceStr = (data.price || '').trim();
        const newItem = {
            asin: asin,
            title: (data.title || '').trim(),
            url: sanitizeSafeUrl(data.url, true),
            affiliateUrl: sanitizeSafeUrl(data.affiliateUrl, false),
            image: sanitizeSafeUrl(data.image, true),
            price: priceStr,
            savedPrice: priceStr,
            savedPriceRaw: parsePriceRaw(priceStr),
            score: Number(data.score) || 0,
            category: (data.category || '').trim(),
            savedAt: Date.now(),
            order: getNextOrder(list)
        };
        if (data.isFurusato) newItem.isFurusato = true;
        list.push(newItem);
        if (!saveFavorites(list)) return false;
        if (globalThis.ApaAnalytics && typeof globalThis.ApaAnalytics.trackFavoriteAdd === 'function') {
            globalThis.ApaAnalytics.trackFavoriteAdd(data);
        }
        dispatchFavoritesUpdatedEvent('add', asin, newItem);
        return true;
    }

    function removeFavorite(asin) {
        if (!asin) return false;
        const list = loadFavorites();
        const next = list.filter(function (item) { return item.asin !== asin; });
        if (next.length === list.length) return false;
        if (!saveFavorites(next)) return false;
        dispatchFavoritesUpdatedEvent('remove', asin, null);
        return true;
    }

    function removeItems(asins) {
        if (!Array.isArray(asins) || asins.length === 0) return 0;
        const removeSet = new Set(asins);
        const list = loadFavorites();
        const next = list.filter(function (item) { return !removeSet.has(item.asin); });
        const removed = list.length - next.length;
        if (removed > 0) {
            if (!saveFavorites(next)) return 0;
            dispatchFavoritesUpdatedEvent('bulk-remove', null, null);
        }
        return removed;
    }

    function clearFavorites() {
        try {
            globalThis.localStorage.removeItem(STORAGE_KEY);
            dispatchFavoritesUpdatedEvent('clear', null, null);
            return true;
        } catch {
            return false;
        }
    }

    // ---- カスタムリスト CRUD ----

    function getLists() {
        return loadMeta().lists;
    }

    function createList(name) {
        const trimmed = String(name || '').trim().slice(0, MAX_LIST_NAME_LENGTH);
        if (!trimmed) return { ok: false, error: 'リスト名を入力してください。' };
        const meta = loadMeta();
        if (meta.lists.length >= MAX_LISTS) {
            return { ok: false, error: `リストは最大${MAX_LISTS}件まで作成できます。` };
        }
        if (meta.lists.some(function (l) { return l.name === trimmed; })) {
            return { ok: false, error: '同じ名前のリストが既に存在します。' };
        }
        const created = {
            id: generateListId(),
            name: trimmed,
            createdAt: Date.now()
        };
        meta.lists.push(created);
        if (!saveMeta(meta)) {
            return { ok: false, error: '保存に失敗しました。ブラウザの保存容量を確認してください。' };
        }
        dispatchFavoritesUpdatedEvent('lists-update', null, created);
        return { ok: true, list: created };
    }

    function renameList(listId, newName) {
        const trimmed = String(newName || '').trim().slice(0, MAX_LIST_NAME_LENGTH);
        if (!trimmed) return { ok: false, error: 'リスト名を入力してください。' };
        const meta = loadMeta();
        const target = meta.lists.find(function (l) { return l.id === listId; });
        if (!target) return { ok: false, error: 'リストが見つかりません。' };
        if (meta.lists.some(function (l) { return l.id !== listId && l.name === trimmed; })) {
            return { ok: false, error: '同じ名前のリストが既に存在します。' };
        }
        target.name = trimmed;
        if (!saveMeta(meta)) {
            return { ok: false, error: '保存に失敗しました。ブラウザの保存容量を確認してください。' };
        }
        dispatchFavoritesUpdatedEvent('lists-update', null, target);
        return { ok: true, list: target };
    }

    function deleteList(listId) {
        const meta = loadMeta();
        const nextLists = meta.lists.filter(function (l) { return l.id !== listId; });
        if (nextLists.length === meta.lists.length) return false;
        meta.lists = nextLists;
        if (meta.activeListId === listId) {
            meta.activeListId = DEFAULT_LIST_ID;
        }

        // アイテム自体は削除せず、該当 listId のみ取り除く（2キー更新のためロールバック対応）
        const items = loadFavorites();
        let changed = false;
        items.forEach(function (item) {
            if (!Array.isArray(item.listIds)) return;
            const filtered = item.listIds.filter(function (id) { return id !== listId; });
            if (filtered.length !== item.listIds.length) {
                changed = true;
                if (filtered.length > 0) {
                    item.listIds = filtered;
                } else {
                    delete item.listIds;
                }
            }
        });
        if (saveItemsAndMeta(changed ? items : null, meta)) return false;
        dispatchFavoritesUpdatedEvent('lists-update', null, null);
        return true;
    }

    function setActiveList(listId) {
        const meta = loadMeta();
        const validIds = getValidListIdSet(meta);
        const nextId = (listId === DEFAULT_LIST_ID || listId === UNCATEGORIZED_LIST_ID || validIds.has(listId))
            ? listId
            : DEFAULT_LIST_ID;
        meta.activeListId = nextId;
        return saveMeta(meta) ? nextId : null;
    }

    function setSortMode(sortMode) {
        const meta = loadMeta();
        const nextMode = VALID_SORT_MODES.has(sortMode) ? sortMode : DEFAULT_SORT_MODE;
        meta.sortMode = nextMode;
        return saveMeta(meta) ? nextMode : null;
    }

    // ---- アイテム属性（リスト所属・ピン留め・メモ・順序） ----

    function setItemLists(asin, listIds) {
        if (!asin) return false;
        const validIds = getValidListIdSet();
        const normalized = normalizeListIds(listIds, validIds);
        const list = loadFavorites();
        const item = list.find(function (i) { return i.asin === asin; });
        if (!item) return false;
        if (normalized.length > 0) {
            item.listIds = normalized;
        } else {
            delete item.listIds;
        }
        if (!saveFavorites(list)) return false;
        dispatchFavoritesUpdatedEvent('item-update', asin, item);
        return true;
    }

    function toggleItemList(asin, listId) {
        if (!asin || !listId) return false;
        const validIds = getValidListIdSet();
        if (!validIds.has(listId)) return false;
        const list = loadFavorites();
        const item = list.find(function (i) { return i.asin === asin; });
        if (!item) return false;
        const current = normalizeListIds(item.listIds, validIds);
        const idx = current.indexOf(listId);
        if (idx >= 0) {
            current.splice(idx, 1);
        } else {
            current.push(listId);
        }
        if (current.length > 0) {
            item.listIds = current;
        } else {
            delete item.listIds;
        }
        if (!saveFavorites(list)) return false;
        dispatchFavoritesUpdatedEvent('item-update', asin, item);
        return true;
    }

    function moveItemsToList(asins, targetListId) {
        if (!Array.isArray(asins) || asins.length === 0) return 0;
        const validIds = getValidListIdSet();
        const isUncategorized = targetListId === UNCATEGORIZED_LIST_ID || targetListId === DEFAULT_LIST_ID || !targetListId;
        if (!isUncategorized && !validIds.has(targetListId)) return 0;
        const targetSet = new Set(asins);
        const list = loadFavorites();
        let updated = 0;
        list.forEach(function (item) {
            if (!targetSet.has(item.asin)) return;
            if (isUncategorized) {
                delete item.listIds;
            } else {
                item.listIds = [targetListId];
            }
            updated += 1;
        });
        if (updated > 0) {
            if (!saveFavorites(list)) return 0;
            dispatchFavoritesUpdatedEvent('bulk-move', null, null);
        }
        return updated;
    }

    function addItemsToList(asins, listId) {
        if (!Array.isArray(asins) || asins.length === 0 || !listId) return 0;
        const validIds = getValidListIdSet();
        if (!validIds.has(listId)) return 0;
        const targetSet = new Set(asins);
        const list = loadFavorites();
        let updated = 0;
        list.forEach(function (item) {
            if (!targetSet.has(item.asin)) return;
            const current = normalizeListIds(item.listIds, validIds);
            if (!current.includes(listId)) {
                current.push(listId);
                item.listIds = current;
                updated += 1;
            }
        });
        if (updated > 0) {
            if (!saveFavorites(list)) return 0;
            dispatchFavoritesUpdatedEvent('bulk-move', null, null);
        }
        return updated;
    }

    function togglePin(asin) {
        if (!asin) return null;
        const list = loadFavorites();
        const item = list.find(function (i) { return i.asin === asin; });
        if (!item) return null;
        const nextPinned = !item.pinned;
        if (nextPinned) {
            item.pinned = true;
        } else {
            delete item.pinned;
        }
        if (!saveFavorites(list)) return null;
        dispatchFavoritesUpdatedEvent('item-update', asin, item);
        return nextPinned;
    }

    function setMemo(asin, memo) {
        if (!asin) return false;
        const list = loadFavorites();
        const item = list.find(function (i) { return i.asin === asin; });
        if (!item) return false;
        const normalized = normalizeMemo(memo);
        if (normalized) {
            item.memo = normalized;
        } else {
            delete item.memo;
        }
        if (!saveFavorites(list)) return false;
        dispatchFavoritesUpdatedEvent('item-update', asin, item);
        return true;
    }

    /**
     * 指定された ASIN 順序に従って order を再割り当てする。
     * 部分集合が渡された場合、その集合が元々占めていた順序スロットを再配分するため、
     * フィルタ外の商品の相対順序を破壊しない。
     */
    function reorderItems(orderedAsins) {
        if (!Array.isArray(orderedAsins) || orderedAsins.length === 0) return false;
        const list = loadFavorites();
        if (list.length === 0) return false;

        // まず全アイテムに一意な整数 order を振る
        const indexed = list.map(function (item, idx) {
            return { item: item, order: normalizeOrder(item.order, idx), idx: idx };
        });
        indexed.sort(function (a, b) {
            if (a.order !== b.order) return a.order - b.order;
            return a.idx - b.idx;
        });
        indexed.forEach(function (entry, slot) {
            entry.item.order = slot;
        });

        const subsetSet = new Set(orderedAsins);
        const byAsin = new Map();
        const slots = [];
        indexed.forEach(function (entry) {
            if (subsetSet.has(entry.item.asin)) {
                byAsin.set(entry.item.asin, entry.item);
                slots.push(entry.item.order);
            }
        });

        const validOrdered = orderedAsins.filter(function (asin) { return byAsin.has(asin); });
        if (validOrdered.length !== slots.length) return false;

        validOrdered.forEach(function (asin, i) {
            byAsin.get(asin).order = slots[i];
        });
        if (!saveFavorites(list)) return false;
        dispatchFavoritesUpdatedEvent('reorder', null, null);
        return true;
    }

    function moveItemOrder(asin, direction, visibleAsins) {
        if (!asin || (direction !== 'up' && direction !== 'down')) return false;
        const list = loadFavorites();
        const baseOrder = Array.isArray(visibleAsins) && visibleAsins.length > 0
            ? visibleAsins.slice()
            : list
                .map(function (item, idx) { return { asin: item.asin, order: normalizeOrder(item.order, idx), idx: idx }; })
                .sort(function (a, b) { return a.order !== b.order ? a.order - b.order : a.idx - b.idx; })
                .map(function (entry) { return entry.asin; });
        const idx = baseOrder.indexOf(asin);
        if (idx < 0) return false;
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= baseOrder.length) return false;
        const tmp = baseOrder[idx];
        baseOrder[idx] = baseOrder[swapIdx];
        baseOrder[swapIdx] = tmp;
        return reorderItems(baseOrder);
    }

    // ---- エクスポート / インポート ----

    function exportData() {
        return {
            version: 1,
            exportedAt: new Date().toISOString(),
            meta: loadMeta(),
            items: loadFavorites()
        };
    }

    function parseImportPayload(payload) {
        let obj = payload;
        if (typeof payload === 'string') {
            obj = JSON.parse(payload);
        }
        // 旧形式の配列そのものも受け入れる
        if (Array.isArray(obj)) {
            return { lists: [], items: obj, sortMode: DEFAULT_SORT_MODE };
        }
        if (!obj || typeof obj !== 'object' || !Array.isArray(obj.items)) {
            return null;
        }
        const metaObj = (obj.meta && typeof obj.meta === 'object') ? obj.meta : {};
        return {
            lists: Array.isArray(metaObj.lists) ? metaObj.lists : [],
            items: obj.items,
            sortMode: VALID_SORT_MODES.has(metaObj.sortMode) ? metaObj.sortMode : DEFAULT_SORT_MODE
        };
    }

    function mergeImportLists(existingLists, incomingLists) {
        const mergedLists = existingLists.slice();
        const idMap = new Map();
        const nameToId = new Map();
        mergedLists.forEach(function (l) { nameToId.set(l.name, l.id); });

        incomingLists.forEach(function (rawList) {
            const normalized = normalizeListEntry(rawList);
            if (!normalized) return;
            if (nameToId.has(normalized.name)) {
                idMap.set(normalized.id, nameToId.get(normalized.name));
                return;
            }
            if (mergedLists.length >= MAX_LISTS) return;
            const existsId = mergedLists.some(function (l) { return l.id === normalized.id; });
            const nextId = existsId ? generateListId() : normalized.id;
            const added = { id: nextId, name: normalized.name, createdAt: normalized.createdAt };
            mergedLists.push(added);
            nameToId.set(added.name, added.id);
            idMap.set(normalized.id, added.id);
        });

        return { lists: mergedLists, idMap: idMap };
    }

    function importData(payload, mode) {
        const importMode = mode === 'replace' ? 'replace' : 'merge';
        let parsed;
        try {
            parsed = parseImportPayload(payload);
        } catch {
            return { ok: false, error: 'JSONの形式が正しくありません。' };
        }
        if (!parsed) {
            return { ok: false, error: '有効なお気に入りデータ（items配列）が見つかりません。' };
        }

        const currentMeta = loadMeta();
        const listResult = importMode === 'replace'
            ? mergeImportLists([], parsed.lists)
            : mergeImportLists(currentMeta.lists, parsed.lists);

        const validIds = new Set(listResult.lists.map(function (l) { return l.id; }));
        const mappedItems = [];
        parsed.items.forEach(function (rawItem, idx) {
            if (!rawItem || typeof rawItem !== 'object') return;
            const remapped = Object.assign({}, rawItem);
            if (Array.isArray(rawItem.listIds)) {
                remapped.listIds = rawItem.listIds.map(function (id) {
                    return listResult.idMap.get(id) || id;
                });
            }
            const clean = sanitizeItem(remapped, idx, validIds);
            if (clean) mappedItems.push(clean);
        });

        let finalItems;
        let addedCount = 0;
        let updatedCount = 0;

        if (importMode === 'replace') {
            const seen = new Set();
            finalItems = [];
            mappedItems.forEach(function (item) {
                if (seen.has(item.asin) || finalItems.length >= MAX_FAVORITES) return;
                seen.add(item.asin);
                finalItems.push(item);
            });
            addedCount = finalItems.length;
        } else {
            finalItems = loadFavorites().slice();
            const byAsin = new Map();
            finalItems.forEach(function (item, idx) {
                byAsin.set(item.asin, idx);
            });
            let nextOrder = getNextOrder(finalItems);
            mappedItems.forEach(function (incoming) {
                if (byAsin.has(incoming.asin)) {
                    const existing = finalItems[byAsin.get(incoming.asin)];
                    const mergedListIds = normalizeListIds(
                        (existing.listIds || []).concat(incoming.listIds || []),
                        validIds
                    );
                    if (mergedListIds.length > 0) existing.listIds = mergedListIds;
                    if (incoming.pinned) existing.pinned = true;
                    if (!existing.memo && incoming.memo) existing.memo = incoming.memo;
                    updatedCount += 1;
                } else if (finalItems.length < MAX_FAVORITES) {
                    incoming.order = nextOrder;
                    nextOrder += 1;
                    byAsin.set(incoming.asin, finalItems.length);
                    finalItems.push(incoming);
                    addedCount += 1;
                }
            });
        }

        const nextMeta = {
            version: 1,
            lists: listResult.lists,
            activeListId: importMode === 'replace' ? DEFAULT_LIST_ID : currentMeta.activeListId,
            sortMode: importMode === 'replace' ? parsed.sortMode : currentMeta.sortMode
        };
        if (nextMeta.activeListId !== DEFAULT_LIST_ID &&
            nextMeta.activeListId !== UNCATEGORIZED_LIST_ID &&
            !validIds.has(nextMeta.activeListId)) {
            nextMeta.activeListId = DEFAULT_LIST_ID;
        }

        const failure = saveItemsAndMeta(finalItems, nextMeta);
        if (failure === 'items') {
            return { ok: false, error: 'お気に入り商品の保存に失敗しました。ブラウザの保存容量を確認してください。' };
        }
        if (failure === 'meta') {
            return { ok: false, error: 'リスト設定の保存に失敗しました。元の状態に戻しました。' };
        }
        if (failure === 'rollback') {
            return { ok: false, error: 'リスト設定の保存に失敗し、元の状態にも戻せませんでした。' };
        }
        dispatchFavoritesUpdatedEvent('import', null, null);
        return {
            ok: true,
            mode: importMode,
            addedCount: addedCount,
            updatedCount: updatedCount,
            totalCount: finalItems.length,
            listCount: nextMeta.lists.length
        };
    }

    // ---- 共通クイックリスト割り当てモーダル ----

    function closeQuickListModal() {
        if (typeof document === 'undefined') return;
        const modal = document.getElementById('fav-quick-list-modal');
        if (modal) {
            modal.classList.remove('is-open');
            modal.setAttribute('aria-hidden', 'true');
        }
        quickModalAsin = null;
        const restore = restoreQuickModalFocus;
        restoreQuickModalFocus = null;
        restore?.();
        const toast = document.activeElement?.closest('.favorite-toast.is-visible');
        if (toast) scheduleToastDismissal(toast);
    }

    function renderQuickListModalContent(modal) {
        const listContainer = modal.querySelector('[data-fav-quick-lists]');
        const titleEl = modal.querySelector('[data-fav-quick-title]');
        const errorEl = modal.querySelector('[data-fav-quick-error]');
        if (!listContainer || !quickModalAsin) return;

        const item = loadFavorites().find(function (i) { return i.asin === quickModalAsin; });
        if (!item) {
            closeQuickListModal();
            return;
        }
        if (titleEl) {
            titleEl.textContent = item.title || 'リストに追加';
        }
        if (errorEl) errorEl.textContent = '';

        const lists = getLists();
        const assigned = new Set(Array.isArray(item.listIds) ? item.listIds : []);
        listContainer.textContent = '';

        if (lists.length === 0) {
            const emptyMsg = document.createElement('p');
            emptyMsg.className = 'fav-quick-empty';
            emptyMsg.textContent = 'まだリストがありません。下の入力欄から作成できます。';
            listContainer.appendChild(emptyMsg);
            return;
        }

        lists.forEach(function (list) {
            const label = document.createElement('label');
            label.className = 'fav-quick-option';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = assigned.has(list.id);
            checkbox.addEventListener('change', function () {
                const ok = toggleItemList(quickModalAsin, list.id);
                if (!ok) {
                    checkbox.checked = !checkbox.checked;
                    if (errorEl) errorEl.textContent = '保存に失敗しました。ブラウザの保存容量を確認してください。';
                    return;
                }
                if (errorEl) errorEl.textContent = '';
                if (globalThis.FavoritesPage) globalThis.FavoritesPage.render();
            });
            const nameSpan = document.createElement('span');
            nameSpan.textContent = list.name;
            label.appendChild(checkbox);
            label.appendChild(nameSpan);
            listContainer.appendChild(label);
        });
    }

    function ensureQuickListModal() {
        let modal = document.getElementById('fav-quick-list-modal');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'fav-quick-list-modal';
        modal.className = 'fav-quick-modal-backdrop';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-hidden', 'true');
        modal.setAttribute('aria-label', 'リストに追加');

        const dialog = document.createElement('div');
        dialog.className = 'fav-quick-modal';

        const header = document.createElement('div');
        header.className = 'fav-quick-modal-header';
        const heading = document.createElement('h3');
        heading.className = 'fav-quick-modal-heading';
        heading.textContent = 'リストに追加';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'fav-quick-modal-close';
        closeBtn.setAttribute('aria-label', '閉じる');
        closeBtn.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">close</span>';
        closeBtn.addEventListener('click', closeQuickListModal);
        header.appendChild(heading);
        header.appendChild(closeBtn);

        const titleEl = document.createElement('p');
        titleEl.className = 'fav-quick-product-title';
        titleEl.setAttribute('data-fav-quick-title', '1');

        const listContainer = document.createElement('div');
        listContainer.className = 'fav-quick-list-options';
        listContainer.setAttribute('data-fav-quick-lists', '1');

        const form = document.createElement('form');
        form.className = 'fav-quick-create-form';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'fav-quick-input';
        input.maxLength = MAX_LIST_NAME_LENGTH;
        input.placeholder = '新しいリスト名（例: 今月買う）';
        input.setAttribute('aria-label', '新しいリスト名');
        const submitBtn = document.createElement('button');
        submitBtn.type = 'submit';
        submitBtn.className = 'fav-quick-create-btn';
        submitBtn.textContent = '作成して追加';
        form.appendChild(input);
        form.appendChild(submitBtn);

        const errorEl = document.createElement('p');
        errorEl.className = 'fav-quick-error';
        errorEl.setAttribute('data-fav-quick-error', '1');
        errorEl.setAttribute('role', 'alert');

        form.addEventListener('submit', function (event) {
            event.preventDefault();
            const res = createList(input.value);
            if (!res.ok) {
                errorEl.textContent = res.error;
                return;
            }
            if (quickModalAsin && !toggleItemList(quickModalAsin, res.list.id)) {
                renderQuickListModalContent(modal);
                errorEl.textContent = 'リストは作成しましたが、商品への割り当て保存に失敗しました。';
                return;
            }
            input.value = '';
            errorEl.textContent = '';
            renderQuickListModalContent(modal);
            if (globalThis.FavoritesPage) globalThis.FavoritesPage.render();
        });

        const footer = document.createElement('div');
        footer.className = 'fav-quick-modal-footer';
        const doneBtn = document.createElement('button');
        doneBtn.type = 'button';
        doneBtn.className = 'fav-quick-done-btn';
        doneBtn.textContent = '完了';
        doneBtn.addEventListener('click', closeQuickListModal);
        footer.appendChild(doneBtn);

        dialog.appendChild(header);
        dialog.appendChild(titleEl);
        dialog.appendChild(listContainer);
        dialog.appendChild(form);
        dialog.appendChild(errorEl);
        dialog.appendChild(footer);
        modal.appendChild(dialog);

        modal.addEventListener('click', function (event) {
            if (event.target === modal) closeQuickListModal();
        });
        document.body.appendChild(modal);
        return modal;
    }

    function openQuickListModal(asin, trigger, fallback) {
        if (typeof document === 'undefined' || !asin || !isFavorite(asin)) return;
        trigger = trigger || document.activeElement;
        const modal = ensureQuickListModal();
        if (!modal.classList.contains('is-open')) {
            restoreQuickModalFocus = function () { restoreModalFocus(trigger, fallback); };
        }
        quickModalAsin = asin;
        renderQuickListModalContent(modal);
        modal.classList.add('is-open');
        modal.setAttribute('aria-hidden', 'false');
        getFocusableElements(modal)[0]?.focus();
    }

    // ---- UI 更新 & トースト表示 ----

    function scheduleToastDismissal(toast) {
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toast.classList.remove('is-visible');
            toast.inert = true;
            toastTimer = null;
        }, 4500);
    }

    /** トースト通知を表示する */
    function showToast(message, actionType, options) {
        if (typeof document === 'undefined') return;
        let toast = document.getElementById('favorite-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'favorite-toast';
            toast.className = 'favorite-toast';
            toast.setAttribute('role', 'status');
            toast.setAttribute('aria-live', 'polite');
            document.body.appendChild(toast);
        }

        toast.textContent = '';

        const iconSpan = document.createElement('span');
        iconSpan.className = 'favorite-toast-icon material-symbols-outlined';
        iconSpan.setAttribute('aria-hidden', 'true');
        iconSpan.textContent = actionType === 'add' ? 'favorite' : 'favorite_border';
        toast.appendChild(iconSpan);

        const msgSpan = document.createElement('span');
        msgSpan.className = 'favorite-toast-msg';
        msgSpan.textContent = message;
        toast.appendChild(msgSpan);

        if (actionType === 'add') {
            if (options?.asin) {
                const listBtn = document.createElement('button');
                listBtn.type = 'button';
                listBtn.className = 'favorite-toast-action';
                listBtn.textContent = 'リスト分け';
                listBtn.addEventListener('click', function () {
                    if (!isFavorite(options.asin)) return;
                    clearTimeout(toastTimer);
                    openQuickListModal(options.asin, listBtn, function () {
                        if (options.trigger?.isConnected) return options.trigger;
                        return Array.from(document.querySelectorAll('[data-favorite-btn]')).find(function (btn) {
                            return btn.dataset.asin === options.asin && btn.getClientRects().length > 0;
                        }) || document.getElementById('favorites-nav-btn');
                    });
                });
                toast.appendChild(listBtn);
            }
            const favNavBtn = document.getElementById('favorites-nav-btn');
            const favUrl = favNavBtn ? favNavBtn.getAttribute('href') : '/favorites/';
            const link = document.createElement('a');
            link.href = favUrl;
            link.className = 'favorite-toast-link';
            link.textContent = 'リストを見る →';
            toast.appendChild(link);
        }

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'favorite-toast-close';
        closeBtn.setAttribute('aria-label', '通知を閉じる');
        const closeIcon = document.createElement('span');
        closeIcon.className = 'material-symbols-outlined';
        closeIcon.setAttribute('aria-hidden', 'true');
        closeIcon.style.fontSize = '1.1rem';
        closeIcon.style.lineHeight = '1';
        closeIcon.textContent = 'close';
        closeBtn.appendChild(closeIcon);
        closeBtn.addEventListener('click', function () {
            toast.classList.remove('is-visible');
            toast.inert = true;
            if (toastTimer) {
                clearTimeout(toastTimer);
                toastTimer = null;
            }
        });
        toast.appendChild(closeBtn);

        toast.inert = false;
        toast.classList.add('is-visible');
        scheduleToastDismissal(toast);
    }

    /** ヘッダーおよびドロワーのバッジ件数を更新する */
    function updateBadge(animate) {
        if (typeof document === 'undefined') return;
        const badges = document.querySelectorAll('.favorites-badge');
        if (!badges.length) return;
        const count = loadFavorites().length;
        const text = count > 0 ? String(count > 99 ? '99+' : count) : '';

        badges.forEach(function (badge) {
            badge.textContent = text;
            badge.style.display = count > 0 ? 'inline-flex' : 'none';
            if (animate) {
                badge.classList.remove('fav-badge-pop');
                void badge.offsetWidth;
                badge.classList.add('fav-badge-pop');
                setTimeout(function () {
                    badge.classList.remove('fav-badge-pop');
                }, 400);
            }
        });
    }

    /** ページ上のすべてのお気に入りボタンの表示を同期する */
    function syncAllButtons() {
        if (typeof document === 'undefined') return;
        const buttons = document.querySelectorAll('[data-favorite-btn]');
        buttons.forEach(function (btn) {
            const asin = btn.dataset.asin;
            if (!asin) return;
            const active = isFavorite(asin);
            btn.classList.toggle('is-favorited', active);
            btn.setAttribute('aria-pressed', String(active));
            const titlePrefix = btn.dataset.title ? `${btn.dataset.title}を` : '';
            btn.setAttribute('aria-label', active ? `${titlePrefix}お気に入りから削除` : `${titlePrefix}お気に入りに追加`);
            const icon = btn.querySelector('.fav-icon');
            if (icon) {
                icon.classList.add('material-symbols-outlined');
                icon.textContent = active ? 'favorite' : 'favorite_border';
            }
            const label = btn.querySelector('.fav-label');
            if (label) {
                label.textContent = active ? '保存済み' : '保存';
            }
        });
        updateBadge(false);
    }

    /** ボタンのデータ属性から商品情報を収集する */
    function extractDataFromButton(btn) {
        return {
            asin: btn.dataset.asin || '',
            title: btn.dataset.title || '',
            url: btn.dataset.url || '',
            affiliateUrl: btn.dataset.affiliateUrl || '',
            image: btn.dataset.image || '',
            price: btn.dataset.price || '',
            score: btn.dataset.score || 0,
            category: btn.dataset.category || ''
        };
    }

    // ---- イベントバインド ----

    function bindFavoriteButtons() {
        document.addEventListener('click', function (event) {
            const target = event.target;
            if (!(target instanceof Element)) return;
            const btn = target.closest('[data-favorite-btn]');
            if (!btn) return;

            event.preventDefault();
            event.stopPropagation();

            const asin = btn.dataset.asin;
            if (!asin) return;

            if (isFavorite(asin)) {
                if (removeFavorite(asin)) {
                    showToast('お気に入りから削除しました', 'remove');
                }
            } else {
                const itemData = extractDataFromButton(btn);
                if (addFavorite(itemData)) {
                    btn.classList.add('fav-bounce');
                    setTimeout(function () { btn.classList.remove('fav-bounce'); }, 600);
                    showToast('お気に入りに追加しました', 'add', { asin: asin, trigger: btn });
                }
            }
            syncAllButtons();
        });
    }

    function bindClearButton() {
        document.addEventListener('click', function (event) {
            const target = event.target;
            if (!(target instanceof Element)) return;
            const clearBtn = target.closest('[data-favorites-clear]');
            if (!clearBtn) return;

            event.preventDefault();
            if (!confirm('お気に入りをすべて削除しますか？')) return;
            if (clearFavorites()) {
                showToast('お気に入りをすべて削除しました', 'clear');
            }
            syncAllButtons();
            if (globalThis.FavoritesPage) {
                globalThis.FavoritesPage.render();
            }
        });
    }

    // ---- 初期化 ----

    function init() {
        syncAllButtons();
        bindFavoriteButtons();
        bindClearButton();

        document.addEventListener('favoritesUpdated', function () {
            updateBadge(true);
            syncAllButtons();
        });
        document.addEventListener('keydown', function (event) {
            const modal = document.getElementById('fav-quick-list-modal');
            if (!modal || !modal.classList.contains('is-open')) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeQuickListModal();
                return;
            }
            trapModalTab(event, modal);
        }, true);
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', init);
        } else {
            init();
        }
    }

    // グローバル API 公開
    const FavoritesAPI = {
        STORAGE_KEY: STORAGE_KEY,
        META_STORAGE_KEY: META_STORAGE_KEY,
        DEFAULT_LIST_ID: DEFAULT_LIST_ID,
        UNCATEGORIZED_LIST_ID: UNCATEGORIZED_LIST_ID,
        MAX_FAVORITES: MAX_FAVORITES,
        MAX_LISTS: MAX_LISTS,
        sanitizeSafeUrl: sanitizeSafeUrl,
        load: loadFavorites,
        save: saveFavorites,
        add: addFavorite,
        remove: removeFavorite,
        removeItems: removeItems,
        clear: clearFavorites,
        isFavorite: isFavorite,
        loadMeta: loadMeta,
        saveMeta: saveMeta,
        getLists: getLists,
        createList: createList,
        renameList: renameList,
        deleteList: deleteList,
        setActiveList: setActiveList,
        setSortMode: setSortMode,
        setItemLists: setItemLists,
        toggleItemList: toggleItemList,
        moveItemsToList: moveItemsToList,
        addItemsToList: addItemsToList,
        togglePin: togglePin,
        setMemo: setMemo,
        reorderItems: reorderItems,
        moveItemOrder: moveItemOrder,
        exportData: exportData,
        importData: importData,
        getFocusableElements: getFocusableElements,
        trapModalTab: trapModalTab,
        restoreModalFocus: restoreModalFocus,
        openQuickListModal: openQuickListModal,
        closeQuickListModal: closeQuickListModal,
        sync: syncAllButtons,
        showToast: showToast
    };

    globalThis.Favorites = FavoritesAPI;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = FavoritesAPI;
    }
})();
