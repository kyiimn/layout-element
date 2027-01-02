/**
 * 북 전역 처리 파이프라인 (단일 소스 엔진).
 *
 * 북 소속 문서들의 목차·상호참조·색인 내용을 엔진 함수로 일괄 갱신한다.
 * 배치(프레임/story 위치, Place Gun)는 편집기(`EditManager`)의 책임이며 이 함수는
 * 내용 계산·정리만 수행한다 — 문서 데이터 외의 레이아웃 배치를 하지 않는다.
 * 편집기("북 전체 갱신"·저장 후 갱신)가 이 함수를 호출해 결과를 저장/커밋한다.
 * PDF-gen은 이 함수를 호출하지 않고 저장된 문서를 그대로 렌더링한다.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file packages/layout-element/src/engine/book-process.ts
 */

import type { BookData, DocumentData } from "../types";
import { refreshBookCrossReferences } from "./cross-ref-engine";
import { iterExistingBookDocuments } from "./book-numbering";
import { generateOrUpdateBookIndex } from "./index-engine";
import { areStructuredValuesEqual } from "./style-resolver";
import { refreshBookTocInstances } from "./toc-engine";

/** 북 전역 처리에서 실행할 파트 선택 (미지정 = 전부 실행). */
export type BookProcessParts = {
  /** 배치된 TOC 인스턴스 내용 갱신 */
  toc?: boolean;
  /** 상호참조 내용 갱신 */
  crossReferences?: boolean;
  /** 배치된 색인 스토리 내용 갱신 */
  indexes?: boolean;
};

/** `processBookDocuments` 입력. */
export type ProcessBookDocumentsInput = {
  book: BookData;
  /** 문서 ID → 최신 DocumentData (활성 문서 포함) */
  docsById: ReadonlyMap<string, DocumentData>;
  /** 실행할 파트 (생략 시 전부) */
  parts?: BookProcessParts;
};

/** `processBookDocuments` 결과. */
export type ProcessBookDocumentsResult = {
  /** 처리 반영된 문서 맵 (변경 문서는 새 객체) */
  documents: Map<string, DocumentData>;
  /** 실제로 내용이 바뀐 문서 ID 목록 (구조적 동등성 비교 — 거짓 dirty/변경 방지) */
  changedDocumentIds: string[];
};

/**
 * 북 전체 문서의 목차·상호참조·색인 내용을 엔진 단일 소스로 갱신한다.
 *
 * - **목차**: 모든 문서의 배치된 TOC 인스턴스를 북 스코프로 재생성(`refreshBookTocInstances`).
 * - **상호참조**: `refreshBookCrossReferences`로 책 전체 기준 재해석.
 * - **색인**: 배치된 색인 스토리(`role: 'index'`)가 있는 문서의 색인 내용을
 *   `generateOrUpdateBookIndex`로 재생성한다.
 * - **배치하지 않는다**: 프레임/스토리 배치·Place Gun·새 미배치 스토리 생성은 편집기 책임이다.
 *   (TOC/색인을 처음 배치하는 것은 편집기 다이얼로그 → `EditManager`가 엔진 함수를 호출해 수행.)
 * - 실제 내용이 바뀐 문서만 `changedDocumentIds`에 기록한다(구조적 동등성 비교).
 *
 * @param input - 북 매니페스트·문서 맵·실행 파트
 * @returns 처리된 문서 맵과 실제 변경 문서 ID 목록
 * @throws 없음 — 엔진 함수는 누락 문서를 안전 처리한다
 * @example
 * ```ts
 * const { documents, changedDocumentIds } = processBookDocuments({ book, docsById });
 * ```
 */
export const processBookDocuments = (
  input: ProcessBookDocumentsInput,
): ProcessBookDocumentsResult => {
  const { book, docsById } = input;
  const parts = input.parts ?? {};
  const working = new Map<string, DocumentData>(docsById);
  const changed = new Set<string>();

  const commit = (id: string, next: DocumentData): void => {
    const prev = working.get(id);
    if (prev === next) return;
    if (prev !== undefined && areStructuredValuesEqual(prev, next)) return;
    working.set(id, next);
    changed.add(id);
  };

  const applyMap = (map: ReadonlyMap<string, DocumentData> | null | undefined): void => {
    if (map === null || map === undefined) return;
    for (const [id, doc] of map) commit(id, doc);
  };

  if (parts.toc !== false) {
    applyMap(refreshBookTocInstances(book, working));
  }

  if (parts.crossReferences !== false) {
    applyMap(refreshBookCrossReferences(book, working));
  }

  if (parts.indexes !== false) {
    for (const { entry, doc } of iterExistingBookDocuments(book, working)) {
      const hasIndexStory = (doc.stories ?? []).some((story) => story.role === "index");
      const options = doc.indexOptions;
      if (!hasIndexStory || options === undefined) continue;
      const res = generateOrUpdateBookIndex(book, working, options, entry.id);
      if (res !== null) applyMap(res.documents);
    }
  }

  return { documents: working, changedDocumentIds: [...changed] };
};
