/**
 * 스레드 교차 텍스트 선택 순수 유틸 (engine-only 데이터 소비).
 *
 * 한 스레드(story)가 여러 프레임 문단에 걸쳐 흐를 때, story 절대 평문 오프셋
 * 공간의 선택 범위를 각 프레임의 visible 커버리지로 잘라내고, 각 프레임의
 * 엔진 배치 결과(`getSelectionRects`)를 문단 로컬 px rect로 변환하며,
 * 클라이언트 좌표를 체인 프레임 히트테스트로 story 오프셋에 매핑한다.
 *
 * **엔진-우선 원칙**: 이 모듈은 DOM을 만지지 않는다 — `ParagraphEngine`
 * 게터(`getSelectionRects`/`getOffsetFromPoint`/`contentFrom`/
 * `overflowContentFrom`)와 `DocumentEngine.findEngineById`만 소비한다.
 * mask rect의 mm→px 변환 공식과 클릭 px→mm 변환 공식은
 * `text-edit-coordinate-mapper.ts`의 `_getTextRangeFromEngine` /
 * `_getOffsetFromPointEngine`과 동일하다 — mapper는 컨트롤러 바인딩을
 * 전제로 하므로(비포커스 프레임에 존재하지 않음) 공식만 복제하고
 * 단일성 주석으로 근거를 남긴다 (계획서 계약).
 *
 * @file src/edit/thread-selection.ts
 */

import { ParagraphEngine } from "@/engine/paragraph-engine";
import type { DocumentEngine, MmRect } from "@/engine";

/**
 * 체인 프레임 히트테스트 결과.
 * `textOffset`은 story 절대 평문 오프셋(coverage 클램프 적용),
 * `paragraphId`는 히트한 프레임 문단 id다.
 */
export interface ThreadFrameHit {
  /** story 절대 평문 오프셋 (coverage 클램프 적용) */
  textOffset: number;
  /** 히트한 프레임 문단 id */
  paragraphId: string;
}

/**
 * 지정한 id의 문단 엔진이 소속 스레드를 조회한다.
 *
 * `engine.data.threads`를 순회하며 `paragraphIds`에 `paragraphId`가
 * 속한 첫 스레드(first-claim-wins — RULES §1.10 소속 판정과 동일)를
 * 반환한다. id가 없는 스레드/프레임은 매칭하지 않는다.
 *
 * @param engine - 스레드 엔진 (DocumentEngine — data.threads 소유). undefined면 null.
 * @param paragraphId - 조회할 프레임 문단 id
 * @returns 소속 스레드의 id 또는 null (비스레드/미발견)
 * @throws 없음
 * @example
 * ```ts
 * findThreadByParagraphId(engine, 'thread1-frame2'); // 'thread-1'
 * findThreadByParagraphId(undefined, 'x');           // null
 * ```
 */
export function findThreadByParagraphId(
  engine: DocumentEngine | undefined,
  paragraphId: string,
): string | null {
  if (!engine) return null;
  const threads = engine.data.threads ?? [];
  for (const thread of threads) {
    if (thread.id && (thread.paragraphIds ?? []).some(id => id === paragraphId)) {
      return thread.id;
    }
  }
  return null;
}

/**
 * story 절대 반개구간 `[start, end)`를 프레임 커버리지와 교차 클립한다.
 *
 * 스레드 선택의 mask는 프레임 visible 커버리지와 선택 범위의 교차만
 * 그린다. 프레임 경계에서 공유되는 오프셋은 반개구간 판정으로 **이후
 * 프레임 소속**이 된다 (이중 하이라이트 방지 — 계획서 가드레일).
 * 커버리지 밖(overset 포함) 구간은 클립에서 소거된다.
 *
 * @param coverage - 프레임 커버리지 `{ start, end }` (threadFrameCoverage 산출). null이면 null.
 * @param start - story 절대 선택 시작 (포함)
 * @param end - story 절대 선택 끝 (제외)
 * @returns 교차 구간 `{ start, end }`. 교차가 비면 null.
 * @throws 없음
 * @example
 * ```ts
 * clipRangeToFrame({ start: 100, end: 200 }, 50, 150); // { start: 100, end: 150 }
 * clipRangeToFrame({ start: 100, end: 200 }, 200, 300); // null (경계 공유 → 이후 프레임 소속)
 * clipRangeToFrame(null, 0, 10);                        // null
 * ```
 */
export function clipRangeToFrame(
  coverage: { start: number; end: number } | null,
  start: number,
  end: number,
): { start: number; end: number } | null {
  if (!coverage) return null;
  const clampedStart = Math.max(start, coverage.start);
  const clampedEnd = Math.min(end, coverage.end);
  return clampedStart < clampedEnd ? { start: clampedStart, end: clampedEnd } : null;
}

/**
 * 프레임 문단의 선택 구간 `[startAbs, endAbs)`에 대한 mask rect 배열을
 * 문단 로컬 px로 산출한다.
 *
 * 엔진 `getSelectionRects(startLocal, endLocal)`(지면 절대 mm)을
 * `paragraph.engine.data.parentAbsRect` 원점 차감 + ppm 곱셈으로 문단
 * 로컬 px로 변환한다 — mapper `_getTextRangeFromEngine` 공식 재사용
 * (scale 나눗셈 불필요: ppm은 transform scale 밖에서 측정된 값).
 * `contentFrom`은 engine 게터에서 직접 읽는다 (절대 → 로컬 변환).
 *
 * DOM span 직독 금지 계약: rect는 오직 엔진 단일 경로(`getSelectionRects`)
 * 에서 산출된다 (RULES §1.10 mask rect 계약).
 *
 * @param paragraph - mask를 그릴 프레임 문단 DOM 요소 (engine·_findPageElement 접근용)
 * @param startAbs - story 절대 시작 오프셋 (포함)
 * @param endAbs - story 절대 끝 오프셋 (제외)
 * @returns 문단 로컬 px rect 배열. 엔진 부재/빈 교차면 빈 배열.
 * @throws 없음
 */
export function computeThreadSelectionMaskRects(
  paragraph: HTMLElement & { engine?: ParagraphEngine },
  startAbs: number,
  endAbs: number,
): { top: number; left: number; width: number; height: number }[] {
  const engine = paragraph.engine;
  if (!engine || startAbs >= endAbs) return [];
  const contentFrom = engine.contentFrom;
  const mmRects: MmRect[] = engine.getSelectionRects(startAbs - contentFrom, endAbs - contentFrom);
  if (mmRects.length === 0) return [];

  const parentAbsRect = engine.data?.parentAbsRect;
  // mapper와 동일 프라이빗 접근 패턴 — _findPageElement는 공개 API가 아니다.
  const pageEl = (paragraph as unknown as { _findPageElement: () => { engine?: { ppm: number } } | null })._findPageElement();
  const ppm = pageEl?.engine?.ppm ?? 3.78;
  const absLeft = parentAbsRect?.absLeft ?? 0;
  const absTop = parentAbsRect?.absTop ?? 0;
  return mmRects.map(r => ({
    left: (r.left - absLeft) * ppm,
    top: (r.top - absTop) * ppm,
    width: r.width * ppm,
    height: r.height * ppm,
  }));
}

/**
 * 체인 프레임 히트테스트 — 클라이언트 좌표를 story 절대 평문 오프셋으로
 * 매핑한다.
 *
 * 체인 각 프레임에 대해 1) paragraph rect 게이트(브라우저 환경에서만
 * 가능 — getBoundingClientRect), 2) mapper `_getOffsetFromPointEngine`
 * 동일 변환 공식(`(clientX - paraRect.left) / (scale * ppm) + absLeft`
 * → `engine.getOffsetFromPoint` → `+contentFrom`), 3) coverage 클램프를
 * 적용한다. 어떤 프레임 위도 아니면 null (체인 밖 드래그는 호출자가
 * 이전 focus를 유지한다).
 *
 * @param engine - 스레드 엔진 (DocumentEngine). undefined면 null.
 * @param threadId - 히트테스트할 스레드 id
 * @param pageEl - 프레임 문단을 질의할 루트 요소 (querySelector 소유)
 * @param clientX - 뷰포트 x 좌표
 * @param clientY - 뷰포트 y 좌표
 * @param scale - EditManager scale 보정 계수 (0 이하/NaN은 1로 취급)
 * @returns 히트 결과 또는 null (스레드 미발견/어떤 프레임도 히트하지 않음)
 * @throws 없음
 */
export function mapPointToThreadFrames(
  engine: DocumentEngine | undefined,
  threadId: string,
  pageEl: Element,
  clientX: number,
  clientY: number,
  scale: number,
): ThreadFrameHit | null {
  if (!engine) return null;
  const thread = (engine.data.threads ?? []).find(t => t.id === threadId);
  if (!thread) return null;

  const effectiveScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  for (const paragraphId of thread.paragraphIds ?? []) {
    const paragraph = pageEl.querySelector(`#${CSS.escape(paragraphId)}`);
    if (!(paragraph instanceof HTMLElement) || !paragraph.isConnected) continue;
    const paraEngine = (paragraph as { engine?: ParagraphEngine }).engine;
    if (!paraEngine || !paraEngine.isThreadFrame) continue;

    // paragraph rect 게이트 — rect 밖 좌표는 getOffsetFromPoint의 nearest
    // 폴백이 다른 프레임 구간을 오지게 하므로 먼저 걸러낸다.
    const paraRect = paragraph.getBoundingClientRect();
    if (clientX < paraRect.left || clientX >= paraRect.right
      || clientY < paraRect.top || clientY >= paraRect.bottom) {
      continue;
    }

    const ppm = _resolvePpm(paragraph);
    const parentAbsRect = paraEngine.data?.parentAbsRect;
    const xMm = (clientX - paraRect.left) / (effectiveScale * ppm) + (parentAbsRect?.absLeft ?? 0);
    const yMm = (clientY - paraRect.top) / (effectiveScale * ppm) + (parentAbsRect?.absTop ?? 0);
    const hit = paraEngine.getOffsetFromPoint(xMm, yMm);
    if (!hit) continue;
    const contentFrom = paraEngine.contentFrom;
    const storyOffset = hit.textOffset + contentFrom;
    const coverage = _frameCoverage(paraEngine);
    const clipped = clipRangeToFrame(coverage, storyOffset, storyOffset + 1);
    const clamped = clipped ? clipped.start : (coverage ? Math.max(coverage.start, Math.min(storyOffset, coverage.end)) : storyOffset);
    return { textOffset: clamped, paragraphId };
  }
  return null;
}

/**
 * 프레임 엔진의 visible 커버리지를 산출한다.
 *
 * `edit-manager-introspect.threadFrameCoverage`와 동일 계약이지만 DOM 없이
 * 엔진만으로 판정하는 저수준 복제다 — 커버리지 **단일 소스는 introspect
 * 모듈 함수**이며, 이 헬퍼는 요소 질의(querySelector)가 필요 없는
 * 엔진-보유 경로에서만 쓰인다. 소유권: coverage 공식(contentFrom ~
 * overflowContentFrom/totalChars)은 introspect 구현과 한 줄도 다르지
 * 않게 유지한다. 로컬 계산식 중복 완화 근거: threadFrameCoverage는
 * `engine.findEngineById(frameId)` 시그니처로 DOM 요소가 아닌 id를
 * 받으므로 히트테스트 루프에서 "엔진을 이미 손에 든" 이 경로에
 * 역직렬화(querySelector + findEngineById)가 불필요하다.
 *
 * @param paraEngine - 프레임 문단 엔진
 * @returns 커버리지 `{ start, end }`. 비스레드/빈 구간이면 null.
 * @throws 없음
 */
function _frameCoverage(paraEngine: ParagraphEngine): { start: number; end: number } | null {
  if (!paraEngine.isThreadFrame) return null;
  const start = paraEngine.contentFrom;
  const end = paraEngine.overflowContentFrom >= 0 ? paraEngine.overflowContentFrom : paraEngine.totalChars;
  return end > start ? { start, end } : null;
}

/**
 * 문단 요소의 ppm을 조회한다 (mapper 동일 폴백 3.78).
 *
 * @param paragraph - ppm을 조회할 프레임 문단 요소
 * @returns pixels-per-mm. 페이지 엔진 부재면 기본값 3.78.
 * @throws 없음
 */
function _resolvePpm(paragraph: HTMLElement): number {
  const pageEl = (paragraph as unknown as { _findPageElement: () => { engine?: { ppm: number } } | null })._findPageElement();
  return pageEl?.engine?.ppm ?? 3.78;
}

/**
 * story 절대 오프셋을 스레드 체인의 visible 커버리지 합집합으로 클램프한다.
 *
 * 키보드 선택 확장(Shift+Arrow)의 overset 진입 방지 공용 헬퍼다 — 체인의
 * 모든 프레임 커버리지에 전혀 닿지 않는 오프셋(story 시작 이전·체인 전체
 * 끝 이후)은 체인 첫 커버리지 시작 또는 마지막 커버리지 끝으로 끌여당겨진다.
 * 커버리지가 하나라도 겹치면(경계 공유 오프셋 포함) 원값을 유지한다 —
 * 확장 착지점은 커버리지 내부 어디든 유효하며 소유 프레임 판정은
 * `transferSelectionToOwningThreadFrame`이 방향으로 소유한다.
 *
 * @param coverages - 체인 프레임 커버리지 배열 (스토리 순서, null 요소 허용)
 * @param offset - 클램프할 story 절대 평문 오프셋
 * @returns 클램프된 오프셋. 유효 커버리지가 없으면 원값.
 * @throws 없음
 * @example
 * ```ts
 * // cov1=[0,100) cov2=[100,200), cov3(overset 소유) 없음
 * clampOffsetToThreadChain([{start:0,end:100},{start:100,end:200}], 150); // 150
 * clampOffsetToThreadChain([{start:0,end:100},{start:100,end:200}], 500); // 200
 * clampOffsetToThreadChain([], 42); // 42 (유효 커버리지 없음 — 원값)
 * ```
 */
export function clampOffsetToThreadChain(
  coverages: ({ start: number; end: number } | null)[],
  offset: number,
): number {
  const valid = coverages.filter((cov): cov is { start: number; end: number } => cov !== null);
  if (valid.length === 0) return offset;
  const chainStart = Math.min(...valid.map(c => c.start));
  const chainEnd = Math.max(...valid.map(c => c.end));
  if (offset >= chainStart && offset <= chainEnd) return offset;
  return offset < chainStart ? chainStart : chainEnd;
}