import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DecisionRequest, DecisionResponse } from '../../../category/classifier/types';
import {
  calculateScoreAuditHash,
  evaluatePreFilter,
  isScoreAnomaly,
  parsePriceNumber,
  ScoreAnomalyAuditor,
  ScoreAuditCache,
  type ScoreAuditInput,
} from '../ScoreAnomalyAuditor';

function makeInput(overrides: Partial<ScoreAuditInput> = {}): ScoreAuditInput {
  return {
    asin: 'B000000001',
    productName: 'テスト商品',
    score: 80,
    scoreRationale: '[基本点: 70]\n[加点: +10] (性能良好)\n[合計: 80]',
    positivePoints: ['品質が高い'],
    negativePoints: ['特になし'],
    cons: [],
    userImpression: '全体的に満足度が高い。',
    userStoriesText: '実際の購入者レビューで使いやすいと好評。',
    sourcesCount: 3,
    lastInvestigated: '2026-01-01',
    ...overrides,
  };
}

describe('ScoreAnomalyAuditor', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'score-audit-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('parsePriceNumber', () => {
    it('parses formatted JPY strings and numbers', () => {
      expect(parsePriceNumber('￥5,132')).toBe(5132);
      expect(parsePriceNumber(1980)).toBe(1980);
      expect(parsePriceNumber('invalid')).toBeUndefined();
      expect(parsePriceNumber(0)).toBeUndefined();
    });
  });

  describe('calculateScoreAuditHash', () => {
    it('returns identical hash for identical inputs and changes when score, price, or user stories change', () => {
      const a = makeInput({ currentPrice: 1000, investigatedPrice: 1000, savingsPercentage: 10 });
      const b = makeInput({ currentPrice: 1000, investigatedPrice: 1000, savingsPercentage: 10 });
      const c = makeInput({ currentPrice: 2000, investigatedPrice: 1000, savingsPercentage: 10 });
      const d = makeInput({
        currentPrice: 1000,
        investigatedPrice: 1000,
        savingsPercentage: 10,
        userStoriesText: '別の体験談',
      });
      const e = makeInput({ score: 95 });
      expect(calculateScoreAuditHash(a)).toBe(calculateScoreAuditHash(b));
      expect(calculateScoreAuditHash(a)).not.toBe(calculateScoreAuditHash(c));
      expect(calculateScoreAuditHash(a)).not.toBe(calculateScoreAuditHash(d));
      expect(calculateScoreAuditHash(a)).not.toBe(calculateScoreAuditHash(e));
    });
  });

  describe('evaluatePreFilter', () => {
    it('returns null for normal well-sourced products', () => {
      expect(evaluatePreFilter(makeInput({ score: 82, sourcesCount: 3 }))).toBeNull();
    });

    it('flags extreme high/low scores', () => {
      const high = evaluatePreFilter(makeInput({ score: 95 }));
      expect(high).not.toBeNull();
      expect(high?.reasons).toContain('extreme_high_score(95)');

      const low = evaluatePreFilter(makeInput({ score: 42 }));
      expect(low).not.toBeNull();
      expect(low?.reasons).toContain('extreme_low_score(42)');
    });

    it('flags low evidence or speculative high score products', () => {
      const lowEvidence = evaluatePreFilter(makeInput({ score: 92, sourcesCount: 1 }));
      expect(lowEvidence?.reasons).toContain('low_evidence_high_score(sources=1)');

      expect(evaluatePreFilter(makeInput({ score: 85, sourcesCount: 1 }))).toBeNull();

      const speculative = evaluatePreFilter(
        makeInput({ score: 80, sourcesCount: 2, userStoriesText: '（推測）使いやすいと思われる' }),
      );
      expect(speculative?.reasons).toContain('speculative_high_score');
    });

    it('flags high score with multiple negatives and no deduction in rationale', () => {
      const missingDeduction = evaluatePreFilter(
        makeInput({
          score: 90,
          negativePoints: ['重い', '電池持ちが悪い'],
          scoreRationale: '[基本点: 70]\n[加点: +20]\n[合計: 90]',
        }),
      );
      expect(missingDeduction?.reasons).toContain('missing_deduction(negatives=2)');
    });
  });

  describe('isScoreAnomaly', () => {
    it('returns null when answer is missing', () => {
      expect(isScoreAnomaly(undefined)).toBeNull();
    });

    it('detects non-appropriate choices above confidence threshold', () => {
      expect(
        isScoreAnomaly({
          choice: 'overrated',
          confidence: 0.72,
          probabilities: { appropriate: 0.18, overrated: 0.72 },
        })?.isAnomaly,
      ).toBe(true);

      expect(
        isScoreAnomaly({
          choice: 'appropriate',
          confidence: 0.85,
          probabilities: { appropriate: 0.85, overrated: 0.1 },
        })?.isAnomaly,
      ).toBe(false);
    });

    it('flags low appropriate probability even if top choice is appropriate', () => {
      const res = isScoreAnomaly({
        choice: 'appropriate',
        confidence: 0.3,
        probabilities: { appropriate: 0.3, overrated: 0.35, rationale_mismatch: 0.35 },
      });
      expect(res?.isAnomaly).toBe(true);

      const borderline = isScoreAnomaly({
        choice: 'appropriate',
        confidence: 0.48,
        probabilities: { appropriate: 0.48, overrated: 0.3, rationale_mismatch: 0.22 },
      });
      expect(borderline?.isAnomaly).toBe(false);
    });
  });

  describe('auditCandidates', () => {
    it('skips cooldown and fresh cache entries, respects delayMs, and stops early at maxFindings', async () => {
      const cachePath = path.join(tempDir, 'score-audit-cache.json');
      const auditCache = new ScoreAuditCache(cachePath);
      const now = new Date('2026-12-06T00:00:00Z');

      const cachedItem = makeInput({ asin: 'B000CACHED', score: 96 });
      auditCache.set(cachedItem.asin, {
        inputHash: calculateScoreAuditHash(cachedItem),
        choice: 'appropriate',
        confidence: 0.9,
        appropriateProb: 0.9,
        auditedAt: '2026-12-01T00:00:00Z',
      });

      const cooldownItem = makeInput({
        asin: 'B000COOL00',
        score: 96,
        lastInvestigated: '2026-12-01',
      });

      const anomaly1 = makeInput({ asin: 'B000ANOM01', score: 98, sourcesCount: 1 });
      const anomaly2 = makeInput({ asin: 'B000ANOM02', score: 40 });
      const extraCandidate = makeInput({ asin: 'B000EXTRA3', score: 95 });

      const decideMock = jest.fn<Promise<DecisionResponse>, [DecisionRequest]>().mockImplementation(async (req) => {
        if (req.input.includes('B000ANOM01') || req.input.includes('現在のスコア: 98点')) {
          return {
            answers: {
              score_validity: {
                choice: 'overrated',
                confidence: 0.88,
                probabilities: { overrated: 0.88, appropriate: 0.05 },
              },
            },
          };
        }
        return {
          answers: {
            score_validity: {
              choice: 'underrated',
              confidence: 0.82,
              probabilities: { underrated: 0.82, appropriate: 0.1 },
            },
          },
        };
      });

      const sleepMock = jest.fn<Promise<void>, [number]>().mockResolvedValue(undefined);
      const auditor = new ScoreAnomalyAuditor({
        decisionClient: { decide: decideMock },
        auditCache,
      });

      const result = await auditor.auditCandidates([cachedItem, cooldownItem, anomaly1, anomaly2, extraCandidate], {
        maxFindings: 2,
        maxApiCalls: 10,
        delayMs: 4500,
        cooldownDays: 30,
        cacheTtlDays: 60,
        now,
        sleepFn: sleepMock,
      });

      expect(result.skippedByCooldown).toBe(1);
      expect(result.skippedByCache).toBe(1);
      expect(result.apiCallsMade).toBe(2);
      expect(result.findings).toHaveLength(2);
      expect(sleepMock).toHaveBeenCalledTimes(1);
      expect(sleepMock).toHaveBeenCalledWith(4500);
      expect(fs.existsSync(cachePath)).toBe(true);
    });

    it('stops gracefully when API throws rate limit or quota error and preserves partial findings', async () => {
      const cachePath = path.join(tempDir, 'score-audit-cache.json');
      const auditCache = new ScoreAuditCache(cachePath);

      const c1 = makeInput({ asin: 'B000FAIL01', score: 97, sourcesCount: 1 });
      const c2 = makeInput({ asin: 'B000FAIL02', score: 96, sourcesCount: 1 });

      const decideMock = jest
        .fn<Promise<DecisionResponse>, [DecisionRequest]>()
        .mockResolvedValueOnce({
          answers: {
            score_validity: {
              choice: 'overrated',
              confidence: 0.91,
              probabilities: { overrated: 0.91, appropriate: 0.04 },
            },
          },
        })
        .mockRejectedValueOnce(new Error('Decisions API request failed (HTTP 429): Quota exceeded'));

      const auditor = new ScoreAnomalyAuditor({
        decisionClient: { decide: decideMock },
        auditCache,
      });

      const result = await auditor.auditCandidates([c1, c2], {
        maxFindings: 3,
        maxApiCalls: 15,
        delayMs: 0,
      });

      expect(result.abortedByApiError).toBe(true);
      expect(result.apiCallsMade).toBe(2);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]?.asin).toBe('B000FAIL01');
      expect(auditCache.get('B000FAIL01')?.choice).toBe('overrated');
    });

    it('re-emits uncompleted cached anomalies without re-calling API, and skips missing answer keys', async () => {
      const cachePath = path.join(tempDir, 'score-audit-cache.json');
      const auditCache = new ScoreAuditCache(cachePath);
      const now = new Date('2026-12-06T00:00:00Z');

      const pendingAnomaly = makeInput({ asin: 'B000PEND01', score: 97 });
      auditCache.set(pendingAnomaly.asin, {
        inputHash: calculateScoreAuditHash(pendingAnomaly),
        choice: 'overrated',
        confidence: 0.89,
        appropriateProb: 0.05,
        isAnomaly: true,
        auditedAt: '2026-12-05T00:00:00Z',
      });

      const missingKeyItem = makeInput({ asin: 'B000MISS01', score: 96 });

      const decideMock = jest.fn<Promise<DecisionResponse>, [DecisionRequest]>().mockResolvedValue({
        answers: {},
      });

      const auditor = new ScoreAnomalyAuditor({
        decisionClient: { decide: decideMock },
        auditCache,
      });

      const result = await auditor.auditCandidates([pendingAnomaly, missingKeyItem], {
        maxFindings: 3,
        maxApiCalls: 5,
        delayMs: 0,
        now,
      });

      expect(result.reusedAnomalyFromCache).toBe(1);
      expect(result.apiCallsMade).toBe(1);
      expect(result.missingAnswerAsins).toEqual(['B000MISS01']);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]?.asin).toBe('B000PEND01');
      expect(result.findings[0]?.fromCache).toBe(true);
      expect(auditCache.get('B000MISS01')).toBeUndefined();
    });

    it('re-evaluates cached probabilities against current thresholds and invalidates old cache versions', async () => {
      const cachePath = path.join(tempDir, 'score-audit-cache.json');
      const now = new Date('2026-12-06T00:00:00Z');

      // 1. 保存済みisAnomaly=trueでも、現在の閾値(appropriateMaxProb=0.35)で再判定されれば除外される
      const itemBorderline = makeInput({ asin: 'B000THRE01', score: 95 });
      const auditCache = new ScoreAuditCache(cachePath);
      auditCache.set(itemBorderline.asin, {
        inputHash: calculateScoreAuditHash(itemBorderline),
        choice: 'appropriate',
        confidence: 0.48,
        appropriateProb: 0.48,
        isAnomaly: true,
        auditedAt: '2026-12-05T00:00:00Z',
      });

      const decideMock = jest.fn<Promise<DecisionResponse>, [DecisionRequest]>().mockResolvedValue({
        answers: {
          score_validity: {
            choice: 'appropriate',
            confidence: 0.9,
            probabilities: { appropriate: 0.9 },
          },
        },
      });

      const auditor = new ScoreAnomalyAuditor({
        decisionClient: { decide: decideMock },
        auditCache,
      });

      const res1 = await auditor.auditCandidates([itemBorderline], {
        maxFindings: 3,
        maxApiCalls: 5,
        delayMs: 0,
        appropriateMaxProb: 0.35,
        now,
      });

      expect(res1.skippedByCache).toBe(1);
      expect(res1.findings).toHaveLength(0);
      expect(res1.apiCallsMade).toBe(0);

      // 2. 旧バージョン(version: 1)キャッシュはロード時に失効して再判定される
      fs.writeFileSync(
        cachePath,
        JSON.stringify({
          version: 1,
          entries: {
            [itemBorderline.asin]: {
              inputHash: calculateScoreAuditHash(itemBorderline),
              choice: 'overrated',
              confidence: 0.95,
              appropriateProb: 0.02,
              isAnomaly: true,
              auditedAt: '2026-12-05T00:00:00Z',
            },
          },
        }),
        'utf8',
      );

      const reloadedCache = new ScoreAuditCache(cachePath);
      expect(reloadedCache.get(itemBorderline.asin)).toBeUndefined();
    });

    it('respects maxApiCalls limit', async () => {
      const cachePath = path.join(tempDir, 'score-audit-cache.json');
      const auditCache = new ScoreAuditCache(cachePath);

      const candidates = [
        makeInput({ asin: 'B000LIM001', score: 95 }),
        makeInput({ asin: 'B000LIM002', score: 95 }),
        makeInput({ asin: 'B000LIM003', score: 95 }),
      ];

      const decideMock = jest.fn<Promise<DecisionResponse>, [DecisionRequest]>().mockResolvedValue({
        answers: {
          score_validity: {
            choice: 'appropriate',
            confidence: 0.9,
            probabilities: { appropriate: 0.9 },
          },
        },
      });

      const auditor = new ScoreAnomalyAuditor({
        decisionClient: { decide: decideMock },
        auditCache,
      });

      const result = await auditor.auditCandidates(candidates, {
        maxFindings: 3,
        maxApiCalls: 2,
        delayMs: 0,
      });

      expect(result.apiCallsMade).toBe(2);
      expect(result.findings).toHaveLength(0);
    });
  });
});
