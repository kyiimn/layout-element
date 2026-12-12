import {
  PendingStyleState,
  adjustMetricValue,
  type PendingStyleTarget,
} from "../core";
import type { NumericInlineMetricField } from "../run-map";
import type { TextInlineStyle } from "@/types/style";

/** 각주 pending 스타일 표면이 매니저에서 요구하는 기저 스타일·통지 훅. */
export type NotePendingStyleDeps = {
  /** 현재 각주 커서 위치의 삽입점 유효 스타일(문단·문자 스타일 해석 포함). */
  getBaseStyle: () => Partial<TextInlineStyle>;
  /** pending 변경을 표면 `styleChange`로 발행한다. */
  notifyStyleChange: () => void;
};

/**
 * 각주 표면의 pending 스타일 — 본문 `TextEditController`와 같은
 * `PendingStyleTarget` 계약을 구현해 매니저가 포커스 표면을 분기 없이 다룬다.
 *
 * 각주 세션이 없어도(`focusNote(id, offset)`만 호출) 동작해야 하므로 상태를
 * 세션 DOM이 아니라 이 표면 객체가 소유한다.
 */
export class NotePendingStyle implements PendingStyleTarget {
  private readonly _state = new PendingStyleState();

  /**
   * @param deps - 기저 스타일 조회·styleChange 통지 훅
   * @throws 없음
   */
  constructor(private readonly _deps: NotePendingStyleDeps) {}

  /** 이후 각주 입력에 적용될 대기 스타일. */
  get pendingNextStyle(): Partial<TextInlineStyle> | undefined {
    return this._state.value;
  }

  /** pending 병합의 기저 — 현재 각주 커서 삽입점 유효 스타일. */
  get pendingBaseStyle(): Partial<TextInlineStyle> {
    return { ...this._deps.getBaseStyle() };
  }

  /**
   * @param style - 이후 입력에 적용할 인라인 스타일. `undefined`면 해제
   * @throws 없음
   */
  setPendingNextStyle(style: Partial<TextInlineStyle> | undefined): void {
    this._state.set(style);
  }

  /**
   * @returns pending이 있었고 해제했으면 true
   * @throws 없음
   */
  releasePending(): boolean {
    return this._state.release(() => this._deps.notifyStyleChange());
  }

  /**
   * @param field - 증감할 수치형 필드
   * @param delta - 증감량
   * @throws 없음
   */
  adjustPendingMetric(field: NumericInlineMetricField, delta: number): void {
    const base = this._state.value ?? this.pendingBaseStyle;
    const next = adjustMetricValue(field, base[field] ?? 0, delta);
    this._state.set({ ...base, [field]: next });
    this._deps.notifyStyleChange();
    if (this._state.value !== undefined) this._state.lastStyleJson = null;
  }

  /**
   * @param field - 토글할 인라인 스타일 필드
   * @param value - 토글 ON 값
   * @throws 없음
   */
  togglePendingMetric<K extends keyof TextInlineStyle>(
    field: K,
    value: NonNullable<TextInlineStyle[K]>,
  ): void {
    const base = this._state.value ?? this.pendingBaseStyle;
    if (base[field] === value) {
      if (this._state.value !== undefined) {
        const next = { ...this._state.value };
        delete next[field];
        this._state.set(Object.keys(next).length > 0 ? next : undefined);
      }
    } else {
      this._state.set({ ...base, [field]: value });
    }
    this._deps.notifyStyleChange();
    if (this._state.value !== undefined) this._state.lastStyleJson = null;
  }
}
