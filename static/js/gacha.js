/**
 * gacha.js
 * Amazon商品ガチャ (/gacha/)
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
        UR: { label: 'UR 神引き', badge: '🌈 UR', banner: '🌈 UR 神引き確定!!', sub: 'スコア90点超え × 開催中セール!!', teaser: '虹色のテープ!?!? 継ぎ目から光が漏れている!!' },
        SSR: { label: 'SSR 大当たり', badge: '👑 SSR', banner: '👑 SSR 大当たり!!', sub: '独自スコア90点以上の殿堂入り級!', teaser: '金色のテープ!! 箱がガタガタ揺れている…!' },
        SR: { label: 'SR 優良', badge: '✨ SR', banner: '✨ SR ゲット!', sub: 'スコア80点以上の堅実モデル', teaser: '紫のテープ…! 中身に期待してよさそう' },
        R: { label: 'R 標準', badge: '🔹 R', banner: '🔹 R 排出', sub: '用途が合えばアリな定番帯', teaser: 'ガムテープを ➜ 方向にスワイプして剥がそう' },
        CURSED: { label: '💀 地雷迷品', badge: '💀 迷品', banner: '⚠️ 警告：迷品館行き!!', sub: 'スコア50点以下の地雷枠を引いてしまった…', teaser: '⚠ ボロボロの箱…なんだか嫌な予感がする' },
    };

    const STORAGE_KEY = 'apa_gacha_stats_v1';
    const AFFILIATE_TAG = 'aegis-22';
    /** テープをこの割合まで剥がした時点で昇格演出（テープ色変化）を発生させる */
    const PROMOTE_AT = 0.45;
    /** ドラッグを離した際、この割合以上剥がれていれば残りを自動で剥がし切る */
    const AUTO_COMPLETE_AT = 0.6;
    const TAPE_PRINT_NORMAL = '徹底比較便 ✦ 徹底比較便 ✦ 徹底比較便 ✦ 徹底比較便';
    const TAPE_PRINT_CURSED = '⚠ 取扱注意 ⚠ 迷品在中 ⚠ 返品不可 ⚠';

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
     * 段ボールに貼られたガムテープの色（剥がす前に見えるレア度のヒント）を決める。
     * 昇格対象は低いティアの色で偶装し、剥がす途中で本来の色に変化させる。
     * @param {{ rarity: string, promoted?: boolean }} entry
     * @returns {'UR' | 'SSR' | 'SR' | 'R' | 'CURSED'}
     */
    function getTapeTier(entry) {
        const rarity = entry?.rarity || 'R';
        if (!entry?.promoted) return rarity;
        if (rarity === 'UR') return 'SR';
        if (rarity === 'SSR') return 'R';
        return rarity;
    }

    /**
     * 開封順を決める。最高レア（同レアなら高スコア）の箱を最後に回し、他は抽選順を維持する。
     * @template {{ item: object, rarity: string }} T
     * @param {Array<T>} results
     * @returns {Array<T>}
     */
    function orderForReveal(results) {
        if (!Array.isArray(results) || results.length <= 1) return (results || []).slice();
        let topIdx = 0;
        for (let i = 1; i < results.length; i++) {
            const cur = RARITY_ORDER[results[i].rarity] || 0;
            const top = RARITY_ORDER[results[topIdx].rarity] || 0;
            const curScore = Number(results[i].item?.score || 0);
            const topScore = Number(results[topIdx].item?.score || 0);
            if (cur > top || (cur === top && curScore > topScore)) topIdx = i;
        }
        const ordered = results.slice();
        const top = ordered.splice(topIdx, 1)[0];
        ordered.push(top);
        return ordered;
    }

    /**
     * ドラッグ量からガムテープの剥がれ具合（0〜1）を算出する。
     * 右方向への移動のみを加算し、一度剥がした部分は戻らない（単調増加）。
     * @param {number} startProgress ドラッグ開始時点の剥がれ具合
     * @param {number} startX ドラッグ開始時のX座標
     * @param {number} currentX 現在のX座標
     * @param {number} width テープの幅（px）
     * @returns {number}
     */
    function computePeelProgress(startProgress, startX, currentX, width) {
        const base = Math.min(1, Math.max(0, Number(startProgress) || 0));
        if (!(width > 0)) return base;
        const delta = ((Number(currentX) || 0) - (Number(startX) || 0)) / width;
        // 指の移動量より少し多めに剥がして、スマホの狭い画面でも剥がし切りやすくする
        return Math.min(1, Math.max(base, base + delta * 1.15));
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

        let noiseBuffer = null;

        function getNoiseBuffer(ac) {
            if (noiseBuffer) return noiseBuffer;
            const length = Math.floor(ac.sampleRate * 0.6);
            noiseBuffer = ac.createBuffer(1, length, ac.sampleRate);
            const data = noiseBuffer.getChannelData(0);
            for (let i = 0; i < length; i++) {
                data[i] = Math.random() * 2 - 1;
            }
            return noiseBuffer;
        }

        /** バンドパスしたホワイトノイズで「ベリッ」というテープ音を合成する */
        function playNoise(duration, freq, gainVal, startOffset) {
            const ac = ensureContext();
            if (!ac) return;
            const now = ac.currentTime + (startOffset || 0);
            const src = ac.createBufferSource();
            src.buffer = getNoiseBuffer(ac);
            const filter = ac.createBiquadFilter();
            filter.type = 'bandpass';
            filter.frequency.setValueAtTime(freq, now);
            filter.Q.value = 0.8;
            const gain = ac.createGain();
            gain.gain.setValueAtTime(gainVal, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
            src.connect(filter);
            filter.connect(gain);
            gain.connect(ac.destination);
            src.start(now, Math.random() * 0.3);
            src.stop(now + duration);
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
            playDrop: function (enabled) {
                if (!enabled) return;
                playTone(120, 0.32, 0.16, 'sine', 0.14);
                playNoise(0.08, 400, 0.08, 0.32);
            },
            playPeelTick: function (enabled) {
                if (!enabled) return;
                playNoise(0.05, 1600 + Math.random() * 1400, 0.1);
            },
            playRip: function (enabled) {
                if (!enabled) return;
                playNoise(0.26, 2600, 0.18);
                playNoise(0.2, 1100, 0.12, 0.06);
            },
            playOpen: function (enabled) {
                if (!enabled) return;
                playTone(196, 0, 0.12, 'sine', 0.1);
                playTone(392, 0.05, 0.16, 'triangle', 0.08);
                playTone(784, 0.12, 0.22, 'triangle', 0.06);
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
        const detailLink = document.createElement('a');
        detailLink.className = 'gacha-card-main-link';
        detailLink.href = `/${encodeURIComponent(asinLower)}/`;
        detailLink.textContent = String(item.title || asinUpper);
        title.appendChild(detailLink);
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

        const amazonLink = document.createElement('a');
        amazonLink.className = 'btn-amazon-small gacha-card-amazon';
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
        amazonLink.setAttribute('aria-label', `${String(item.title || asinUpper)}をAmazonで見る`);
        const cartIcon = document.createElement('span');
        cartIcon.className = 'material-symbols-outlined icon-cart';
        cartIcon.setAttribute('aria-hidden', 'true');
        cartIcon.textContent = 'shopping_cart';
        amazonLink.appendChild(cartIcon);
        amazonLink.appendChild(document.createTextNode(' Amazonで見る'));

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
        const stage = document.getElementById('gacha-unbox-stage');
        const modeTagEl = document.getElementById('gacha-stage-mode-tag');
        const multiPopEl = document.getElementById('gacha-multi-pop');
        const tapeEl = document.getElementById('gacha-tape');
        const tapePrintEl = document.getElementById('gacha-tape-print');
        const popImg = document.getElementById('gacha-pop-img');
        const revealInfo = document.getElementById('gacha-reveal-info');
        const revealRarity = document.getElementById('gacha-reveal-rarity');
        const revealTitle = document.getElementById('gacha-reveal-title');
        const revealMeta = document.getElementById('gacha-reveal-meta');
        const nextBtn = document.getElementById('gacha-next-btn');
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

        function renderResults(results, celebrate) {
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

            // 最高レア演出（開封演出をスキップした場合のみ。開封中は箱ごとに演出済み）
            if (celebrate && counts.UR > 0) {
                launchConfetti(confettiCanvas, 'UR');
                root.classList.add('gacha-shake');
                setTimeout(function () { root.classList.remove('gacha-shake'); }, 500);
            } else if (celebrate && counts.SSR > 0) {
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

            const soundOn = Boolean(soundToggle?.checked);
            const skipAnim = Boolean(skipToggle?.checked);

            if (skipAnim || !overlay || !stage || !tapeEl) {
                const ordered = orderForReveal(results);
                const top = ordered[ordered.length - 1];
                GachaAudio.playResult(top.rarity, soundOn);
                renderResults(results, true);
                return;
            }

            startUnbox(results, soundOn, count >= 10 ? btnMulti : btnSingle);
        }

        // ---- 段ボール開封演出（ガムテープを剥がして商品が飛び出す） ----

        const reduceMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
        const unbox = {
            active: false,
            sequence: [],
            peel: 0,
            lastTickPeel: 0,
            promotedShown: false,
            autoPeeling: false,
            drag: null,
            ignoreClick: false,
            soundOn: true,
            returnFocus: null,
        };

        function motionDelay(ms) {
            return reduceMotion ? 0 : ms;
        }

        function schedule(fn, ms) {
            activeTimers.push(setTimeout(fn, motionDelay(ms)));
        }

        function isMulti() {
            return unbox.sequence.length > 1;
        }

        function topEntry() {
            return unbox.sequence[unbox.sequence.length - 1];
        }

        function getPhase() {
            return stage.dataset.phase;
        }

        function setPhase(phase) {
            stage.dataset.phase = phase;
        }

        function setTier(tier) {
            overlay.dataset.tier = tier;
        }

        function restartClass(el, className) {
            el.classList.remove(className);
            // reflow を挟んで CSS アニメーションを再始動させる
            el.getBoundingClientRect();
            el.classList.add(className);
        }

        function setText(el, text) {
            if (el) el.textContent = text;
        }

        function setPopImage(item) {
            if (!popImg) return;
            popImg.alt = String(item?.title || '');
            if (isSafeImageUrl(item?.image)) {
                popImg.src = item.image;
            } else {
                popImg.removeAttribute('src');
            }
        }

        function renderMultiPop(entries) {
            if (!multiPopEl) return;
            multiPopEl.textContent = '';
            entries.forEach(function (entry, idx) {
                const item = entry.item || {};
                const rarity = entry.rarity || 'R';
                const meta = RARITY_META[rarity] || RARITY_META.R;

                const card = document.createElement('div');
                card.className = `gacha-multi-card rarity-${rarity}`;
                card.style.setProperty('--i', String(idx));

                const badge = document.createElement('div');
                badge.className = 'gacha-multi-badge';
                badge.textContent = meta.badge;

                const imgWrap = document.createElement('div');
                imgWrap.className = 'gacha-multi-img-wrap';
                const img = document.createElement('img');
                img.className = 'gacha-multi-img';
                img.decoding = 'async';
                img.alt = String(item.title || '');
                if (isSafeImageUrl(item.image)) {
                    img.src = item.image;
                }
                imgWrap.appendChild(img);

                const score = document.createElement('div');
                score.className = 'gacha-multi-score';
                score.textContent = `${item.score ?? '-'}点`;

                card.appendChild(badge);
                card.appendChild(imgWrap);
                card.appendChild(score);
                multiPopEl.appendChild(card);
            });
            multiPopEl.hidden = false;
        }

        function showSealedBox() {
            clearTimers();
            unbox.peel = 0;
            unbox.lastTickPeel = 0;
            unbox.promotedShown = false;
            unbox.autoPeeling = false;
            unbox.drag = null;

            const entry = topEntry();
            const tapeTier = getTapeTier(entry);
            const multi = isMulti();

            stage.style.setProperty('--peel', '0');
            stage.dataset.mode = multi ? 'multi' : 'single';
            stage.classList.remove('is-peeling', 'is-promoting');
            overlay.classList.remove('gacha-shake');
            if (modeTagEl) modeTagEl.hidden = !multi;
            if (multiPopEl) {
                multiPopEl.hidden = true;
                multiPopEl.textContent = '';
            }
            if (revealInfo) revealInfo.hidden = true;
            setTier(tapeTier);
            setPhase('closed');
            setText(tapePrintEl, tapeTier === 'CURSED' ? TAPE_PRINT_CURSED : TAPE_PRINT_NORMAL);
            if (!multi) setPopImage(entry.item);
            setText(cutinBanner, multi ? '📦 10連特大ボックス到着!' : '📦 お届け物です!');
            setText(cutinSub, RARITY_META[tapeTier].teaser);
            restartClass(stage, 'is-dropping');
            GachaAudio.playDrop(unbox.soundOn);
            tapeEl.focus({ preventScroll: true });
        }

        function maybePromote() {
            const entry = topEntry();
            if (!entry?.promoted || unbox.promotedShown || unbox.peel < PROMOTE_AT) return;
            unbox.promotedShown = true;
            setTier(entry.rarity);
            restartClass(stage, 'is-promoting');
            setText(cutinBanner, '⚡ テープの色が変わった!? 昇格!!');
            setText(cutinSub, '剥がしきる前から光が漏れ出している…!!');
            GachaAudio.playPromote(unbox.soundOn);
        }

        function setPeel(value) {
            if (getPhase() !== 'closed') return;
            const p = Math.min(1, Math.max(unbox.peel, Number(value) || 0));
            unbox.peel = p;
            stage.style.setProperty('--peel', p.toFixed(3));
            stage.classList.toggle('is-peeling', p > 0);
            if (p - unbox.lastTickPeel >= 0.07) {
                unbox.lastTickPeel = p;
                GachaAudio.playPeelTick(unbox.soundOn);
            }
            maybePromote();
            if (p >= 1) completePeel();
        }

        function autoPeel() {
            if (getPhase() !== 'closed' || unbox.autoPeeling) return;
            if (reduceMotion) {
                setPeel(1);
                return;
            }
            unbox.autoPeeling = true;
            const from = unbox.peel;
            const duration = 120 + 480 * (1 - from);
            const startedAt = performance.now();
            const step = function (now) {
                if (!unbox.active || getPhase() !== 'closed') {
                    unbox.autoPeeling = false;
                    return;
                }
                const k = Math.min(1, (now - startedAt) / duration);
                setPeel(from + (1 - from) * (1 - (1 - k) * (1 - k)));
                if (k < 1) globalThis.requestAnimationFrame(step);
                else unbox.autoPeeling = false;
            };
            globalThis.requestAnimationFrame(step);
        }

        function completePeel() {
            setPhase('opening');
            stage.classList.remove('is-peeling');
            setText(cutinBanner, 'ビリビリッ!!');
            setText(cutinSub, '');
            GachaAudio.playRip(unbox.soundOn);
            schedule(openBox, 420);
        }

        function openBox() {
            setPhase('open');
            GachaAudio.playOpen(unbox.soundOn);
            schedule(revealItem, 220);
        }

        function revealItem() {
            const entry = topEntry();
            const meta = RARITY_META[entry.rarity] || RARITY_META.R;
            setTier(entry.rarity);
            setPhase('revealed');
            setText(cutinBanner, meta.banner);
            setText(cutinSub, isMulti() ? `${unbox.sequence.length}個の商品が一気に飛び出した!!` : meta.sub);
            GachaAudio.playResult(entry.rarity, unbox.soundOn);
            if (isMulti()) {
                renderMultiPop(unbox.sequence);
            }
            if (entry.rarity === 'UR' || entry.rarity === 'SSR') {
                launchConfetti(confettiCanvas, entry.rarity);
            }
            if (entry.rarity === 'UR' || entry.rarity === 'CURSED') {
                restartClass(overlay, 'gacha-shake');
            }
            schedule(showRevealInfo, isMulti() ? 700 : 560);
        }

        function showRevealInfo() {
            if (isMulti()) {
                const counts = { UR: 0, SSR: 0, SR: 0, R: 0, CURSED: 0 };
                let totalPrice = 0;
                let scoreSum = 0;
                unbox.sequence.forEach(function (entry) {
                    counts[entry.rarity] = (counts[entry.rarity] || 0) + 1;
                    const p = Number(entry.item?.price || 0);
                    if (p > 0) totalPrice += p;
                    scoreSum += Number(entry.item?.score || 0);
                });
                const summary = ['UR', 'SSR', 'SR', 'R', 'CURSED']
                    .filter(function (r) { return counts[r] > 0; })
                    .map(function (r) { return `${RARITY_META[r].badge}×${counts[r]}`; })
                    .join(' ');
                const avgScore = Math.round(scoreSum / unbox.sequence.length);
                setText(revealRarity, summary);
                setText(revealTitle, `10連開封完了！（平均 ${avgScore}点）`);
                setText(revealMeta, totalPrice > 0 ? `合計 ¥${totalPrice.toLocaleString('ja-JP')}` : '');
            } else {
                const entry = topEntry();
                const item = entry.item || {};
                const meta = RARITY_META[entry.rarity] || RARITY_META.R;
                const price = Number(item.price || 0);
                setText(revealRarity, meta.label);
                setText(revealTitle, String(item.title || item.asin || ''));
                setText(revealMeta, [
                    price > 0 ? `¥${price.toLocaleString('ja-JP')}` : '価格確認',
                    `${item.score ?? '-'}点`,
                    item.category || '',
                ].filter(Boolean).join(' ｜ '));
            }
            setText(nextBtn, '結果一覧を見る ▶');
            if (revealInfo) {
                revealInfo.classList.toggle('is-multi', isMulti());
                revealInfo.hidden = false;
            }
            nextBtn?.focus({ preventScroll: true });
        }

        function onOverlayKeydown(e) {
            if (e.key === 'Escape') finishUnbox();
        }

        function finishUnbox() {
            if (!unbox.active) return;
            clearTimers();
            unbox.active = false;
            overlay.hidden = true;
            overlay.classList.remove('gacha-shake');
            document.documentElement.style.overflow = '';
            document.removeEventListener('keydown', onOverlayKeydown);
            renderResults(unbox.sequence, false);
            unbox.returnFocus?.focus({ preventScroll: true });
        }

        function preloadImages(entries) {
            entries.forEach(function (entry) {
                if (!isSafeImageUrl(entry.item?.image)) return;
                const img = new Image();
                img.src = entry.item.image;
            });
        }

        function startUnbox(results, soundOn, returnFocus) {
            unbox.active = true;
            unbox.sequence = orderForReveal(results);
            unbox.soundOn = soundOn;
            unbox.returnFocus = returnFocus || null;
            preloadImages(unbox.sequence);
            setText(skipOverlayBtn, 'スキップ ≫');
            overlay.hidden = false;
            document.documentElement.style.overflow = 'hidden';
            document.addEventListener('keydown', onOverlayKeydown);
            showSealedBox();
        }

        if (tapeEl) {
            tapeEl.addEventListener('pointerdown', function (e) {
                unbox.ignoreClick = false;
                if (getPhase() !== 'closed' || unbox.autoPeeling) return;
                unbox.drag = { startX: e.clientX, startPeel: unbox.peel, moved: false };
                tapeEl.setPointerCapture?.(e.pointerId);
            });
            tapeEl.addEventListener('pointermove', function (e) {
                const drag = unbox.drag;
                if (!drag) return;
                const dx = e.clientX - drag.startX;
                if (!drag.moved && Math.abs(dx) < 6) return;
                drag.moved = true;
                const rect = tapeEl.getBoundingClientRect();
                setPeel(computePeelProgress(drag.startPeel, drag.startX, e.clientX, rect.width));
            });
            const endDrag = function () {
                const drag = unbox.drag;
                unbox.drag = null;
                if (!drag?.moved) return;
                unbox.ignoreClick = true;
                if (unbox.peel >= AUTO_COMPLETE_AT) autoPeel();
            };
            tapeEl.addEventListener('pointerup', endDrag);
            tapeEl.addEventListener('pointercancel', endDrag);
            // タップ・Enter/Space では一気に剥がす
            tapeEl.addEventListener('click', function () {
                if (unbox.ignoreClick) {
                    unbox.ignoreClick = false;
                    return;
                }
                autoPeel();
            });
        }

        if (nextBtn) nextBtn.addEventListener('click', finishUnbox);
        if (skipOverlayBtn) skipOverlayBtn.addEventListener('click', finishUnbox);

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
        getTapeTier: getTapeTier,
        orderForReveal: orderForReveal,
        computePeelProgress: computePeelProgress,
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
