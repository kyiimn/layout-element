import type { TextInlineStyle } from "@/types";
import type { NumericInlineMetricField } from "../run-map";

/**
 * 커서 상태 대기(pending) 스타일 상태 머신 (NOTE_EDITING_SHARED_MECHANISM_PLAN §6 B-2).
 *
 * 본문·각주 표면이 공유하는 "다음 입력에 적용될 스타일"의 보관·해제 규칙이다.
 * 값(`value`)과 styleChange dedupe 기준(`lastStyleJson`)을 함께 소유한다 —
 * `set`이 lastStyleJson을 리셋하는 이유는, pending 해제 시 `_emitStyleChange`가
 * 커서 위치 유효 스타일을 이전과 비교할 때 pending 설정 전 값과 동일하면 이벤트가
 * 생략(dedupe)되는 것을 막기 위함이다. pending이 있는 동안 currentStyle 비교
 * 기준은 무의미하므로 리셋이 안전하다.
 */
export class PendingStyleState {
  private _value: Partial<TextInlineStyle> | undefined = undefined;
  private _lastStyleJson: string | null = null;

  /** 현재 대기 스타일. 없으면 `undefined`. */
  get value(): Partial<TextInlineStyle> | undefined {
    return this._value;
  }

  /** styleChange dedupe 기준 JSON (컨트롤러의 `_emitStyleChange`가 소비). */
  get lastStyleJson(): string | null {
    return this._lastStyleJson;
  }

  set lastStyleJson(json: string | null) {
    this._lastStyleJson = json;
  }

  /** 대기 스타일 설정. `undefined` 전달 시 해제 (styleChange는 발화하지 않는다). */
  set(style: Partial<TextInlineStyle> | undefined): void {
    this._value = style;
    if (style !== undefined) {
      this._lastStyleJson = null;
    }
  }

  /** 대기 스타일 해제. 해제 시 `onRelease`(styleChange 발화)를 호출한다. */
  release(onRelease: () => void): boolean {
    if (this._value === undefined) return false;
    this._value = undefined;
    onRelease();
    return true;
  }

  /**
   * 커서가 실제로 이동했을 때만 해제한다.
   *
   * blur → 재포커스 사이 커서는 보존되므로, 같은 오프셋으로의 재진입은 커서
   * 이동이 아니다 — pending은 유지되어야 재포커스 후 타이핑에 계속 적용된다
   * (문서 계약 §4.1.7).
   */
  releaseIfCursorMoved(prevOffset: number, targetOffset: number, onRelease: () => void): boolean {
    if (prevOffset === targetOffset) return false;
    return this.release(onRelease);
  }
}

/**
 * 두 표면(본문 컨트롤러·각주 세션)이 공유하는 pending 스타일 표면 계약.
 *
 * 매니저는 포커스 표면을 하나의 `PendingStyleTarget`으로 조회해 동일한
 * 설정·해제·증감·토글 경로를 쓴다 — 표면별 분기를 매니저 곳곳에 두지 않는다.
 */
export type PendingStyleTarget = {
  readonly pendingNextStyle: Partial<TextInlineStyle> | undefined;
  readonly pendingBaseStyle: Partial<TextInlineStyle>;
  setPendingNextStyle(style: Partial<TextInlineStyle> | undefined): void;
  /** pending을 해제했으면 true. */
  releasePending(): boolean;
  adjustPendingMetric(field: NumericInlineMetricField, delta: number): void;
  togglePendingMetric<K extends keyof TextInlineStyle>(
    field: K,
    value: NonNullable<TextInlineStyle[K]>,
  ): void;
};
