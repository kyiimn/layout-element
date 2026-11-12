/**
 * 스토리에서 해제된 프레임의 엔진 상태 초기화 (thread-edit 커밋 경로 전용).
 *
 * 스레드 편집(`unlinkTextFrame`/`splitThread`)으로 어떤 스토리에도 속하지 않게 된
 * 프레임은 feed-forward 1단계가 주입한 **story 전체 textContent**를 엔진에
 * 보유한 채 남는다. 그대로 두면 다음 재렌더에서 해제된 프레임이 전체 텍스트를
 * 중복 표시한다. 이 유틸은 해당 PE를 비-스레드·빈 콘텐츠 상태로 되돌린다
 * (`textContent` setter는 `data` setter의 빈 콘텐츠 보존 가드를 우회하는
 * 전용 경로다 — RULES §1.10 "DOM content setter 가드"는 data 주입에만 적용).
 *
 * @file src/utils/release-thread-frames.ts
 */

import type { DocumentEngine } from "@/engine/document-engine";
import { TextFrameEngine } from "@/engine/text-frame-engine";
import type { LayoutTextFrameElement } from "@/components";

/**
 * 해제된 스레드 프레임들을 빈 비-스레드 프레임으로 초기화한다.
 *
 * 이미 비-스레드이거나 엔진에서 발견되지 않는 id는 건너뛴다 (멱등).
 *
 * @param engine - 스토리 소유 엔진
 * @param frameIds - 해제된 프레임 문단 id 목록
 * @param resolveDomTextFrame - DOM 문단 요소 해석 콜백 (모델 동기화용, 선택)
 * @returns 실제로 초기화된 프레임 id 목록
 * @throws 없음
 *
 * @example
 * ```ts
 * // [p1, p2, p3] → [p1, p3] 커밋 후 p2 초기화
 * const released = releaseThreadFrames(engine, ['p2'], id => document.querySelector(`#${id}`));
 * ```
 */
export function releaseThreadFrames(
  engine: DocumentEngine | undefined,
  frameIds: readonly string[],
  resolveDomTextFrame?: (id: string) => LayoutTextFrameElement | undefined,
): string[] {
  if (!engine || frameIds.length === 0) return [];

  const lookup = engine.findEnginesByIds(new Set(frameIds));
  const released: string[] = [];
  for (const id of frameIds) {
    const pe = lookup.get(id);
    if (!(pe instanceof TextFrameEngine)) continue;
    if (!pe.isThreadtextFrame) continue;
    pe.updateThreadContext({ contentFrom: 0, isThreadtextFrame: false, threadTail: true });
    pe.textContent = '';
    pe.layoutText();
    resolveDomTextFrame?.(id)?.syncThreadEngine(pe);
    released.push(id);
  }
  return released;
}
