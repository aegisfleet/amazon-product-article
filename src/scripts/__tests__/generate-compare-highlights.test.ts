import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractHighlights, formatReleaseDate, generateCompareHighlights } from '../generate-compare-highlights';

describe('generate-compare-highlights', () => {
  let tempDir: string;
  let investigationsDir: string;
  let cacheDir: string;
  let outputDir: string;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'compare-highlights-test-'));
    investigationsDir = path.join(tempDir, 'data', 'investigations');
    cacheDir = path.join(tempDir, 'data', 'cache', 'paapi');
    outputDir = path.join(tempDir, 'static', 'data', 'compare-highlights');
    await fs.promises.mkdir(investigationsDir, { recursive: true });
    await fs.promises.mkdir(cacheDir, { recursive: true });
    await fs.promises.mkdir(outputDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  describe('formatReleaseDate', () => {
    it('ISO形式やスラッシュ区切りを日本語表記へ整形すること', () => {
      expect(formatReleaseDate('2024-03-22T00:00:01Z')).toBe('2024年3月22日');
      expect(formatReleaseDate('2026-09-01')).toBe('2026年9月1日');
      expect(formatReleaseDate('2025/01/05')).toBe('2025年1月5日');
      expect(formatReleaseDate('2024-08')).toBe('2024年8月');
      expect(formatReleaseDate('2026年9月1日')).toBe('2026年9月1日');
      expect(formatReleaseDate('不明')).toBeUndefined();
      expect(formatReleaseDate('')).toBeUndefined();
    });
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

    it('pros / cons / メタ / スペックがすべて空なら null を返すこと', () => {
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

    it('technicalSpecs.other に埋もれた発売日・型番・家電スペックを独立キーへ昇格させること', () => {
      const entry = extractHighlights({
        analysis: {
          technicalSpecs: {
            dimensions: { height: '365mm', width: '240mm', depth: '275mm' },
            weight: '2.8kg',
            other: [
              '発売日: 2026年9月1日',
              '型番: EE-DD50',
              '消費電力: 985W',
              '電源仕様: AC100V',
              '容量: 4.0L',
              'チャイルドロック搭載',
            ],
          },
          recommendation: { pros: ['お手入れ簡単'] },
        },
      });

      expect(entry).toEqual({
        pros: ['お手入れ簡単'],
        model: 'EE-DD50',
        releaseDate: '2026年9月1日',
        specs: {
          重量: '2.8kg',
          サイズ: '365mm × 240mm × 275mm',
          消費電力: '985W',
          電源: 'AC100V',
          容量: '4.0L',
          その他: 'チャイルドロック搭載',
        },
      });
    });
  });

  describe('generateCompareHighlights', () => {
    it('PAAPIキャッシュの brand/model/releaseDate を統合し、シャード分割・古いシャード削除を行うこと', async () => {
      const staleShardPath = path.join(outputDir, 'ZZ.json');
      await fs.promises.writeFile(staleShardPath, JSON.stringify({ OLDASIN0ZZ: { pros: ['古い'] } }), 'utf-8');

      await fs.promises.writeFile(
        path.join(cacheDir, '01.json'),
        JSON.stringify({
          B000000001: {
            data: {
              brand: '象印マホービン',
              model: 'EE-TA60',
              releaseDate: '2025-09-01T00:00:01Z',
            },
          },
        }),
        'utf-8',
      );

      await fs.promises.writeFile(
        path.join(investigationsDir, 'B000000001.json'),
        JSON.stringify({
          analysis: {
            technicalSpecs: { other: ['消費電力: 985W'] },
            recommendation: { pros: ['長所1'], cons: ['短所1'] },
          },
        }),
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

      const result = await generateCompareHighlights({ investigationsDir, cacheDir, outputDir });

      expect(result).toEqual({ totalRecords: 3, shardCount: 2 });
      expect(fs.existsSync(staleShardPath)).toBe(false);
      expect(fs.existsSync(path.join(outputDir, '99.json'))).toBe(false);

      const shard01 = JSON.parse(await fs.promises.readFile(path.join(outputDir, '01.json'), 'utf-8'));
      expect(shard01).toEqual({
        B000000001: {
          pros: ['長所1'],
          cons: ['短所1'],
          brand: '象印マホービン',
          model: 'EE-TA60',
          releaseDate: '2025年9月1日',
          specs: { 消費電力: '985W' },
        },
        B000000101: { pros: ['長所2'] },
      });

      const shardAB = JSON.parse(await fs.promises.readFile(path.join(outputDir, 'AB.json'), 'utf-8'));
      expect(shardAB).toEqual({
        B0000000AB: { cons: ['短所3'] },
      });
    });
  });
});
