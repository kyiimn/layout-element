import type { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";

/**
 * 스레드 편집 대상 지정자.
 *
 * - `LayoutTextFrameElement`: 단락 요소 직접.
 * - `LayoutFrameElement`: 컨테이너 프레임 — 자동 분할기(`findFirstTextFrameEngine`)와
 *   동일 규칙으로 첫 `x-layout-text-frame` 자손을 대상으로 해석한다
 *   (중첩 `frame > frame > text`, 테이블 셀 내부 포함).
 * - `string`: 단락 id (`TextFrameData.id`).
 */
export type ThreadTarget = LayoutTextFrameElement | LayoutFrameElement | string;

/**
 * 스레드 변경 이벤트 종류.
 *
 * - `'link'`: 스레드 생성/확장 (대상 프레임이 체인에 삽입됨).
 * - `'unlink'`: 단일 프레임 해제 (excise — 잔여 체인 유지).
 * - `'split'`: 경계 분할 ("스레드 해제" — 상류 유지 + 하류 신규).
 * - `'reject'`: 연산 거절 (사유는 `reason`).
 */
export type ThreadChangeKind = 'link' | 'unlink' | 'split' | 'reject';

/**
 * 스레드 편집 거절 사유 (`thread-edit.ts` 연산 + `EditManager` 검증 공용).
 *
 * - `'self'`: 소스와 대상이 동일 프레임.
 * - `'target-threaded'`: 대상이 다른 스레드(2프레임 이상)에 이미 소속 —
 *   스토리 병합은 v1 비지원.
 * - `'same-story'`: 대상이 소스와 같은 스토리에 이미 소속 — 체인 내 재정렬은 v1 비지원.
 * - `'target-has-content'`: 대상 프레임이 자체 콘텐츠를 소유 — 스레딩하면
 *   소실되므로 거절 (텍스트 소실 금지 불변식).
 * - `'locked'`: 잠긴 프레임.
 * - `'invalid'`: 경계가 무효(분할 한쪽이 빈 체인).
 * - `'not-found'`: 소스/대상 프레임을 엔진에서 해석할 수 없음.
 */
export type ThreadRejectReason =
  | 'self'
  | 'target-threaded'
  | 'same-story'
  | 'target-has-content'
  | 'locked'
  | 'invalid'
  | 'not-found';

/**
 * 스레드 변경 이벤트 상세.
 *
 * `threadChange` 이벤트의 `threadChangeDetail` 필드로 전달된다. 호스트는 이
 * 이벤트로 undo 스냅샷(`pageData`에 `stories` 포함)을 갱신하고 UI(포트·연결선·
 * 상태바)를 재계산한다. `kind === 'reject'`는 데이터 변경이 없으며 사유만
 * 제공한다 (드롭 무효 안내 등).
 *
 * @example
 * ```ts
 * manager.addEventListener('threadChange', (event) => {
 *   const detail = event.threadChangeDetail!;
 *   if (detail.kind === 'reject') {
 *     console.log('스레드 연결 실패:', detail.reason);
 *   } else {
 *     console.log(`${detail.kind}:`, detail.storyId, detail.textFrameIds);
 *   }
 * });
 * ```
 */
export interface ThreadChangeEventDetail {
  /** 변경 종류 */
  kind: ThreadChangeKind;
  /** 변경된(또는 생성된) 스토리 id. `reject`면 undefined */
  storyId?: string;
  /** 변경 후 `textFrameIds` (link/unlink: 주 스토리, split: 하류 스토리) */
  textFrameIds?: string[];
  /** 연산 출발 프레임 문단 id (해석 가능한 경우) */
  sourceId?: string;
  /** 연산 대상 프레임 문단 id (해석 가능한 경우) */
  targetId?: string;
  /** 거절 사유 (`kind === 'reject'`일 때만) */
  reason?: string;
}

/**
 * 프레임의 스레드 상태 조회 결과 (`EditManager.getThreadState`).
 *
 * 포트 상태(빈/연결/오버셋)와 체인 탐색, 컨텍스트 메뉴 활성화 조건의
 * 단일 소스다. 1프레임 스토리(`totalFrames === 1`)는 시각화·연산상
 * 무소속처럼 취급하되 데이터상 클레임은 유지된다 (자동 분할 재클레임 방지).
 */
export interface ThreadFrameState {
  /** 소속 스토리 id (id 없는 스토리는 프레임 id 결합 폴백) */
  storyId: string;
  /** 체인 내 0-based 인덱스 */
  index: number;
  /** 상류 프레임 문단 id. 없으면 null */
  prevId: string | null;
  /** 하류 프레임 문단 id. 없으면 null */
  nextId: string | null;
  /** 체인 head 여부 */
  isHead: boolean;
  /** 체인 tail 여부 */
  isTail: boolean;
  /** tail에서 오버셋 발생 여부 (중간 프레임 오버플로우는 false — 흐름 계속) */
  isOverset: boolean;
  /** 체인 프레임 수 */
  totalFrames: number;
}
