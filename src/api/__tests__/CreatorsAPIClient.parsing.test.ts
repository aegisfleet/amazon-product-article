import type { CreatorsAPIItem } from '../../types/CreatorsAPITypes';
import { CreatorsAPIClient } from '../CreatorsAPIClient';

describe('CreatorsAPIClient Parsing Tests', () => {
  let client: CreatorsAPIClient;

  beforeEach(() => {
    client = new CreatorsAPIClient();
    // 認証済み状態にする（バリデーション回避のため）
    client.authenticate('app-id', 'cred-id', 'cred-secret', 'tag-22');
  });

  describe('extractSpecifications', () => {
    it('should extract specifications from productInfo and technicalInfo', () => {
      const mockItem: any = {
        asin: 'B0CHYRJN4M',
        itemInfo: {
          title: { displayValue: 'Test Product' },
          productInfo: {
            color: { displayValue: 'Black' },
            size: { displayValue: 'Large' },
            itemDimensions: {
              height: { displayValue: 10, unit: 'cm' },
              weight: { displayValue: 200, unit: 'g' },
            },
            material: { displayValue: 'Plastic' },
          },
          technicalInfo: {
            formats: { displayValues: ['Digital', 'Physical'] },
            voltage: { displayValue: '100V' },
          },
          manufactureInfo: {
            model: { displayValue: 'TM-2000' },
          },
        },
      };

      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.specifications).toEqual({
        color: 'Black',
        size: 'Large',
        height: '10 cm',
        weight: '200 g',
        material: 'Plastic',
        formats: 'Digital, Physical',
        voltage: '100V',
        model: 'TM-2000',
      });
    });

    it('should return empty object if itemInfo is missing', () => {
      const mockItem: any = { asin: 'B0CHYRJN4M' };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.specifications).toEqual({});
    });
  });

  describe('dealBadge parsing and normalization', () => {
    it('should parse normal dealBadge', () => {
      const mockItem: any = {
        asin: 'B0CHYRJN4M',
        offersV2: {
          listings: [
            {
              dealDetails: {
                badge: '特選タイムセール',
                accessType: 'ALL',
              },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.dealBadge).toBe('特選タイムセール');
    });

    it('should normalize PRIME_EXCLUSIVE dealBadge when badge is missing or "プライムで"', () => {
      const mockItem1: any = {
        asin: 'B0CHYRJN4M',
        offersV2: {
          listings: [
            {
              dealDetails: {
                accessType: 'PRIME_EXCLUSIVE',
              },
            },
          ],
        },
      };
      const product1 = (client as any).parseProduct(mockItem1 as CreatorsAPIItem);
      expect(product1.dealBadge).toBe('プライム会員限定セール');

      const mockItem2: any = {
        asin: 'B0CHYRJN4M',
        offersV2: {
          listings: [
            {
              dealDetails: {
                badge: 'プライムで',
                accessType: 'PRIME_EXCLUSIVE',
              },
            },
          ],
        },
      };
      const product2 = (client as any).parseProduct(mockItem2 as CreatorsAPIItem);
      expect(product2.dealBadge).toBe('プライム会員限定セール');
    });

    it('should normalize incomplete time-limit badge like "終了まで: " or "終了まで" to "限定タイムセール"', () => {
      const mockItem1: any = {
        asin: 'B0CHYRJN4M',
        offersV2: {
          listings: [
            {
              dealDetails: {
                badge: '終了まで: ',
                accessType: 'ALL',
              },
            },
          ],
        },
      };
      const product1 = (client as any).parseProduct(mockItem1 as CreatorsAPIItem);
      expect(product1.dealBadge).toBe('限定タイムセール');

      const mockItem2: any = {
        asin: 'B0CHYRJN4M',
        offersV2: {
          listings: [
            {
              dealDetails: {
                badge: '終了まで:',
                accessType: 'ALL',
              },
            },
          ],
        },
      };
      const product2 = (client as any).parseProduct(mockItem2 as CreatorsAPIItem);
      expect(product2.dealBadge).toBe('限定タイムセール');

      const mockItem3: any = {
        asin: 'B0CHYRJN4M',
        offersV2: {
          listings: [
            {
              dealDetails: {
                badge: '終了まで',
                accessType: 'ALL',
              },
            },
          ],
        },
      };
      const product3 = (client as any).parseProduct(mockItem3 as CreatorsAPIItem);
      expect(product3.dealBadge).toBe('限定タイムセール');
    });
  });

  describe('furusato tax detection', () => {
    it('should correctly identify furusato products with title flag', () => {
      const mockItem: any = {
        asin: 'B0TEST1234',
        itemInfo: {
          title: { displayValue: '【ふるさと納税】特選黒毛和牛 ステーキ 500g' },
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.isFurusato).toBe(true);
    });

    it('should correctly identify furusato products with municipality merchant', () => {
      const mockItem: any = {
        asin: 'B0TEST1234',
        itemInfo: {
          title: { displayValue: 'ドトールコーヒー ドリップパック モカブレンド 100杯分' },
        },
        offersV2: {
          listings: [
            {
              merchantInfo: {
                name: '千葉県船橋市/Funabashi,Chiba',
              },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.isFurusato).toBe(true);
      expect(product.municipality).toBe('千葉県船橋市');
    });

    it('should NOT treat Amazon direct products as furusato even if browseNode contains 返礼品', () => {
      const mockItem: any = {
        asin: 'B07KR131P9',
        itemInfo: {
          title: { displayValue: 'ドトールコーヒー ドリップパック モカブレンド 100杯分' },
        },
        browseNodeInfo: {
          browseNodes: [
            {
              contextFreeName: '水・ソフトドリンクの高評価返礼品',
              displayName: '水・ソフトドリンクの高評価返礼品',
            },
          ],
        },
        offersV2: {
          listings: [
            {
              merchantInfo: {
                name: 'Amazon.co.jp',
              },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.isFurusato).toBeFalsy();
      expect(product.municipality).toBeUndefined();
    });

    it('should NOT treat ordinary 3rd party sellers as municipality', () => {
      const mockItem1: any = {
        asin: 'B0TEST1111',
        itemInfo: {
          title: { displayValue: '一般文庫本' },
        },
        offersV2: {
          listings: [
            {
              merchantInfo: {
                name: 'ブックスター新町店☆',
              },
            },
          ],
        },
      };
      const product1 = (client as any).parseProduct(mockItem1 as CreatorsAPIItem);
      expect(product1.isFurusato).toBeFalsy();
      expect(product1.municipality).toBeUndefined();

      const mockItem2: any = {
        asin: 'B0TEST2222',
        itemInfo: {
          title: { displayValue: 'ペットフード' },
        },
        offersV2: {
          listings: [
            {
              merchantInfo: {
                name: 'アイランドストア 兵庫県公安委員会 第63181990001号',
              },
            },
          ],
        },
      };
      const product2 = (client as any).parseProduct(mockItem2 as CreatorsAPIItem);
      expect(product2.isFurusato).toBeFalsy();
      expect(product2.municipality).toBeUndefined();
    });
  });

  describe('isAmazonHaul parsing', () => {
    it('should set isAmazonHaul to true when merchant name is Haul Global', () => {
      const mockItem: any = {
        asin: 'B0HAUL1111',
        offersV2: {
          listings: [
            {
              merchantInfo: {
                name: 'Haul Global',
                id: 'SOME_HAUL_ID',
              },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.isAmazonHaul).toBe(true);
    });

    it('should NOT set isAmazonHaul to true for Amazon US (A1EJGP084HULR)', () => {
      const mockItem: any = {
        asin: 'B0GWJYH29G',
        offersV2: {
          listings: [
            {
              merchantInfo: {
                name: 'Amazon US',
                id: 'A1EJGP084HULR',
              },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.isAmazonHaul).toBe(false);
    });
  });

  describe('features parsing in parseProduct', () => {
    it('should parse features when itemInfo.features exists', () => {
      const mockItem: any = {
        asin: 'B0TESTASIN1',
        itemInfo: {
          title: { displayValue: 'Test Product' },
          features: {
            displayValues: ['Feature 1: 大容量', 'Feature 2: 軽量コンパクト'],
          },
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.features).toEqual(['Feature 1: 大容量', 'Feature 2: 軽量コンパクト']);
    });

    it('should default features to empty array when features is missing', () => {
      const mockItem: any = {
        asin: 'B0TESTASIN1',
        itemInfo: {
          title: { displayValue: 'Test Product' },
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.features).toEqual([]);
    });
  });

  describe('availability parsing', () => {
    it('should set availability to "現在在庫切れです。" when offersV2 is missing', () => {
      const mockItem: any = {
        asin: 'B0NOOFFERS1',
        itemInfo: {
          title: { displayValue: 'No Offer Product' },
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.availability).toBe('現在在庫切れです。');
    });

    it('should set availability to "現在在庫切れです。" when listings array is empty', () => {
      const mockItem: any = {
        asin: 'B0EMPTYLIST',
        itemInfo: {
          title: { displayValue: 'Empty Listings Product' },
        },
        offersV2: {
          listings: [],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.availability).toBe('現在在庫切れです。');
    });

    it('should set availability from listing when offer exists', () => {
      const mockItem: any = {
        asin: 'B0HASOFFER1',
        itemInfo: {
          title: { displayValue: 'In Stock Product' },
        },
        offersV2: {
          listings: [
            {
              availability: {
                message: '在庫あり。',
              },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.availability).toBe('在庫あり。');
    });

    it('should set availability to undefined when offer exists but availability message is omitted', () => {
      const mockItem: any = {
        asin: 'B0HASOFFER2',
        itemInfo: {
          title: { displayValue: 'Offer Without Avail Product' },
        },
        offersV2: {
          listings: [
            {
              merchantInfo: { name: 'Amazon.co.jp' },
            },
          ],
        },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.availability).toBeUndefined();
      expect(product.sellerName).toBe('Amazon.co.jp');
      expect(product.isAmazonDirect).toBe(true);
    });

    it('should keep seller unknown when merchantInfo is missing', () => {
      const mockItem: any = {
        asin: 'B0NOSELLER1',
        itemInfo: { title: { displayValue: 'No Seller Product' } },
        offersV2: { listings: [{ price: { money: { amount: 100, currency: 'JPY' } } }] },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.sellerName).toBeUndefined();
      expect(product.isAmazonDirect).toBeUndefined();
      expect(product.hasListing).toBe(true);
    });

    it('should mark hasListing false when no listings are returned', () => {
      const mockItem: any = {
        asin: 'B0NOLISTING',
        itemInfo: { title: { displayValue: 'No Listing Product' } },
        offersV2: { listings: [] },
      };
      const product = (client as any).parseProduct(mockItem as CreatorsAPIItem);
      expect(product.hasListing).toBe(false);
      expect(product.sellerName).toBeUndefined();
      expect(product.availability).toBe('現在在庫切れです。');
    });
  });
});
