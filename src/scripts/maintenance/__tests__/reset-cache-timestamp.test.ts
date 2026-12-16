import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type CacheShard,
  formatShardJson,
  parseRecentInvestigationCommits,
  resetCacheTimestampsForAsins,
  resetShardTimestamps,
} from '../reset-cache-timestamp';

describe('reset-cache-timestamp', () => {
  describe('parseRecentInvestigationCommits', () => {
    it('extracts latest commit timestamp (ms) per ASIN and ignores non-matching paths', () => {
      const log = [
        'COMMIT:1700000200',
        'data/investigations/B0CSN61FT8.json',
        'data/recommendations/today.json',
        '',
        'COMMIT:1700000100',
        'data/investigations/B0CSN61FT8.json',
        'data/investigations/B0ABC12345.json',
        'data/investigations/README.md',
      ].join('\n');

      const result = parseRecentInvestigationCommits(log);

      expect(result.size).toBe(2);
      expect(result.get('B0CSN61FT8')).toBe(1700000200 * 1000);
      expect(result.get('B0ABC12345')).toBe(1700000100 * 1000);
    });

    it('skips parentless grafted root commits from shallow clones', () => {
      const log = [
        'COMMIT:1700000200:abc1234',
        'data/investigations/B0CSN61FT8.json',
        '',
        'COMMIT:1700000100:',
        'data/investigations/B0SHALLOW1.json',
        'data/investigations/B0SHALLOW2.json',
      ].join('\n');

      const result = parseRecentInvestigationCommits(log);

      expect(result.size).toBe(1);
      expect(result.get('B0CSN61FT8')).toBe(1700000200 * 1000);
      expect(result.has('B0SHALLOW1')).toBe(false);
    });
  });

  describe('resetShardTimestamps', () => {
    it('resets only entries whose cache timestamp is older than the investigation commit timestamp', () => {
      const cache: CacheShard = {
        B0OLD000T8: { data: null, timestamp: 1000, status: 'valid' },
        B0NEW000T8: { data: null, timestamp: 3000, status: 'valid' },
        B0EQUAL0T8: { data: null, timestamp: 2000, status: 'valid' },
        B0OTHER0T8: { data: null, timestamp: 500, status: 'valid' },
      };
      const targets = new Map<string, number>([
        ['B0OLD000T8', 2000],
        ['B0NEW000T8', 2000],
        ['B0EQUAL0T8', 2000],
        ['B0MISS00T8', 2000],
      ]);

      const result = resetShardTimestamps(cache, targets);

      expect(result.updated).toBe(true);
      expect(result.resetAsins).toEqual(['B0OLD000T8']);
      expect(cache.B0OLD000T8?.timestamp).toBe(0);
      expect(cache.B0NEW000T8?.timestamp).toBe(3000);
      expect(cache.B0EQUAL0T8?.timestamp).toBe(2000);
      expect(cache.B0OTHER0T8?.timestamp).toBe(500);
    });
  });

  describe('formatShardJson & resetCacheTimestampsForAsins', () => {
    it('preserves existing key ordering in shard files and skips already-fresh shards', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-cache-test-'));
      try {
        const shardPath = path.join(tmpDir, 'T8.json');
        // Deliberately non-alphabetical order (simulating status-sorted shards)
        const initialCache: CacheShard = {
          B0Z00000T8: { data: null, timestamp: 1000, status: 'permanent_invalid' },
          B0A00000T8: { data: null, timestamp: 1000, status: 'valid' },
          B0M00000T8: { data: null, timestamp: 5000, status: 'valid' },
        };
        fs.writeFileSync(shardPath, formatShardJson(initialCache), 'utf8');

        const targets = new Map<string, number>([
          ['B0A00000T8', 2000],
          ['B0M00000T8', 2000],
        ]);
        const result = resetCacheTimestampsForAsins(targets, tmpDir);

        expect(result.updatedShards).toBe(1);
        expect(result.resetAsins).toEqual(['B0A00000T8']);

        const written = fs.readFileSync(shardPath, 'utf8');
        const parsedKeys = Object.keys(JSON.parse(written) as CacheShard);
        expect(parsedKeys).toEqual(['B0Z00000T8', 'B0A00000T8', 'B0M00000T8']);

        // Second run with the same targets is idempotent for already-fresh entries,
        // and once cache timestamp is refreshed (> 2000), nothing is updated.
        const refreshed = JSON.parse(written) as CacheShard;
        refreshed.B0A00000T8!.timestamp = 3000;
        fs.writeFileSync(shardPath, formatShardJson(refreshed), 'utf8');

        const secondResult = resetCacheTimestampsForAsins(targets, tmpDir);
        expect(secondResult.updatedShards).toBe(0);
        expect(secondResult.resetAsins).toEqual([]);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
