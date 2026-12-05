import type { TextFrameEngine } from "@/engine";

/**
 * 프레임 문단 엔진의 story 절대 오프셋 커버리지를 계산한다 (저수준 단일 소스).
 *
 * 커버리지 공식(contentFrom ~ overflowContentFrom/totalChars)의 단일 소스다 —
 * `threadtextFrameCoverage`(id 기반)와 `thread-selection.ts`의 엔진-보유 경로가
 * 모두 이 함수로 위임한다. 엔진을 이미 손에 든 호출처는 id 역직렬화
 * (querySelector + findEngineById) 없이 이 오버로드를 직접 소비한다.
 *
 * @param pe - 프레임 문단 엔진
 * @returns 커버리지 `{ start, end }`. 비스레드/빈 구간이면 null.
 * @throws 없음
 */
export const threadtextFrameCoverageFromEngine = (
  pe: TextFrameEngine,
): { start: number; end: number } | null => {
  if (!pe.isThreadtextFrame) return null;
  const start = pe.contentFrom;
  // tail(overflow)가 있으면 tail이 visible 끝이다. 소진(tail -1)이면
  // 남은 story 전체를 배치했으므로 story 끝이 visible 끝이다.
  // (visibleChars는 strip 공백을 제외한 수라 end 산정에 부적합하다)
  const end = pe.overflowContentFrom >= 0 ? pe.overflowContentFrom : pe.totalChars;
  return end > start ? { start, end } : null;
};
