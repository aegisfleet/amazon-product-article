/**
 * compare.js
 * 複数商品のスペック・価格横並び比較機能 (Compare Feature)
 * キー: "apa-compare-v1"
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'apa-compare-v1';
    const MAX_COMPARE = 3;
    const HIGHLIGHTS_BASE_PATH = '/data/compare-highlights/';
    const shardCache = new Map();
    const highlightsByAsin = new Map();

    // ---- 良い点・気になる点（シャード遅延取得） ----

    function getShardKey(asin) {
        if (!asin || typeof asin !== 'string') return '';
        const normalized = asin.trim().toUpperCase();
        return normalized.length >= 2 ? normalized.slice(-2) : '';
    }

    function fetchShard(shardKey) {
        if (!shardKey || typeof globalThis.fetch !== 'function') {
            return Promise.resolve(null);
        }
        if (shardCache.has(shardKey)) {
            return shardCache.get(shardKey);
        }
        const promise = globalThis
            .fetch(`${HIGHLIGHTS_BASE_PATH}${shardKey}.json`)
            .then(function (res) {
                return res?.ok ? res.json() : null;
            })
            .catch(function () {
                return null;
            });
        shardCache.set(shardKey, promise);
        return promise;
    }

    function storeShardHighlights(shardData, targetAsins) {
        if (!shardData || typeof shardData !== 'object') return false;
        let updated = false;
        targetAsins.forEach(function (asin) {
            if (highlightsByAsin.has(asin)) return;
            const entry = shardData[asin];
            if (entry && typeof entry === 'object') {
                highlightsByAsin.set(asin, entry);
                updated = true;
            } else {
                highlightsByAsin.set(asin, null);
            }
        });
        return updated;
    }

    function loadHighlightsForItems(items) {
        if (!Array.isArray(items) || items.length === 0 || typeof globalThis.fetch !== 'function') {
            return Promise.resolve(false);
        }
        const shardMap = new Map();
        items.forEach(function (item) {
            const asin = (item?.asin || '').trim().toUpperCase();
            if (!asin || highlightsByAsin.has(asin)) return;
            const shardKey = getShardKey(asin);
            if (!shardKey) return;
            if (!shardMap.has(shardKey)) shardMap.set(shardKey, []);
            shardMap.get(shardKey).push(asin);
        });
        if (shardMap.size === 0) {
            return Promise.resolve(false);
        }
        const tasks = Array.from(shardMap.entries()).map(function ([shardKey, asins]) {
            return fetchShard(shardKey).then(function (data) {
                return storeShardHighlights(data, asins);
            });
        });
        return Promise.all(tasks).then(function (results) {
            return results.some(Boolean);
        });
    }

    // ---- 価格・スペック解析ユーティリティ ----

    function parsePrice(priceStr) {
        if (typeof priceStr === 'number') return Number.isNaN(priceStr) ? 0 : priceStr;
        if (!priceStr || typeof priceStr !== 'string') return 0;
        const matches = priceStr.replace(/,/g, '').match(/\d+/);
        if (!matches) return 0;
        return parseInt(matches[0], 10) || 0;
    }

    function parseSpecs(specsAttr) {
        if (!specsAttr) return {};
        if (typeof specsAttr === 'object') return specsAttr;
        try {
            return JSON.parse(specsAttr);
        } catch {
            return {};
        }
    }

    // ---- データ操作 ----

    function loadCompare() {
        try {
            const raw = globalThis.localStorage.getItem(STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            return parsed.filter(function (item) {
                return item && typeof item === 'object' && typeof item.asin === 'string' && item.asin.length > 0;
            });
        } catch {
            return [];
        }
    }

    function saveCompare(list) {
        try {
            globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_COMPARE)));
        } catch {
            // quota / security error ignore
        }
    }

    function isCompared(asin) {
        if (!asin) return false;
        return loadCompare().some(function (item) { return item.asin === asin; });
    }

    function addCompare(data) {
        const asin = (data.asin || '').trim();
        if (!asin) return false;
        const list = loadCompare();
        if (list.some(function (item) { return item.asin === asin; })) return false; // 重複防止

        if (list.length >= MAX_COMPARE) {
            showToast(`比較できる商品は最大${MAX_COMPARE}件までです`);
            return false;
        }

        const priceStr = (data.price || '').trim();
        const priceNum = parsePrice(priceStr);
        const specsObj = parseSpecs(data.specs);

        list.push({
            asin: asin,
            title: (data.title || '').trim(),
            url: (data.url || '').trim(),
            affiliateUrl: (data.affiliateUrl || '').trim(),
            image: (data.image || '').trim(),
            price: priceStr,
            priceNum: priceNum,
            score: Number(data.score) || 0,
            savingsPercentage: Number(data.savings) || 0,
            category: (data.category || '').trim(),
            specs: specsObj,
            addedAt: Date.now()
        });

        saveCompare(list);
        return true;
    }

    function removeCompare(asin) {
        if (!asin) return false;
        const list = loadCompare();
        const next = list.filter(function (item) { return item.asin !== asin; });
        if (next.length === list.length) return false;
        saveCompare(next);
        return true;
    }

    function clearCompare() {
        try {
            globalThis.localStorage.removeItem(STORAGE_KEY);
            return true;
        } catch {
            return false;
        }
    }

    function toggleCompare(data) {
        const asin = (data.asin || '').trim();
        if (!asin) return false;
        if (isCompared(asin)) {
            removeCompare(asin);
            return false;
        }
        return addCompare(data);
    }

    // ---- トースト表示 ----

    function showToast(message) {
        let toast = document.getElementById('compare-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'compare-toast';
            toast.className = 'compare-toast';
            toast.setAttribute('role', 'status');
            toast.setAttribute('aria-live', 'polite');
            document.body.appendChild(toast);
        }
        toast.textContent = message;
        toast.classList.add('is-visible');
        setTimeout(function () {
            toast.classList.remove('is-visible');
        }, 3000);
    }

    // ---- DOM & UI 構築 ----

    function getOrCreateTray() {
        let tray = document.getElementById('compare-tray');
        if (!tray) {
            tray = document.createElement('div');
            tray.id = 'compare-tray';
            tray.className = 'compare-tray';
            tray.innerHTML = `
                <div class="compare-tray-content">
                    <div class="compare-tray-header">
                        <span class="compare-tray-title">
                            <span class="material-symbols-outlined compare-tray-icon" aria-hidden="true">balance</span>
                            <span class="compare-tray-label">商品比較</span>
                            <span id="compare-tray-count" class="compare-tray-count">0/3</span>
                        </span>
                        <button type="button" id="compare-tray-clear" class="compare-tray-clear-btn" title="比較をすべてクリア" aria-label="比較をすべてクリア">クリア</button>
                    </div>
                    <div id="compare-tray-items" class="compare-tray-items"></div>
                    <div class="compare-tray-actions">
                        <button type="button" id="compare-tray-open" class="compare-tray-open-btn" aria-label="選択した商品を比較する">
                            <span>比較する</span>
                        </button>
                        <button type="button" id="compare-tray-minimize" class="compare-tray-minimize-btn" title="トレイを最小化" aria-label="商品比較トレイを最小化"><span class="material-symbols-outlined" aria-hidden="true" style="font-size: 1.25rem; line-height: 1;">expand_more</span></button>
                    </div>
                </div>
                <button type="button" id="compare-tray-badge" class="compare-tray-badge" aria-label="商品比較トレイを展開" title="商品比較を開く">
                    <span class="material-symbols-outlined compare-tray-badge-icon" aria-hidden="true">balance</span>
                    <span class="compare-tray-badge-text">比較</span>
                    <span id="compare-tray-badge-count" class="compare-tray-badge-count">0</span>
                </button>
            `;
            document.body.appendChild(tray);

            document.getElementById('compare-tray-clear').addEventListener('click', function () {
                clearCompare();
                updateUI();
                closeModal();
            });

            document.getElementById('compare-tray-open').addEventListener('click', function () {
                openModal();
            });

            document.getElementById('compare-tray-minimize').addEventListener('click', function () {
                toggleMinimizeTray(true, false);
            });

            document.getElementById('compare-tray-badge').addEventListener('click', function () {
                toggleMinimizeTray(false, false);
            });
        }
        return tray;
    }

    function toggleMinimizeTray(minimized, isAuto) {
        const tray = getOrCreateTray();
        if (minimized) {
            tray.classList.add('is-minimized');
            if (isAuto) {
                tray.classList.add('is-auto-minimized');
            } else {
                tray.classList.remove('is-auto-minimized');
            }
        } else {
            tray.classList.remove('is-minimized', 'is-auto-minimized');
        }
        syncFloatingButtons();
    }

    function autoMinimize(active) {
        const tray = document.getElementById('compare-tray');
        if (!tray || !tray.classList.contains('is-active')) return;
        if (active) {
            if (globalThis.innerWidth <= 640 && !tray.classList.contains('is-minimized')) {
                toggleMinimizeTray(true, true);
            }
        } else {
            if (tray.classList.contains('is-auto-minimized')) {
                toggleMinimizeTray(false, false);
            }
        }
    }

    function updateTray() {
        const list = loadCompare();
        const tray = getOrCreateTray();
        const countSpan = document.getElementById('compare-tray-count');
        const badgeCountSpan = document.getElementById('compare-tray-badge-count');
        const itemsContainer = document.getElementById('compare-tray-items');
        const openBtn = document.getElementById('compare-tray-open');

        if (countSpan) {
            countSpan.textContent = `${list.length}/${MAX_COMPARE}`;
        }
        if (badgeCountSpan) {
            badgeCountSpan.textContent = String(list.length);
        }

        if (itemsContainer) {
            itemsContainer.innerHTML = '';
            list.forEach(function (item) {
                const thumb = document.createElement('div');
                thumb.className = 'compare-tray-item';
                const imgSrc = item.image || '';
                const itemUrl = item.url ? escapeHtml(item.url) : '';
                thumb.innerHTML = `
                    <a ${itemUrl ? `href="${itemUrl}"` : ''} class="compare-tray-item-link" title="${escapeHtml(item.title)}">
                        <div class="compare-tray-thumb">
                            ${imgSrc ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.title)}">` : '<div class="compare-noimg">画像なし</div>'}
                        </div>
                        <span class="compare-tray-item-title">${escapeHtml(item.title)}</span>
                    </a>
                    <button type="button" class="compare-tray-item-remove" data-asin="${escapeHtml(item.asin)}" aria-label="${escapeHtml(item.title)}を比較から削除" title="削除"><span class="material-symbols-outlined" aria-hidden="true" style="font-size: 0.9rem; line-height: 1;">close</span></button>
                `;
                itemsContainer.appendChild(thumb);
            });

            // 個別削除ボタンへのバインド
            const removeBtns = itemsContainer.querySelectorAll('.compare-tray-item-remove');
            removeBtns.forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    e.stopPropagation();
                    const asin = btn.dataset.asin;
                    if (asin) {
                        removeCompare(asin);
                        updateUI();
                    }
                });
            });
        }

        if (openBtn) {
            openBtn.disabled = list.length < 1;
        }

        if (list.length > 0) {
            tray.classList.add('is-active');
        } else {
            tray.classList.remove('is-active', 'is-minimized', 'is-auto-minimized');
        }

        syncFloatingButtons();

        try {
            globalThis.dispatchEvent(new CustomEvent('apa-compare-tray-change', { detail: { count: list.length } }));
        } catch {
            // ignore
        }
    }

    function syncFloatingButtons() {
        const scrollToTopBtn = document.getElementById('scroll-to-top');
        const tocFab = document.getElementById('toc-fab');
        const floatingSearchFab = document.getElementById('floating-search-fab');
        const stickyBar = document.getElementById('sticky-cta-bar');
        const compareTray = document.getElementById('compare-tray');
        const badgeBtn = document.getElementById('compare-tray-badge');
        const GAP = 12;

        let maxBarHeight = 0;
        if (stickyBar && stickyBar.classList.contains('is-active')) {
            maxBarHeight = Math.max(maxBarHeight, stickyBar.offsetHeight);
        }
        // 最小化状態のトレイは全幅バーではないため、底面押し上げの高さ計算から除外する
        if (compareTray && compareTray.classList.contains('is-active') && !compareTray.classList.contains('is-minimized')) {
            maxBarHeight = Math.max(maxBarHeight, compareTray.offsetHeight);
        }

        const floatingButtons = [scrollToTopBtn, tocFab, floatingSearchFab, badgeBtn].filter(Boolean);

        if (maxBarHeight > 0) {
            const bottomOffset = `${maxBarHeight + GAP}px`;
            floatingButtons.forEach(function (btn) {
                btn.style.setProperty('bottom', bottomOffset);
            });
        } else {
            floatingButtons.forEach(function (btn) {
                btn.style.removeProperty('bottom');
            });
        }
    }

    function syncAllButtons() {
        const buttons = document.querySelectorAll('[data-compare-btn]');
        buttons.forEach(function (btn) {
            const asin = btn.dataset.asin;
            if (!asin) return;
            const active = isCompared(asin);
            btn.classList.toggle('is-compared', active);
            btn.setAttribute('aria-pressed', String(active));
            const title = btn.dataset.title || '';
            const titlePrefix = title ? `${title}を` : '';
            btn.setAttribute('aria-label', active ? `${titlePrefix}比較から削除` : `${titlePrefix}比較に追加`);
            const labelEl = btn.querySelector('.compare-label');
            const iconEl = btn.querySelector('.compare-icon');
            if (iconEl) {
                iconEl.textContent = active ? 'check_circle' : 'balance';
            }
            if (labelEl) {
                labelEl.textContent = active ? '比較中' : '比較';
            }
        });
    }

    function updateUI() {
        syncAllButtons();
        updateTray();
        const modal = document.getElementById('compare-modal-backdrop');
        if (modal && modal.classList.contains('is-visible')) {
            renderModalContent();
        }
    }

    // ---- モーダル構築 ----

    let previousActiveElement = null;

    function getOrCreateModal() {
        let backdrop = document.getElementById('compare-modal-backdrop');
        if (!backdrop) {
            backdrop = document.createElement('div');
            backdrop.id = 'compare-modal-backdrop';
            backdrop.className = 'compare-modal-backdrop';
            backdrop.setAttribute('role', 'dialog');
            backdrop.setAttribute('aria-modal', 'true');
            backdrop.setAttribute('aria-label', '商品スペック・価格横並び比較表');
            backdrop.tabIndex = -1;
            backdrop.innerHTML = `
                <div class="compare-modal-container">
                    <div class="compare-modal-header">
                        <h2 class="compare-modal-title">
                            <span class="material-symbols-outlined" aria-hidden="true" style="vertical-align: middle; margin-right: 0.25rem;">balance</span> 商品スペック・価格横並び比較表
                        </h2>
                        <button type="button" id="compare-modal-close" class="compare-modal-close-btn" aria-label="比較モーダルを閉じる"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
                    </div>
                    <div id="compare-modal-body" class="compare-modal-body"></div>
                </div>
            `;
            document.body.appendChild(backdrop);

            document.getElementById('compare-modal-close').addEventListener('click', closeModal);
            backdrop.addEventListener('click', function (e) {
                if (e.target === backdrop) {
                    closeModal();
                }
            });

            backdrop.addEventListener('wheel', function (e) {
                if (e.target === backdrop) {
                    e.preventDefault();
                }
            }, { passive: false });

            document.addEventListener('keydown', function (e) {
                if (e.key === 'Escape' && backdrop.classList.contains('is-visible')) {
                    closeModal();
                }
            });
        }
        return backdrop;
    }

    function openModal() {
        const list = loadCompare();
        if (list.length === 0) {
            showToast('比較する商品が選択されていません');
            return;
        }
        previousActiveElement = document.activeElement;
        const modal = getOrCreateModal();
        renderModalContent();
        modal.classList.add('is-visible');
        document.documentElement.classList.add('compare-modal-open');
        document.body.classList.add('compare-modal-open');
        document.body.style.overflow = 'hidden';

        const closeBtn = document.getElementById('compare-modal-close');
        if (closeBtn) {
            closeBtn.focus();
        }

        loadHighlightsForItems(list).then(function (updated) {
            if (updated && modal.classList.contains('is-visible')) {
                renderModalContent();
            }
        });
    }

    function closeModal() {
        const modal = document.getElementById('compare-modal-backdrop');
        if (modal) {
            modal.classList.remove('is-visible');
            document.documentElement.classList.remove('compare-modal-open');
            document.body.classList.remove('compare-modal-open');
            document.body.style.overflow = '';
            if (previousActiveElement && typeof previousActiveElement.focus === 'function') {
                try {
                    previousActiveElement.focus();
                } catch {
                    // ignore
                }
                previousActiveElement = null;
            }
        }
    }

    const SPEC_PRIORITY = [
        '消費電力',
        '電源',
        '容量',
        '適用床面積',
        '加湿方式',
        '加湿能力',
        '運転音',
        'タイマー',
        '連続運転時間',
        '防水性能',
        'バッテリー',
        '画面',
        'OS',
        'プロセッサ',
        'メモリ',
        'ストレージ',
        '接続・通信',
        'サイズ',
        '重量',
        '素材',
        'カラー',
        '電源コード長',
        '安全機能',
        '保証期間',
        '付属品',
    ];

    function getHighlightEntry(item) {
        return highlightsByAsin.get((item?.asin || '').trim().toUpperCase()) || null;
    }

    function parseReleaseDateMs(dateStr) {
        if (!dateStr || typeof dateStr !== 'string') return 0;
        const jpMatch = /^(\d{4})年(?:(\d{1,2})月)?(?:(\d{1,2})日)?/.exec(dateStr.trim());
        if (jpMatch) {
            const year = parseInt(jpMatch[1], 10);
            const month = jpMatch[2] ? parseInt(jpMatch[2], 10) - 1 : 0;
            const day = jpMatch[3] ? parseInt(jpMatch[3], 10) : 1;
            const ms = Date.UTC(year, month, day);
            return Number.isNaN(ms) ? 0 : ms;
        }
        const isoMatch = /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?/.exec(dateStr.trim());
        if (isoMatch) {
            const year = parseInt(isoMatch[1], 10);
            const month = parseInt(isoMatch[2], 10) - 1;
            const day = isoMatch[3] ? parseInt(isoMatch[3], 10) : 1;
            const ms = Date.UTC(year, month, day);
            return Number.isNaN(ms) ? 0 : ms;
        }
        return 0;
    }

    function getMergedSpecs(item) {
        const entry = getHighlightEntry(item);
        const shardSpecs = entry?.specs && typeof entry.specs === 'object' ? entry.specs : null;
        const btnSpecs = item?.specs && typeof item.specs === 'object' ? item.specs : {};
        if (!shardSpecs) return btnSpecs;

        const merged = { ...shardSpecs };
        Object.keys(btnSpecs).forEach(function (key) {
            if (!key || key === 'その他') return;
            if (!merged[key] && btnSpecs[key]) {
                merged[key] = btnSpecs[key];
            }
        });
        return merged;
    }

    function sortSpecKeys(keys) {
        return keys.slice().sort(function (a, b) {
            if (a === 'その他') return 1;
            if (b === 'その他') return -1;
            const idxA = SPEC_PRIORITY.indexOf(a);
            const idxB = SPEC_PRIORITY.indexOf(b);
            if (idxA !== -1 && idxB !== -1) return idxA - idxB;
            if (idxA !== -1) return -1;
            if (idxB !== -1) return 1;
            return 0;
        });
    }

    function getAllSpecKeys(items) {
        const keySet = new Set();
        items.forEach(function (item) {
            const specs = getMergedSpecs(item);
            if (specs && typeof specs === 'object') {
                Object.keys(specs).forEach(function (key) {
                    if (key) keySet.add(key);
                });
            }
        });
        return sortSpecKeys(Array.from(keySet));
    }

    function renderMetaRow(label, items, field) {
        const hasAny = items.some(function (item) {
            const val = getHighlightEntry(item)?.[field];
            return typeof val === 'string' && val.trim().length > 0;
        });
        if (!hasAny) return '';

        let rowHtml = `<tr><td class="compare-row-label">${escapeHtml(label)}</td>`;
        items.forEach(function (item) {
            const val = getHighlightEntry(item)?.[field];
            rowHtml += `<td class="compare-cell">${val ? escapeHtml(val) : '<span class="compare-text-muted">-</span>'}</td>`;
        });
        rowHtml += '</tr>';
        return rowHtml;
    }

    function renderReleaseDateRow(items) {
        const parsedDates = items.map(function (item) {
            const raw = getHighlightEntry(item)?.releaseDate || '';
            return { raw: raw, ms: parseReleaseDateMs(raw) };
        });
        const hasAny = parsedDates.some(function (d) { return Boolean(d.raw); });
        if (!hasAny) return '';

        const validDates = parsedDates.filter(function (d) { return d.ms > 0; });
        let maxMs = 0;
        validDates.forEach(function (d) {
            if (d.ms > maxMs) maxMs = d.ms;
        });
        const showLatestBadge = validDates.length >= 2 && validDates.some(function (d) { return d.ms < maxMs; });

        let rowHtml = '<tr><td class="compare-row-label">発売日</td>';
        parsedDates.forEach(function (d) {
            const isLatest = showLatestBadge && d.ms === maxMs;
            const inner = d.raw
                ? `<div class="compare-release-wrapper"><span>${escapeHtml(d.raw)}</span>${isLatest ? '<span class="compare-badge-winner">✨ 最新</span>' : ''}</div>`
                : '<span class="compare-text-muted">-</span>';
            rowHtml += `<td class="compare-cell ${isLatest ? 'is-winner' : ''}">${inner}</td>`;
        });
        rowHtml += '</tr>';
        return rowHtml;
    }

    function renderOtherSpecCell(val) {
        if (!val) return '<span class="compare-text-muted">-</span>';
        const parts = String(val)
            .split(' / ')
            .map(function (part) { return part.trim(); })
            .filter(Boolean);
        if (parts.length === 0) return '<span class="compare-text-muted">-</span>';

        const listHtml = `<ul class="compare-other-list">${parts.map(function (part) { return `<li>${escapeHtml(part)}</li>`; }).join('')}</ul>`;
        if (parts.length >= 4 || String(val).length > 100) {
            return `<details class="compare-other-details"><summary>詳細スペックを見る（${parts.length}項目）</summary>${listHtml}</details>`;
        }
        return listHtml;
    }

    function renderHighlightsRow(label, items, field, listClass) {
        const hasAny = items.some(function (item) {
            const entry = getHighlightEntry(item);
            return Array.isArray(entry?.[field]) && entry[field].length > 0;
        });
        if (!hasAny) return '';

        let rowHtml = `<tr><td class="compare-row-label">${escapeHtml(label)}</td>`;
        items.forEach(function (item) {
            const entry = getHighlightEntry(item);
            const list = entry?.[field];
            if (Array.isArray(list) && list.length > 0) {
                const listItems = list.map(function (text) {
                    return `<li>${escapeHtml(text)}</li>`;
                }).join('');
                rowHtml += `<td class="compare-cell is-highlights"><ul class="compare-highlights-list ${escapeHtml(listClass)}">${listItems}</ul></td>`;
            } else {
                rowHtml += '<td class="compare-cell"><span class="compare-text-muted">-</span></td>';
            }
        });
        rowHtml += '</tr>';
        return rowHtml;
    }

    function renderModalContent() {
        const body = document.getElementById('compare-modal-body');
        if (!body) return;
        const items = loadCompare();

        if (items.length === 0) {
            body.innerHTML = '<div class="compare-empty-msg">比較する商品がありません。</div>';
            closeModal();
            return;
        }

        // 最高スコア・最安値の計算
        let maxScore = 0;
        items.forEach(function (item) {
            if (item.score > maxScore) maxScore = item.score;
        });

        const validPrices = items.filter(function (item) { return item.priceNum > 0; });
        let minPrice = Infinity;
        validPrices.forEach(function (item) {
            if (item.priceNum < minPrice) minPrice = item.priceNum;
        });

        const mergedSpecsByIndex = items.map(getMergedSpecs);
        const specKeys = getAllSpecKeys(items);

        let html = '<div class="compare-table-wrapper"><table class="compare-table"><thead><tr><th class="compare-col-header">比較項目</th>';

        // ヘッダー (各商品)
        items.forEach(function (item) {
            html += `
                <th class="compare-col-product">
                    <div class="compare-product-card-top">
                        <div class="compare-col-remove-wrapper">
                            <button type="button" class="compare-col-remove" data-asin="${escapeHtml(item.asin)}" title="この商品を比較から外す" aria-label="${escapeHtml(item.title)}を比較から外す">
                                <span class="material-symbols-outlined compare-col-remove-icon" aria-hidden="true" style="font-size: 1rem; line-height: 1;">close</span>
                                <span class="compare-col-remove-text">削除</span>
                            </button>
                        </div>
                        <div class="compare-product-img">
                            ${item.image ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}">` : '<div class="compare-noimg">画像なし</div>'}
                        </div>
                        <h3 class="compare-product-title">
                            ${item.url ? `<a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)}
                        </h3>
                    </div>
                </th>
            `;
        });
        html += '</tr></thead><tbody>';

        // 総合スコア
        html += '<tr><td class="compare-row-label">総合スコア</td>';
        items.forEach(function (item) {
            const isBest = maxScore > 0 && item.score === maxScore;
            const scoreVal = parseInt(item.score, 10) || 0;
            let scoreClass = 'score-caution';
            if (scoreVal >= 80) {
                scoreClass = 'score-excellent';
            } else if (scoreVal >= 70) {
                scoreClass = 'score-good';
            } else if (scoreVal >= 50) {
                scoreClass = 'score-fair';
            }
            const scoreHtml = item.score > 0
                ? `<span class="card-score m3-badge m3-badge-score ${scoreClass}"><span class="material-symbols-outlined icon-score" aria-hidden="true">trophy</span> ${item.score}点</span>`
                : '未評価';
            html += `
                <td class="compare-cell ${isBest ? 'is-winner' : ''}">
                    <div class="compare-score-wrapper">
                        <span class="compare-score-value">${scoreHtml}</span>
                        ${isBest ? '<span class="compare-badge-winner"><span class="material-symbols-outlined" aria-hidden="true" style="font-size:0.85rem; vertical-align:middle;">trophy</span> 最高スコア</span>' : ''}
                    </div>
                </td>
            `;
        });
        html += '</tr>';

        // 現在価格
        html += '<tr><td class="compare-row-label">現在価格</td>';
        items.forEach(function (item) {
            const isLowest = minPrice !== Infinity && item.priceNum > 0 && item.priceNum === minPrice;
            html += `
                <td class="compare-cell ${isLowest ? 'is-winner' : ''}">
                    <div class="compare-price-wrapper">
                        <span class="compare-price-value">${item.price ? escapeHtml(item.price) : '価格情報なし'}</span>
                        ${item.savingsPercentage > 0 ? `<span class="badge-savings">${item.savingsPercentage}% OFF</span>` : ''}
                        ${isLowest ? '<span class="compare-badge-winner"><span class="material-symbols-outlined" aria-hidden="true" style="font-size:0.85rem; vertical-align:middle;">payments</span> 最安値</span>' : ''}
                    </div>
                </td>
            `;
        });
        html += '</tr>';

        // 基本情報（シャードから取得済みの商品がある場合のみ表示）
        html += renderMetaRow('ブランド', items, 'brand');
        html += renderMetaRow('型番', items, 'model');
        html += renderReleaseDateRow(items);

        // 良い点・気になる点（シャードから取得済みの商品がある場合のみ表示）
        html += renderHighlightsRow('良い点', items, 'pros', 'compare-pros-list');
        html += renderHighlightsRow('気になる点', items, 'cons', 'compare-cons-list');

        // 主要スペック行 (動的・優先度順、「その他」は最後)
        if (specKeys.length > 0) {
            specKeys.forEach(function (key) {
                html += `<tr><td class="compare-row-label">${escapeHtml(key)}</td>`;
                items.forEach(function (_item, idx) {
                    const specs = mergedSpecsByIndex[idx];
                    const val = specs ? specs[key] : null;
                    if (key === 'その他') {
                        html += `<td class="compare-cell is-highlights">${renderOtherSpecCell(val)}</td>`;
                    } else {
                        html += `
                            <td class="compare-cell">
                                ${val ? escapeHtml(val) : '<span class="compare-text-muted">-</span>'}
                            </td>
                        `;
                    }
                });
                html += '</tr>';
            });
        } else {
            html += '<tr><td class="compare-row-label">スペック詳細</td>';
            items.forEach(function () {
                html += '<td class="compare-cell"><span class="compare-text-muted">詳細なし</span></td>';
            });
            html += '</tr>';
        }

        // アクションボタン
        html += '<tr><td class="compare-row-label">リンク・購入</td>';
        items.forEach(function (item) {
            html += `
                <td class="compare-cell">
                    <div class="compare-actions-wrapper">
                        ${item.url ? `<a href="${escapeHtml(item.url)}" class="compare-btn-review">詳細レビューを読む →</a>` : ''}
                        ${item.affiliateUrl ? `<a href="${escapeHtml(item.affiliateUrl)}" class="compare-btn-amazon" target="_blank" rel="noopener noreferrer" data-track-product="1" data-mall="amazon" data-position="compare_modal" data-asin="${escapeHtml(item.asin || '')}" data-title="${escapeHtml(item.title || '')}" data-category="${escapeHtml(item.category || '')}" data-price="${escapeHtml(item.price || '')}" data-score="${escapeHtml(String(item.score || 0))}">🛒 Amazonで見る</a>` : ''}
                    </div>
                </td>
            `;
        });
        html += '</tr>';


        html += '</tbody></table></div>';
        body.innerHTML = html;

        // モーダル内削除ボタンイベントバインド
        const colRemoveBtns = body.querySelectorAll('.compare-col-remove');
        colRemoveBtns.forEach(function (btn) {
            btn.addEventListener('click', function () {
                const asin = btn.dataset.asin;
                if (asin) {
                    removeCompare(asin);
                    updateUI();
                }
            });
        });
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    // ---- イベントバインド ----

    function extractDataFromButton(btn) {
        return {
            asin: btn.dataset.asin || '',
            title: btn.dataset.title || '',
            url: btn.dataset.url || '',
            affiliateUrl: btn.dataset.affiliateUrl || '',
            image: btn.dataset.image || '',
            price: btn.dataset.price || '',
            score: btn.dataset.score || 0,
            savings: btn.dataset.savings || 0,
            category: btn.dataset.category || '',
            specs: btn.dataset.specs || ''
        };
    }

    function bindCompareButtons() {
        document.addEventListener('click', function (event) {
            const target = event.target;
            if (!(target instanceof Element)) return;
            const btn = target.closest('[data-compare-btn]');
            if (!btn) return;

            event.preventDefault();
            event.stopPropagation();

            const data = extractDataFromButton(btn);
            if (!data.asin) return;

            // まだ何も比較対象になっていない状態で、商品詳細ページの競合商品などの比較ボタンが押された場合
            // 現在表示している商品（ヒーローカード等）を先に追加し、次にクリックした商品を2つ目に追加する
            const list = loadCompare();
            if (list.length === 0) {
                const heroBtn = document.querySelector('.btn-compare-hero[data-compare-btn]');
                if (heroBtn && heroBtn !== btn) {
                    const heroData = extractDataFromButton(heroBtn);
                    if (heroData.asin && heroData.asin !== data.asin) {
                        addCompare(heroData);
                        const added = addCompare(data);
                        if (added) {
                            btn.classList.add('compare-bounce');
                            setTimeout(function () { btn.classList.remove('compare-bounce'); }, 600);
                        }
                        updateUI();
                        return;
                    }
                }
            }

            const added = toggleCompare(data);
            if (added) {
                btn.classList.add('compare-bounce');
                setTimeout(function () { btn.classList.remove('compare-bounce'); }, 600);
            }
            updateUI();
        });
    }

    // ---- 初期化 ----

    function init() {
        bindCompareButtons();
        updateUI();
        window.addEventListener('resize', syncFloatingButtons, { passive: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // グローバル API 公開
    globalThis.Compare = {
        load: loadCompare,
        add: addCompare,
        remove: removeCompare,
        clear: clearCompare,
        toggle: toggleCompare,
        isCompared: isCompared,
        sync: updateUI,
        openModal: openModal,
        closeModal: closeModal,
        minimize: function () { toggleMinimizeTray(true, false); },
        restore: function () { toggleMinimizeTray(false, false); },
        autoMinimize: autoMinimize,
        isMinimized: function () {
            const tray = document.getElementById('compare-tray');
            return Boolean(tray && tray.classList.contains('is-minimized'));
        }
    };
})();
