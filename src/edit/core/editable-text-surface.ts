import type { ParagraphStyle, TextInlineStyle } from "@/types";
import type { CursorBias } from "./cursor-model";

/**
 * 공유 편집 코어의 표면 추상 (NOTE_EDITING_SHARED_MECHANISM_IMPLEMENTATION_PLAN.md §6 B-1).
 *
 * 코어는 편집 대상 논리 텍스트를 이 인터페이스로만 본다. 본문(스토리)과 보조
 * 텍스트 어댑터가 각각 구현한다. 코어는 **표면 고유 타입·식별자·분할 영역
 * 개념을 참조하지 않는다**(§9.4 정적 검사 단언). 기하는 전부 어댑터가 환산한
 * 좌표(px)를 소비하고, 좌표·경계의 단일 소스는 각 어댑터가 소유한다.
 */

/** 논리 텍스트의 반개구간 `[start, end)`. */
export type TextRange = { start: number; end: number };

/** 뷰포트 좌표(px) — 어댑터가 엔진 mm를 환산해 공급한다. */
export type ViewportPoint = { x: number; y: number };

/** 커서 사각(px). */
export type CursorRect = { left: number; top: number; width: number; height: number };

/** 논리 라인 — 평문 오프셋 반개구간. */
export type LogicalLine = { start: number; end: number };

/** 선택 사각(px). */
export type SelectionRect = { left: number; top: number; width: number; height: number };

/** 논리 텍스트의 일부를 그리는 호스트 식별자. */
export type SurfaceHost = { readonly id: string };

/** 히트 결과 — 뷰포트 좌표에 대응하는 논리 오프셋. */
export type SurfaceHit = { offset: number };

/** 인라인 스타일 조회 결과. */
export type StyleQueryResult = { textStyle: Partial<TextInlineStyle> };

/** 문단 스타일 조회 결과. */
export type ParagraphStyleQueryResult = {
  paragraphStyle: Partial<ParagraphStyle>;
  styleName: string | null;
};

/** 확정(commit) 사유 — 확정 타이밍 규칙의 입력. */
export type CommitReason = 'input' | 'composition' | 'paste' | 'blur' | 'destroy';

export type EditableTextSurface = {
  /** 논리 텍스트 식별자 (본문: story id / 보조: item id). */
  readonly id: string;
  /** 논리 텍스트 총 길이. */
  readonly length: number;

  /** `[start, end)`의 평문. */
  getPlainText(start: number, end: number): string;
  /** 범위를 치환한다. 엔진 기록은 어댑터가 소유한다. */
  replaceRange(start: number, end: number, text: string, insertStyle?: Partial<TextInlineStyle>): void;
  /** `[start, end)`를 잘라낸다 — 각주/미주 참조 토큰은 보존하고, 잘라낸 평문을 반환한다. */
  cutRange(start: number, end: number): string;

  /** 커서 사각 — 논리 오프셋 → 뷰포트. */
  getCursorRect(offset: number, bias: CursorBias): CursorRect | null;
  /** 뷰포트 좌표 → 논리 오프셋. */
  hitTest(point: ViewportPoint): SurfaceHit | null;
  getLineAt(offset: number): LogicalLine | null;
  getSelectionRects(start: number, end: number): SelectionRect[];
  getHosts(): readonly SurfaceHost[];

  /** 단위 경계 (더블/트리플클릭·단어 이동). */
  wordRangeAt(offset: number): TextRange | null;
  paragraphRangeAt(offset: number): TextRange | null;

  /** 서식 — 코어는 값을 읽고 쓰기만 한다. */
  getInsertionStyle(offset: number): Partial<TextInlineStyle>;
  getCommonStyle(start: number, end: number): StyleQueryResult;
  getParagraphStyle(range: TextRange): ParagraphStyleQueryResult;
  applyParagraphStyle(range: TextRange, patch: Partial<ParagraphStyle>): void;
  applyParagraphStyleName(range: TextRange, name: string | null): void;

  /** 변경 통지 — 표면이 자기 배치·통지 경로를 실행한다. */
  commit(reason: CommitReason): void;
}
