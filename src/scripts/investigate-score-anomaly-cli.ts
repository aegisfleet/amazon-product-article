#!/usr/bin/env ts-node
/**
 * Investigate Score Anomaly CLI
 * Gemini Decision 1 を用いてスコアが異常に高い／低い商品を検出し、再調査プロンプトを生成する。
 *
 * モード:
 *   1. デフォルト (--find-asins): 事前トリアージ + Decision 1 で異常ASINを抽出し GITHUB_OUTPUT に出力
 *   2. --investigate: latest-session.json を読み込んで agy 再調査プロンプトを生成
 *   3. --dry-run: APIを呼び出さず、事前トリアージ結果のみ表示
 *
 * 環境変数 (無償APIキーのレート制限を考慮したデフォルト値):
 *   MAX_INVESTIGATION_PRODUCTS - 再調査する最大件数（デフォルト: 3）
 *   SCORE_AUDIT_MAX_API_CALLS  - 1回の実行での最大API呼び出し回数（デフォルト: 15）
 *   SCORE_AUDIT_DELAY_MS       - リクエスト間の待機時間ms（デフォルト: 4500）
 *   SCORE_AUDIT_COOLDOWN_DAYS  - 再調査済み商品のクールダウン日数（デフォルト: 30）
 *   SCORE_AUDIT_CACHE_TTL_DAYS - 監査キャッシュ有効日数（デフォルト: 60）
 */

import 'dotenv/config';
import { GeminiDecisionClient } from '../category/classifier/GeminiDecisionClient';
import { setGitHubOutput } from '../utils/github-actions';
import { Logger } from '../utils/Logger';
import { generateInvestigationPromptsFromSession } from './investigation-cli';
import { ScoreAnomalyAuditor } from './score-anomaly/ScoreAnomalyAuditor';

const logger = Logger.getInstance();

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) || parsed < 0 ? fallback : parsed;
}

async function findAndOutputAnomalyAsins(maxProducts: number, dryRun: boolean): Promise<void> {
  const maxApiCalls = parsePositiveInt(process.env.SCORE_AUDIT_MAX_API_CALLS, 15);
  const delayMs = parsePositiveInt(process.env.SCORE_AUDIT_DELAY_MS, 4500);
  const cooldownDays = parsePositiveInt(process.env.SCORE_AUDIT_COOLDOWN_DAYS, 30);
  const cacheTtlDays = parsePositiveInt(process.env.SCORE_AUDIT_CACHE_TTL_DAYS, 60);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!dryRun && !apiKey) {
    logger.warn('GEMINI_API_KEY is not configured. Skipping score anomaly detection.');
    await setGitHubOutput('asins', '');
    await setGitHubOutput('products-found', 'false');
    return;
  }

  logger.info(
    `Starting score anomaly audit (maxFindings: ${maxProducts}, maxApiCalls: ${maxApiCalls}, delayMs: ${delayMs}, cooldown: ${cooldownDays}d, dryRun: ${dryRun})...`,
  );

  const inputs = ScoreAnomalyAuditor.loadInputsFromDisk();
  // 呼び出し回数上限と待機間隔をScoreAnomalyAuditor側で一元管理するためmaxRetries: 0を指定
  const decisionClient = !dryRun && apiKey ? new GeminiDecisionClient({ apiKey, maxRetries: 0 }) : undefined;
  const auditor = new ScoreAnomalyAuditor(decisionClient ? { decisionClient } : {});

  const result = await auditor.auditCandidates(inputs, {
    maxFindings: maxProducts,
    maxApiCalls,
    delayMs,
    cooldownDays,
    cacheTtlDays,
    dryRun,
  });

  logger.info(
    `Audit summary: scanned=${result.totalScanned}, preFiltered=${result.preFilteredCount}, skippedCooldown=${result.skippedByCooldown}, skippedCache=${result.skippedByCache}, reusedAnomaly=${result.reusedAnomalyFromCache}, apiCalls=${result.apiCallsMade}, missingAnswers=${result.missingAnswerAsins.length}, findings=${result.findings.length}`,
  );

  if (dryRun) {
    for (const candidate of result.preFilteredCandidates.slice(0, 10)) {
      logger.info(
        `[DRY-RUN] ${candidate.input.asin} (score=${candidate.input.score}, priority=${candidate.match.priority}) reasons=[${candidate.match.reasons.join(', ')}] ${candidate.input.productName}`,
      );
    }
    return;
  }

  if (result.findings.length === 0) {
    logger.info('No score anomaly candidates found in this run.');
    await setGitHubOutput('asins', '');
    await setGitHubOutput('products-found', 'false');
    return;
  }

  for (const f of result.findings) {
    logger.info(
      `[ANOMALY] ${f.asin} (${f.productName}) score=${f.score} -> choice=${f.choice} (conf=${f.confidence.toFixed(3)}, appropriateProb=${f.appropriateProb.toFixed(3)})`,
    );
  }

  const asins = result.findings
    .slice(0, maxProducts)
    .map((f) => f.asin)
    .join(',');

  await setGitHubOutput('asins', asins);
  await setGitHubOutput('products-found', 'true');
}

async function main(): Promise<void> {
  const maxProducts = parsePositiveInt(process.env.MAX_INVESTIGATION_PRODUCTS, 3);
  const isInvestigateMode = process.argv.includes('--investigate');
  const isDryRun = process.argv.includes('--dry-run');

  try {
    if (isInvestigateMode) {
      await generateInvestigationPromptsFromSession(maxProducts, false);
    } else {
      await findAndOutputAnomalyAsins(maxProducts, isDryRun);
    }
    process.exit(0);
  } catch (error) {
    logger.error('Score anomaly investigation failed:', error);
    await setGitHubOutput('prompts-generated', '0');
    await setGitHubOutput('has-prompts', 'false');
    await setGitHubOutput('products-found', 'false');
    process.exit(1);
  }
}

void main().catch((error) => {
  console.error('Unhandled error:', error);
  process.exit(1);
});
