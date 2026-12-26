import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractHighlights, generateCompareHighlights } from '../generate-compare-highlights';

describe('generate-compare-highlights', () => {
  let tempDir: string;
  let investigationsDir: string;
  let outputDir: string;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'compare-highlights-test-'));
    investigationsDir = path.join(tempDir, 'data', 'investigations');
    outputDir = path.join(tempDir, 'static', 'data', 'compare-highlights');
    await fs.promises.mkdir(investigationsDir, { recursive: true });
    await fs.promises.mkdir(outputDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  describe('extractHighlights', () => {
    it('pros / cons をトリム・空文字除外・最大5件に正規化すること', () => {
      const entry = extractHighlights({
        analysis: {
          recommendation: {
            pros: [' 良い点1 ', '', '   ', '良い点2', '良い点3', '良い点4', '良い点5', '良い点6'],
            cons: ['気になる点1', 123 as unknown as string, '  気になる点2  '],
          },
        },
      });

      expect(entry).toEqual({
        pros: ['良い点1', '良い点2', '良い点3', '良い点4', '良い点5'],
        cons: ['気になる点1', '気になる点2'],
      });
    });

    it('pros / cons が両方空なら null を返すこと', () => {
      expect(extractHighlights({ analysis: { recommendation: { pros: [], cons: ['  '] } } })).toBeNull();
      expect(extractHighlights({})).toBeNull();
    });

    it('片方のみ存在する場合、空配列のキーは省略すること', () => {
      expect(extractHighlights({ analysis: { recommendation: { pros: ['長所A'], cons: [] } } })).toEqual({
        pros: ['長所A'],
      });
      expect(extractHighlights({ analysis: { recommendation: { pros: [], cons: ['短所B'] } } })).toEqual({
        cons: ['短所B'],
      });
    });
  });

  describe('generateCompareHighlights', () => {
    it('ASIN末尾2文字でシャード分割し、空データと古いシャードを除外・削除すること', async () => {
      // 古いシャードファイル
      const staleShardPath = path.join(outputDir, 'ZZ.json');
      await fs.promises.writeFile(staleShardPath, JSON.stringify({ OLDASIN0ZZ: { pros: ['古い'] } }), 'utf-8');

      // 対象データ（末尾 01 が2件、AB が1件、空が1件）
      await fs.promises.writeFile(
        path.join(investigationsDir, 'B000000001.json'),
        JSON.stringify({ analysis: { recommendation: { pros: ['長所1'], cons: ['短所1'] } } }),
        'utf-8',
      );
      await fs.promises.writeFile(
        path.join(investigationsDir, 'B000000101.json'),
        JSON.stringify({ analysis: { recommendation: { pros: ['長所2'] } } }),
        'utf-8',
      );
      await fs.promises.writeFile(
        path.join(investigationsDir, 'b0000000ab.json'),
        JSON.stringify({ analysis: { recommendation: { cons: ['短所3'] } } }),
        'utf-8',
      );
      await fs.promises.writeFile(
        path.join(investigationsDir, 'B000000099.json'),
        JSON.stringify({ analysis: { recommendation: { pros: [], cons: [] } } }),
        'utf-8',
      );

      const result = await generateCompareHighlights({ investigationsDir, outputDir });

      expect(result).toEqual({ totalRecords: 3, shardCount: 2 });
      expect(fs.existsSync(staleShardPath)).toBe(false);
      expect(fs.existsSync(path.join(outputDir, '99.json'))).toBe(false);

      const shard01 = JSON.parse(await fs.promises.readFile(path.join(outputDir, '01.json'), 'utf-8'));
      expect(shard01).toEqual({
        B000000001: { pros: ['長所1'], cons: ['短所1'] },
        B000000101: { pros: ['長所2'] },
      });

      const shardAB = JSON.parse(await fs.promises.readFile(path.join(outputDir, 'AB.json'), 'utf-8'));
      expect(shardAB).toEqual({
        B0000000AB: { cons: ['短所3'] },
      });
    });
  });
});
