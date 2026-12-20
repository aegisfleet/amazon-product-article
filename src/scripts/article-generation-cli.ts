#!/usr/bin/env ts-node

/**
 * Article Generation CLI Script
 * GitHub Actions から実行される記事生成・公開スクリプト
 *
 * 環境変数:
 *   AMAZON_PARTNER_TAG - Amazon アソシエイトパートナータグ
 *   GITHUB_TOKEN - GitHub トークン（コミット用）
 *   GITHUB_REPOSITORY - GitHubリポジトリ（owner/repo形式）
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import { CreatorsAPICache } from '../api/CreatorsAPICache';
import { CreatorsAPIClient } from '../api/CreatorsAPIClient';
import { ArticleGenerator } from '../article/ArticleGenerator';
import { GitHubPublisher } from '../github/GitHubPublisher';
import { type InvestigationFileContent, InvestigationFileSchema } from '../schemas/InvestigationSchema';
import type { GeneratedArticle } from '../types/ArticleTypes';
import type { CompetitiveProduct, InvestigationResult, SourceReference } from '../types/InvestigationTypes';
import type { Product, ProductDetail } from '../types/Product';
import { setGitHubOutput } from '../utils/github-actions';
import { Logger } from '../utils/Logger';

const execFileAsync = promisify(execFile);

const logger = Logger.getInstance();

// Load environment variables
dotenv.config();

interface CLIOptions {
  partnerTag: string;
  applicationId: string;
  credentialId: string;
  credentialSecret: string;
  githubToken: string | undefined;
  githubRepository: string | undefined;
}

export interface InvestigationData {
  product: Product;
  investigation: InvestigationResult;
  timestamp: string;
}

function getOptions(): CLIOptions {
  const partnerTag = process.env.AMAZON_PARTNER_TAG || '';
  const applicationId = process.env.AMAZON_CREATORS_APPLICATION_ID || '';
  const credentialId = process.env.AMAZON_CREATORS_CREDENTIAL_ID || '';
  const credentialSecret = process.env.AMAZON_CREATORS_CREDENTIAL_SECRET || '';
  const githubToken = process.env.GITHUB_TOKEN;
  const githubRepository = process.env.GITHUB_REPOSITORY;

  if (!partnerTag) {
    logger.warn('AMAZON_PARTNER_TAG not set, affiliate links will be incomplete');
  }

  if (!applicationId || !credentialId || !credentialSecret) {
    logger.warn('Creators API credentials not set, live product data will not be fetched');
  }

  return {
    partnerTag,
    applicationId,
    credentialId,
    credentialSecret,
    githubToken,
    githubRepository,
  };
}

/**
 * 調査結果の作成日時を解決する
 */
async function resolveGeneratedAt(filePath: string, lastInvestigated?: string): Promise<Date> {
  if (lastInvestigated) {
    const parsedDate = new Date(lastInvestigated);
    if (!Number.isNaN(parsedDate.getTime())) {
      return parsedDate;
    }
  }
  const stats = await fs.stat(filePath);
  return stats.mtime;
}

/**
 * 検証済みJSONのanalysisデータをInvestigationResult['analysis']形式に変換する
 */
function buildAnalysis(rawAnalysis: InvestigationFileContent['analysis']): InvestigationResult['analysis'] {
  const analysis: InvestigationResult['analysis'] = {
    positivePoints: rawAnalysis.positivePoints,
    negativePoints: rawAnalysis.negativePoints,
    useCases: rawAnalysis.useCases,
    userImpression: rawAnalysis.userImpression,
    recommendation: {
      ...rawAnalysis.recommendation,
      targetUsers: rawAnalysis.recommendation.targetUsers,
      pros: rawAnalysis.recommendation.pros,
      cons: rawAnalysis.recommendation.cons,
      score: rawAnalysis.recommendation.score,
    },
    competitiveAnalysis: rawAnalysis.competitiveAnalysis.map((c) => {
      const comp: CompetitiveProduct = {
        name: c.name,
        priceComparison: c.priceComparison,
        featureComparison: c.featureComparison,
        differentiators: c.differentiators,
      };
      if (c.asin) comp.asin = c.asin;
      return comp;
    }),
    sources: rawAnalysis.sources.map((s) => {
      const ref: SourceReference = {
        name: s.name,
      };
      if (s.url) ref.url = s.url;
      if (s.tier && s.tier !== 'primary') ref.tier = s.tier;
      if (s.evidenceType) ref.evidenceType = s.evidenceType;
      if (s.publishedAt) ref.publishedAt = s.publishedAt;
      if (s.author) ref.author = s.author;
      if (s.conflictOfInterest) ref.conflictOfInterest = s.conflictOfInterest;
      if (s.notes) ref.notes = s.notes;
      return ref;
    }),
    userStories: (rawAnalysis.userStories || []).map((s) => ({
      userType: s.userType,
      scenario: s.scenario,
      experience: s.experience,
      sentiment: s.sentiment,
    })),
  };

  // その他の optional フィールドを安全に設定（exactOptionalPropertyTypes対策）
  if (rawAnalysis.productName) analysis.productName = rawAnalysis.productName;
  if (rawAnalysis.parentAsin) analysis.parentAsin = rawAnalysis.parentAsin;
  if (rawAnalysis.lastInvestigated) analysis.lastInvestigated = rawAnalysis.lastInvestigated;
  if (rawAnalysis.investigatedPrice) analysis.investigatedPrice = rawAnalysis.investigatedPrice;
  if (rawAnalysis.productDescription) analysis.productDescription = rawAnalysis.productDescription;
  if (rawAnalysis.productUsage) analysis.productUsage = rawAnalysis.productUsage;
  if (rawAnalysis.technicalSpecs) analysis.technicalSpecs = rawAnalysis.technicalSpecs;

  return analysis;
}

/**
 * 単一の調査結果ファイルをロードし、検証および変換を実行する
 */
async function loadAndValidateInvestigation(filePath: string): Promise<InvestigationData | null> {
  try {
    const rawData = await fs.readFile(filePath, 'utf-8');
    const jsonParsed: unknown = JSON.parse(rawData);
    const validation = InvestigationFileSchema.safeParse(jsonParsed);

    if (!validation.success) {
      logger.warn(`Invalid investigation file format ${filePath}:`, validation.error);
      return null;
    }

    const parsed = validation.data;

    const fileName = path.basename(filePath);
    // Skip if not a JSON file or is summary
    if (!fileName.endsWith('.json') || fileName === 'latest-summary.json') {
      return null;
    }

    // ファイル名からASINを抽出 (e.g., "B07DZZJ2B9.json" -> "B07DZZJ2B9")
    const asin = path.basename(fileName, '.json');

    // 最小限のProduct情報を構築（ASINのみ必須、他はプレースホルダー）
    const product: Product = {
      asin,
      title: `Product ${asin}`, // タイトルは後で記事生成時に更新可能
      category: '',
      price: { amount: 0, currency: 'JPY', formatted: '' },
      images: { primary: '', thumbnails: [] },
      specifications: {},
      rating: { average: 0, count: 0 },
    };

    const generatedAt = await resolveGeneratedAt(filePath, parsed.analysis.lastInvestigated);
    const analysis = buildAnalysis(parsed.analysis);

    // InvestigationResultを構築
    const investigation: InvestigationResult = {
      sessionId: `file-${asin}`,
      product,
      analysis,
      generatedAt,
    };

    return {
      product,
      investigation,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      logger.warn(`File not found: ${filePath}, skipping`);
      return null;
    }
    logger.warn(`Failed to load investigation file ${filePath}:`, error);
    return null;
  }
}

/**
 * チャンク単位で調査結果ファイルを並行ロード・検証する
 */
async function loadInvestigationChunk(chunk: string[]): Promise<InvestigationData[]> {
  const chunkResults = await Promise.all(chunk.map((filePath) => loadAndValidateInvestigation(filePath)));
  return chunkResults.filter((result): result is InvestigationData => result !== null);
}

/**
 * ファイル名からASINを抽出し、JSON構造を変換してInvestigationDataを構築
 */
export async function loadInvestigationResults(targetFiles?: string[]): Promise<InvestigationData[]> {
  const investigationsDir = path.join(process.cwd(), 'data', 'investigations');
  let filesToProcess: string[];

  if (targetFiles && targetFiles.length > 0) {
    filesToProcess = targetFiles;
  } else {
    try {
      const files = await fs.readdir(investigationsDir);
      filesToProcess = files
        .filter((f) => f.endsWith('.json') && f !== 'latest-summary.json')
        .map((f) => path.join(investigationsDir, f));
    } catch (error) {
      logger.error('Failed to read investigations directory:', error);
      return [];
    }
  }

  const results: InvestigationData[] = [];
  const chunkSize = 50;

  for (let i = 0; i < filesToProcess.length; i += chunkSize) {
    const chunk = filesToProcess.slice(i, i + chunkSize);
    // 意図的なバッチスロットリング: 7000件超の同時オープンによるEMFILE(Too many open files)エラーを防ぐ
    // eslint-disable-next-line no-await-in-loop
    const chunkResults = await loadInvestigationChunk(chunk);
    results.push(...chunkResults);
  }

  return results;
}

/**
 * 既存の記事ファイル（content/articles/${asin}.md）から初回公開日（date）を取得する
 */
async function getExistingArticlePublishDate(asin: string): Promise<Date | null> {
  try {
    const articlePath = path.join(process.cwd(), 'content', 'articles', `${asin}.md`);
    const content = await fs.readFile(articlePath, 'utf-8');
    const match = /^date:\s*["']?(\d{4}-\d{2}-\d{2})["']?/m.exec(content);
    if (match?.[1]) {
      const parsedDate = new Date(match[1]);
      if (!Number.isNaN(parsedDate.getTime())) {
        return parsedDate;
      }
    }
  } catch {
    // 記事が存在しない、または読み込み失敗時は無視
  }
  return null;
}

async function ensureOutputDirectories(): Promise<void> {
  const dirs = [path.join(process.cwd(), 'content', 'articles')];
  await Promise.all(dirs.map((dir) => fs.mkdir(dir, { recursive: true })));
}

export async function saveArticle(article: GeneratedArticle, asin: string): Promise<string> {
  if (!/^[A-Z0-9]{10}$/i.test(asin)) {
    throw new Error(`Invalid ASIN format: ${asin}`);
  }

  const articlesDir = path.join(process.cwd(), 'content', 'articles');
  const filename = `${asin}.md`;
  const filePath = path.join(articlesDir, filename);

  await fs.writeFile(filePath, article.content);
  logger.debug(`Article saved: ${filename}`);

  return filePath;
}

/**
 * CLI引数を解析する
 */
function parseArguments(): { skipCreatorsApi: boolean; targetFiles: string[] } {
  const args = process.argv.slice(2);
  const skipCreatorsApi = args.includes('--skip-creators-api') || args.includes('--skip-paapi');
  const targetFiles = args.filter((arg) => arg.endsWith('.json'));

  const asinIndex = args.indexOf('--asin');
  if (asinIndex !== -1 && asinIndex + 1 < args.length) {
    const asin = args[asinIndex + 1];
    if (asin && !asin.startsWith('-')) {
      const asinFile = path.join(process.cwd(), 'data', 'investigations', `${asin}.json`);
      targetFiles.push(asinFile);
      logger.info(`Targeting ASIN via flag: ${asin}`);
    }
  }

  return { skipCreatorsApi, targetFiles };
}

/**
 * GitHubPublisher を初期化する
 */
function initializePublisher(options: CLIOptions): GitHubPublisher | undefined {
  if (options.githubToken && options.githubRepository) {
    const [owner, repo] = options.githubRepository.split('/');
    return new GitHubPublisher({
      token: options.githubToken,
      owner: owner || '',
      repo: repo || '',
      branch: 'main',
    });
  }
  return undefined;
}

/**
 * Creators API クライアントとキャッシュを初期化・認証する
 */
function initializeCreatorsAPI(
  options: CLIOptions,
  skipCreatorsApi: boolean,
): { client: CreatorsAPIClient; cache: CreatorsAPICache; useApi: boolean } {
  const client = new CreatorsAPIClient();
  const cache = new CreatorsAPICache();
  const useApi =
    !skipCreatorsApi &&
    !!(options.applicationId && options.credentialId && options.credentialSecret && options.partnerTag);

  if (useApi) {
    try {
      client.authenticate(options.applicationId, options.credentialId, options.credentialSecret, options.partnerTag);
      logger.info('Creators API client authenticated');
    } catch (error) {
      logger.error('Failed to authenticate Creators API client:', error);
      throw error;
    }
  }

  return { client, cache, useApi };
}

/**
 * 商品情報のバッチ取得を実行する
 */
/**
 * 調査結果から全ての ASIN を収集する
 */
function collectAsinsFromInvestigations(investigations: InvestigationData[]): Set<string> {
  const asins = new Set<string>();
  for (const data of investigations) {
    asins.add(data.product.asin);
    for (const comp of data.investigation.analysis.competitiveAnalysis) {
      if (comp.asin) asins.add(comp.asin);
    }
  }
  return asins;
}

/**
 * キャッシュの状態に基づいて ASIN をカテゴリ分けする
 */
export function categorizeAsins(
  asins: Set<string>,
  cache: CreatorsAPICache,
  maxFetchLimitOverride?: number,
): {
  missingAsins: string[];
  stats: {
    total: number;
    cacheHit: number;
    invalid: number;
    validMissing: number;
    brandNewMissing: number;
    expiredMissing: number;
    retryPerm: number;
    deferred: number;
  };
} {
  const asinsArray = Array.from(asins);
  const brandNewMissing: string[] = [];
  const expiredMissing: string[] = [];
  const expiredPerm: string[] = [];
  const ignored: string[] = [];

  for (const asin of asinsArray) {
    if (cache.get(asin)) {
      ignored.push(asin);
    } else if (cache.isExpiredPermanentInvalid(asin)) {
      expiredPerm.push(asin);
    } else if (cache.isInvalid(asin)) {
      ignored.push(asin);
    } else if (cache.get(asin, { ignoreExpiration: true, allowInvalid: true })) {
      // 既存キャッシュが存在するが有効期限切れ
      expiredMissing.push(asin);
    } else {
      // キャッシュに一切データが存在しない完全新規
      brandNewMissing.push(asin);
    }
  }

  // 恒久無効（permanent_invalid）のうちTTL期限切れの再試行上限数:
  // 環境変数指定があればそれを優先、なければデフォルト 20（過度なAPI負荷を防ぎつつ段階的に回復）
  let permanentInvalidRetryLimit = 20;
  if (
    process.env.PERMANENT_INVALID_RETRY_LIMIT !== undefined &&
    !Number.isNaN(Number(process.env.PERMANENT_INVALID_RETRY_LIMIT))
  ) {
    permanentInvalidRetryLimit = Math.max(0, Number(process.env.PERMANENT_INVALID_RETRY_LIMIT));
  }
  const retries = expiredPerm.slice(0, permanentInvalidRetryLimit);
  const unretriedPerm = expiredPerm.slice(permanentInvalidRetryLimit);

  // リトライされなかった期限切れ permanent_invalid は ignored に戻して統計の整合性を保つ
  ignored.push(...unretriedPerm);

  // 完全新規（brandNewMissing）を最優先で取得し、その後に期限切れ（expiredMissing）を取得する
  const allMissing = [...brandNewMissing, ...expiredMissing, ...retries];

  // 上限件数の決定: 引数指定 > 環境変数 MAX_FETCH_ASINS > デフォルト 5000
  let maxFetchLimit = 5000;
  if (maxFetchLimitOverride !== undefined) {
    maxFetchLimit = maxFetchLimitOverride;
  } else if (process.env.MAX_FETCH_ASINS === 'unlimited') {
    maxFetchLimit = Number.POSITIVE_INFINITY;
  } else if (process.env.MAX_FETCH_ASINS !== undefined && !Number.isNaN(Number(process.env.MAX_FETCH_ASINS))) {
    maxFetchLimit = Math.max(0, Number(process.env.MAX_FETCH_ASINS));
  }

  const missingAsins = allMissing.slice(0, maxFetchLimit);
  const deferred = allMissing.length - missingAsins.length;

  // ignored に unretriedPerm が含まれるため、cache.isInvalid(asin) もしくは cache.isExpiredPermanentInvalid(asin) のどちらかであれば無効と判定する
  const invalidCount = ignored.filter((asin) => cache.isInvalid(asin) || cache.isExpiredPermanentInvalid(asin)).length;

  return {
    missingAsins,
    stats: {
      total: asinsArray.length,
      cacheHit: ignored.length - invalidCount,
      invalid: invalidCount,
      validMissing: brandNewMissing.length + expiredMissing.length,
      brandNewMissing: brandNewMissing.length,
      expiredMissing: expiredMissing.length,
      retryPerm: retries.length,
      deferred,
    },
  };
}

/**
 * 個別のバッチ結果をキャッシュに反映する
 */
async function handleBatchResults(
  cache: CreatorsAPICache,
  chunk: string[],
  results: Map<string, ProductDetail>,
  permanentFailures: Set<string>,
): Promise<void> {
  for (const [asin, detail] of results.entries()) {
    cache.set(asin, detail);
  }

  for (const asin of chunk) {
    if (!results.has(asin)) {
      if (permanentFailures.has(asin)) {
        logger.debug(`Marking ASIN ${asin} as permanent_invalid (not found in Creators API)`);
        cache.markPermanentInvalid(asin);
      } else {
        logger.debug(`Marking ASIN ${asin} as invalid (temporary failure)`);
        cache.markInvalid(asin);
      }
    }
  }
  await cache.save();
}

/**
 * チャンク単位で商品情報を取得する
 */
async function fetchAsinsInBatches(
  client: CreatorsAPIClient,
  cache: CreatorsAPICache,
  missingAsins: string[],
): Promise<void> {
  const chunkSize = 10;
  for (let i = 0; i < missingAsins.length; i += chunkSize) {
    const chunk = missingAsins.slice(i, i + chunkSize);
    try {
      logger.info(
        `Fetching batch ${Math.floor(i / chunkSize) + 1}/${Math.ceil(missingAsins.length / chunkSize)} (${chunk.length} items)...`,
      );
      // 意図的な直列待機: Creators API のレートリミット（スロットリング）に抵触しないようバッチごとに順次リクエストする
      // eslint-disable-next-line no-await-in-loop
      const { results, permanentFailures } = await client.getMultipleProductDetails(chunk);

      // eslint-disable-next-line no-await-in-loop
      await handleBatchResults(cache, chunk, results, permanentFailures);

      if (i + chunkSize < missingAsins.length) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } catch (error) {
      logger.warn(`Failed to fetch batch starting with ${chunk[0]}:`, error);
    }
  }
}

/**
 * 商品情報のバッチ取得を実行する
 */
async function performBatchFetching(
  investigations: InvestigationData[],
  client: CreatorsAPIClient,
  cache: CreatorsAPICache,
): Promise<void> {
  const asins = collectAsinsFromInvestigations(investigations);
  const { missingAsins, stats } = categorizeAsins(asins, cache);

  logger.info(
    `ASINs stats: Total: ${stats.total}, Cache Hit: ${stats.cacheHit}, Known Invalid (Skipped): ${stats.invalid}, To Fetch: ${missingAsins.length} (New: ${stats.brandNewMissing}, Expired: ${stats.expiredMissing}, Retry Perm: ${stats.retryPerm}, Deferred: ${stats.deferred})`,
  );

  if (missingAsins.length > 0) {
    await fetchAsinsInBatches(client, cache, missingAsins);
  }
}
/**
 * ミリ秒Unixタイムスタンプを日本時間（JST, +09:00）のISO 8601文字列（YYYY-MM-DDTHH:mm:ss+09:00）に変換する
 */
export function formatTimestampJstIso(timestampMs: number): string {
  const jstDate = new Date(timestampMs + 9 * 60 * 60 * 1000);
  return `${jstDate.toISOString().slice(0, 19)}+09:00`;
}

/**
 * 単一記事の生成と保存を行う
 */
async function generateSingleArticle(
  data: InvestigationData,
  generator: ArticleGenerator,
  cache: CreatorsAPICache,
  options: CLIOptions,
  skipApi: boolean,
  useApi: boolean,
): Promise<{ data: InvestigationData; article: GeneratedArticle; articlePath: string } | null> {
  try {
    const cachedProduct = cache.get(data.product.asin, { ignoreExpiration: true, allowInvalid: true });
    if (cachedProduct) {
      // 最新の有効キャッシュでない場合（期限切れやinvalid/permanent_invalid）は、古いセールバッジや割引率が残存して記事に出力されるのを防ぐためクリアする
      const isFreshValid = cache.get(data.product.asin) !== null;
      if (!isFreshValid) {
        cachedProduct.dealBadge = undefined;
        cachedProduct.savingsPercentage = undefined;
        cachedProduct.dealAccessType = undefined;
      }
      // 価格の時点は priceTimestamp 基準。価格欠落の再取得で旧価格を保持した
      // 場合に、価格の鮮度が実際より新しく見えないようにする。
      const cacheTimestamp = cache.getPriceTimestamp(data.product.asin);
      const priceUpdatedAt =
        cacheTimestamp !== undefined && cacheTimestamp > 0 ? formatTimestampJstIso(cacheTimestamp) : undefined;
      data.product = {
        ...data.product,
        ...cachedProduct,
        ...(priceUpdatedAt ? { priceUpdatedAt } : {}),
      };
      data.investigation.product = data.product;
      logger.debug(`Used cached product data for ${data.product.asin}`);
    } else if (skipApi) {
      logger.debug(`Using dummy data for ${data.product.asin} (skip-creators-api mode)`);
      data.product = {
        ...data.product,
        title: `商品調査中 (${data.product.asin})`,
        category: 'その他／全般',
        price: { amount: 9999, currency: 'JPY', formatted: '¥9,999' },
        images: { primary: 'https://via.placeholder.com/500x500.png?text=No+Image', thumbnails: [] },
        specifications: {},
        rating: { average: 4, count: 100 },
      };
      data.investigation.product = data.product;
    } else if (useApi) {
      logger.warn(`Product data not found for ${data.product.asin}, proceeding with basic info`);
    }

    const competitorDetails = new Map<string, ProductDetail>();
    const competitorAsins = data.investigation.analysis.competitiveAnalysis.filter((c) => c.asin).map((c) => c.asin!);

    if (competitorAsins.length > 0) {
      const cachedCompetitors = cache.getMultiple(competitorAsins, {
        ignoreExpiration: true,
        allowInvalid: true,
      });
      for (const [asin, detail] of cachedCompetitors.entries()) {
        competitorDetails.set(asin, detail);
      }
    }

    // 既存記事が存在する場合はその初回公開日（date）を維持して保護する
    const existingPublishDate = await getExistingArticlePublishDate(data.product.asin);
    if (existingPublishDate) {
      data.investigation.generatedAt = existingPublishDate;
    }

    logger.debug(`Generating article for: ${data.product.title}`);
    const article = await generator.generateArticle(
      data.product,
      data.investigation,
      undefined,
      undefined,
      options.partnerTag,
      competitorDetails,
    );

    const articlePath = await saveArticle(article, data.product.asin);
    return { data, article, articlePath };
  } catch (error) {
    logger.error(`Failed to generate article for ${data.product.asin}:`, error);
    return null;
  }
}

/**
 * チャンク単位で記事を並行生成し、順次コミットする
 */
async function processArticleChunk(
  chunk: InvestigationData[],
  generator: ArticleGenerator,
  cache: CreatorsAPICache,
  publisher: GitHubPublisher | undefined,
  options: CLIOptions,
  skipApi: boolean,
  useApi: boolean,
): Promise<{ count: number; paths: string[] }> {
  let count = 0;
  const paths: string[] = [];

  // Step 1: チャンク内の記事を並行生成
  const chunkResults = await Promise.all(
    chunk.map((data) => generateSingleArticle(data, generator, cache, options, skipApi, useApi)),
  );

  // Step 2: Gitレースコンディションを防ぐためコミットは順次実行
  for (const result of chunkResults) {
    if (!result) continue;
    const { data, article, articlePath } = result;
    try {
      paths.push(articlePath);
      if (publisher) {
        // 意図的な直列実行: GitHub APIのコミット競合（Git Fast-Forward Reject）を防ぐため順次コミットする
        // eslint-disable-next-line no-await-in-loop
        await publisher.commitArticle(article.content, article.metadata);
        logger.debug(`Article committed for ${data.product.asin}`);
      }
      count++;
      logger.debug(`Article generated for ${data.product.asin}`);
    } catch (error) {
      logger.error(`Failed to commit article for ${data.product.asin}:`, error);
    }
  }

  return { count, paths };
}

/**
 * 記事の生成と公開を処理する
 */
async function processArticles(
  investigations: InvestigationData[],
  generator: ArticleGenerator,
  cache: CreatorsAPICache,
  publisher: GitHubPublisher | undefined,
  options: CLIOptions,
  skipApi: boolean,
  useApi: boolean,
): Promise<{ count: number; paths: string[] }> {
  let generatedCount = 0;
  const generatedArticles: string[] = [];
  const chunkSize = 10;

  logger.group(`Generating ${investigations.length} Articles`);

  try {
    for (let i = 0; i < investigations.length; i += chunkSize) {
      const chunk = investigations.slice(i, i + chunkSize);
      const batchNum = Math.floor(i / chunkSize) + 1;
      const totalBatches = Math.ceil(investigations.length / chunkSize);
      const currentEnd = Math.min(i + chunkSize, investigations.length);

      logger.info(
        `Processing batch ${batchNum}/${totalBatches} (Articles ${i + 1}-${currentEnd} of ${investigations.length})...`,
      );

      // 意図的なバッチスロットリング: 数千件の一括並列はリソース枯渇(EMFILE/OOM)を招くためチャンク単位で順次処理する
      // eslint-disable-next-line no-await-in-loop
      const { count, paths } = await processArticleChunk(chunk, generator, cache, publisher, options, skipApi, useApi);

      generatedCount += count;
      generatedArticles.push(...paths);
    }
  } finally {
    logger.endGroup();
  }

  return { count: generatedCount, paths: generatedArticles };
}

/**
 * 生成サマリーを保存し、GitHub Actions 出力を設定する
 */
async function finalizeGeneration(
  totalInvestigations: number,
  generatedCount: number,
  generatedArticles: string[],
): Promise<void> {
  const summaryFile = path.join(process.cwd(), 'content', 'articles', 'generation-summary.json');
  await fs.writeFile(
    summaryFile,
    JSON.stringify(
      {
        totalInvestigations,
        generatedArticles: generatedCount,
        articlePaths: generatedArticles,
        timestamp: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  await setGitHubOutput('articles-generated', generatedCount.toString());
  await setGitHubOutput('total-investigations', totalInvestigations.toString());
}

/**
 * 後処理（Frontmatter のサニタイズ等）を実行する
 */
async function runPostProcessing(): Promise<void> {
  try {
    logger.info('Running frontmatter sanitization...');
    const { stdout, stderr } = await execFileAsync('npm', ['run', 'sanitize:frontmatter']);
    if (stdout) logger.debug(stdout);
    if (stderr) console.error(stderr);
  } catch (error) {
    logger.warn('Frontmatter sanitization failed:', error);
  }
}

export async function main(): Promise<void> {
  logger.info('Starting article generation CLI...');

  try {
    const options = getOptions();
    const { skipCreatorsApi, targetFiles } = parseArguments();

    if (skipCreatorsApi) {
      logger.info('--skip-creators-api flag detected, will skip Creators API calls and use cache only');
    }
    if (targetFiles.length > 0) {
      logger.info(`Targeting ${targetFiles.length} specific files.`);
    }

    await ensureOutputDirectories();

    const investigations = await loadInvestigationResults(targetFiles);
    if (investigations.length === 0) {
      logger.warn('No investigation results found');
      await setGitHubOutput('articles-generated', '0');
      process.exit(0);
    }

    logger.info(`Loaded ${investigations.length} investigation results`);

    const publisher = initializePublisher(options);
    const {
      client: creatorsClient,
      cache: creatorsCache,
      useApi: useCreatorsApi,
    } = initializeCreatorsAPI(options, skipCreatorsApi);

    if (useCreatorsApi) {
      await performBatchFetching(investigations, creatorsClient, creatorsCache);
    } else {
      logger.warn('Creators API credentials missing or skipped, skipping fetch for missing ASINs');
    }

    const generator = new ArticleGenerator();
    const { count: generatedCount, paths: generatedArticles } = await processArticles(
      investigations,
      generator,
      creatorsCache,
      publisher,
      options,
      skipCreatorsApi,
      useCreatorsApi,
    );

    await finalizeGeneration(investigations.length, generatedCount, generatedArticles);
    await runPostProcessing();

    logger.info(`Article generation completed: ${generatedCount}/${investigations.length} articles`);
    process.exit(0);
  } catch (error) {
    logger.error('Article generation failed:', error);
    await setGitHubOutput('articles-generated', '0');
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Unhandled error:', error);
    process.exit(1);
  });
}
