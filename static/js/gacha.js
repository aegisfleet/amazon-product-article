/**
 * gacha.js
 * Amazon商品ドパガキガチャ (/gacha/)
 *
 * - products-summary.json + deals/index.json を読み込み、完全静的でガチャを実行
 * - レアリティ: UR(90+ & セール) / SSR(90+) / SR(80-89) / R(51-79) / CURSED(50以下・迷品地雷)
 * - 10連はSR以上1枠確定、昇格カットイン、Web Audio API 合成SE、Canvas紙吹雪、Xシェア、GA4計測対応
 */
(function () {
    'use strict';

    const RARITY_ORDER = {
        UR: 5,
        SSR: 4,
        SR: 3,
        R: 2,
        CURSED: 1,
    };

    const RARITY_META = {
        UR: { label: 'UR 神引き', badge: '🌈 UR', banner: '🌈 UR 神引き確定!!', sub: 'スコア90点超え × 開催中セール!!' },
        SSR: { label: 'SSR 大当たり', badge: '👑 SSR', banner: '👑 SSR 大当たり!!', sub: '独自スコア90点以上の殿堂入り級!' },
        SR: { label: 'SR 優良', badge: '✨ SR', banner: '✨ SR ゲット!', sub: 'スコア80点以上の堅実モデル' },
        R: { label: 'R 標準', badge: '🔹 R', banner: '🔹 R 排出', sub: '用途が合えばアリな定番帯' },
        CURSED: { label: '💀 地雷迷品', badge: '💀 迷品', banner: '⚠️ 警告：迷品館行き!!', sub: 'スコア50点以下の地雷枠を引いてしまった…' },
    };

    const STORAGE_KEY = 'apa_gacha_stats_v1';
    const AFFILIATE_TAG = 'aegis-22';

    /**
     * 商品の独自スコアとセール有無からレアリティを判定する。
     * @param {{ asin?: string, score?: number }} item
     * @param {Set<string>} dealAsins
     * @returns {'UR' | 'SSR' | 'SR' | 'R' | 'CURSED'}
     */
    function classifyRarity(item, dealAsins) {
        const score = Number(item?.score ?? 0);
        const asin = String(item?.asin || '').toUpperCase();
        const isDeal = Boolean(dealAsins && asin && dealAsins.has(asin));

        if (score <= 50) return 'CURSED';
        if (score >= 90 && isDeal) return 'UR';
        if (score >= 90) return 'SSR';
        if (score >= 80) return 'SR';
        return 'R';
    }

    /**
     * 予算・プールモードに応じてガチャ排出候補を絞り込む。
     * @param {Array<object>} items
     * @param {Set<string>} dealAsins
     * @param {{ budget?: string, mode?: string }} filters
     */
    function filterPool(items, dealAsins, filters) {
        const budget = filters?.budget || 'all';
        const mode = filters?.mode || 'all';

        return (items || []).filter(function (item) {
            if (!item || !item.asin) return false;
            const price = Number(item.price || 0);
            const score = Number(item.score || 0);
            const asin = String(item.asin).toUpperCase();

            if (budget === 'under3000' && (price <= 0 || price > 3000)) return false;
            if (budget === 'under10000' && (price <= 0 || price > 10000)) return false;
            if (budget === 'over30000' && price < 30000) return false;

            if (mode === 'deals' && !(dealAsins && dealAsins.has(asin))) return false;
            if (mode === 'high_score' && score < 80) return false;

            return true;
        });
    }

    /**
     * 重み付きで重複なしランダム抽選を行う。
     * @param {Array<{ item: object, rarity: string, weight: number }>} weighted
     * @param {number} count
     * @param {() => number} [rng]
     */
    function pickWeightedUnique(weighted, count, rng) {
        const rand = typeof rng === 'function' ? rng : Math.random;
        const remaining = weighted.slice();
        const picked = [];

        while (picked.length < count && remaining.length > 0) {
            let totalWeight = 0;
            for (let i = 0; i < remaining.length; i++) {
                totalWeight += remaining[i].weight;
            }
            let r = rand() * totalWeight;
            let idx = remaining.length - 1;
            for (let i = 0; i < remaining.length; i++) {
                r -= remaining[i].weight;
                if (r <= 0) {
                    idx = i;
                    break;
                }
            }
            picked.push(remaining[idx]);
            remaining.splice(idx, 1);
        }
        return picked;
    }

    /**
     * 単発または10連ガチャを抽選する。
     * 10連時はプール内にSR以上が存在すれば最低1枠をSR以上確定にする。
     * @param {Array<object>} pool
     * @param {Set<string>} dealAsins
     * @param {number} count
     * @param {{ mode?: string, rng?: () => number }} [options]
     */
    function drawGacha(pool, dealAsins, count, options) {
        const mode = options?.mode || 'all';
        const rng = typeof options?.rng === 'function' ? options.rng : Math.random;
        const targetCount = Math.max(1, Math.min(Number(count) || 1, pool.length));
        if (targetCount === 0) return [];

        const weighted = pool.map(function (item) {
            const rarity = classifyRarity(item, dealAsins);
            let weight = 1;
            if (mode === 'cursed_boost' && rarity === 'CURSED') {
                weight = 3;
            }
            return { item: item, rarity: rarity, weight: weight };
        });

        const picked = pickWeightedUnique(weighted, targetCount, rng);

        // 10連時はSR以上（UR/SSR/SR）を最低1枠保証
        if (targetCount >= 10) {
            const hasHigh = picked.some(function (entry) {
                return RARITY_ORDER[entry.rarity] >= RARITY_ORDER.SR;
            });
            if (!hasHigh) {
                const pickedAsins = new Set(picked.map(function (e) { return e.item.asin; }));
                const highCandidates = weighted.filter(function (e) {
                    return RARITY_ORDER[e.rarity] >= RARITY_ORDER.SR && !pickedAsins.has(e.item.asin);
                });
                if (highCandidates.length > 0) {
                    const guaranteed = pickWeightedUnique(highCandidates, 1, rng)[0];
                    picked[picked.length - 1] = guaranteed;
                }
            }
        }

        // 昇格演出フラグ（UR/SSR時に約55%で「青/金からの昇格」演出を発生）
        return picked.map(function (entry) {
            const canPromote = entry.rarity === 'UR' || entry.rarity === 'SSR';
            const promoted = canPromote && rng() < 0.55;
            return {
                item: entry.item,
                rarity: entry.rarity,
                promoted: promoted,
            };
        });
    }

    /**
     * 排出結果からX/Threads投稿用のシェアテキストを生成する。
     * @param {Array<{ item: object, rarity: string }>} results
     * @param {string} [modeLabel]
     */
    function buildShareText(results, modeLabel) {
        if (!results || results.length === 0) return '';
        const counts = { UR: 0, SSR: 0, SR: 0, R: 0, CURSED: 0 };
        let totalPrice = 0;
        let best = results[0];

        results.forEach(function (entry) {
            counts[entry.rarity] = (counts[entry.rarity] || 0) + 1;
            const price = Number(entry.item?.price || 0);
            if (price > 0) totalPrice += price;
            const bestRank = RARITY_ORDER[best.rarity] || 0;
            const curRank = RARITY_ORDER[entry.rarity] || 0;
            if (curRank > bestRank || (curRank === bestRank && Number(entry.item?.score || 0) > Number(best.item?.score || 0))) {
                best = entry;
            }
        });

        const pullTitle = results.length >= 10 ? '10連ガチャ' : '単発ガチャ';
        const modePart = modeLabel ? `（${modeLabel}）` : '';
        const summaryParts = [];
        if (counts.UR > 0) summaryParts.push(`🌈UR×${counts.UR}`);
        if (counts.SSR > 0) summaryParts.push(`👑SSR×${counts.SSR}`);
        if (counts.SR > 0) summaryParts.push(`✨SR×${counts.SR}`);
        if (counts.R > 0) summaryParts.push(`🔹R×${counts.R}`);
        if (counts.CURSED > 0) summaryParts.push(`💀地雷×${counts.CURSED}`);

        const rawTitle = String(best.item?.title || '');
        const shortTitle = rawTitle.length > 36 ? `${rawTitle.slice(0, 36)}…` : rawTitle;
        const bestPrice = Number(best.item?.price || 0);
        const priceText = bestPrice > 0 ? `¥${bestPrice.toLocaleString('ja-JP')}` : '価格確認';
        const totalLine = results.length >= 10 && totalPrice > 0 ? ` / 総額¥${totalPrice.toLocaleString('ja-JP')}` : '';

        return [
            `【Amazon徹底比較 ${pullTitle}${modePart}】`,
            `${summaryParts.join(' ')}${totalLine}`,
            `ハイライト：${shortTitle}（${best.item?.score ?? '-'}点・${priceText}）`,
            '#Amazon商品ガチャ',
            'https://www.amazon-hikaku.com/gacha/',
        ].join('\n');
    }

    // ---- Web Audio API 合成SE ----

    const GachaAudio = (function () {
        let ctx = null;

        function ensureContext() {
            if (typeof globalThis.AudioContext === 'undefined' && typeof globalThis.webkitAudioContext === 'undefined') {
                return null;
            }
            if (!ctx) {
                const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
                ctx = new Ctor();
            }
            if (ctx.state === 'suspended') {
                ctx.resume().catch(function () {});
            }
            return ctx;
        }

        function playTone(freq, startOffset, duration, type, gainVal) {
            const ac = ensureContext();
            if (!ac) return;
            const now = ac.currentTime + startOffset;
            const osc = ac.createOscillator();
            const gain = ac.createGain();
            osc.type = type || 'triangle';
            osc.frequency.setValueAtTime(freq, now);
            gain.gain.setValueAtTime(gainVal || 0.08, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
            osc.connect(gain);
            gain.connect(ac.destination);
            osc.start(now);
            osc.stop(now + duration);
        }

        return {
            playSpin: function (enabled) {
                if (!enabled) return;
                playTone(330, 0, 0.08, 'sine', 0.06);
                playTone(440, 0.08, 0.08, 'sine', 0.06);
                playTone(554, 0.16, 0.1, 'sine', 0.07);
            },
            playPromote: function (enabled) {
                if (!enabled) return;
                playTone(587, 0, 0.09, 'sawtooth', 0.06);
                playTone(880, 0.08, 0.12, 'sawtooth', 0.07);
                playTone(1174, 0.16, 0.22, 'triangle', 0.09);
            },
            playResult: function (rarity, enabled) {
                if (!enabled) return;
                if (rarity === 'UR') {
                    [523, 659, 784, 1046, 1318].forEach(function (f, i) {
                        playTone(f, i * 0.07, 0.25, 'triangle', 0.09);
                    });
                } else if (rarity === 'SSR') {
                    [440, 554, 659, 880].forEach(function (f, i) {
                        playTone(f, i * 0.07, 0.22, 'triangle', 0.08);
                    });
                } else if (rarity === 'CURSED') {
                    playTone(150, 0, 0.22, 'sawtooth', 0.08);
                    playTone(110, 0.18, 0.3, 'sawtooth', 0.08);
                } else {
                    playTone(523, 0, 0.12, 'sine', 0.06);
                    playTone(659, 0.08, 0.16, 'sine', 0.06);
                }
            },
        };
    })();

    // ---- 軽量 Canvas 紙吹雪 ----

    function launchConfetti(canvas, intensity) {
        if (!canvas || typeof canvas.getContext !== 'function') return;
        if (globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = globalThis.innerWidth;
        canvas.height = globalThis.innerHeight;
        const colors = ['#ff3cac', '#fde047', '#38bdf8', '#00f5a0', '#a855f7', '#fb923c'];
        const count = intensity === 'UR' ? 110 : 65;
        const particles = [];

        for (let i = 0; i < count; i++) {
            particles.push({
                x: canvas.width * (0.2 + Math.random() * 0.6),
                y: canvas.height * 0.35,
                vx: (Math.random() - 0.5) * 14,
                vy: -4 - Math.random() * 11,
                size: 5 + Math.random() * 6,
                color: colors[i % colors.length],
                rot: Math.random() * Math.PI * 2,
                vrot: (Math.random() - 0.5) * 0.25,
                life: 85 + Math.random() * 35,
            });
        }

        let frame = 0;
        function tick() {
            frame += 1;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            let alive = 0;
            for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                if (p.life <= 0) continue;
                alive += 1;
                p.x += p.vx;
                p.y += p.vy;
                p.vy += 0.35;
                p.rot += p.vrot;
                p.life -= 1;

                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                ctx.fillStyle = p.color;
                ctx.globalAlpha = Math.max(0, Math.min(1, p.life / 40));
                ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
                ctx.restore();
            }
            if (alive > 0 && frame < 140) {
                globalThis.requestAnimationFrame(tick);
            } else {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
        }
        globalThis.requestAnimationFrame(tick);
    }

    // ---- UI 初期化 & レンダリング ----

    function loadStats() {
        try {
            const raw = globalThis.localStorage.getItem(STORAGE_KEY);
            if (!raw) return { pulls: 0, ur: 0, ssr: 0, cursed: 0 };
            const parsed = JSON.parse(raw);
            return {
                pulls: Number(parsed.pulls || 0),
                ur: Number(parsed.ur || 0),
                ssr: Number(parsed.ssr || 0),
                cursed: Number(parsed.cursed || 0),
            };
        } catch (e) {
            return { pulls: 0, ur: 0, ssr: 0, cursed: 0 };
        }
    }

    function saveStats(stats) {
        try {
            globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
        } catch (e) {
            // ignore storage errors
        }
    }

    function isSafeImageUrl(url) {
        return typeof url === 'string' && /^https?:\/\//i.test(url);
    }

    function createCardElement(entry, index) {
        const item = entry.item;
        const rarity = entry.rarity;
        const meta = RARITY_META[rarity] || RARITY_META.R;
        const asinUpper = String(item.asin || '').toUpperCase();
        const asinLower = asinUpper.toLowerCase();

        const card = document.createElement('article');
        card.className = `gacha-card rarity-${rarity}`;
        card.style.animationDelay = `${index * 45}ms`;

        const ribbon = document.createElement('div');
        ribbon.className = 'gacha-card-ribbon';
        const badgeSpan = document.createElement('span');
        badgeSpan.textContent = meta.badge;
        const scoreTag = document.createElement('span');
        scoreTag.textContent = entry.promoted ? '⚡昇格!' : `${item.score ?? '-'}点`;
        ribbon.appendChild(badgeSpan);
        ribbon.appendChild(scoreTag);
        card.appendChild(ribbon);

        const imgWrap = document.createElement('div');
        imgWrap.className = 'gacha-card-img-wrap';
        const img = document.createElement('img');
        img.className = 'gacha-card-img';
        img.loading = 'lazy';
        img.alt = String(item.title || asinUpper);
        if (isSafeImageUrl(item.image)) {
            img.src = item.image;
        }
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);

        const body = document.createElement('div');
        body.className = 'gacha-card-body';

        const cat = document.createElement('div');
        cat.className = 'gacha-card-cat';
        cat.textContent = [item.category, item.brand].filter(Boolean).join(' / ') || 'Amazon商品';
        body.appendChild(cat);

        const title = document.createElement('h3');
        title.className = 'gacha-card-title';
        title.textContent = String(item.title || asinUpper);
        body.appendChild(title);

        const priceRow = document.createElement('div');
        priceRow.className = 'gacha-card-price-row';
        const priceEl = document.createElement('span');
        priceEl.className = 'gacha-card-price';
        const priceNum = Number(item.price || 0);
        priceEl.textContent = priceNum > 0 ? `¥${priceNum.toLocaleString('ja-JP')}` : '価格確認';
        const scoreEl = document.createElement('span');
        scoreEl.className = 'gacha-card-score';
        scoreEl.textContent = `${item.score ?? '-'}点`;
        priceRow.appendChild(priceEl);
        priceRow.appendChild(scoreEl);
        body.appendChild(priceRow);

        const actions = document.createElement('div');
        actions.className = 'gacha-card-actions';

        const detailLink = document.createElement('a');
        detailLink.className = 'gacha-card-link gacha-card-link-detail';
        detailLink.href = `/${encodeURIComponent(asinLower)}/`;
        detailLink.textContent = '詳細レポート';

        const amazonLink = document.createElement('a');
        amazonLink.className = 'gacha-card-link gacha-card-link-amazon';
        amazonLink.href = `https://www.amazon.co.jp/dp/${encodeURIComponent(asinUpper)}?tag=${AFFILIATE_TAG}`;
        amazonLink.target = '_blank';
        amazonLink.rel = 'noopener noreferrer';
        amazonLink.setAttribute('data-track-product', '1');
        amazonLink.setAttribute('data-mall', 'amazon');
        amazonLink.setAttribute('data-position', 'gacha');
        amazonLink.setAttribute('data-asin', asinUpper);
        amazonLink.setAttribute('data-title', String(item.title || ''));
        amazonLink.setAttribute('data-category', String(item.category || ''));
        amazonLink.setAttribute('data-price', priceNum > 0 ? String(priceNum) : '');
        amazonLink.setAttribute('data-score', String(item.score ?? ''));
        amazonLink.textContent = 'Amazonで見る';

        actions.appendChild(detailLink);
        actions.appendChild(amazonLink);
        body.appendChild(actions);
        card.appendChild(body);

        return card;
    }

    function initGachaPage() {
        const root = document.getElementById('gacha-app');
        if (!root) return;

        const btnSingle = document.getElementById('gacha-btn-single');
        const btnMulti = document.getElementById('gacha-btn-multi');
        const poolStatusEl = document.getElementById('gacha-pool-status');
        const soundToggle = document.getElementById('gacha-sound-toggle');
        const skipToggle = document.getElementById('gacha-skip-toggle');
        const overlay = document.getElementById('gacha-stage-overlay');
        const orb = document.getElementById('gacha-orb');
        const cutinBanner = document.getElementById('gacha-cutin-banner');
        const cutinSub = document.getElementById('gacha-cutin-sub');
        const skipOverlayBtn = document.getElementById('gacha-skip-overlay-btn');
        const resultsSection = document.getElementById('gacha-results-section');
        const summaryCountsEl = document.getElementById('gacha-summary-counts');
        const summaryMetaEl = document.getElementById('gacha-summary-meta');
        const shareXBtn = document.getElementById('gacha-share-x');
        const copyShareBtn = document.getElementById('gacha-copy-share');
        const gridEl = document.getElementById('gacha-grid');
        const statsTextEl = document.getElementById('gacha-stats-text');
        const resetStatsBtn = document.getElementById('gacha-reset-stats');
        const confettiCanvas = document.getElementById('gacha-confetti-canvas');

        let allItems = [];
        const dealAsins = new Set();
        const state = { budget: 'all', mode: 'all', lastShareText: '' };
        let activeTimers = [];
        let stats = loadStats();

        function renderStats() {
            if (!statsTextEl) return;
            statsTextEl.textContent = `通算 ${stats.pulls} 回転 ｜ 🌈UR: ${stats.ur} ｜ 👑SSR: ${stats.ssr} ｜ 💀地雷: ${stats.cursed}`;
        }

        function getCurrentPool() {
            return filterPool(allItems, dealAsins, state);
        }

        function updatePoolStatus() {
            const pool = getCurrentPool();
            if (poolStatusEl) {
                poolStatusEl.textContent = `現在の排出対象：${pool.length.toLocaleString('ja-JP')} 商品`;
            }
            if (btnSingle) btnSingle.disabled = pool.length === 0;
            if (btnMulti) btnMulti.disabled = pool.length === 0;
        }

        function clearTimers() {
            activeTimers.forEach(function (id) { clearTimeout(id); });
            activeTimers = [];
        }

        function getModeLabel() {
            const budgetMap = { all: '', under3000: '¥3,000以下', under10000: '¥10,000以下', over30000: '¥30,000以上' };
            const modeMap = { all: '闇鍋', deals: 'セール限定', cursed_boost: '迷品率3倍', high_score: '80点以上確定' };
            return [modeMap[state.mode], budgetMap[state.budget]].filter(Boolean).join('・');
        }

        function renderResults(results) {
            if (!resultsSection || !gridEl) return;
            gridEl.textContent = '';
            gridEl.classList.toggle('is-single', results.length === 1);

            const counts = { UR: 0, SSR: 0, SR: 0, R: 0, CURSED: 0 };
            let totalPrice = 0;
            let scoreSum = 0;

            results.forEach(function (entry, idx) {
                counts[entry.rarity] = (counts[entry.rarity] || 0) + 1;
                const price = Number(entry.item?.price || 0);
                if (price > 0) totalPrice += price;
                scoreSum += Number(entry.item?.score || 0);
                gridEl.appendChild(createCardElement(entry, idx));
            });

            if (summaryCountsEl) {
                summaryCountsEl.textContent = '';
                ['UR', 'SSR', 'SR', 'R', 'CURSED'].forEach(function (r) {
                    if (counts[r] <= 0) return;
                    const chip = document.createElement('span');
                    chip.className = `gacha-rarity-chip chip-${r}`;
                    chip.textContent = `${RARITY_META[r].badge} ×${counts[r]}`;
                    summaryCountsEl.appendChild(chip);
                });
            }

            if (summaryMetaEl) {
                const avgScore = results.length > 0 ? Math.round(scoreSum / results.length) : 0;
                const pricePart = totalPrice > 0 ? `合計 ¥${totalPrice.toLocaleString('ja-JP')}` : '';
                summaryMetaEl.textContent = [pricePart, `平均 ${avgScore}点`].filter(Boolean).join(' ｜ ');
            }

            state.lastShareText = buildShareText(results, getModeLabel());
            if (shareXBtn) {
                shareXBtn.href = `https://x.com/intent/tweet?text=${encodeURIComponent(state.lastShareText)}`;
            }

            resultsSection.hidden = false;
            resultsSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

            // 統計更新
            stats.pulls += results.length;
            stats.ur += counts.UR;
            stats.ssr += counts.SSR;
            stats.cursed += counts.CURSED;
            saveStats(stats);
            renderStats();

            // 最高レア演出（紙吹雪・画面シェイク）
            if (counts.UR > 0) {
                launchConfetti(confettiCanvas, 'UR');
                root.classList.add('gacha-shake');
                setTimeout(function () { root.classList.remove('gacha-shake'); }, 500);
            } else if (counts.SSR > 0) {
                launchConfetti(confettiCanvas, 'SSR');
            }

            // GA4 イベント送信
            if (globalThis.ApaAnalytics && typeof globalThis.ApaAnalytics.sendEvent === 'function') {
                globalThis.ApaAnalytics.sendEvent('gacha_pull', {
                    pull_count: results.length,
                    budget_filter: state.budget,
                    pool_mode: state.mode,
                    ur_count: counts.UR,
                    ssr_count: counts.SSR,
                    cursed_count: counts.CURSED,
                });
            }
        }

        function runPull(count) {
            const pool = getCurrentPool();
            if (pool.length === 0) return;
            const results = drawGacha(pool, dealAsins, count, { mode: state.mode });
            if (results.length === 0) return;

            const soundOn = Boolean(soundToggle && soundToggle.checked);
            const skipAnim = Boolean(skipToggle && skipToggle.checked);

            // 演出上の最高レア決定（すべて地雷ならCURSED、それ以外は最高ランク）
            let topEntry = results[0];
            results.forEach(function (entry) {
                if (RARITY_ORDER[entry.rarity] > RARITY_ORDER[topEntry.rarity]) {
                    topEntry = entry;
                }
            });

            if (skipAnim || !overlay || !orb || !cutinBanner || !cutinSub) {
                GachaAudio.playResult(topEntry.rarity, soundOn);
                renderResults(results);
                return;
            }

            clearTimers();
            const finish = function () {
                clearTimers();
                overlay.hidden = true;
                renderResults(results);
            };

            if (skipOverlayBtn) {
                skipOverlayBtn.onclick = finish;
            }

            overlay.hidden = false;
            orb.className = 'gacha-orb';
            cutinBanner.textContent = count >= 10 ? '🎰 10連ガチャ回転中…' : '🎰 抽選中…';
            cutinSub.textContent = '運命の商品を引き寄せています';
            GachaAudio.playSpin(soundOn);

            const hasPromote = topEntry.promoted && (topEntry.rarity === 'UR' || topEntry.rarity === 'SSR');
            if (hasPromote) {
                activeTimers.push(setTimeout(function () {
                    orb.className = 'gacha-orb tier-SR';
                    cutinBanner.textContent = '⚡ 昇格チャンス!!';
                    cutinSub.textContent = '光がさらに強くなっていく…!!';
                    GachaAudio.playPromote(soundOn);
                }, 480));
                activeTimers.push(setTimeout(function () {
                    const meta = RARITY_META[topEntry.rarity];
                    orb.className = `gacha-orb tier-${topEntry.rarity}`;
                    cutinBanner.textContent = meta.banner;
                    cutinSub.textContent = meta.sub;
                    GachaAudio.playResult(topEntry.rarity, soundOn);
                }, 1050));
                activeTimers.push(setTimeout(finish, 1850));
            } else {
                activeTimers.push(setTimeout(function () {
                    const meta = RARITY_META[topEntry.rarity];
                    orb.className = `gacha-orb tier-${topEntry.rarity}`;
                    cutinBanner.textContent = meta.banner;
                    cutinSub.textContent = meta.sub;
                    GachaAudio.playResult(topEntry.rarity, soundOn);
                }, 550));
                activeTimers.push(setTimeout(finish, 1300));
            }
        }

        // フィルターピル
        root.querySelectorAll('[data-gacha-budget]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.budget = btn.getAttribute('data-gacha-budget') || 'all';
                root.querySelectorAll('[data-gacha-budget]').forEach(function (b) {
                    b.classList.toggle('is-active', b === btn);
                });
                updatePoolStatus();
            });
        });

        root.querySelectorAll('[data-gacha-mode]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.mode = btn.getAttribute('data-gacha-mode') || 'all';
                root.querySelectorAll('[data-gacha-mode]').forEach(function (b) {
                    b.classList.toggle('is-active', b === btn);
                });
                updatePoolStatus();
            });
        });

        if (btnSingle) btnSingle.addEventListener('click', function () { runPull(1); });
        if (btnMulti) btnMulti.addEventListener('click', function () { runPull(10); });

        if (copyShareBtn) {
            copyShareBtn.addEventListener('click', function () {
                if (!state.lastShareText || !navigator.clipboard) return;
                navigator.clipboard.writeText(state.lastShareText).then(function () {
                    const prev = copyShareBtn.textContent;
                    copyShareBtn.textContent = 'コピーしました!';
                    setTimeout(function () { copyShareBtn.textContent = prev; }, 1600);
                }).catch(function () {});
            });
        }

        if (shareXBtn) {
            shareXBtn.addEventListener('click', function () {
                if (globalThis.ApaAnalytics && typeof globalThis.ApaAnalytics.sendEvent === 'function') {
                    globalThis.ApaAnalytics.sendEvent('gacha_share', { platform: 'x', pool_mode: state.mode });
                }
            });
        }

        if (resetStatsBtn) {
            resetStatsBtn.addEventListener('click', function () {
                stats = { pulls: 0, ur: 0, ssr: 0, cursed: 0 };
                saveStats(stats);
                renderStats();
            });
        }

        renderStats();

        // データロード（products-summary.json + deals/index.json）
        Promise.all([
            fetch('/products-summary.json').then(function (r) { return r.ok ? r.json() : []; }),
            fetch('/deals/index.json').then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; }),
        ]).then(function (loaded) {
            const summary = Array.isArray(loaded[0]) ? loaded[0] : [];
            const deals = Array.isArray(loaded[1]) ? loaded[1] : [];
            deals.forEach(function (d) {
                if (d && d.asin) dealAsins.add(String(d.asin).toUpperCase());
            });
            allItems = summary;
            updatePoolStatus();
        }).catch(function () {
            if (poolStatusEl) {
                poolStatusEl.textContent = '商品データの読み込みに失敗しました。再読み込みをお試しください。';
            }
        });
    }

    const api = {
        classifyRarity: classifyRarity,
        filterPool: filterPool,
        drawGacha: drawGacha,
        buildShareText: buildShareText,
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initGachaPage);
        } else {
            initGachaPage();
        }
    }
})();
