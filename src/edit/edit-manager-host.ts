/**
 * EditManager가 호스트 요소(page/document)에 요구하는 계약 표면 (E-1).
 *
 * EditManager는 `LayoutPageElement`의 하위 트리 순회·좌표 환산·전역 가이드
 * 토글만 호스트에 요구한다 — 구체 요소 클래스(`LayoutPageElement`)에 의존하면
 * document 요소(`LayoutDocumentElement`)가 자신을 페이지로 위장하는 타입 거짓말
 * (`new EditManager(this as unknown as LayoutPageElement)`)이 필요해진다. 이
 * 인터페이스가 실제 소비 표면만 계약으로 분리해 그 캐스팅을 제거한다.
 *
 * @example
 * ```ts
 * // document/page 공통 구현 선언
 * export class LayoutDocumentElement extends HTMLElement implements EditManagerHost {
 *   get ppm(): number { return this._ppm; }
 *   get visibleGuide(): boolean { return this._visibleGuide; }
 *   set visibleGuide(v: boolean): void { ... }
 * }
 * new EditManager(docElement); // 캐스팅 불요 — EditManagerHost로 소비
 * ```
 *
 * @file src/edit/edit-manager-host.ts
 */

import type { DocumentEngine, PageEngine } from "@/engine";
import type { DataRecord } from "@/types/layout/data-merge.type";

/**
 * EditManager가 호스트 요소에 요구하는 표면 (page/document 공통).
 *
 * 구현자는 `querySelector*`/`ppm`/`visibleGuide`를 제공해야 하며, 나머지
 * HTMLElement 기능(getBoundingClientRect/style 등)은
 * `EditManagerHost & HTMLElement` 조합으로 소비한다 (호출부가 HTMLElement
 * 기능을 함께 쓴다 — place-gun의 커서 복원 등).
 */
export type EditManagerHost = {
  /** 스코프 DOM 순회 — 편집 대상 탐색 (호스트 하위 트리) */
  querySelectorAll<E extends Element>(selectors: string): NodeListOf<E>;
  /** 스코프 DOM 단건 조회 — id 타깃 해석 (CSS.escape('#id') 경로) */
  querySelector<E extends Element>(selectors: string): E | null;
  /** px→mm 환산 기준 (표시 전용 — 엔진 계산에 역주입 금지) */
  readonly ppm: number;
  /** 전역 기본 가이드 표시 토글 (문서/페이지 요소가 소유) */
  visibleGuide: boolean;
  /** 문서 루트 호스트 식별 계약 (E-1: document=true, page=false) */
  isDocumentHost?(): boolean;
  /** 호스트가 소유한 레이아웃 엔진 (`DocumentEngine` 또는 `PageEngine`) */
  readonly engine?: DocumentEngine | PageEngine;
  /**
   * 가상화 호스트: 문단(`x-layout-text-frame`)이 속한 마운트 단위를 마운트 상태로
   * 만든다 (DOM 가상화 — parked 해소).
   *
   * `EditManager`가 parked 가능 문단으로 포커스·커서를 보내기 직전에 호출한다.
   * 이미 마운트된 문단·존재하지 않는 id에는 아무 동작도 하지 않는다(멱등).
   * 가상화를 사용하지 않는 호스트는 구현하지 않는다 — 선택 프로퍼티이며,
   * 미구현 시 `EditManager`는 기존 `querySelector` 동작으로 폴백한다.
   *
   * @param textFrameId - 마운트할 문단 id
   * @returns void — 마운트 실패는 예외가 아니라 "DOM에 여전히 없음"으로 드러난다
   * @throws 없음 — 구현은 실패를 예외로 전파해서는 안 된다
   */
  ensureTextFrameMounted?(textFrameId: string): void;
  /**
   * 가상화 호스트: 포커스·선택 레이아웃 페이지의 `pin/unpin`을 현재 편집 상태로 동기화한다.
   *
   * `EditManager`가 `layoutSelectionChange`·`focusChange`·`reset()`·이미지 포커스
   * 해제 시 호출한다. 가상화를 사용하지 않는 호스트는 구현하지 않는다.
   */
  syncMountPins?(): void;
  /**
   * 가상화 호스트: 보관(parked) 중인 페이지 내부에서 id로 요소를 조회한다.
   *
   * `EditManager._resolveLayoutElement()`가 DOM에 마운트되지 않은 parked
   * 페이지의 프레임을 문자열 ID로 선택할 때 폴백으로 사용한다.
   *
   * @param id - 찾을 요소의 id
   * @returns 찾은 요소. 없으면 null
   */
  findParkedElementById?(id: string): Element | null;
  /**
   * 스레드 연결선 오버레이를 갱신한다 (문서·페이지 호스트 공통).
   */
  refreshThreadConnectors?(): void;
  /**
   * 데이터 병합 미리보기용 활성 레코드 (문서 호스트 전용, 트랜지언트).
   */
  dataRecordContext?: DataRecord;
};
