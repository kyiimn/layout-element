import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLICK_POSITION_TOLERANCE_PX, createClickCounter } from "./mouse-selection";

/**
 * 클릭 카운터 단위 계약 — 시간 창과 위치 일치를 함께 판정한다.
 *
 * 위치를 보지 않던 구 구현은 서로 다른 위치의 연속 클릭을 더블클릭으로 오인해
 * 무공백 한글 문단 전체 선택·캐럿 문단 끝 점프를 만들었다(본문·각주 공유 코어).
 */
describe("createClickCounter — 위치 인식 다중 클릭 판정", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("창 내 동일 위치 연속 record는 카운트를 증가한다(더블클릭·트리플클릭 유지)", () => {
    const counter = createClickCounter(300);
    expect(counter.record(100, 50)).toBe(1);
    expect(counter.record(100 + CLICK_POSITION_TOLERANCE_PX - 1, 50)).toBe(2);
    expect(counter.record(100, 50)).toBe(3);
  });

  it("창 내 다른 위치 연속 record는 1부터 센다(오인 차단 — 결함 근거)", () => {
    const counter = createClickCounter(300);
    expect(counter.record(100, 50)).toBe(1);
    expect(counter.record(100 + CLICK_POSITION_TOLERANCE_PX + 1, 50)).toBe(1);
    expect(counter.record(400, 50)).toBe(1);
    // 다른 위치 클릭 이후 다시 같은 위치 → 여전히 단일 클릭
    expect(counter.record(100, 50)).toBe(1);
  });

  it("좌표를 생략한 소비는 창 전용 판정을 유지한다(합성 이벤트 계약)", () => {
    const counter = createClickCounter(300);
    expect(counter.record()).toBe(1);
    expect(counter.record()).toBe(2);
    // 좌표 생략 클릭은 이전 좌표 캐시를 정리한다 — 이후 좌표 클릭과 섞여도 창 전용
    expect(counter.record(100, 50)).toBe(3);
  });

  it("창 경과 후에는 카운트가 리셋된다", () => {
    const counter = createClickCounter(300);
    expect(counter.record(100, 50)).toBe(1);
    vi.advanceTimersByTime(301);
    expect(counter.record(100, 50)).toBe(1);
  });

  it("reset은 카운트를 0으로 만든다", () => {
    const counter = createClickCounter(300);
    counter.record(100, 50);
    counter.record(100, 50);
    counter.reset();
    expect(counter.record(100, 50)).toBe(1);
  });
});
