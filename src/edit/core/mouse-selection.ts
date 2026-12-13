export type ClickCounter = {
  record(x?: number, y?: number): number;
  reset(): void;
};

/** 동일 클릭 다중 판정의 위치 허용 오차(px) — 네이티브 dblclick의 표적 일치 관행과 동일 수준. */
export const CLICK_POSITION_TOLERANCE_PX = 12;

/**
 * 다중 클릭 카운터 — 시간 창(300ms)과 **위치 일치**를 함께 판정한다.
 *
 * 위치를 보지 않던 구 구현은 서로 다른 위치의 연속 클릭(커서 조정을 위한 재클릭·
 * 빠른 클릭 연타)을 더블클릭으로 오인해 단어·문단 선택(무공백 한글 문단 = 문단
 * 전체)을 발동하고 캐럿을 문단 끝으로 점프시켰다 — 입력이 "다른 위치에 쓰이는"
 * 사용자 보고 결함(실측: 각주 밴드 연속 클릭 31/32/37/38 → 42 재현). 좌표가
 * 제공되면 창 내 이전 클릭과 `CLICK_POSITION_TOLERANCE_PX` 이내일 때만 카운트를
 * 증가하고, 다른 위치면 1부터 세며, 좌표가 없으면(합성 이벤트 계약) 구 동작을
 * 유지한다.
 *
 * @param timeoutMs - 다중 클릭 판정 시간 창(ms)
 * @returns 클릭 카운터
 * @throws 없음
 * @example
 * ```ts
 * const counter = createClickCounter(300);
 * counter.record(100, 50); // 1
 * counter.record(104, 52); // 2 — 창 내 동일 위치 (더블클릭)
 * counter.record(300, 50); // 1 — 다른 위치
 * ```
 */
export const createClickCounter = (timeoutMs: number): ClickCounter => {
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastX: number | null = null;
  let lastY: number | null = null;
  const record = (x?: number, y?: number): number => {
    if (x !== undefined && y !== undefined && lastX !== null && lastY !== null) {
      const moved = Math.abs(x - lastX) > CLICK_POSITION_TOLERANCE_PX
        || Math.abs(y - lastY) > CLICK_POSITION_TOLERANCE_PX;
      if (moved) count = 0;
    }
    if (x !== undefined && y !== undefined) {
      lastX = x;
      lastY = y;
    } else if (timer === null) {
      // 좌표 없는 소비 합성 이벤트 — 이후 좌표 소비 클릭과 섞이면 창을 정리한다.
      lastX = null;
      lastY = null;
    }
    count++;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      count = 0;
      timer = null;
      lastX = null;
      lastY = null;
    }, timeoutMs);
    return count;
  };
  const reset = (): void => {
    count = 0;
    lastX = null;
    lastY = null;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return { record, reset };
};
