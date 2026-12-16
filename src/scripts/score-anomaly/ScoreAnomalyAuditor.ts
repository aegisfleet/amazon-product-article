import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CreatorsAPICache } from '../../api/CreatorsAPICache';
import type { GeminiDecisionClient } from '../../category/classifier/GeminiDecisionClient';
import { type ChoiceQuestion, type DecisionChoiceAnswer, GEMINI_DECISION_MODEL } from '../../category/classifier/types';
import { Logger } from '../../utils/Logger';

export type ScoreAuditChoice = 'appropriate' | 'overrated' | 'underrated' | 'rationale_mismatch';

export interface ScoreAuditInput {
  asin: string;
  productName: string;
  score: number;
  scoreRationale: string;
  positivePoints: string[];
  negativePoints: string[];
  cons: string[];
  userImpression: string;
  userStoriesText: string;
  sourcesCount: number;
  lastInvestigated?: string | undefined;
  investigatedPrice?: number | undefined;
  currentPrice?: number | undefined;
  currentPriceFormatted?: string | undefined;
  savingsPercentage?: number | undefined;
}

export interface PreFilterMatch {
  priority: number;
  reasons: string[];
}

export interface ScoreAuditCacheEntry {
  inputHash: string;
  choice: ScoreAuditChoice;
  confidence: number;
  appropriateProb: number;
  isAnomaly?: boolean | undefined;
  auditedAt: string;
}

export interface ScoreAuditCacheData {
  version: number;
  entries: Record<string, ScoreAuditCacheEntry>;
}

export interface ScoreAnomalyFinding {
  asin: string;
  productName: string;
  score: number;
  choice: ScoreAuditChoice;
  confidence: number;
  appropriateProb: number;
  preFilterReasons: string[];
  priority: number;
  fromCache?: boolean | undefined;
}

export interface AuditRunOptions {
  maxFindings?: number | undefined;
  maxApiCalls?: number | undefined;
  delayMs?: number | undefined;
  cooldownDays?: number | undefined;
  cacheTtlDays?: number | undefined;
  anomalyConfidenceThreshold?: number | undefined;
  appropriateMaxProb?: number | undefined;
  dryRun?: boolean | undefined;
  now?: Date | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

export interface AuditRunResult {
  totalScanned: number;
  preFilteredCount: number;
  skippedByCooldown: number;
  skippedByCache: number;
  reusedAnomalyFromCache: number;
  apiCallsMade: number;
  missingAnswerAsins: string[];
  abortedByApiError: boolean;
  findings: ScoreAnomalyFinding[];
  preFilteredCandidates: Array<{ input: ScoreAuditInput; match: PreFilterMatch }>;
}

export const SCORE_AUDIT_QUESTION: ChoiceQuestion = {
  type: 'choice',
  instructions: [
    'あなたはAmazon商品の品質評価スコア（0〜100点、基本点70点基準）の監査官である。',
    '入力された商品情報、出典数、長所・短所、ユーザー評価、および採点根拠（scoreRationale）を読み、設定されている「現在のスコア」が妥当か、それとも異常に高い／低いかを判定せよ。',
    '【判定基準の目安】',
    '- 80〜89点: 優秀（明確な強み、受賞歴や定番評価などの客観的実績があり、重大な欠点が少ない）',
    '- 90〜100点: 最高峰（定番・圧倒的高評価・重大な欠点がほぼない）',
    '- 70〜79点: 良好（標準〜やや良い。長所と短所が相応にある）',
    '- 50〜69点: 普通〜やや注意（気になる欠点や評価の割れがある）',
    '- 49点以下: 要注意（深刻な欠陥、低評価多数、信頼性懸念など明確な問題がある）',
    '- 出典（sources）が1件のみであっても、公式情報・受賞歴・明確な仕様など客観的根拠が伴っていれば直ちに過剰評価とはみなさない。一方、客観的根拠が乏しく「推測」「予想」「だろう」など実レビュー裏付けのない推測表現が中心にもかかわらず高スコア（80点以上）が付いている場合は過剰評価（overrated）とみなす。',
  ].join('\n'),
  criteria: {
    appropriate: '現在のスコアが、長所・短所・客観的根拠・ユーザー評価・採点根拠の内容と概ね整合しており妥当である。',
    overrated:
      '客観的根拠や実レビューの裏付けが乏しく推測中心である、または重大な欠点・信頼性リスクがあるにもかかわらず、現在のスコアが甘く高すぎる。',
    underrated:
      '明確な長所や高い評価があるにもかかわらず、些細な欠点や過度な減点によって現在のスコアが厳しく低すぎる。',
    rationale_mismatch: '記述されている採点根拠・長所短所のトーンと、実際のスコア数値が明らかに矛盾・乖離している。',
  },
};

export const SCORE_AUDIT_CACHE_VERSION = 2;
const SPECULATIVE_REGEX = /推測|予想|思われる|だろう/;
const PRICE_NUMBER_REGEX = /[^\d.]/g;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 価格文字列（例: "￥5,132"）を数値に変換する。
 */
export function parsePriceNumber(priceStr: unknown): number | undefined {
  if (typeof priceStr === 'number' && Number.isFinite(priceStr) && priceStr > 0) {
    return priceStr;
  }
  if (typeof priceStr !== 'string') return undefined;
  const cleaned = priceStr.replace(PRICE_NUMBER_REGEX, '');
  if (!cleaned) return undefined;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

/**
 * 監査対象フィールドおよび価格・体験談情報からSHA-256ハッシュ（先頭16文字）を算出する。
 * buildAuditInputText および evaluatePreFilter が参照する全情報を含めることで、
 * 価格変動や体験談更新を見逃さず、入力不変時のみAPI呼び出しを省略できる。
 */
export function calculateScoreAuditHash(input: ScoreAuditInput): string {
  const payload = [
    input.productName.trim(),
    String(input.score),
    input.scoreRationale.trim(),
    input.positivePoints.join('|'),
    input.negativePoints.join('|'),
    input.cons.join('|'),
    input.userImpression.trim(),
    input.userStoriesText.trim(),
    String(input.sourcesCount),
    String(input.investigatedPrice ?? ''),
    String(input.currentPrice ?? ''),
    String(input.savingsPercentage ?? ''),
  ].join('::');

  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

/**
 * ローカルのルールベースによる事前トリアージ。
 * APIコール数を削減するため、異常スコアの可能性がある商品のみを抽出する。
 */
export function evaluatePreFilter(input: ScoreAuditInput): PreFilterMatch | null {
  const reasons: string[] = [];
  let priority = 0;

  if (input.score >= 92) {
    reasons.push(`extreme_high_score(${input.score})`);
    priority += input.score >= 95 ? 40 : 30;
  } else if (input.score <= 55) {
    reasons.push(`extreme_low_score(${input.score})`);
    priority += input.score <= 45 ? 40 : 30;
  }

  if (input.score >= 92 && input.sourcesCount <= 1) {
    reasons.push(`low_evidence_high_score(sources=${input.sourcesCount})`);
    priority += 35;
  }

  const combinedText = `${input.userStoriesText}\n${input.userImpression}`;
  if (input.score >= 75 && SPECULATIVE_REGEX.test(combinedText)) {
    reasons.push('speculative_high_score');
    priority += 40;
  }

  const totalNegatives = input.negativePoints.length + input.cons.length;
  if (input.score >= 88 && totalNegatives >= 2 && !input.scoreRationale.includes('減点')) {
    reasons.push(`missing_deduction(negatives=${totalNegatives})`);
    priority += 30;
  }

  if (
    input.investigatedPrice &&
    input.currentPrice &&
    Math.abs(input.currentPrice - input.investigatedPrice) / input.investigatedPrice >= 0.3
  ) {
    reasons.push('major_price_change');
    priority += 20;
  }

  if (reasons.length === 0) {
    return null;
  }

  return { priority, reasons };
}

/**
 * Gemini Decision 1 へ渡す入力テキストを構築する。
 */
export function buildAuditInputText(input: ScoreAuditInput): string {
  const lines: string[] = [
    `商品名: ${input.productName}`,
    `現在のスコア: ${input.score}点`,
    `出典(sources)件数: ${input.sourcesCount}件`,
  ];

  if (input.currentPriceFormatted) {
    const discount = input.savingsPercentage ? ` (割引率: ${input.savingsPercentage}%)` : '';
    lines.push(`現在価格: ${input.currentPriceFormatted}${discount}`);
  }
  if (input.investigatedPrice) {
    lines.push(`調査時価格: ￥${input.investigatedPrice.toLocaleString('en-US')}`);
  }

  lines.push(`採点根拠(scoreRationale):\n${input.scoreRationale}`);

  if (input.positivePoints.length > 0) {
    lines.push(`長所:\n- ${input.positivePoints.slice(0, 4).join('\n- ')}`);
  }
  const mergedNegatives = [...input.negativePoints, ...input.cons].slice(0, 5);
  if (mergedNegatives.length > 0) {
    lines.push(`短所・注意点:\n- ${mergedNegatives.join('\n- ')}`);
  }
  if (input.userImpression) {
    lines.push(`ユーザー評価要約: ${input.userImpression}`);
  }
  if (input.userStoriesText) {
    lines.push(`ユーザー体験談抜粋:\n${input.userStoriesText.slice(0, 400)}`);
  }

  return lines.join('\n\n');
}

export interface ScoreVerdict {
  isAnomaly: boolean;
  choice: ScoreAuditChoice;
  confidence: number;
  appropriateProb: number;
}

/**
 * 判定レスポンスから異常スコアかどうかを判定する。
 * 回答キーが欠落している場合は null を返し、呼び出し側で判定なしとして扱う。
 */
export function isScoreAnomaly(
  answer: DecisionChoiceAnswer | undefined,
  anomalyConfidenceThreshold = 0.55,
  appropriateMaxProb = 0.35,
): ScoreVerdict | null {
  if (!answer?.choice) {
    return null;
  }

  const rawChoice = answer.choice as ScoreAuditChoice;
  const confidence = answer.confidence ?? 0;
  const appropriateProb = answer.probabilities?.appropriate ?? (rawChoice === 'appropriate' ? confidence : 0);

  const byChoice = rawChoice !== 'appropriate' && confidence >= anomalyConfidenceThreshold;
  const byLowAppropriate = appropriateProb < appropriateMaxProb;

  return {
    isAnomaly: byChoice || byLowAppropriate,
    choice: rawChoice,
    confidence,
    appropriateProb,
  };
}

export class ScoreAuditCache {
  private readonly filePath: string;
  private readonly data: ScoreAuditCacheData;

  constructor(filePath: string = path.resolve(process.cwd(), 'data/score-audit-cache.json')) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): ScoreAuditCacheData {
    if (!fs.existsSync(this.filePath)) {
      return { version: SCORE_AUDIT_CACHE_VERSION, entries: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<ScoreAuditCacheData> | null;
      const entries = parsed?.entries;
      if (parsed?.version === SCORE_AUDIT_CACHE_VERSION && entries !== null && typeof entries === 'object') {
        return { version: SCORE_AUDIT_CACHE_VERSION, entries };
      }
    } catch {
      // 破損時は新規キャッシュとして扱う
    }
    return { version: SCORE_AUDIT_CACHE_VERSION, entries: {} };
  }

  public get(asin: string): ScoreAuditCacheEntry | undefined {
    return this.data.entries[asin];
  }

  public set(asin: string, entry: ScoreAuditCacheEntry): void {
    this.data.entries[asin] = entry;
  }

  public isFresh(asin: string, inputHash: string, cacheTtlDays: number, now: Date): boolean {
    const entry = this.data.entries[asin];
    if (entry?.inputHash !== inputHash) {
      return false;
    }
    const auditedMs = Date.parse(entry.auditedAt);
    if (Number.isNaN(auditedMs)) {
      return false;
    }
    return now.getTime() - auditedMs < cacheTtlDays * MS_PER_DAY;
  }

  public save(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => asString(v)) : [];
}

function extractUserStoriesText(storiesRaw: unknown): string {
  if (!Array.isArray(storiesRaw)) return '';
  return storiesRaw
    .map((s) => (typeof s === 'object' && s !== null ? asString((s as Record<string, unknown>).experience) : ''))
    .filter(Boolean)
    .join('\n');
}

function parseInvestigationFile(filePath: string, asin: string, paapiCache: CreatorsAPICache): ScoreAuditInput | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { analysis?: Record<string, unknown> };
    const a = raw?.analysis;
    if (!a || typeof a !== 'object') return null;

    const rec = a.recommendation as Record<string, unknown> | undefined;
    const score = rec?.score;
    if (typeof score !== 'number' || Number.isNaN(score)) return null;

    const cached = paapiCache.get(asin, { ignoreExpiration: true });
    return {
      asin,
      productName: asString(a.productName, asin),
      score,
      scoreRationale: asString(rec?.scoreRationale),
      positivePoints: asStringArray(a.positivePoints),
      negativePoints: asStringArray(a.negativePoints),
      cons: asStringArray(rec?.cons),
      userImpression: asString(a.userImpression),
      userStoriesText: extractUserStoriesText(a.userStories),
      sourcesCount: Array.isArray(a.sources) ? a.sources.length : 0,
      lastInvestigated: typeof a.lastInvestigated === 'string' ? a.lastInvestigated : undefined,
      investigatedPrice: parsePriceNumber(a.investigatedPrice),
      currentPrice: cached?.price?.amount,
      currentPriceFormatted: cached?.price?.formatted,
      savingsPercentage: cached?.savingsPercentage,
    };
  } catch {
    return null;
  }
}

interface PreparedCandidate {
  input: ScoreAuditInput;
  match: PreFilterMatch;
  inputHash: string;
  prevAuditedAt: number;
}

export class ScoreAnomalyAuditor {
  private readonly decisionClient: Pick<GeminiDecisionClient, 'decide'> | undefined;
  private readonly auditCache: ScoreAuditCache;
  private readonly logger = Logger.getInstance();

  constructor(options: { decisionClient?: Pick<GeminiDecisionClient, 'decide'>; auditCache?: ScoreAuditCache } = {}) {
    this.decisionClient = options.decisionClient;
    this.auditCache = options.auditCache ?? new ScoreAuditCache();
  }

  /**
   * 調査JSONディレクトリとPA-APIキャッシュから監査対象を読み込む。
   */
  public static loadInputsFromDisk(
    investigationsDir: string = path.resolve(process.cwd(), 'data/investigations'),
    paapiCache: CreatorsAPICache = new CreatorsAPICache(),
  ): ScoreAuditInput[] {
    if (!fs.existsSync(investigationsDir)) {
      return [];
    }

    const files = fs.readdirSync(investigationsDir).filter((f) => f.endsWith('.json'));
    const inputs: ScoreAuditInput[] = [];

    for (const file of files) {
      const parsed = parseInvestigationFile(
        path.join(investigationsDir, file),
        file.replace(/\.json$/, ''),
        paapiCache,
      );
      if (parsed) {
        inputs.push(parsed);
      }
    }

    return inputs;
  }

  private isInCooldown(lastInvestigated: string | undefined, cooldownDays: number, now: Date): boolean {
    if (!lastInvestigated || cooldownDays <= 0) return false;
    const invMs = Date.parse(lastInvestigated);
    if (Number.isNaN(invMs)) return false;
    return now.getTime() - invMs < cooldownDays * MS_PER_DAY;
  }

  private isCachedEntryAnomaly(
    entry: ScoreAuditCacheEntry,
    anomalyConfidenceThreshold: number,
    appropriateMaxProb: number,
  ): boolean {
    const byChoice = entry.choice !== 'appropriate' && entry.confidence >= anomalyConfidenceThreshold;
    const byLowAppropriate = entry.appropriateProb < appropriateMaxProb;
    return byChoice || byLowAppropriate;
  }

  private prepareCandidates(
    inputs: ScoreAuditInput[],
    config: {
      cooldownDays: number;
      cacheTtlDays: number;
      anomalyConfidenceThreshold: number;
      appropriateMaxProb: number;
      now: Date;
    },
  ): {
    skippedByCooldown: number;
    skippedByCache: number;
    pendingCachedAnomalies: ScoreAnomalyFinding[];
    preFilteredAll: PreparedCandidate[];
  } {
    let skippedByCooldown = 0;
    let skippedByCache = 0;
    const pendingCachedAnomalies: ScoreAnomalyFinding[] = [];
    const preFilteredAll: PreparedCandidate[] = [];

    for (const input of inputs) {
      const match = evaluatePreFilter(input);
      if (!match) continue;

      if (this.isInCooldown(input.lastInvestigated, config.cooldownDays, config.now)) {
        skippedByCooldown++;
        continue;
      }

      const inputHash = calculateScoreAuditHash(input);
      if (this.auditCache.isFresh(input.asin, inputHash, config.cacheTtlDays, config.now)) {
        const cachedEntry = this.auditCache.get(input.asin);
        if (
          cachedEntry &&
          this.isCachedEntryAnomaly(cachedEntry, config.anomalyConfidenceThreshold, config.appropriateMaxProb)
        ) {
          pendingCachedAnomalies.push({
            asin: input.asin,
            productName: input.productName,
            score: input.score,
            choice: cachedEntry.choice,
            confidence: cachedEntry.confidence,
            appropriateProb: cachedEntry.appropriateProb,
            preFilterReasons: match.reasons,
            priority: match.priority,
            fromCache: true,
          });
        } else {
          skippedByCache++;
        }
        continue;
      }

      const cachedEntry = this.auditCache.get(input.asin);
      const prevAuditedAt = cachedEntry ? Date.parse(cachedEntry.auditedAt) || 0 : 0;
      preFilteredAll.push({ input, match, inputHash, prevAuditedAt });
    }

    pendingCachedAnomalies.sort((a, b) => b.confidence - a.confidence || b.priority - a.priority);
    preFilteredAll.sort((a, b) => {
      if (b.match.priority !== a.match.priority) return b.match.priority - a.match.priority;
      if (a.prevAuditedAt !== b.prevAuditedAt) return a.prevAuditedAt - b.prevAuditedAt;
      return a.input.asin.localeCompare(b.input.asin);
    });

    return { skippedByCooldown, skippedByCache, pendingCachedAnomalies, preFilteredAll };
  }

  private async evaluateCandidateWithApi(
    candidate: PreparedCandidate,
    config: { anomalyConfidenceThreshold: number; appropriateMaxProb: number; now: Date },
  ): Promise<{ finding: ScoreAnomalyFinding | null; missingAnswer: boolean; cacheUpdated: boolean }> {
    if (!this.decisionClient) {
      return { finding: null, missingAnswer: false, cacheUpdated: false };
    }

    const response = await this.decisionClient.decide({
      model: GEMINI_DECISION_MODEL,
      input: buildAuditInputText(candidate.input),
      questions: { score_validity: SCORE_AUDIT_QUESTION },
    });

    const verdict = isScoreAnomaly(
      response.answers?.score_validity,
      config.anomalyConfidenceThreshold,
      config.appropriateMaxProb,
    );

    if (!verdict) {
      this.logger.warn(`Missing 'score_validity' answer for ${candidate.input.asin}; skipping cache and anomaly flag.`);
      return { finding: null, missingAnswer: true, cacheUpdated: false };
    }

    this.auditCache.set(candidate.input.asin, {
      inputHash: candidate.inputHash,
      choice: verdict.choice,
      confidence: verdict.confidence,
      appropriateProb: verdict.appropriateProb,
      isAnomaly: verdict.isAnomaly,
      auditedAt: config.now.toISOString(),
    });

    const finding: ScoreAnomalyFinding | null = verdict.isAnomaly
      ? {
          asin: candidate.input.asin,
          productName: candidate.input.productName,
          score: candidate.input.score,
          choice: verdict.choice,
          confidence: verdict.confidence,
          appropriateProb: verdict.appropriateProb,
          preFilterReasons: candidate.match.reasons,
          priority: candidate.match.priority,
          fromCache: false,
        }
      : null;

    return { finding, missingAnswer: false, cacheUpdated: true };
  }

  private async runApiAuditLoop(
    preFilteredAll: PreparedCandidate[],
    findings: ScoreAnomalyFinding[],
    config: {
      maxFindings: number;
      maxApiCalls: number;
      delayMs: number;
      anomalyConfidenceThreshold: number;
      appropriateMaxProb: number;
      now: Date;
      sleepFn: (ms: number) => Promise<void>;
    },
  ): Promise<{
    apiCallsMade: number;
    cacheUpdated: boolean;
    abortedByApiError: boolean;
    missingAnswerAsins: string[];
  }> {
    let apiCallsMade = 0;
    let cacheUpdated = false;
    let abortedByApiError = false;
    const missingAnswerAsins: string[] = [];

    for (const candidate of preFilteredAll) {
      if (findings.length >= config.maxFindings || apiCallsMade >= config.maxApiCalls) {
        break;
      }
      if (apiCallsMade > 0 && config.delayMs > 0) {
        await config.sleepFn(config.delayMs);
      }

      try {
        apiCallsMade++;
        const res = await this.evaluateCandidateWithApi(candidate, {
          anomalyConfidenceThreshold: config.anomalyConfidenceThreshold,
          appropriateMaxProb: config.appropriateMaxProb,
          now: config.now,
        });
        if (res.missingAnswer) missingAnswerAsins.push(candidate.input.asin);
        if (res.cacheUpdated) cacheUpdated = true;
        if (res.finding) findings.push(res.finding);
      } catch (error) {
        abortedByApiError = true;
        this.logger.warn(
          `Stopping audit gracefully due to Decisions API error after ${apiCallsMade} calls: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        break;
      }
    }

    return { apiCallsMade, cacheUpdated, abortedByApiError, missingAnswerAsins };
  }

  /**
   * 事前トリアージ → クールダウン・キャッシュ分離判定 → Gemini Decision 2 による順次監査を実行する。
   * - 妥当とキャッシュされた商品はスキップ
   * - 異常とキャッシュされた未完了商品（inputHash未変化かつクールダウン外）はAPIを再消費せず再出力
   * - 無償APIキーのレート制限を考慮し、直列・インターバル待機・API上限・早期終了を備える
   */
  public async auditCandidates(inputs: ScoreAuditInput[], options: AuditRunOptions = {}): Promise<AuditRunResult> {
    const maxFindings = options.maxFindings ?? 3;
    const maxApiCalls = options.maxApiCalls ?? 15;
    const delayMs = options.delayMs ?? 4500;
    const cooldownDays = options.cooldownDays ?? 30;
    const cacheTtlDays = options.cacheTtlDays ?? 60;
    const anomalyConfidenceThreshold = options.anomalyConfidenceThreshold ?? 0.55;
    const appropriateMaxProb = options.appropriateMaxProb ?? 0.35;
    const dryRun = options.dryRun ?? false;
    const now = options.now ?? new Date();
    const sleepFn = options.sleepFn ?? defaultSleep;

    const { skippedByCooldown, skippedByCache, pendingCachedAnomalies, preFilteredAll } = this.prepareCandidates(
      inputs,
      { cooldownDays, cacheTtlDays, anomalyConfidenceThreshold, appropriateMaxProb, now },
    );

    const preFilteredCandidates = preFilteredAll.map(({ input, match }) => ({ input, match }));

    if (dryRun || !this.decisionClient) {
      return {
        totalScanned: inputs.length,
        preFilteredCount: preFilteredCandidates.length,
        skippedByCooldown,
        skippedByCache,
        reusedAnomalyFromCache: 0,
        apiCallsMade: 0,
        missingAnswerAsins: [],
        abortedByApiError: false,
        findings: [],
        preFilteredCandidates,
      };
    }

    const findings = pendingCachedAnomalies.slice(0, maxFindings);
    const reusedAnomalyFromCache = findings.length;

    const { apiCallsMade, cacheUpdated, abortedByApiError, missingAnswerAsins } = await this.runApiAuditLoop(
      preFilteredAll,
      findings,
      { maxFindings, maxApiCalls, delayMs, anomalyConfidenceThreshold, appropriateMaxProb, now, sleepFn },
    );

    if (cacheUpdated) {
      this.auditCache.save();
    }

    findings.sort((a, b) => b.confidence - a.confidence || b.priority - a.priority);

    return {
      totalScanned: inputs.length,
      preFilteredCount: preFilteredCandidates.length,
      skippedByCooldown,
      skippedByCache,
      reusedAnomalyFromCache,
      apiCallsMade,
      missingAnswerAsins,
      abortedByApiError,
      findings,
      preFilteredCandidates,
    };
  }
}
