/**
 * Product data types for Amazon Creators API v1
 */

/**
 * 階層カテゴリ情報
 * Creators API BrowseNodesから抽出されたメイン/サブカテゴリを保持
 */
export interface CategoryInfo {
  main: string; // メインカテゴリ（上位カテゴリ）
  sub?: string | undefined; // サブカテゴリ（詳細カテゴリ）
  browseNodeId?: string | undefined; // Creators API BrowseNode ID（将来の拡張用）
}

export interface Product {
  asin: string;
  title: string;
  category: string; // 後方互換性のため維持（メインカテゴリ）
  categoryInfo?: CategoryInfo; // 新規: 階層カテゴリ情報
  parentAsin?: string | undefined; // 親ASIN（バリエーション商品の識引用）
  detailPageUrl?: string | undefined; // Amazon DetailPageURL (affiliate link)
  price: {
    amount: number;
    currency: string;
    formatted: string;
  };
  images: {
    primary: string;
    thumbnails: string[];
  };
  specifications: Record<string, string>;
  rating: {
    average: number;
    count: number;
  };

  sellerName?: string | undefined; // 販売元名（offersV2.listings[0].merchantInfo.name、価格と同一出品）
  isAmazonDirect?: boolean | undefined; // sellerName === 'Amazon.co.jp' のときのみ true、不明時は undefined
  hasListing?: boolean | undefined; // offersV2.listings が1件以上あったか。false は取得済みで出品なし（販売元不明とは区別）
  isAmazonHaul?: boolean | undefined;
  isFurusato?: boolean | undefined;
  municipality?: string | undefined;
  availability?: string | undefined;
  brand?: string | undefined;
  loyaltyPoints?: number | undefined;
  features?: string[] | undefined;
  dealBadge?: string | undefined;
  dealAccessType?: string | undefined;
  savingsPercentage?: number | undefined;
  priceUpdatedAt?: string | undefined; // キャッシュの価格・セール情報取得日時（JST ISO文字列）
}

export interface ProductDetail extends Product {
  description?: string | undefined;
  features: string[];
  dimensions?:
    | {
        height?: string | undefined;
        width?: string | undefined;
        length?: string | undefined;
        weight?: string | undefined;
      }
    | undefined;
  manufacturer?: string | undefined;
  model?: string | undefined;
  // 新規追加フィールド（Creators API拡張）
  releaseDate?: string | undefined;
  externalIds?:
    | {
        ean?: string | undefined;
        isbn?: string | undefined;
        upc?: string | undefined;
      }
    | undefined;
  languages?: string[];
  contributors?: Array<{
    name: string;
    role: string;
  }>;
}

export interface ProductSearchParams {
  category: string;
  searchIndex?: string;
  keywords: string[];
  maxResults: number;
  minPrice?: number;
  maxPrice?: number;
  sortBy?: 'relevance' | 'price' | 'rating' | 'featured' | 'newest';
  merchant?: 'Amazon' | 'All';
  ignoreExclusion?: boolean;
  itemPage?: number;
}

export interface ProductSearchResult {
  products: Product[];
  totalResults: number;
  searchParams: ProductSearchParams;
  timestamp: Date;
}
