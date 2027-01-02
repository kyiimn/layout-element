/**
 * 비동기 작업의 세대(generation)를 추적하는 순수 게이트.
 *
 * `init()`처럼 여러 번 겹쳐 호출될 수 있는 비동기 작업에서, 각 호출이
 * 시작 시점에 세대 번호를 발급받아 완료 시점에 자신이 여전히 최신
 * 세대인지 확인하도록 한다. 더 새로운 호출이 들어오면 이전 호출의
 * 결과 쓰기를 무시해 stale 상태 덮어쓰기(경합)를 차단한다.
 *
 * @file src/engine/generation-gate.ts
 */
export class GenerationGate {
  private _generation = 0;

  /**
   * 새 세대 번호를 발급한다.
   *
   * @returns 증가된 세대 번호 (1부터 시작)
   */
  next(): number {
    this._generation += 1;
    return this._generation;
  }

  /**
   * 주어진 세대 번호가 현재 세대인지 확인한다.
   *
   * @param gen - 발급받았던 세대 번호
   * @returns 현재 세대와 일치하면 `true`
   */
  isCurrent(gen: number): boolean {
    return gen === this._generation;
  }

  /**
   * 현재 세대를 무효화한다 (세대 번호를 증가시킨다).
   */
  invalidate(): void {
    this._generation += 1;
  }
}
