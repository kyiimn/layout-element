export type ClickCounter = {
  record(x?: number, y?: number): number;
  reset(): void;
};

/** 동일 클릭 다중 판정의 시간 창(ms). */
export const MULTI_CLICK_INTERVAL_MS = 300;
/** 더블클릭 카운트. */
export const DOUBLE_CLICK_COUNT = 2;
/** 트리플클릭 카운트. */
export const TRIPLE_CLICK_COUNT = 3;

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
export const createClickCounter = (timeoutMs: number = MULTI_CLICK_INTERVAL_MS): ClickCounter => {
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

/**
 * Shift+Click 확장 선택의 고정 앵커 오프셋을 계산한다.
 * 기존 선택이 있으면 이전 커서가 선택 시작 이하일 때 끝점을, 아니면 시작점을 앵커로 삼고,
 * 선택이 없으면 이전 커서 오프셋 또는 폴백 오프셋을 사용한다.
 *
 * @param prevSelection - 클릭 전 선택 범위
 * @param prevOffset - 클릭 전 커서 오프셋
 * @param fallbackOffset - 이전 오프셋이 없을 때의 폴백 오프셋
 * @returns 앵커 오프셋
 * @throws 없음
 */
export const resolveShiftClickAnchor = (
  prevSelection: { start: number; end: number } | null | undefined,
  prevOffset: number | null | undefined,
  fallbackOffset: number,
): number => {
  if (prevSelection !== null && prevSelection !== undefined) {
    return prevOffset !== undefined && prevOffset !== null && prevOffset <= prevSelection.start
      ? prevSelection.end
      : prevSelection.start;
  }
  return prevOffset ?? fallbackOffset;
};

export type PointerDragBatcher = {
  schedule(x: number, y: number): void;
  flush(): void;
  cancel(): void;
};

export type FrameScheduler = {
  scheduleFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
};

const _fallbackTimers = new Map<number, ReturnType<typeof setTimeout>>();
let _nextFallbackTimerId = 1;

const DEFAULT_FRAME_SCHEDULER: FrameScheduler = {
  scheduleFrame: (cb) => {
    const id = _nextFallbackTimerId++;
    const handle = setTimeout(() => {
      _fallbackTimers.delete(id);
      cb();
    }, 0);
    _fallbackTimers.set(id, handle);
    return id;
  },
  cancelFrame: (id) => {
    const handle = _fallbackTimers.get(id);
    if (handle !== undefined) {
      clearTimeout(handle);
      _fallbackTimers.delete(id);
    }
  },
};

/**
 * 마우스 드래그 중 `mousemove` 좌표를 원시 수치(`x`, `y`)로만 보관해 프레임 당 1회 플러시한다.
 * `MouseEvent` 참조를 보관하지 않으므로 이벤트 객체 수명·메모리 누수를 방지한다.
 *
 * @param onFlush - 프레임 또는 `mouseup` 플러시 시 최신 `(x, y)`로 호출되는 콜백
 * @param scheduler - 프레임 예약/취소 어댑터 (호스트에서 rAF 주입, 미지정 시 타이머 폴백)
 * @returns 드래그 배처
 * @throws 없음
 */
export const createPointerDragBatcher = (
  onFlush: (x: number, y: number) => void,
  scheduler: FrameScheduler = DEFAULT_FRAME_SCHEDULER,
): PointerDragBatcher => {
  let pendingX: number | null = null;
  let pendingY: number | null = null;
  let rafId: number | null = null;

  const flush = (): void => {
    if (rafId !== null) {
      scheduler.cancelFrame(rafId);
      rafId = null;
    }
    if (pendingX === null || pendingY === null) return;
    const x = pendingX;
    const y = pendingY;
    pendingX = null;
    pendingY = null;
    onFlush(x, y);
  };

  const schedule = (x: number, y: number): void => {
    pendingX = x;
    pendingY = y;
    if (rafId === null) {
      rafId = scheduler.scheduleFrame(() => {
        rafId = null;
        flush();
      });
    }
  };

  const cancel = (): void => {
    if (rafId !== null) {
      scheduler.cancelFrame(rafId);
      rafId = null;
    }
    pendingX = null;
    pendingY = null;
  };

  return { schedule, flush, cancel };
};
