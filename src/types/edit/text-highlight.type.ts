import type { AbsTransform, MmRect } from "@/engine";

/**
 * 텍스트 하이라이트 오버레이 항목 (Find & Replace W-5).
 *
 * `find-replace.ts`(순수, DOM-free)와 `page.element.ts`(DOM 오버레이)가 공통으로
 * 소비하므로 DOM 파일이 아닌 types 계층에 정의한다 — DOM을 순수 모듈로 끌어들이지
 * 않는다. 오버레이 휘발성 불변식: 이 타입은 `extractData`/`DocumentData`/직렬화
 * 경로와 무관하며, 페이지 오버레이 소비 전용이다.
 */
export type TextHighlightItem = {
  /** 하이라이트가 속한 textFrame 엔진 id (참조 식별용, 디버깅 컨텍스트로 유지). */
  frameId: string;

  /** 하이라이트 종류 — `spell`은 철자교정 후속을 위한 확장 슬롯(스타일만 정의). `cross-ref`는 상호 참조 패널 hover 하이라이트. */
  kind: "find" | "find-active" | "spell" | "cross-ref";

  /** `getSelectionRects` 출력 (지면 절대 skeleton mm). */
  rects: MmRect[];

  /** 소유 회전 컨텍스트 (`TextFrameEngineData.absTransform`). undefined면 축정렬. */
  absTransform?: AbsTransform;
};
