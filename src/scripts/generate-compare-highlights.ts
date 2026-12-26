#!/usr/bin/env ts-node
/**
 * Generate Compare Highlights Script
 * data/investigations/*.json を走査し、商品比較モーダル向けの軽量シャードJSON
 * （static/data/compare-highlights/<ASIN末尾2文字>.json）を生成する。
 */

import fs from 'node:fs';
import path from 'node:path';
import { Logger } from '../utils/Logger';
import { mapInChunks } from './generate-mcp-products';

const logger = Logger.getInstance();

const ASIN_FILENAME_REGEX = /^([A-Z0-9]{10})\.json$/i;
const MAX_HIGHLIGHTS_PER_FIELD = 5;
const READ_CHUNK_SIZE = 256;

export interface CompareHighlightsEntry {
  pros?: string[];
  cons?: string[];
}

export interface GenerateCompareHighlightsOptions {
  investigationsDir?: string;
  outputDir?: string;
}

export interface GenerateCompareHighlightsResult {
  totalRecords: number;
  shardCount: number;
}

interface InvestigationJson {
  analysis?: {
    recommendation?: {
      pros?: unknown;
      cons?: unknown;
    };
  };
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

export function extractHighlights(investigation: InvestigationJson): CompareHighlightsEntry | null {
  const rec = investigation.analysis?.recommendation;
  const pros = normalizeStringList(rec?.pros);
  const cons = normalizeStringList(rec?.cons);

  if (pros.length === 0 && cons.length === 0) {
    return null;
  }

  const entry: CompareHighlightsEntry = {};
  if (pros.length > 0) entry.pros = pros;
  if (cons.length > 0) entry.cons = cons;
  return entry;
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
  const outputDir = options.outputDir || path.join(process.cwd(), 'static/data/compare-highlights');

  if (!fs.existsSync(investigationsDir)) {
    logger.warn(`Investigations directory not found: ${investigationsDir}`);
    return { totalRecords: 0, shardCount: 0 };
  }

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
      const entry = extractHighlights(parsed);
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
