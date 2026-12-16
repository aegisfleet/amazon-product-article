/**
 * Types and model constants for Gemini Decisions API and Category Classification
 */

/**
 * 現行の Gemini Decisions API デフォルトモデル識別子。
 * モデル世代を更新する際はこの定数を変更する。
 */
export const GEMINI_DECISION_MODEL = 'gemini-decision-2' as const;

/**
 * 過去の分類キャッシュとの後方互換性を含めた有効な Decisions API ソース識別子一覧。
 */
export const GEMINI_DECISION_SOURCES = ['gemini-decision-1', 'gemini-decision-2'] as const;

export type GeminiDecisionSource = (typeof GEMINI_DECISION_SOURCES)[number];

export interface ChoiceQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

export interface NoulQuestion {
  type: 'noul';
  instructions: string;
}

export type DecisionQuestion = ChoiceQuestion | NoulQuestion;

export interface DecisionChoiceAnswer {
  choice: string;
  confidence: number;
  probabilities?: Record<string, number>;
}

export interface DecisionNoulAnswer {
  probability: number;
  confidence: number;
}

export type DecisionAnswer = DecisionChoiceAnswer | DecisionNoulAnswer;

export interface DecisionRequest {
  model?: string;
  input: string;
  questions: Record<string, DecisionQuestion>;
}

export interface DecisionResponse {
  answers: Record<string, DecisionChoiceAnswer>;
}

export interface ProductClassificationInput {
  title: string;
  brand?: string | undefined;
  specsSummary?: string | undefined;
  description?: string | undefined;
  amazonCategory?: string | undefined;
}

export interface ClassificationResult {
  parentSlug: string;
  parentConfidence: number;
  childSlug: string;
  childConfidence: number;
  parentRunnerUp?: { slug: string; probability: number } | undefined;
  childRunnerUp?: { slug: string; probability: number } | undefined;
  needsReview: boolean;
  inputHash: string;
  source: GeminiDecisionSource | 'fallback-map';
  classifiedAt: string;
}
