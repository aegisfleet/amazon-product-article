import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CreatorsAPICache } from '../../api/CreatorsAPICache';

export interface CacheEntry {
  timestamp?: number;
  [key: string]: unknown;
}

export type CacheShard = Record<string, CacheEntry>;

const INVESTIGATION_PATH_PATTERN = /^data\/investigations\/([A-Z0-9]+)\.json$/;
const DEFAULT_SINCE_HOURS = 48;

/**
 * `git log --name-only --pretty=format:"COMMIT:%ct"` の出力をパースし、
 * 各 ASIN の最新コミット時刻（ミリ秒）のマップを返す。
 */
export function parseRecentInvestigationCommits(gitLogOutput: string): Map<string, number> {
  const latestCommitMsByAsin = new Map<string, number>();
  let currentCommitMs: number | null = null;

  for (const rawLine of gitLogOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('COMMIT:')) {
      const rest = line.slice('COMMIT:'.length);
      const sepIdx = rest.indexOf(':');
      const epochPart = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
      const parentsPart = sepIdx >= 0 ? rest.slice(sepIdx + 1).trim() : 'has-parent';

      // Shallow clone の境界 (grafted root) は親が空になり全ファイルが追加扱いになるため除外する
      if (!parentsPart) {
        currentCommitMs = null;
        continue;
      }

      const epochSec = Number.parseInt(epochPart, 10);
      currentCommitMs = Number.isFinite(epochSec) ? epochSec * 1000 : null;
      continue;
    }

    if (currentCommitMs === null) continue;

    const match = INVESTIGATION_PATH_PATTERN.exec(line);
    if (!match?.[1]) continue;

    const asin = match[1];
    if (!latestCommitMsByAsin.has(asin)) {
      latestCommitMsByAsin.set(asin, currentCommitMs);
    }
  }

  return latestCommitMsByAsin;
}

/**
 * シャード JSON を既存のキー順を保ったまま 1 行 1 エントリ形式でフォーマットする。
 * (`sort-cache-by-status.ts` のステータス順ソートと干渉させないため並び替えない)
 */
export function formatShardJson(cache: CacheShard): string {
  const lines = Object.keys(cache).map((key) => `  "${key}": ${JSON.stringify(cache[key])}`);
  return `{\n${lines.join(',\n')}\n}\n`;
}

/**
 * 指定された ASIN マップ (ASIN -> 要求鮮度タイムスタンプ[ms]) に基づき、
 * キャッシュが古いエントリの timestamp を 0 にリセットする。
 */
export function resetShardTimestamps(
  cache: CacheShard,
  targets: Map<string, number>,
): { updated: boolean; resetAsins: string[] } {
  const resetAsins: string[] = [];

  for (const [asin, minFreshTimestampMs] of targets.entries()) {
    const entry = cache[asin];
    if (!entry) continue;

    const currentTimestamp = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
    if (currentTimestamp !== 0 && currentTimestamp < minFreshTimestampMs) {
      entry.timestamp = 0;
      resetAsins.push(asin);
    }
  }

  return {
    updated: resetAsins.length > 0,
    resetAsins,
  };
}

/**
 * 直近 `sinceHours` 時間以内に更新され、かつ現存する調査 JSON の ASIN と最新コミット時刻を取得する。
 */
export function getRecentInvestigationCommits(sinceHours: number, repoRoot: string): Map<string, number> {
  const output = execFileSync(
    'git',
    [
      'log',
      '--no-merges',
      `--since=${sinceHours} hours ago`,
      '--name-only',
      '--pretty=format:COMMIT:%ct:%P',
      '--',
      'data/investigations/',
    ],
    { cwd: repoRoot, encoding: 'utf8' },
  );

  const parsed = parseRecentInvestigationCommits(output);
  const existing = new Map<string, number>();

  for (const [asin, commitMs] of parsed.entries()) {
    const investigationFile = path.join(repoRoot, 'data', 'investigations', `${asin}.json`);
    if (fs.existsSync(investigationFile)) {
      existing.set(asin, commitMs);
    }
  }

  return existing;
}

/**
 * 対象 ASIN 群をシャードごとにまとめてリセットし、変更があったシャードのみ書き戻す。
 */
export function resetCacheTimestampsForAsins(
  targets: Map<string, number>,
  shardsDir: string,
): { updatedShards: number; resetAsins: string[]; missingShards: string[] } {
  const targetsByShard = new Map<string, Map<string, number>>();

  for (const [asin, minFreshTimestampMs] of targets.entries()) {
    const shardKey = CreatorsAPICache.getShardKey(asin);
    let shardTargets = targetsByShard.get(shardKey);
    if (!shardTargets) {
      shardTargets = new Map<string, number>();
      targetsByShard.set(shardKey, shardTargets);
    }
    shardTargets.set(asin, minFreshTimestampMs);
  }

  let updatedShards = 0;
  const resetAsins: string[] = [];
  const missingShards: string[] = [];

  for (const [shardKey, shardTargets] of targetsByShard.entries()) {
    const shardFile = path.join(shardsDir, `${shardKey}.json`);
    if (!fs.existsSync(shardFile)) {
      missingShards.push(shardFile);
      continue;
    }

    const rawData = fs.readFileSync(shardFile, 'utf8');
    const cache = JSON.parse(rawData) as CacheShard;
    const result = resetShardTimestamps(cache, shardTargets);

    if (result.updated) {
      fs.writeFileSync(shardFile, formatShardJson(cache), 'utf8');
      updatedShards++;
      resetAsins.push(...result.resetAsins);
    }
  }

  return { updatedShards, resetAsins, missingShards };
}

function parseSinceHours(argv: string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextArg = argv[i + 1];
    if (arg === '--since-hours' && nextArg) {
      const parsed = Number.parseInt(nextArg, 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (arg?.startsWith('--since-hours=')) {
      const parsed = Number.parseInt(arg.slice('--since-hours='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return DEFAULT_SINCE_HOURS;
}

export function main(argv: string[] = process.argv.slice(2)): void {
  const repoRoot = path.resolve(__dirname, '../../..');
  const shardsDir = path.join(repoRoot, 'data', 'cache', 'paapi');

  if (argv.includes('--from-recent-investigations')) {
    const sinceHours = parseSinceHours(argv);
    const recentCommits = getRecentInvestigationCommits(sinceHours, repoRoot);

    if (recentCommits.size === 0) {
      console.log(`No recent investigation updates found in the last ${sinceHours} hours.`);
      return;
    }

    const { updatedShards, resetAsins } = resetCacheTimestampsForAsins(recentCommits, shardsDir);
    if (resetAsins.length === 0) {
      console.log(
        `Checked ${recentCommits.size} recently investigated product(s) (last ${sinceHours}h); all cache entries are already up to date.`,
      );
      return;
    }

    console.log(
      `Reset cache timestamp to 0 for ${resetAsins.length} product(s) across ${updatedShards} shard(s): ${resetAsins.join(', ')}`,
    );
    return;
  }

  const positionalArgs = argv.filter((arg) => arg !== '--' && !arg.startsWith('-'));
  const asin = positionalArgs[0] || 'B009ODJPMI';
  if (!positionalArgs[0]) {
    console.log('Usage: pnpm run reset:cache-timestamp -- <ASIN>');
    console.log('       pnpm run reset:cache-timestamp -- --from-recent-investigations [--since-hours 48]');
    console.log('Using default ASIN: B009ODJPMI');
  }

  try {
    const shardKey = CreatorsAPICache.getShardKey(asin);
    const shardFile = path.join(shardsDir, `${shardKey}.json`);

    if (!fs.existsSync(shardFile)) {
      console.error(`Cache shard not found for: ${asin} (${shardFile})`);
      return;
    }

    const { resetAsins } = resetCacheTimestampsForAsins(new Map([[asin, Number.POSITIVE_INFINITY]]), shardsDir);
    if (resetAsins.length > 0) {
      console.log(`Reset timestamp for ${asin} to 0 at ${shardFile}`);
    } else {
      console.log(`No cache found for ${asin} in shard ${shardKey}.`);
    }
  } catch (error) {
    console.error('Error processing cache file:', error);
  }
}

if (require.main === module) {
  main();
}
