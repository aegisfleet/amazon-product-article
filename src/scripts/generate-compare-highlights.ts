#!/usr/bin/env ts-node
/**
 * Generate Compare Highlights Script
 * data/investigations/*.json と data/cache/paapi/*.json を走査し、
 * 商品比較モーダル向けの軽量シャードJSON
 * （static/data/compare-highlights/<ASIN末尾2文字>.json）を生成する。
 */

import fs from 'node:fs';
import path from 'node:path';
import { Logger } from '../utils/Logger';
import { mapInChunks } from './generate-mcp-products';

const logger = Logger.getInstance();

const ASIN_FILENAME_REGEX = /^([A-Z0-9]{10})\.json$/i;
const MAX_HIGHLIGHTS_PER_FIELD = 5;
const MAX_OTHER_ITEMS = 8;
const MAX_OTHER_LENGTH = 400;
const READ_CHUNK_SIZE = 256;

const INVALID_VALUES = new Set(['不明', 'null', 'none', 'n/a', 'na', '-', '—', 'なし', '未設定', 'unknown']);
const ZERO_UNIT_REGEX = /^0+(\.0+)?\s*[a-zA-Z]*$/;

export interface CompareCacheMeta {
  brand?: string | undefined;
  model?: string | undefined;
  releaseDate?: string | undefined;
}

export interface CompareHighlightsEntry {
  pros?: string[];
  cons?: string[];
  brand?: string;
  model?: string;
  releaseDate?: string;
  specs?: Record<string, string>;
}

export interface GenerateCompareHighlightsOptions {
  investigationsDir?: string;
  cacheDir?: string;
  outputDir?: string;
}

export interface GenerateCompareHighlightsResult {
  totalRecords: number;
  shardCount: number;
}

interface InvestigationJson {
  analysis?: {
    technicalSpecs?: Record<string, unknown>;
    recommendation?: {
      pros?: unknown;
      cons?: unknown;
    };
  };
}

interface PaapiCacheShard {
  [asin: string]: {
    data?: {
      brand?: unknown;
      model?: unknown;
      releaseDate?: unknown;
    };
  };
}

const OTHER_KEY_RULES: Array<{ pattern: RegExp; label: string; skipIfExists?: boolean }> = [
  { pattern: /^(?:定格)?消費電力$/, label: '消費電力' },
  { pattern: /^(?:定格)?電源(?:仕様)?$/, label: '電源' },
  { pattern: /^(?:タンク|定格)?容量$/, label: '容量' },
  { pattern: /^適用(?:床面積|畳数|面積)$/, label: '適用床面積' },
  { pattern: /^加湿方式$/, label: '加湿方式' },
  { pattern: /^方式$/, label: '方式' },
  { pattern: /^加湿(?:能力|量)$/, label: '加湿能力' },
  { pattern: /^(?:運転音|騒音レベル|騒音値)$/, label: '運転音' },
  { pattern: /^タイマー$/, label: 'タイマー' },
  { pattern: /^連続(?:運転|使用|加湿)時間$/, label: '連続運転時間' },
  { pattern: /^(?:電源)?コード(?:の)?長(?:さ)?$/, label: '電源コード長' },
  { pattern: /^防水(?:性能|・防塵)?$/, label: '防水性能' },
  { pattern: /^安全機能$/, label: '安全機能' },
  { pattern: /^保証(?:期間)?$/, label: '保証期間' },
  { pattern: /^(?:カラー|色)$/, label: 'カラー' },
  { pattern: /^(?:付属品|セット内容)$/, label: '付属品' },
  { pattern: /^耐荷重$/, label: '耐荷重' },
  { pattern: /^(?:本体)?(?:サイズ|寸法)$/, label: 'サイズ', skipIfExists: true },
  { pattern: /^(?:本体)?(?:重量|質量)$/, label: '重量', skipIfExists: true },
];

const DIRECT_SPEC_MAP: Array<{ keys: string[]; label: string }> = [
  { keys: ['power'], label: '消費電力' },
  { keys: ['capacity'], label: '容量' },
  { keys: ['weight'], label: '重量' },
  { keys: ['color'], label: 'カラー' },
  { keys: ['os'], label: 'OS' },
  { keys: ['processor', 'cpu'], label: 'プロセッサ' },
  { keys: ['memory', 'ram'], label: 'メモリ' },
  { keys: ['storage'], label: 'ストレージ' },
  { keys: ['humidificationType'], label: '加湿方式' },
  { keys: ['humidificationAmount'], label: '加湿能力' },
  { keys: ['noiseLevel'], label: '運転音' },
  { keys: ['timer'], label: 'タイマー' },
  { keys: ['humidityControl'], label: '湿度設定' },
];

function sanitizeSpecValue(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw === 0 ? undefined : String(raw);
  }
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (INVALID_VALUES.has(lower) || ZERO_UNIT_REGEX.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function formatReleaseDate(raw: unknown): string | undefined {
  const value = sanitizeSpecValue(raw);
  if (!value) return undefined;

  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T.*)?$/.exec(value);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    return `${year}年${month}月${day}日`;
  }

  const ymMatch = /^(\d{4})[-/](\d{1,2})$/.exec(value);
  if (ymMatch) {
    return `${Number(ymMatch[1])}年${Number(ymMatch[2])}月`;
  }

  if (/^\d{4}年/.test(value)) {
    return value;
  }

  return value;
}

function normalizeStringList(raw: unknown, maxItems = MAX_HIGHLIGHTS_PER_FIELD): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    result.push(trimmed);
    if (result.length >= maxItems) break;
  }
  return result;
}

function extractDimensionsValue(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const dims = raw as Record<string, unknown>;
  const parts = [dims.height, dims.width, dims.depth]
    .map((part) => sanitizeSpecValue(part))
    .filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' × ') : undefined;
}

function extractObjectSummary(raw: unknown, orderedKeys: string[]): string | undefined {
  const asString = sanitizeSpecValue(raw);
  if (asString) return asString;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const parts = orderedKeys.map((key) => sanitizeSpecValue(obj[key])).filter((val): val is string => Boolean(val));
  return parts.length > 0 ? parts.join(' / ') : undefined;
}

function extractConnectivityValue(raw: unknown): string | undefined {
  if (Array.isArray(raw)) {
    const list = raw.map((item) => sanitizeSpecValue(item)).filter((item): item is string => Boolean(item));
    return list.length > 0 ? list.join(', ') : undefined;
  }
  return sanitizeSpecValue(raw);
}

function applyDirectSpecs(technicalSpecs: Record<string, unknown>, specs: Record<string, string>): void {
  for (const rule of DIRECT_SPEC_MAP) {
    for (const key of rule.keys) {
      const value = sanitizeSpecValue(technicalSpecs[key]);
      if (value && !specs[rule.label]) {
        specs[rule.label] = value;
        break;
      }
    }
  }

  const size = extractDimensionsValue(technicalSpecs.dimensions);
  if (size) specs.サイズ = size;

  const material = sanitizeSpecValue(technicalSpecs.material);
  if (material) specs.素材 = material;

  const connectivity = extractConnectivityValue(technicalSpecs.connectivity);
  if (connectivity) specs['接続・通信'] = connectivity;

  const battery = extractObjectSummary(technicalSpecs.battery, ['capacity', 'life', 'chargingTime']);
  if (battery) specs.バッテリー = battery;

  const display = extractObjectSummary(technicalSpecs.display, ['size', 'resolution', 'type', 'refreshRate']);
  if (display) specs.画面 = display;
}

function processOtherEntry(
  rawItem: string,
  specs: Record<string, string>,
  meta: CompareCacheMeta,
  remaining: string[],
): void {
  const trimmed = rawItem.trim();
  if (!trimmed) return;

  const kvMatch = /^([^:：]+)[:：]\s*(.+)$/.exec(trimmed);
  if (!kvMatch?.[1] || !kvMatch[2]) {
    remaining.push(trimmed);
    return;
  }

  const key = kvMatch[1].trim();
  const value = sanitizeSpecValue(kvMatch[2]);
  if (!value) return;

  if (/^(?:発売日|発売年|発売時期)$/.test(key)) {
    const formatted = formatReleaseDate(value);
    if (formatted && !meta.releaseDate) {
      meta.releaseDate = formatted;
    }
    return;
  }

  if (/^(?:型番|モデル番号|品番)$/.test(key)) {
    if (!meta.model) meta.model = value;
    return;
  }

  if (/^(?:ブランド|メーカー)$/.test(key)) {
    if (!meta.brand) meta.brand = value;
    return;
  }

  for (const rule of OTHER_KEY_RULES) {
    if (rule.pattern.test(key)) {
      if (!rule.skipIfExists || !specs[rule.label]) {
        specs[rule.label] = value;
      }
      return;
    }
  }

  remaining.push(trimmed);
}

function capOtherItems(items: string[]): string | undefined {
  if (items.length === 0) return undefined;
  const kept: string[] = [];
  let length = 0;
  for (const item of items) {
    if (kept.length >= MAX_OTHER_ITEMS) break;
    const addedLen = kept.length === 0 ? item.length : item.length + 3;
    if (kept.length > 0 && length + addedLen > MAX_OTHER_LENGTH) break;
    kept.push(item);
    length += addedLen;
  }
  return kept.length > 0 ? kept.join(' / ') : undefined;
}

export function extractStructuredSpecs(
  technicalSpecs: Record<string, unknown> | undefined,
  cacheMeta?: CompareCacheMeta,
): { specs: Record<string, string>; meta: CompareCacheMeta } {
  const meta: CompareCacheMeta = {
    brand: sanitizeSpecValue(cacheMeta?.brand),
    model: sanitizeSpecValue(cacheMeta?.model),
    releaseDate: formatReleaseDate(cacheMeta?.releaseDate),
  };
  const specs: Record<string, string> = {};

  if (!technicalSpecs) {
    return { specs, meta };
  }

  if (!meta.releaseDate) {
    meta.releaseDate = formatReleaseDate(technicalSpecs.releaseDate);
  }
  if (!meta.model) {
    meta.model = sanitizeSpecValue(technicalSpecs.model) ?? sanitizeSpecValue(technicalSpecs.modelNumber);
  }
  if (!meta.brand) {
    meta.brand = sanitizeSpecValue(technicalSpecs.brand);
  }

  applyDirectSpecs(technicalSpecs, specs);

  const otherRaw = technicalSpecs.other;
  const remaining: string[] = [];
  if (Array.isArray(otherRaw)) {
    for (const item of otherRaw) {
      if (typeof item === 'string') {
        processOtherEntry(item, specs, meta, remaining);
      }
    }
  }

  const otherJoined = capOtherItems(remaining);
  if (otherJoined) {
    specs.その他 = otherJoined;
  }

  return { specs, meta };
}

export function extractHighlights(
  investigation: InvestigationJson,
  cacheMeta?: CompareCacheMeta,
): CompareHighlightsEntry | null {
  const rec = investigation.analysis?.recommendation;
  const pros = normalizeStringList(rec?.pros);
  const cons = normalizeStringList(rec?.cons);
  const { specs, meta } = extractStructuredSpecs(investigation.analysis?.technicalSpecs, cacheMeta);

  const hasSpecs = Object.keys(specs).length > 0;
  if (pros.length === 0 && cons.length === 0 && !meta.brand && !meta.model && !meta.releaseDate && !hasSpecs) {
    return null;
  }

  const entry: CompareHighlightsEntry = {};
  if (pros.length > 0) entry.pros = pros;
  if (cons.length > 0) entry.cons = cons;
  if (meta.brand) entry.brand = meta.brand;
  if (meta.model) entry.model = meta.model;
  if (meta.releaseDate) entry.releaseDate = meta.releaseDate;
  if (hasSpecs) entry.specs = specs;
  return entry;
}

async function loadCacheMetaMap(cacheDir: string): Promise<Map<string, CompareCacheMeta>> {
  const metaMap = new Map<string, CompareCacheMeta>();
  if (!fs.existsSync(cacheDir)) {
    return metaMap;
  }

  const files = (await fs.promises.readdir(cacheDir)).filter((file) => file.endsWith('.json'));
  await mapInChunks(files, READ_CHUNK_SIZE, async (file) => {
    try {
      const content = await fs.promises.readFile(path.join(cacheDir, file), 'utf-8');
      const parsed = JSON.parse(content) as PaapiCacheShard;
      for (const [rawAsin, record] of Object.entries(parsed)) {
        const data = record?.data;
        if (!data) continue;
        const brand = sanitizeSpecValue(data.brand);
        const model = sanitizeSpecValue(data.model);
        const releaseDate = formatReleaseDate(data.releaseDate);
        if (!brand && !model && !releaseDate) continue;
        metaMap.set(rawAsin.trim().toUpperCase(), { brand, model, releaseDate });
      }
    } catch (err) {
      logger.warn(`Failed to parse cache shard ${file}: ${String(err)}`);
    }
  });

  return metaMap;
}

async function cleanExistingShards(outputDir: string): Promise<void> {
  if (!fs.existsSync(outputDir)) {
    await fs.promises.mkdir(outputDir, { recursive: true });
    return;
  }
  const existingFiles = (await fs.promises.readdir(outputDir)).filter((file) => file.endsWith('.json'));
  await mapInChunks(existingFiles, READ_CHUNK_SIZE, async (file) => {
    await fs.promises.unlink(path.join(outputDir, file));
  });
}

export async function generateCompareHighlights(
  options: GenerateCompareHighlightsOptions = {},
): Promise<GenerateCompareHighlightsResult> {
  const investigationsDir = options.investigationsDir || path.join(process.cwd(), 'data/investigations');
  const cacheDir = options.cacheDir || path.join(process.cwd(), 'data/cache/paapi');
  const outputDir = options.outputDir || path.join(process.cwd(), 'static/data/compare-highlights');

  if (!fs.existsSync(investigationsDir)) {
    logger.warn(`Investigations directory not found: ${investigationsDir}`);
    return { totalRecords: 0, shardCount: 0 };
  }

  const cacheMetaMap = await loadCacheMetaMap(cacheDir);
  const files = (await fs.promises.readdir(investigationsDir)).filter((file) => ASIN_FILENAME_REGEX.test(file));
  const shards = new Map<string, Record<string, CompareHighlightsEntry>>();
  let totalRecords = 0;

  await mapInChunks(files, READ_CHUNK_SIZE, async (file) => {
    const match = ASIN_FILENAME_REGEX.exec(file);
    if (!match?.[1]) return;
    const asin = match[1].toUpperCase();

    try {
      const content = await fs.promises.readFile(path.join(investigationsDir, file), 'utf-8');
      const parsed = JSON.parse(content) as InvestigationJson;
      const entry = extractHighlights(parsed, cacheMetaMap.get(asin));
      if (!entry) return;

      const shardKey = asin.slice(-2);
      let shard = shards.get(shardKey);
      if (!shard) {
        shard = {};
        shards.set(shardKey, shard);
      }
      shard[asin] = entry;
      totalRecords += 1;
    } catch (err) {
      logger.warn(`Failed to parse investigation file ${file}: ${String(err)}`);
    }
  });

  await cleanExistingShards(outputDir);

  const shardEntries = Array.from(shards.entries());
  await mapInChunks(shardEntries, READ_CHUNK_SIZE, async ([shardKey, shardData]) => {
    const sorted: Record<string, CompareHighlightsEntry> = {};
    for (const key of Object.keys(shardData).sort()) {
      const val = shardData[key];
      if (val) sorted[key] = val;
    }
    await fs.promises.writeFile(path.join(outputDir, `${shardKey}.json`), JSON.stringify(sorted), 'utf-8');
  });

  logger.info(`Generated compare-highlights: ${totalRecords} records across ${shards.size} shards.`);
  return { totalRecords, shardCount: shards.size };
}

if (require.main === module) {
  generateCompareHighlights()
    .then((result) => {
      console.log(
        `Successfully generated compare-highlights: ${result.totalRecords} records across ${result.shardCount} shards.`,
      );
    })
    .catch((err) => {
      console.error('Failed to generate compare-highlights:', err);
      process.exit(1);
    });
}
